import './view/style.css'
import './view/dialogs.css'
import './view/editor.css'
import { Workspace, recoverable } from './workspace.ts'
import { canExport, errorText, isAbort, needsReview, type Category, type Track } from './domain.ts'
import { normalize, isCustomWord } from './words/lexicon.ts'
import { archive, batches, ZIP_PART } from './storage/archive.ts'
import { maybeFile, removeEntry, writeFile } from './storage/files.ts'
import { releaseSound } from './audio/release.ts'
import { makePeaks, PEAK_STRIDE } from './audio/decode.ts'
import { encode, estimateMp3, openSound } from './audio/export.ts'
import { bytes, cleanNames, plural } from './report.ts'
import { editorPicker, footer, header, historyView, library, refreshProgress, tickTimer, type Page } from './view/library.ts'
import { find, html, paint, registerNotice } from './view/ui.ts'
import { Dialogs } from './view/dialogs.ts'
import { Editor } from './view/editor.ts'
import { save } from './storage/db.ts'

interface PickerEnv {
  showSaveFilePicker?: (options:{suggestedName:string;types:{description:string;accept:Record<string,string[]>}[]})=>Promise<FileSystemFileHandle>
}

// The launcher bypasses any older offline shell once. Keep existing project hashes.
if (location.pathname==='/start') history.replaceState(history.state,'','/'+location.search+location.hash)
find('#startup').remove()
find('#app').hidden=false

const ws=new Workspace()
const notice=registerNotice()
const dialog=new Dialogs()
const host=find('#main')
const files=find<HTMLInputElement>('#audio-files')
const modelFolder=find<HTMLInputElement>('#model-folder')
const rebindFile=find<HTMLInputElement>('#rebind-file')
const urls=new Set<string>()
let page:Page='queue'
let query=''
let editor:Editor|undefined
let lastEditor=''
let targetId=''
let bindTrack:Track|undefined
let frame=0
let visible=true

function render() {
  cancelAnimationFrame(frame)
  frame=0
  paint(find('#header'),header(ws,page))
  paint(find('#footer'),footer(ws))
  if (page==='editor' && editor) editor.summary()
  else if (page==='editor') paint(host,editorPicker(ws))
  else if (page==='history') paint(host,historyView(ws,query))
  else paint(host,library(ws))
  if (dialog.mode==='models') dialog.models(ws)
  refreshProgress(ws)
}
function schedule() {
  if (!frame) frame=requestAnimationFrame(render)
}
function handleError(error:unknown) {
  if (isAbort(error)) {notice('Действие отменено.');return}
  if (dialog.mode==='busy') dialog.close()
  if (dialog.root.open) dialog.error('Не удалось завершить действие',errorText(error))
  else notice(errorText(error),true)
}
const run=(promise:Promise<unknown>)=>void promise.catch(handleError)

function closeEditor() {
  editor?.destroy()
  editor=undefined
}
async function route() {
  let [section,id]=location.hash.slice(1).split('/')
  if (!['queue','editor','history'].includes(section)) section='queue'
  if (section==='editor' && !id && lastEditor) id=lastEditor
  if (ws.busy && section==='editor' && id && editor?.track.id!==id) {
    id=''
    history.replaceState(null,'','#editor')
    notice('Для открытия трека поставьте очередь на паузу.')
  }
  if (editor && section==='editor' && id===editor.track.id) return
  closeEditor()
  page=section as Page
  targetId=page==='editor'?id||'':''
  const t=ws.tracks.find(track=>track.id===targetId)
  render()
  window.scrollTo({top:0,behavior:'instant'})
  if (page!=='editor' || !t || !recoverable(t)) return
  lastEditor=t.id
  dialog.busy('Открываем редактор')
  try {
    await ws.task('editor',async signal=>{
      ws.update({label:'Читаем исходник и вокал',value:.12})
      await ws.checkFiles(t)
      const sound=await openSound(t,true,signal)
      try {
        ws.update({label:'Рисуем волну',value:.9})
        const cachedPeaks=await maybeFile(t.id,'peaks')
        const valid=cachedPeaks?.size===Math.ceil(t.frames/PEAK_STRIDE)*4
        const peaks=valid?new Int16Array(await cachedPeaks.arrayBuffer()):makePeaks(sound.original)
        signal.throwIfAborted()
        if (!valid) {
          try {await writeFile(t.id,'peaks',new Blob([peaks]),signal)}
          catch (error) {
            if (isAbort(error)) throw error
            notice('Не удалось сохранить волну. '+errorText(error),true)
          }
        }
        signal.throwIfAborted()
        if (targetId!==t.id) return
        editor=new Editor(host,t,sound,peaks,ws,dialog)
        history.replaceState(null,'','#editor/'+t.id)
      } finally {
        if (editor?.sound!==sound) releaseSound(sound)
      }
    })
  } catch (error) {
    if (!recoverable(t) && targetId===t.id) {
      page=t.queued?'queue':'history'
      targetId=''
      history.replaceState(null,'','#'+page)
    }
    throw error
  } finally {dialog.close(); render()}
}

function deliver(blob:Blob,name:string) {
  const link=document.createElement('a')
  link.download=name
  link.href=URL.createObjectURL(blob)
  urls.add(link.href)
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(()=>{URL.revokeObjectURL(link.href);urls.delete(link.href)},60_000)
}
async function exportTracks(zip:boolean,one?:Track) {
  const list=one?[one]:ws.queue.filter(canExport)
  if (!list.length || !list.every(canExport)) throw new Error('Сначала завершите анализ.')
  editor?.player.pause()
  if (editor?.session.draft) {
    const answer=await dialog.choose('Есть выделение без решения',
      '<p>Этот фрагмент останется как в оригинале. Для применения нажмите «Убрать» в редакторе.</p>',
      [{id:'skip',label:'Скачать без новой правки'}])
    if (!answer) return
  }
  const decision=await dialog.chooseExport(list,zip,zip?ws.queue.length-list.length:0)
  if (!decision) return
  if (decision==='review' && one) {
    if (editor?.track===one) editor.reviewRemaining()
    else if (location.hash==='#editor/'+one.id) await route()
    else location.hash='editor/'+one.id
    return
  }
  const items=decision==='checked'?list.filter(t=>t.checked && !needsReview(t)):list
  let direct: FileSystemFileHandle | undefined
  let groups=[items]
  const size=items.reduce((n,t)=>n+estimateMp3(t),0)
  if (zip && size>ZIP_PART) {
    const picker=(window as PickerEnv).showSaveFilePicker
    const action=await dialog.choose('Большой архив',
      `<p>Примерно ${bytes(size)}. ${picker?'Можно записать ZIP прямо в выбранный файл. ':''}Для скачивания по частям будут подготовлены отдельные архивы примерно по 200 МБ.</p>`,
      [{id:'direct',label:'Выбрать файл ZIP',style:'primary',disabled:!picker},{id:'parts',label:'Скачать частями'}])
    if (!action) return
    if (action==='direct' && picker) {
      direct=await picker.call(window,{suggestedName:'Чистые треки.zip',types:[{description:'ZIP с треками',accept:{'application/zip':['.zip']}}]})
    } else groups=batches(items)
  }
  const names=cleanNames(items.map(t=>t.name))
  const failures=decision==='checked'?[]:ws.queue.flatMap((track,i)=>
    !canExport(track) && track.failures.length?[{track,position:i+1}]:[])
  let offset=0
  for (let index=0; index<groups.length; index++) {
    const group=groups[index]
    const part=groups.length>1?` · часть ${index+1}`:''
    if (index>0 && !await dialog.choose('Часть '+(index+1)+' из '+groups.length,
      '<p>Сохраните предыдущую часть и продолжите скачивание.</p>',[{id:'continue',label:'Скачать следующую часть',style:'primary'}])) break
    dialog.busy((zip?'Собираем архив':'Готовим MP3')+part)
    try {
      await ws.task('export',async signal=>{
        ws.update({label:'Подготовка аудио',value:.02})
        if (one) {
          const [name]=cleanNames([one.name])
          try {
            const current=editor?.track===one?editor:undefined
            const file=await encode(one,signal,value=>ws.update({label:'MP3 · 320 кбит/с',value}),current?.sound)
              .finally(()=>{if (current && editor!==current) releaseSound(current.sound)})
            deliver(file,name)
            notice('MP3 подготовлен. Проверьте загрузки браузера.')
          } catch (error) {
            if (!isAbort(error)) {
              one.failures.push('Экспорт — '+errorText(error))
              await save(one)
            }
            throw error
          }
        } else {
          const slot='download-'+crypto.randomUUID()+'.zip'
          const result=await archive(group,signal,ws.update,direct,slot,names.slice(offset,offset+group.length),index===0?failures:[])
          offset+=group.length
          if (result.file) {
            deliver(result.file,`Чистые треки${part}.zip`)
            // Discard only the temporary transport file. All edited tracks,
            // source files, cached MP3s and decisions remain in the library.
            window.setTimeout(()=>void removeEntry('archives',slot).catch(()=>{}),300_000)
          }
          notice(`В архиве ${plural(result.added,'трек','трека','треков')}.`+
            (result.omitted.length?` Пропущено из-за ошибок — ${result.omitted.length}.`:''),!!result.omitted.length)
        }
      })
    } finally {dialog.close();schedule()}
  }
}

function addFiles(selection:File[]) {
  if (!selection.length) return
  if (page!=='queue') {
    closeEditor()
    page='queue'
    history.pushState(null,'','#queue')
    window.scrollTo(0,0)
  }
  run(ws.add(selection))
}
async function editRule(action:'manual'|'auto') {
  await ws.configure({...ws.rules,mode:action})
}
async function addWord() {
  const input=find<HTMLInputElement>('#custom-word')
  const word=normalize(input.value)
  const error=find('#word-error')
  if (!isCustomWord(word) || ws.rules.custom.includes(word)) {
    error.textContent=isCustomWord(word)?'Это слово уже добавлено.':'Введите одно русское слово без пробелов.'
    input.focus()
    return
  }
  await ws.configure({...ws.rules,custom:[...ws.rules.custom,word]})
  input.value=''
  dialog.dictionary(ws)
  find('#custom-word').focus()
}
async function prepare(files?:File[],verify=false) {
  if (await ws.prepare(files,verify)) {
    if (dialog.mode==='models') dialog.close()
    notice(verify?'Все файлы моделей прошли проверку SHA-256.':'Модели проверены и сохранены в браузере.')
  }
}
async function action(el:HTMLElement) {
  const cmd=el.dataset.action!
  const trackId=el.closest<HTMLElement>('[data-track]')?.dataset.track
  const t=trackId?ws.tracks.find(row=>row.id===trackId):undefined
  switch(cmd) {
    case 'add': files.click(); break
    case 'auto': case 'manual': await editRule(cmd);break
    case 'models': dialog.models(ws);break
    case 'install': await prepare();break
    case 'verify-models': await prepare(undefined,true);break
    case 'import-models': modelFolder.click();break
    case 'dictionary': editor?.player.pause();dialog.dictionary(ws);break
    case 'delete-word':
      await ws.configure({...ws.rules,custom:ws.rules.custom.filter((_,i)=>i!==Number(el.dataset.index))})
      dialog.dictionary(ws)
      break
    case 'storage':dialog.storage(ws);break
    case 'persist': {
      const persistent=await navigator.storage.persist()
      find('#persist-state').textContent=persistent?'Браузер включил постоянное хранение. Очистка данных сайта по-прежнему удалит файлы.':'Браузер пока не дал разрешение. Скачивайте результаты на диск.'
      break
    }
    case 'open-history':dialog.close();location.hash='history';break
    case 'help':editor?.player.pause();dialog.help();break
    case 'dismiss':find('#toast').classList.remove('visible');break
    case 'stop':ws.stop();break
    case 'pause':ws.stop('pause');break
    case 'jump':{
      const current=document.querySelector<HTMLElement>('.track-row.active')
      current?.scrollIntoView({block:'center'})
      current?.querySelector<HTMLElement>('[data-action=skip]')?.focus({preventScroll:true})
      break
    }
    case 'start':await ws.start();break
    case 'zip':await exportTracks(true);break
    case 'archive':await ws.archiveFinished();break
    case 'answer':dialog.close(el.dataset.choice);break
    case 'close-modal':dialog.close();break
    case 'bind':bindTrack=t;rebindFile.click();break
    case 'report':if (t) {editor?.player.pause();dialog.report(t)} break
    case 'skip':if (t) await ws.skip(t);break
    case 'retry':if (t) {location.hash='queue';await ws.retry(t)} break
    case 'toggle-queue':if (t) {
      await ws.toggleQueue(t,!t.queued)
      notice(t.queued?'Трек добавлен в очередь.':'Трек остался в истории.')
    } break
    case 'review':if (t) {
      if (location.hash==='#editor/'+t.id) await route()
      else location.hash='editor/'+t.id
    } break
    case 'download':if (t) await exportTracks(false,t); break
    case 'delete':if (t) {
      const yes=await dialog.choose('Удалить трек из истории?',
        `<p>Локальная копия «${html(t.name)}», вокал, правки и экспорт в браузере будут удалены. Исходный файл на диске останется.</p>`,
        [{id:'delete',label:'Удалить из истории',style:'danger'}])
      if (yes) {await ws.remove(t);notice('Трек удалён из истории.')}
    } break
    default: if (editor && !ws.busy) await editor.action(cmd,el)
  }
}
function controls() {
  files.onchange=()=>{const list=Array.from(files.files??[]);files.value='';addFiles(list)}
  modelFolder.onchange=()=>{
    const list=Array.from(modelFolder.files??[])
    modelFolder.value=''
    if (list.length) run(prepare(list))
  }
  rebindFile.onchange=()=>{
    const file=rebindFile.files?.[0]
    rebindFile.value=''
    if (file && bindTrack) run(ws.bind(bindTrack,file))
  }
  find('.skip').addEventListener('click',event=>{
    event.preventDefault()
    host.focus()
    host.scrollIntoView({block:'start'})
  })
  window.addEventListener('hashchange',()=>run(route()))
  document.addEventListener('click',event=>{
    const el=(event.target as Element).closest<HTMLElement>('[data-action]')
    if (el && !el.matches(':disabled')) run(action(el))
  })
  document.addEventListener('submit',e=>{
    e.preventDefault()
    if ((e.target as HTMLElement).id==='dictionary-form') run(addWord())
  })
  document.addEventListener('change',e=>{
    const el=e.target
    if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) return
    if (el instanceof HTMLInputElement && el.type==='checkbox' && el.closest('.rules')) {
      const key=el.name as Category
      const rules={...ws.rules}
      if (el.id==='sensitive') rules.sensitive=el.checked
      else rules.enabled=el.checked?[...ws.rules.enabled,key]:ws.rules.enabled.filter(c=>c!==key)
      run(ws.configure(rules))
    } else if (editor && host.contains(el)) editor.change(el)
  })
  document.addEventListener('input',e=>{
    const el=e.target
    if (editor && el instanceof HTMLInputElement && (el.id==='start' || el.id==='end')) editor.editBounds()
    if (el instanceof HTMLInputElement && el.id==='search') {query=el.value;schedule()}
  })
  document.addEventListener('keydown',e=>{if (!dialog.root.open && editor && !ws.busy) editor.key(e)})
  const drop=find('#drop')
  let over=0
  document.addEventListener('dragenter',e=>{
    if (!e.dataTransfer?.types.includes('Files')) return
    e.preventDefault()
    over++
    if (!dialog.root.open && (!ws.busy || ws.busy==='saving')) drop.hidden=false
  })
  document.addEventListener('dragleave',()=>{over=Math.max(0,over-1);if (!over) drop.hidden=true})
  document.addEventListener('dragover',e=>{if (e.dataTransfer?.types.includes('Files')) e.preventDefault()})
  document.addEventListener('drop',e=>{
    e.preventDefault()
    drop.hidden=true
    over=0
    if (!dialog.root.open && (!ws.busy || ws.busy==='saving')) addFiles(Array.from(e.dataTransfer?.files??[]))
    else notice('Завершите текущее действие перед добавлением файлов.',true)
  })
  window.addEventListener('beforeunload',event=>{
    if (editor?.unsaved || ws.busy==='saving') {event.preventDefault();event.returnValue=true}
  })
  window.addEventListener('pagehide',()=>{
    visible=false
    closeEditor()
    urls.forEach(url=>URL.revokeObjectURL(url))
    urls.clear()
  })
  window.addEventListener('pageshow',e=>{if (!visible && e.persisted) location.reload()})
}
function blocked(text:string) {
  host.innerHTML=`<section class="empty-note"><h1>Чистый трек</h1><p role="alert">${html(text)}</p>
    <button class="btn secondary" type="button" id="restart">Открыть заново</button></section>`
  find('#restart').onclick=()=>location.reload()
}
async function init() {
  if (!isSecureContext || !window.indexedDB || !navigator.storage?.getDirectory || !navigator.storage?.estimate ||
      !window.FileSystemFileHandle?.prototype?.createWritable || !window.caches ||
      !window.OfflineAudioContext || !window.Worker || !window.WebAssembly || !window.CompressionStream || !window.DecompressionStream) {
    blocked('Нужны WebAssembly, Web Audio и локальное хранилище OPFS. Откройте приложение по локальному адресу в актуальном Chrome.')
    return
  }
  // In some private contexts the OPFS methods exist but opening the root
  // always rejects. Detect this before importing audio or installing models.
  try { await navigator.storage.getDirectory() }
  catch {
    blocked('Браузер не открыл локальное хранилище. Используйте обычное окно без приватного режима и разрешите сохранение данных сайта. Затем откройте приложение снова.')
    return
  }
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    void navigator.serviceWorker.register('/sw.js',{updateViaCache:'none'}).then(registration=>{
      const update=()=>notice('Доступна новая версия. Закройте все вкладки приложения и откройте его снова.')
      if (registration.waiting) update()
      registration.addEventListener('updatefound',()=>{
        const next=registration.installing
        next?.addEventListener('statechange',()=>{
          if (next.state==='installed' && navigator.serviceWorker.controller) update()
        })
      })
    }).catch(()=>{
      notice('Офлайн-кеш недоступен. Не выключайте локальный сервер.',true)
    })
    navigator.serviceWorker.addEventListener('controllerchange',()=>{if (dialog.mode==='models') dialog.models(ws)})
  }
  ws.notice=notice
  await ws.init()
  let timer=0
  ws.change=()=>{
    if (ws.busy==='process' && !timer) timer=window.setInterval(()=>tickTimer(ws),1000)
    if (ws.busy!=='process' && timer) {clearInterval(timer);timer=0}
    schedule()
  }
  ws.progressChanged=()=>refreshProgress(ws)
  controls()
  await route()
}
async function boot() {
  if (!navigator.locks) return init()
  await navigator.locks.request('cleantrack-studio',{mode:'exclusive',ifAvailable:true},async lock=>{
    if (!lock) return blocked('Чистый трек уже открыт в другой вкладке. Завершите работу там и обновите эту страницу.')
    const end=new Promise<void>(resolve=>window.addEventListener('pagehide',()=>resolve(),{once:true}))
    await init()
    await end
  })
}
void boot().catch(e=>blocked(errorText(e)))
