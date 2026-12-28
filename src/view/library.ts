import { canExport, phaseNames, type Track } from '../domain.ts'
import { totalBytes } from '../engine/models.ts'
import { acceleration } from '../engine/acceleration.ts'
import { SR, threads } from '../engine/runtime.ts'
import { bytes, plural, time, tracksLabel } from '../report.ts'
import { readyToRun, recoverable, type Workspace } from '../workspace.ts'
import { button, html, icon, tool, type Icon } from './ui.ts'

export type Page = 'queue'|'editor'|'history'
const pages: [Page,string,Icon][]=[['queue','Разделение','wave'],['editor','Редактор','edit'],['history','История','history']]
export function header(ws:Workspace,page:Page) {
  return `<div class="wrap header-inner">
    <a class="brand" href="#queue" aria-label="Чистый трек, разделение"><img src="/cleantrack.svg" width="34" height="34" alt="">Чистый трек</a>
    <nav aria-label="Разделы">${pages.map(([id,label,mark])=>`<a href="#${id}" ${id===page?'aria-current="page"':''}>${icon(mark)}${label}</a>`).join('')}</nav>
    <div class="head-tools">
      <button class="model-status" data-action="models" aria-label="${ws.modelsReady?'Demucs готов':'Подготовка Demucs'}">${icon('chip')}<span>${ws.modelsReady?'Demucs готов':ws.busy==='install'?'Подготовка…':'Demucs'}</span>${ws.modelsReady?icon('check',15):''}</button>
      ${tool('help','Как пользоваться','help')}
    </div>
  </div>`
}

export function footer(ws:Workspace) {
  return `<span>${icon('lock',15)}Аудио остаётся в этом браузере</span>
    <button class="storage-link" data-action="storage">${icon('monitor',16)}<span id="usage">${usage(ws)}</span></button>`
}
export function usage(ws:Workspace) {
  const d=ws.storage
  if (!d) return 'Локальное хранилище'
  return `Занято ${bytes(d.usage)}${d.quota?' из '+bytes(d.quota):''}`
}
function tape() {
  const lines=Array.from({length:104},(_,i)=>{
    const x=i/103
    const a=3+Math.pow(Math.sin(x*11),2)*(32+Math.sin(x*26)*19)+10*Math.sin(x*10)**8
    const h=(.34+.66*Math.cos(i*3.47+Math.sin(i*.72)*5.8)**2)*a
    return `M${i*4+1} ${(62-h).toFixed(1)}v${(2*h).toFixed(1)}`
  }).join('')
  const line=`<svg aria-hidden="true" viewBox="0 0 416 124" preserveAspectRatio="none"><path d="${lines}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/></svg>`
  return `<div class="tape" aria-hidden="true">${line}<img src="/tape.svg" width="250" height="175" alt="">${line}</div>`
}
export function formatPicker(ws:Workspace) {
  return `<label class="format-picker">Формат
    <select name="format" id="format" aria-label="Формат скачивания" ${ws.busy==='export'?'disabled':''}>
      <option value="wav" ${ws.format==='wav'?'selected':''}>WAV · 24 бит</option>
      <option value="mp3" ${ws.format==='mp3'?'selected':''}>MP3 · 320 кбит/с</option>
    </select></label>`
}
export function setup(ws:Workspace,full=false) {
  if (ws.modelsReady && ws.busy!=='install' && ws.modelError)
    return `<div class="ready-hint warn">${icon('alert')}<span>${html(ws.modelError)}</span></div>`
  if (ws.modelsReady && ws.busy!=='install') return `<div class="ready-hint">${icon('done')}<span>Demucs готов к работе без интернета.</span></div>`
  const working=ws.busy==='install'
  return `<section class="setup ${working?'running':''}" aria-label="Подготовка Demucs">
    <div class="setup-icon">${icon(ws.modelError?'alert':'chip',22)}</div>
    <div class="setup-copy"><h3>${working?ws.modelsReady?'Проверка Demucs':'Подготовка Demucs':ws.modelError?'Подготовка не завершена':'Модель разделения'}</h3>
      <p class="install-state">${html(installMessage(ws))}</p>
      ${working?`<progress aria-label="Подготовка Demucs" class="install-progress" max="${totalBytes}" value="${ws.preparation?.done??(ws.modelsReady?0:ws.modelsSize)}"></progress><p class="install-file"></p>`:''}
      ${ws.modelError && !full?button('models','Способы установки','text-btn'):''}
    </div>
    ${working?button('stop','Отменить','secondary small'):button('install',ws.modelError?'Повторить':'Подготовить','secondary small',undefined,!!ws.busy)}
  </section>`
}
function installMessage(ws:Workspace) {
  const p=ws.preparation
  if (p) {
    const rest=totalBytes-p.done
    if (rest>0 && rest<1e6) return `${p.label} · осталось ${bytes(rest)}`
    return `${p.label} · ${bytes(p.done)} из ${bytes(totalBytes)}`
  }
  if (ws.busy==='install') return ws.modelsReady?'Открываем файлы для проверки…':'Проверяем сохранённые файлы…'
  if (ws.modelError) return ws.modelError
  return `При первом запуске браузер сохранит Demucs. ${ws.modelsSize?'Осталось '+bytes(totalBytes-ws.modelsSize):'Понадобится '+bytes(totalBytes)}.`
}

function rowActions(ws:Workspace,t:Track,history:boolean) {
  const busy=!!ws.busy
  const active=ws.active===t
  const actions:string[]=[]
  if (t===ws.active && ws.busy==='process') actions.push(tool('skip','Отменить этот трек','close'))
  else if (readyToRun(t) && ws.busy==='process') actions.push(tool('skip','Пропустить трек','close'))
  else if (canExport(t)) {
    actions.push(button('open','Открыть','small open-btn','edit',busy))
    actions.push(button('vocals-download','Вокал','small secondary','download',busy,'aria-label="Скачать вокал"'))
    actions.push(button('instrumental-download','Инструментал','small secondary','download',busy,'aria-label="Скачать инструментал"'))
  } else if (t.phase==='missing' || !t.sourceReady && t.phase==='cancelled') {
    if (t.fingerprint) actions.push(button('bind','Привязать','small secondary','folder',busy))
    else actions.push(button('add','Добавить заново','small secondary',undefined,busy))
  } else if (t.phase==='error' || t.phase==='cancelled' || t.phase==='paused') {
    if (t.sourceReady) actions.push(button('retry',t.analyzed?'Восстановить':t.phase==='paused'?'Продолжить':'Повторить','small secondary','refresh',busy))
  }
  if (history) {
    actions.push(tool('toggle-queue',t.queued?'Убрать из очереди':'Добавить в очередь',t.queued?'minus':'plus',busy))
    actions.push(tool('delete','Удалить из истории','trash',busy))
  } else if (!active && t.phase!=='saving' && ws.busy!=='process') {
    actions.push(tool('toggle-queue','Убрать из очереди, сохранить в истории','close',busy))
  }
  return actions.join('')
}
function row(ws:Workspace,t:Track,index:number,history:boolean) {
  const active=ws.active===t && (ws.busy==='process' || ws.busy==='saving')
  const failed=t.phase==='error' || t.phase==='missing'
  const hint=t.error || ''
  const stamp=history?Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}).format(t.created):''
  const backend=t.backend==='webgpu'?'WebGPU':t.backend==='mixed'?'WebGPU + CPU':t.backend==='wasm'?'CPU':''
  const parts=[t.frames?time(t.frames):'',bytes(t.size),t.frames?(t.channels===2?'Стерео':'Моно'):'',stamp,
    t.marks.length?plural(t.marks.length,'правка','правки','правок'):'',t.timings.reuse!=null?'Из кеша':t.analyzed?backend:'']
  return `<li class="track-row ${active?'active':''} ${history?'history-row':''}" data-track="${t.id}">
    <span class="ordinal">${String(index+1).padStart(2,'0')}</span>
    <div class="track-copy">
      <div class="filename" title="${html(t.name)}">${html(t.name)}</div>
      <div class="track-meta">${parts.filter(Boolean).map(s=>`<span>${html(s)}</span>`).join('')}</div>
    </div>
    <div class="row-status ${failed?'fail':t.phase==='done'?'success':''}">
      ${active?`<span data-progress-label>${html(ws.progress.label)}</span><progress aria-label="Ход обработки трека" max="1" value="${ws.progress.value}" data-job></progress>`:
      `${icon(failed?'alert':t.phase==='done'?'done':t.phase==='paused'?'pause':'clock',15)}${phaseNames[t.phase]}`}
    </div>
    <div class="row-actions">${rowActions(ws,t,history)}</div>
    ${history && t.legacyExport?`<div class="row-hint">${button('legacy','Скачать прежний MP3','text-btn','download',!!ws.busy)}</div>`:''}
    ${hint?`<div class="row-hint ${failed?'fail':''}">${html(hint)}</div>`:''}
  </li>`
}
export function rows(ws:Workspace,list:Track[],history=false) {
  return `<ol class="track-list">${list.map((t,index)=>row(ws,t,index,history)).join('')}</ol>`
}
function queueTools(ws:Workspace) {
  const running=ws.busy==='process'
  const waiting=ws.waiting.length
  const ready=ws.queue.filter(canExport).length
  const copying=ws.busy==='saving'
  const resume=ws.queue.some(t=>t.phase==='paused')
  const startLabel=ws.scheduled?'После импорта':resume?'Продолжить':'Разделить'
  const failures=ws.queue.filter(t=>t.phase==='error'||t.phase==='missing').length
  const summary=[ready?`Разделено ${ready} из ${ws.queue.length}`:waiting?'Готово к разделению':'',failures?`Ошибки — ${failures}`:''].filter(Boolean).join(' · ')
  const current=ws.queue.indexOf(ws.active!)+1
  const done=ready && !waiting && !copying && !running
  return `<div class="queue-tools">
    <div class="queue-info"><b role="status">${running?html(ws.progress.label) || 'Обрабатываем':copying?'Сохраняем файлы':tracksLabel(ws.queue.length)}</b>
    ${running?`<time class="elapsed" role="timer" title="Время текущего запуска трека" aria-label="Время обработки">${elapsed(ws)}</time>`:''}
    ${(running||copying)&&current?`<button class="jump-track" data-action="jump" title="Перейти к текущему треку" aria-label="Перейти к треку ${current} из ${ws.queue.length} · ${html(ws.active!.name)}">${icon('locate',15)}Трек ${current} из ${ws.queue.length} · ${html(ws.active!.name)}</button>`:`<span>${summary}</span>`}</div>
    <div class="button-line">
      ${ready && !running && !copying?formatPicker(ws):''}
      ${running?button('pause','Пауза','primary','pause'):
        done?'':button('start',startLabel,'primary','play',ws.scheduled || (!!ws.busy && !copying) || !waiting && !copying)}
      ${copying?button('stop','Отменить импорт','secondary','close'):
        ready && !running?button('zip',ready===1?'Обе дорожки · ZIP':'Все дорожки · ZIP',done?'primary':'secondary','zip',!!ws.busy):''}
    </div>
  </div>`
}
export function library(ws:Workspace) {
  const list=ws.queue
  const empty=!list.length
  const canArchive=list.some(t=>canExport(t) || ['error','cancelled','missing'].includes(t.phase))
  const queueHint=ws.busy==='process'?'Чтобы добавить треки, нажмите «Пауза».':
    ws.busy && ws.busy!=='saving'?'':canArchive?button('archive','Убрать завершённые','text-btn',undefined,!!ws.busy):'Можно перетащить ещё файлы'
  return `<div class="layout ${empty?'initial':''}">
    <div class="queue">
      <div class="page-title"><h1>${empty?'Отделить вокал от инструментала':'Очередь треков'}</h1>
        ${empty?`<span class="formats">WAV 24 бит / MP3 320 кбит/с</span>`:button('add','Добавить треки','secondary','plus',!!ws.busy && ws.busy!=='saving')}
      </div>
      ${!empty && (!ws.modelsReady || ws.busy==='install')?setup(ws):''}
      ${empty?`<section class="dropzone" aria-label="Импорт аудио">
        ${tape()}
        ${button('add','Добавить треки','primary large','plus',!!ws.busy)}
        <p>или перетащите сюда MP3, FLAC и M4A</p>
      </section>`:
      `<div class="panel queue-panel">${queueTools(ws)}${rows(ws,list)}
      <div class="queue-bottom"><span>${icon('wave',16)}Вокал и инструментал · 44,1 кГц</span>
        ${queueHint}
      </div></div>`}
      ${empty?`<p class="output-hint">Скачайте обе дорожки отдельно или уберите вокал вручную на выбранных фрагментах.</p>`:''}
      ${empty && (!ws.modelsReady || ws.busy==='install')?setup(ws):''}
    </div>
  </div>`
}

export function historyView(ws:Workspace,query:string) {
  const all=ws.tracks.slice().reverse()
  const list=all.filter(t=>t.name.toLocaleLowerCase('ru').includes(query.toLocaleLowerCase('ru').trim()))
  return `<div class="page-title"><h1>История</h1>${all.length?
    `<div class="button-line">${formatPicker(ws)}<label class="search">${icon('search')}<input type="search" name="filter" id="search" aria-label="Поиск по названию" placeholder="Найти трек…" value="${html(query)}" autocomplete="off" spellcheck="false"></label></div>`:''}</div>
    <p class="explain">Исходники и правки хранятся в этом браузере по адресу ${html(location.origin)}. Очистка данных сайта удалит историю.</p>
    ${list.length?`<div class="panel">${rows(ws,list,true)}</div>`:all.length?`<div class="empty-note">Совпадений нет. Измените запрос.</div>`:
      `<div class="empty-note">${icon('history',40)}<h2>Пока нет сохранённых треков</h2><p>Здесь появятся файлы из очереди вместе с правками.</p>${button('add','Добавить треки','primary','plus',!!ws.busy)}</div>`}`
}

export function editorPicker(ws:Workspace) {
  const available=ws.tracks.filter(recoverable).reverse()
  return `<div class="page-title"><h1>Редактор</h1>${available.length?formatPicker(ws):''}</div>
  ${available.length?`<p class="explain">Выберите трек, чтобы послушать дорожки или вручную убрать часть вокала.</p><div class="panel">${rows(ws,available)}</div>`:
    `<div class="empty-note">${icon('edit',42)}<h2>Сначала разделите трек</h2><p>Здесь можно будет послушать обе дорожки и убрать вокал на выбранных фрагментах.</p>
    <a class="btn primary" href="#queue">К разделению</a></div>`}`
}

function elapsed(ws:Workspace) {
  return time(Math.floor((performance.now()-ws.activeSince)/1000)*SR)
}
export function tickTimer(ws:Workspace) {
  const clock=document.querySelector<HTMLElement>('.elapsed')
  if (clock && ws.activeSince) clock.textContent=elapsed(ws)
}
export function refreshProgress(ws:Workspace) {
  const p=ws.preparation
  if (ws.busy==='install') {
    document.querySelectorAll('.install-state').forEach(el=>{el.textContent=installMessage(ws)})
    document.querySelectorAll('.install-file').forEach(el=>{el.textContent=p?.file??''})
    document.querySelectorAll<HTMLProgressElement>('.install-progress').forEach(el=>{el.value=p?.done??ws.modelsSize})
  }
  document.querySelectorAll<HTMLProgressElement>('progress[data-job]').forEach(el=>{el.value=ws.progress.value})
  document.querySelectorAll('[data-progress-label], .queue-info b').forEach(el=>{
    if (ws.busy==='process' || el.hasAttribute('data-progress-label')) el.textContent=ws.progress.label
  })
  const usageLabel=document.querySelector('#usage')
  if (usageLabel) usageLabel.textContent=usage(ws)
}
export function runtimeInfo() {
  const {available,unavailable,active}=acceleration()
  if (active) return 'Если видеокарта недоступна, разделение продолжится на процессоре.'
  const cpu=`Процессор (CPU) · ${plural(threads(),'поток','потока','потоков')}`
  if (!available) return `Браузер не поддерживает WebGPU. ${cpu}.`
  if (unavailable) return `WebGPU недоступен. Включите ускорение, чтобы повторить попытку. ${cpu}.`
  return cpu
}
