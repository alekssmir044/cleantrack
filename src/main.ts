import './view/style.css'
import './view/dialogs.css'
import './view/editor.css'
import { Workspace, recoverable } from './workspace.ts'
import { canExport, errorText, isAbort, type Track } from './domain.ts'
import { archive, batches, pairSize, ZIP_PART } from './storage/archive.ts'
import { maybeFile, removeEntry, legacyPath } from './storage/files.ts'
import { releaseSound } from './audio/release.ts'
import { encode, retainDownload, openSound } from './audio/export.ts'
import { bytes, cleanBase, uniqueBases, layerNames, audioName, plural } from './report.ts'
import { editorPicker, footer, header, historyView, library, refreshProgress, tickTimer, type Page } from './view/library.ts'
import { find, html, paint, registerNotice } from './view/ui.ts'
import { Dialogs, offlineText } from './view/dialogs.ts'
import { Editor } from './view/editor.ts'
import { save } from './storage/db.ts'

interface PickerEnv {
  showSaveFilePicker?: (options:{suggestedName:string;types:{description:string;accept:Record<string,string[]>}[]})=>Promise<FileSystemFileHandle>
}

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
        signal.throwIfAborted()
        if (targetId!==t.id) return
        editor=new Editor(host,t,sound,ws)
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
async function downloadTrack(t:Track,layer:'vocals'|'instrumental'|'result') {
  if (!canExport(t)) throw new Error('Сначала завершите разделение.')
  if (layer==='result' && (!t.marks.length || editor?.session.draft))
    throw new Error('Сначала примените или снимите выделение.')
  const current=editor?.track===t?editor:undefined
  current?.player.pause()
  const format=ws.format
  dialog.busy(layerNames[layer]+' · '+format.toUpperCase())
  try {
    await ws.task('export',async signal=>{
      ws.update({label:'Готовим дорожку',value:0})
      const file=await encode(t,signal,value=>ws.update({label:layerNames[layer],value}),layer,format,current?.sound)
      signal.throwIfAborted()
      retainDownload(t,file)
      deliver(file,audioName(cleanBase(t.name),layer,format))
      const limited=t.exported?.limited??0
      notice(limited?`Файл готов. Ограничены пики сигнала · ${limited}.`:`${layerNames[layer]} · ${format.toUpperCase()} передан в загрузки браузера.`,!!limited)
    })
  } catch (error) {
    if (!isAbort(error)) {
      t.failures.push('Экспорт — '+errorText(error))
      await save(t)
    }
    throw error
  } finally {
    if (current && editor!==current) releaseSound(current.sound)
    dialog.close()
    schedule()
  }
}

async function downloadPairs(one?:Track) {
  const items=one?[one]:ws.queue.filter(canExport)
  if (!items.length || !items.every(canExport)) throw new Error('Сначала завершите разделение.')
  editor?.player.pause()
  const format=ws.format
  const skipped=one?0:ws.queue.length-items.length
  if (skipped || items.some(t=>t.marks.length) || editor?.session.draft) {
    const yes=await dialog.choose('Скачать исходные дорожки?',
      `<p>Для каждого готового трека в ZIP попадут вокал и инструментал целиком. Версию с ручными правками можно скачать отдельно в редакторе.</p>${skipped?`<p>Пропущено незавершённых треков · ${skipped}.</p>`:''}`,
      [{id:'yes',label:'Скачать ZIP',style:'primary'}])
    if (!yes) return
  }
  let direct: FileSystemFileHandle | undefined
  let groups=[items]
  const size=items.reduce((n,t)=>n+pairSize(t,format),0)
  const base=items.length===1?cleanBase(items[0].name)+' — дорожки':'Дорожки'
  if (size>ZIP_PART) {
    const picker=(window as PickerEnv).showSaveFilePicker
    const parts=batches(items,format)
    const action=await dialog.choose('Большой архив',
      `<p>Размер около ${bytes(size)}. ${picker?'Можно записать ZIP прямо в выбранный файл. ':''}${parts.length>1?'При скачивании частями обе дорожки одного трека попадут в один архив.':''}</p>`,
      [{id:'direct',label:'Выбрать файл ZIP',style:'primary',disabled:!picker},{id:'parts',label:parts.length>1?'Скачать частями':'Скачать ZIP'}])
    if (!action) return
    if (action==='direct' && picker) {
      direct=await picker.call(window,{suggestedName:base+'.zip',types:[{description:'ZIP с дорожками',accept:{'application/zip':['.zip']}}]})
    } else groups=parts
  }
  const names=uniqueBases(items.map(t=>t.name))
  let offset=0
  for (let index=0; index<groups.length; index++) {
    const group=groups[index]
    const part=groups.length>1?` · часть ${index+1}`:''
    if (index>0 && !await dialog.choose('Часть '+(index+1)+' из '+groups.length,
      '<p>Сохраните предыдущую часть и продолжите скачивание.</p>',[{id:'continue',label:'Скачать следующую часть',style:'primary'}])) break
    const current=one && editor?.track===one?editor:undefined
    dialog.busy('Собираем архив'+part)
    try {
      await ws.task('export',async signal=>{
        ws.update({label:'Подготовка аудио',value:0})
        const slot='download-'+crypto.randomUUID()+'.zip'
        const result=await archive(group,signal,ws.update,format,names.slice(offset,offset+group.length),slot,direct,current?.sound)
        offset+=group.length
        if (result.file) {
          deliver(result.file,base+part+'.zip')
          window.setTimeout(()=>void removeEntry('archives',slot).catch(()=>{}),300_000)
        }
        notice(`В архиве ${plural(result.added*2,'дорожка','дорожки','дорожек')}.`+
          (result.omitted.length?` Пропущено треков · ${result.omitted.length}.`:'')+
          (result.limited?` Ограничены пики сигнала · ${result.limited}.`:''),!!(result.omitted.length||result.limited))
      })
    } finally {
      if (current && editor!==current) releaseSound(current.sound)
      dialog.close()
      schedule()
    }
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
async function prepare(files?:File[],verify=false) {
  if (await ws.prepare(files,verify)) {
    if (dialog.mode==='models') dialog.close()
    notice(verify?'Файл Demucs прошёл проверку SHA-256.':'Demucs проверен и сохранён в браузере.')
  }
}
async function action(el:HTMLElement) {
  const cmd=el.dataset.action!
  const trackId=el.closest<HTMLElement>('[data-track]')?.dataset.track
  const t=trackId?ws.tracks.find(row=>row.id===trackId):undefined
  switch(cmd) {
    case 'add': files.click(); break
    case 'models': dialog.models(ws);break
    case 'install': await prepare();break
    case 'verify-models': await prepare(undefined,true);break
    case 'import-models': modelFolder.click();break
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
    case 'zip':await downloadPairs(t);break
    case 'archive':await ws.archiveFinished();break
    case 'answer':dialog.close(el.dataset.choice);break
    case 'close-modal':dialog.close();break
    case 'bind':bindTrack=t;rebindFile.click();break
    case 'skip':if (t) await ws.skip(t);break
    case 'retry':if (t) {location.hash='queue';await ws.retry(t)} break
    case 'toggle-queue':if (t) {
      await ws.toggleQueue(t,!t.queued)
      notice(t.queued?'Трек добавлен в очередь.':'Трек остался в истории.')
    } break
    case 'open':if (t) {
      if (location.hash==='#editor/'+t.id) await route()
      else location.hash='editor/'+t.id
    } break
    case 'vocals-download':if (t) await downloadTrack(t,'vocals'); break
    case 'instrumental-download':if (t) await downloadTrack(t,'instrumental'); break
    case 'result-download':if (t) await downloadTrack(t,'result'); break
    case 'legacy':if (t?.legacyExport) {
      const file=await maybeFile(t.id,legacyPath(t.legacyExport.revision))
      if (file?.size!==t.legacyExport.bytes) throw new Error('Прежний MP3 недоступен.')
      deliver(file,cleanBase(t.name)+' — прежняя версия.mp3')
    } break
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
  document.addEventListener('change',e=>{
    const el=e.target
    if (el instanceof HTMLSelectElement && el.id==='format') {
      ws.setFormat(el.value==='mp3'?'mp3':'wav')
    } else if (editor && el instanceof HTMLInputElement && host.contains(el)) editor.change(el)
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
    blocked('Нужны WebAssembly, Web Audio и локальное хранилище OPFS. Откройте приложение в обычном окне актуального Chrome.')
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
    const sw=navigator.serviceWorker
    const entry=new URL(import.meta.url).pathname
    const status=(ready:boolean)=>{
      document.documentElement.dataset.offline=ready?'ready':'pending'
      const label=dialog.root.querySelector('[data-offline-info]')
      if (label) label.textContent=offlineText()
    }
    const probe=()=>{
      status(false)
      const current=sw.controller
      if (!current) return
      if (current.state==='activating') current.addEventListener('statechange',probe,{once:true})
      else if (current.state==='activated') current.postMessage({type:'probe-shell',entry})
    }
    sw.addEventListener('message',event=>{
      if (event.source===sw.controller && event.data?.type==='shell-ready' && event.data.entry===entry) status(true)
      if (event.data?.type==='update-pending') notice('Доступна новая версия. Закройте все вкладки приложения и откройте его снова.')
    })
    sw.addEventListener('controllerchange',probe)
    probe()
    void navigator.serviceWorker.register('/sw.js',{updateViaCache:'none'}).then(registration=>{
      // /stems reaches the new shell even under a first-generation SW.
      // Only switch right away when the waiting worker has this exact entry.
      const activate=(next:ServiceWorker)=>{
        if (!navigator.serviceWorker.controller) return
        next.postMessage({type:'check-entry',entry})
      }
      const watch=(next:ServiceWorker|null)=>{
        if (!next) return
        if (next.state==='installed') activate(next)
        else next.addEventListener('statechange',()=>{if (next.state==='installed') activate(next)})
      }
      watch(registration.waiting??registration.installing)
      registration.addEventListener('updatefound',()=>watch(registration.installing))
      if (sw.controller && document.documentElement.dataset.offline!=='ready' && !registration.installing && !registration.waiting)
        void registration.update().catch(()=>{})
    }).catch(()=>{
      notice('Офлайн-кеш недоступен. Для повторного запуска потребуется подключение.',true)
    })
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
