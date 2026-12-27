import { canExport, methods, pending, needsReview, phaseNames, type Track } from '../domain.ts'
import { models, totalBytes } from '../engine/models.ts'
import { bytes, counts, plural, seconds, time, tracksLabel } from '../report.ts'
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
  dictionary(ws:Workspace) {
    const locked=ws.busy==='process'
    this.show('dictionary','Мой словарь',`<p>Добавьте точную форму слова на русском. Регистр и разница между «е» и «ё» не учитываются.</p>
      <form id="dictionary-form">
        <label for="custom-word">Новое слово</label>
        <div class="dictionary-form">
          <input type="text" name="word" id="custom-word" maxlength="64" required autocomplete="off" spellcheck="false"
            placeholder="Например, фонарь…" ${locked?'disabled':''}>
          <button type="submit" class="btn primary" ${locked?'disabled':''}>Добавить</button>
        </div>
        <p id="word-error" class="fail" role="alert"></p>
      </form>
      ${locked?'<p class="warn">Для изменения словаря поставьте очередь на паузу.</p>':''}
      <ul class="custom-list">${ws.rules.custom.map((word,i)=>`<li>${html(word)}${tool('delete-word','Удалить слово «'+word+'»','close',locked,`data-index="${i}"`)}</li>`).join('')}</ul>
      <p class="fine">Изменения действуют на новые треки. Чтобы обновить уже готовый трек, выберите «Применить фильтр» в редакторе. Ручные решения сохранятся.</p>`)
  }
  models(ws:Workspace) {
    this.show('models','Модели и офлайн-режим',`<p>Demucs выделяет вокал, Whisper Small распознаёт русские слова. Обе модели работают на этом устройстве.</p>
      <div class="model-table">
        <div>Demucs FT Vocals <span>${bytes(models[0].bytes)}</span></div>
        <div>Whisper Small и словарь модели <span>${bytes(totalBytes-models[0].bytes)}</span></div>
        <div>Всего <b>${bytes(totalBytes)}</b></div>
      </div>
      ${setup(ws,true)}
      <p class="fine">${runtimeInfo()}</p>
      <p class="fine">${offlineText()}</p>
      ${ws.modelsReady?ws.busy==='install'?'':button('verify-models','Проверить файлы моделей','secondary','check',!!ws.busy):`<p>Сначала приложение ищет локальные файлы. Если их нет, загрузит модели с Hugging Face и сверит SHA-256.</p>
        <details><summary>Как выбрать модели с диска</summary><p>Поместите файлы в одну папку с подпапкой onnx. Выберите верхнюю папку. Все файлы проверяются и остаются на устройстве.</p>
        <ul class="model-paths">${models.map(f=>`<li>${html(f.path)}</li>`).join('')}</ul></details>
        ${button('import-models','Выбрать папку с моделями','secondary','folder',!!ws.busy)}`}`)
  }
  storage(ws:Workspace) {
    this.show('storage','Локальное хранилище',`<p>${usage(ws)}. Объём доступного места оценивает браузер.</p>
      <p>Ваши файлы и правки привязаны к этому профилю браузера и адресу <strong>${html(location.origin)}</strong>. В другом браузере или по другому адресу будет отдельная история.</p>
      <p>Для экономии места скачайте нужные результаты и удалите ненужные треки в истории. При очистке данных сайта пропадут также словарь и модели.</p>
      <p class="fine">${offlineText()}</p>
      <div class="modal-actions">${button('open-history','Открыть историю','secondary','history')}
      ${button('persist','Защитить от автоочистки','primary',undefined,!navigator.storage.persist)}</div>
      <p id="persist-state" class="fine" role="status"></p>`)
  }
  help() {
    this.show('help','Как подготовить треки',`<ol class="guide">
      <li><b>Добавьте MP3, FLAC или M4A.</b> Перетащите один или несколько файлов. Для M4A подходят AAC и Apple Lossless без защиты. При первом запуске сохраните модели в браузере.</li>
      <li><b>Нажмите «Обработать».</b> В автоматическом режиме точные совпадения получат метку «Убираем». Жёлтые места пока звучат как в оригинале.</li>
      <li><b>Выберите «Проверить».</b> Слушайте слова с контекстом, двигайте границы на волне или введите секунды. Выберите «Убрать» или «Оставить».</li>
      <li><b>Скачайте результат.</b> Один MP3 или ZIP с отчётами. Исходный файл останется без изменений.</li>
      </ol>
      <p>Пауза сохранит законченные окна. После закрытия вкладки вернитесь по тому же адресу в этом браузере и нажмите «Продолжить».</p>
      <p>Распознавание может пропустить слова, особенно при наложении голосов. Иногда остаётся часть вокала. Расширьте границы или выберите писк. Прослушайте результат перед дискотекой.</p>
      <h3>В редакторе</h3>
      <div class="keys"><span>Оригинал / результат</span><kbd>A / B</kbd>
      <span>Следующее место</span><kbd>N</kbd><span>Отменить / вернуть</span><kbd>⌘ Z / ⇧ ⌘ Z</kbd></div>
      <p class="fine">Подойдут и сочетания с Ctrl. Стрелки на волне двигают курсор, на ручках меняют границы.</p>`)
  }
  report(t:Track) {
    const c=counts(t)
    const display=canExport(t)?t.checked?'Проверено вами':needsReview(t)?'Нужна проверка':'Автоматический анализ завершён':phaseNames[t.phase]
    this.show('report','Отчёт по треку',`<h3 class="wrap-text">${html(t.name)}</h3>
      <p>${display}${t.frames?` · ${time(t.frames,3)} · 44,1 кГц · ${t.channels===2?'стерео':'моно'}`:''}</p>
      <dl class="stats">
        <dt>Найдено</dt><dd>${c.found}</dd>
        <dt>Применено</dt><dd>${c.applied}</dd>
        <dt>Оставлено</dt><dd>${c.kept}</dd>
        <dt>Ждёт проверки</dt><dd>${c.pending}</dd>
        <dt>Длительность правок</dt><dd>${seconds(c.frames)} с</dd>
      </dl>
      ${t.timings.reuse!=null?'<p>Совпадение исходника по SHA-256. Использован сохранённый анализ, фильтр применён заново.</p>':''}
      ${t.issues.map(x=>`<p class="warn">${html(x)}</p>`).join('')}
      ${t.marks.length?`<h3>${plural(t.marks.length,'отметка','отметки','отметок')}</h3>
        <ul class="report-rows">${t.marks.map(m=>`<li><span>${m.untimed?'Нет времени':time(m.start,3)+' – '+time(m.end,3)}</span>
        <span>${m.decision==='cut'?methods[m.method]:m.decision==='pending'?'Проверить':'Оставлено'}</span></li>`).join('')}</ul>`:''}
      ${t.failures.length?`<h3>Сбои</h3>${t.failures.map(e=>`<p class="fail">${html(e)}</p>`).join('')}`:''}
      <p class="fine">${t.exported?t.exported.revision===t.revision?'MP3 сохранён в браузере.':'Предыдущий MP3 устарел. При скачивании он будет обновлён.':'Экспорт ещё не выполнялся.'}</p>
      <p class="fine">Длительность учитывает пересечения один раз. Вокал может остаться слышен. Готовый MP3 повторно не распознаётся.</p>
      <details><summary>Время обработки</summary>${timing(t)}</details>`)
  }
  async chooseExport(list:Track[],zip:boolean,excluded:number) {
    const waiting=list.filter(needsReview)
    const missing=waiting.reduce((n,t)=>n+pending(t),0)
    const complete=list.filter(t=>t.checked && !needsReview(t)).length
    if (!waiting.length && !excluded && (!zip || complete===0 || complete===list.length)) return 'all'
    const body=`${waiting.length?`<p><b class="warn">${tracksLabel(waiting.length)} без полной проверки.</b> ${missing?`Нерешённых отметок — ${missing}. В этих местах останется оригинальный вокал.`:''}</p>`:''}
      ${waiting.some(t=>t.issues.length)?'<p>У распознавания есть замечания. В треке могут оставаться слова без меток.</p>':''}
      ${excluded?`<p>Без завершённого анализа — ${excluded}. Для них не будет MP3. Отчёты об ошибках будут в папке «Сбои» полного архива.</p>`:''}
      ${zip && complete<list.length?'<p>В «Только проверенные» попадут треки, для которых вы нажали «Завершить проверку» в редакторе.</p>':''}
      <p>Перед воспроизведением на дискотеке прослушайте результат.</p>`
    const choices=[{id:'all',label:zip?`Скачать ZIP · ${list.length}`:'Скачать MP3',style:'primary'}]
    if (zip && complete<list.length) choices.push({id:'checked',label:`Только проверенные · ${complete}`,style:'secondary'})
    if (!zip && waiting.length) choices.push({id:'review',label:'Проверить сейчас',style:'secondary'})
    return this.choose('Перед скачиванием',body,choices.map(c=>({...c,disabled:c.id==='checked' && !complete})))
  }
}

function timing(t:Track) {
  const ms=t.timings
  const lines=[
    ['Копирование',ms.copy],['Сохранённый анализ',ms.reuse],['Чтение',ms.decode],['Подготовка Demucs',ms.demucsInit],
    ['Выделение вокала',ms.demucs],['Подготовка Whisper',ms.asrInit],
    ['Распознавание',ms.asr],['Словарь',ms.filter],['Запись MP3',ms.encode],
  ] as const
  return `<dl class="stats">${lines.filter(([,v])=>v!=null).map(([label,v])=>
    `<dt>${label}</dt><dd>${(v!/1000).toLocaleString('ru-RU')} с</dd>`).join('')}</dl>`
}
function offlineText() {
  if (import.meta.env.DEV) return 'В режиме разработки оболочка загружается с локального сервера.'
  return navigator.serviceWorker?.controller?'Интерфейс и среда вычислений сохранены для работы офлайн.':'Проверяем офлайн-кеш. До завершения оставьте локальный сервер включённым.'
}
