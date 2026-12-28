import { acceleration, setAcceleration } from '../engine/acceleration.ts'
import { models, totalBytes } from '../engine/models.ts'
import { bytes } from '../report.ts'
import type { Workspace } from '../workspace.ts'
import { button, find, html, paint, tool } from './ui.ts'
import { runtimeInfo, setup, usage } from './library.ts'

export class Dialogs {
  root=find<HTMLDialogElement>('#modal')
  private done?: (result:string)=>void
  mode=''
  constructor() {
    this.root.addEventListener('cancel',e=>{
      e.preventDefault()
      if (this.mode!=='busy') this.close()
    })
    this.root.addEventListener('click',e=>{
      if (e.target===this.root && this.mode!=='busy') {
        const rect=this.root.getBoundingClientRect()
        if (e.clientX<rect.left || e.clientX>rect.right || e.clientY<rect.top || e.clientY>rect.bottom) this.close()
      }
    })
  }
  show(mode:string,title:string,body:string) {
    this.mode=mode
    paint(this.root,`<div class="modal-head"><h2 id="modal-title">${html(title)}</h2>
      ${mode==='busy'?'':tool('close-modal','Закрыть','close')}</div><div class="modal-body">${body}</div>`)
    if (!this.root.open) this.root.showModal()
  }
  close(choice='') {
    this.mode=''
    this.root.close()
    this.root.replaceChildren()
    const resolve=this.done
    this.done=undefined
    resolve?.(choice)
  }
  choose(title:string,body:string,choices:{id:string;label:string;style?:string;disabled?:boolean}[]) {
    return new Promise<string>(resolve=>{
      this.done=resolve
      this.show('confirm',title,body+`<div class="modal-actions">${choices.map(c=>
        button('answer',c.label,c.style||'secondary',undefined,c.disabled,`data-choice="${c.id}"`)).join('')}
        ${button('close-modal','Отмена','secondary')}</div>`)
    })
  }
  busy(title:string) {
    this.show('busy',title,`<p data-progress-label role="status">Подготовка…</p>
      <progress data-job max="1" value="0" aria-label="Ход операции"></progress>
      <div class="modal-actions">${button('stop','Отменить','secondary')}</div>`)
  }
  error(title:string,message:string) {
    this.show('error',title,`<p class="fail" role="alert">${html(message)}</p>
      <div class="modal-actions">${button('close-modal','Понятно','secondary')}</div>`)
  }
  models(ws:Workspace) {
    const {available,active}=acceleration()
    this.show('models','Demucs и офлайн-режим',`<p>HT-Demucs FT выделяет голос на этом компьютере. Модель занимает ${bytes(totalBytes)}.</p>
      ${setup(ws,true)}
      <div class="acceleration">
        <label><input id="webgpu" type="checkbox" aria-describedby="compute-info"
          ${active?'checked':''} ${!available || ws.busy?'disabled':''}>Аппаратное ускорение WebGPU</label>
        <p id="compute-info" class="fine" role="status">${runtimeInfo()}</p>
      </div>
      <p class="fine" data-offline-info role="status">${offlineText()}</p>
      ${ws.modelsReady?ws.busy==='install'?'':button('verify-models','Проверить файл Demucs','secondary','check',!!ws.busy):`<p>При загрузке модели с Hugging Face приложение сверит SHA-256. Можно выбрать файл с диска, указав папку с моделью.</p>
        <details><summary>Как выбрать модель с диска</summary><p>Выберите папку с файлом</p>
        <ul class="model-paths"><li>${html(models[0].path)}</li></ul></details>
        ${button('import-models','Выбрать папку с Demucs','secondary','folder',!!ws.busy)}`}`)
    const checkbox=find<HTMLInputElement>('#webgpu',this.root)
    checkbox.onchange=()=>{
      setAcceleration(checkbox.checked)
      find('#compute-info',this.root).textContent=runtimeInfo()
    }
  }
  storage(ws:Workspace) {
    this.show('storage','Локальное хранилище',`<p>${usage(ws)}. Объём доступного места оценивает браузер.</p>
      <p>Ваши файлы и правки привязаны к этому профилю браузера и адресу <strong>${html(location.origin)}</strong>. В другом браузере или по другому адресу будет отдельная история.</p>
      <p>Для экономии места скачайте нужные результаты и удалите ненужные треки в истории. При очистке данных сайта удалится и модель.</p>
      <p class="fine" data-offline-info role="status">${offlineText()}</p>
      <div class="modal-actions">${button('open-history','Открыть историю','secondary','history')}
      ${button('persist','Защитить от автоочистки','primary',undefined,!navigator.storage.persist)}</div>
      <p id="persist-state" class="fine" role="status"></p>`)
  }
  help() {
    this.show('help','Как разделить трек',`<ol class="guide">
      <li><b>Добавьте MP3, FLAC или M4A.</b> Подойдут файлы моно и стерео без защиты. В M4A поддерживаются AAC и Apple Lossless.</li>
      <li><b>Нажмите «Разделить».</b> При первом запуске браузер сохранит Demucs. Далее можно работать без интернета. Пауза сохранит уже готовые участки.</li>
      <li><b>Скачайте дорожки.</b> «Вокал» и «Инструментал» всегда содержат полные дорожки. Для монтажа выберите WAV. Обе дорожки можно скачать одним ZIP.</li>
      <li><b>Для ручного монтажа нажмите «Открыть».</b> Потяните мышью по волне, подстройте границы и нажмите «Убрать вокал». В версии «С правками» инструментал продолжает звучать. Скачайте эту версию отдельной кнопкой.</li>
      </ol>
      <p>Иногда в инструментале остаётся часть голоса. Сравните дорожки на слух. Файл на диске не меняется.</p>
      <h3>В редакторе</h3>
      <div class="keys"><span>Воспроизведение и пауза</span><kbd>Пробел</kbd>
      <span>Оригинал, вокал, инструментал, правки</span><kbd>1 / 2 / 3 / 4</kbd>
      <span>Следующая правка</span><kbd>N</kbd>
      <span>Снять выделение</span><kbd>Esc</kbd>
      <span>Отменить / вернуть</span><kbd>⌘ Z / ⇧ ⌘ Z</kbd></div>
      <p class="fine">Подойдут и сочетания с Ctrl. Стрелки на волне двигают курсор, на ручках меняют границы.</p>`)
  }
}
export function offlineText() {
  if (import.meta.env.DEV) return 'В режиме разработки оболочка загружается с локального сервера.'
  return document.documentElement.dataset.offline==='ready'?'Интерфейс и среда вычислений сохранены для работы офлайн.':'Проверяем офлайн-кеш. Дождитесь завершения перед отключением от сети.'
}
