import { releaseSound } from '../audio/release.ts'
import { Player } from '../audio/player.ts'
import { editedFrames, layers, planEdits, toFrame, type Sound } from '../audio/render.ts'
import { SR } from '../engine/runtime.ts'
import { canExport, errorText, type Mark, type Track } from '../domain.ts'
import { layerNames, seconds, time } from '../report.ts'
import { save } from '../storage/db.ts'
import { EditSession, typedBounds } from '../edits.ts'
import type { Workspace } from '../workspace.ts'
import { button, find, html, icon, paint, tool } from './ui.ts'
import { formatPicker } from './library.ts'
import { Wave, waveMarkup } from './wave.ts'

function boundaries(key:'start'|'end',mark:Mark,length:number) {
  const name=key==='start'?'Начало':'Конец'
  return `<div class="bounds"><label for="${key}">${name}, с</label>
    <div>${tool('earlier-'+key,name+' на 10 мс раньше','minus')}
    <input id="${key}" name="${key}" type="number" step="0.001" min="0" max="${(length/SR).toFixed(3)}" inputmode="decimal" autocomplete="off" aria-describedby="range-description" value="${(mark[key]/SR).toFixed(3)}">
    ${tool('later-'+key,name+' на 10 мс позже','plus')}</div></div>`
}

export class Editor {
  track:Track
  sound:Sound
  session:EditSession
  player:Player
  private host:HTMLElement
  private ws:Workspace
  private wave:Wave
  private raf=0
  private saving=0
  private disposed=false
  private issue=''
  private invalidBounds=false
  private lastFrame=-1
  private lastMarks?:Mark[]

  constructor(host:HTMLElement,t:Track,sound:Sound,ws:Workspace) {
    this.host=host
    find('#toast').classList.remove('visible')
    this.ws=ws
    this.track=t
    this.sound=sound
    this.player=new Player(sound,t.marks.length?'result':'original')
    this.session=new EditSession(t)
    this.host.innerHTML=`<article class="editor" data-track="${t.id}">
      <div class="editor-heading">
        <a class="btn icon-btn" href="#queue" title="К очереди" aria-label="К очереди">${icon('back')}</a>
        <div class="editor-name"><h1 title="${html(t.name)}">${html(t.name)}</h1>
          <div class="track-meta"><span>${time(t.frames,2)}</span><span>${t.channels===2?'Стерео':'Моно'}</span><span>44,1 кГц</span><span id="save-state" role="status">Сохранено</span></div>
        </div>
        <div class="editor-actions">
          ${tool('undo','Отменить правку','undo')}${tool('redo','Вернуть правку','redo')}
          ${formatPicker(ws)}
          ${button('zip','Обе дорожки · ZIP','secondary','zip')}
        </div>
      </div>
      <div id="editor-notice"></div>
      <div class="panel transport">
        <div class="timeline">
          <div class="lane-controls">
            ${(['vocals','instrumental'] as const).map((layer,i)=>`<div class="lane ${layer}">
              <span>${layerNames[layer]}</span>
              ${button(layer+'-download','Скачать','text-btn','download',false,`aria-label="Скачать ${i?'инструментал':'вокал'}"`)}
            </div>`).join('')}
          </div>
          <div class="wave-area">${waveMarkup}</div>
        </div>
        <div class="playbar">
          <div class="play-actions">${button('play','','primary play-button','play',false,'aria-label="Воспроизвести"')}
            <span class="player-time"><output id="current-time" aria-live="off">00:00,00</output> / ${time(t.frames,2)}</span></div>
          <div class="segmented" role="group" aria-label="Слушать">
            ${layers.map((layer,i)=>button(layer,layerNames[layer],'',undefined,false,`aria-pressed="false" title="Слушать · клавиша ${i+1}"`)).join('')}
          </div>
          ${button('new-mark','Выделить','secondary','plus',false,'title="Выделить полсекунды у курсора"')}
        </div>
      </div>
      <div class="workbench">
        <section class="panel marks" aria-label="Ручные правки">
          <div id="marks-heading"></div><div id="mark-list"></div>
        </section>
        <section class="panel inspect" aria-label="Правка фрагмента" id="inspector"></section>
      </div>
      <div class="editor-summary" id="summary"></div>
    </article>`
    this.wave=new Wave(host,t,sound)
    this.wave.seek=at=>this.player.seek(at)
    this.wave.select=id=>{this.session.select(id);this.refresh()}
    this.wave.commit=(pair,isNew)=>{
      if (isNew) {
        this.player.pause()
        this.session.newSelection(pair)
        this.player.seek(pair.start)
      } else this.session.update(pair)
      this.refresh()
    }
    this.wave.reflect=area=>{
      for (const key of ['start','end'] as const) {
        const input=this.host.querySelector<HTMLInputElement>('#'+key)
        if (input) input.value=(area[key]/SR).toFixed(3)
      }
    }
    this.player.onError=e=>ws.notice(errorText(e),true)
    this.session.onCommit=()=>this.persist()
    this.refresh(true)
    this.player.onChange=()=>this.updatePlayer()
    this.updatePlayer()
  }
  get unsaved() {return !!this.saving || !!this.issue}
  destroy() {
    this.disposed=true
    cancelAnimationFrame(this.raf)
    this.player.destroy()
    this.wave.destroy()
    if (this.ws.busy!=='export') releaseSound(this.sound)
  }
  private persist() {
    const tag=find('#save-state',this.host)
    tag.textContent='Сохраняем…'
    this.saving++
    const revision=this.track.revision
    void save(this.track).then(()=>{
      if (revision===this.track.revision) this.issue=''
    }).catch(e=>{
      this.issue=errorText(e)
      this.ws.notice('Не удалось сохранить правку. '+this.issue,true)
    }).finally(()=>{
      if (!--this.saving && !this.disposed) {
        tag.textContent=this.issue?'Правки не сохранены':'Сохранено'
        tag.classList.toggle('fail',!!this.issue)
        this.summary()
      }
    })
  }
  private markList() {
    const t=this.track, m=this.session
    paint(find('#marks-heading',this.host),`<h2>Правки <span>${t.marks.length}</span></h2>
      ${t.marks.length>1?button('next','Следующая','text-btn','forward'):''}`)
    const items=t.marks.map((mark,i)=>`<button data-action="mark" data-id="${mark.id}" class="mark-row"
      aria-pressed="${!m.draft && m.selected===mark.id}">
        <span class="ordinal">${String(i+1).padStart(2,'0')}</span>
        <span class="mark-time">${time(mark.start,3)} – ${time(mark.end,3)}</span>
        <span class="mark-length">${seconds(mark.end-mark.start)} с</span>
      </button>`).join('')
    const box=find('#mark-list',this.host)
    const scroll=box.scrollTop
    paint(box,items||'<p class="nothing">Пока весь вокал на месте. Здесь появятся фрагменты, в которых вы его убрали.</p>')
    box.scrollTop=scroll
    const current=box.querySelector<HTMLElement>('[aria-pressed=true]')
    if (current) ensureVisible(current,box)
  }
  private inspector() {
    const t=this.track, session=this.session, m=session.current
    const box=find('#inspector',this.host)
    if (!m) {
      paint(box,`<div class="no-selection">${icon('cut',25)}<h2>Убрать часть вокала</h2>
        <p>Потяните мышью по волне или нажмите «Выделить» у нужного места. Затем уточните границы и нажмите «Убрать вокал». Инструментал продолжит звучать.</p>
      </div>`)
      return
    }
    paint(box,`<div class="inspect-title">
      <div><h2>${session.draft?'Выделенный фрагмент':'Вокал убран'}</h2><p id="range-description" aria-live="polite">${seconds(m.end-m.start)} с</p></div>
      ${tool('deselect','Снять выделение','close')}</div>
      <div class="parameters">${boundaries('start',m,t.frames)}${boundaries('end',m,t.frames)}</div>
      <div class="decision-bar">
        ${button('context','С контекстом','secondary','headphones',false,'title="Послушать с запасом 1,5 секунды по краям"')}
        ${session.draft?button('cut','Убрать вокал','primary','cut'):button('discard','Вернуть вокал','secondary','undo')}
      </div>`)
  }
  summary() {
    const t=this.track
    const n=editedFrames(planEdits(t.marks,t.frames))
    const disabled=!canExport(t)||!!this.ws.busy
    paint(find('#editor-notice',this.host),this.issue?`<p class="fail">${html(this.issue)} ${button('save-again','Повторить сохранение','text-btn')}</p>`:'')
    for (const el of this.host.querySelectorAll<HTMLButtonElement>('.lane button, [data-action=zip]')) el.disabled=disabled
    find<HTMLButtonElement>('[data-action="result"]',this.host).disabled=!n
    const summary=find('#summary',this.host)
    summary.hidden=!n
    if (!n) {summary.replaceChildren();return}
    const message=this.session.draft?'Примените или снимите новое выделение перед скачиванием.':
      `Вокал убран на ${seconds(n)} с. Полные дорожки сохранены без изменений.`
    paint(summary,`<p>${message}</p>${button('result-download','Скачать с правками','primary','download',disabled || this.invalidBounds || this.session.draft)}`)
  }
  private refresh(focus=false,boundsOnly=false) {
    this.invalidBounds=false
    this.summary()
    this.markList()
    const m=this.session.current
    if (boundsOnly && m) {
      find('.inspect-title p',this.host).textContent=seconds(m.end-m.start)+' с'
      for (const side of ['start','end'] as const) find<HTMLInputElement>('#'+side,this.host).value=(m[side]/SR).toFixed(3)
    } else this.inspector()
    this.wave.setCurrent(m,focus)
    if (this.lastMarks!==this.track.marks) {
      this.lastMarks=this.track.marks
      this.player.setEdits(planEdits(this.track.marks,this.track.frames))
      if (this.player.layer==='result' && !this.track.marks.length) this.player.listen('original')
    }
    find<HTMLButtonElement>('[data-action="undo"]',this.host).disabled=!this.session.canUndo
    find<HTMLButtonElement>('[data-action="redo"]',this.host).disabled=!this.session.canRedo
    this.lastFrame=-1
    this.tick()
  }
  private tick=()=>{
    cancelAnimationFrame(this.raf)
    const at=this.player.frame
    if (at!==this.lastFrame) {
      find('#current-time',this.host).textContent=time(at,2)
      this.wave.setPosition(at,this.player.playing)
      this.lastFrame=at
    }
    if (this.player.playing) this.raf=requestAnimationFrame(this.tick)
  }
  private updatePlayer() {
    const p=this.player
    const play=find('[data-action="play"]',this.host)
    play.innerHTML=icon(p.playing?'pause':'play',19)
    play.setAttribute('aria-label',p.playing?'Пауза':'Воспроизвести')
    for (const layer of layers) find(`[data-action="${layer}"]`,this.host).setAttribute('aria-pressed',String(p.layer===layer))
    this.tick()
  }
  private focusCurrent() {
    const m=this.session.current
    this.player.pause()
    if (m) this.player.seek(m.start)
    this.refresh(true)
  }
  async action(action:string,el?:HTMLElement) {
    const m=this.session.current
    const s=this.session, p=this.player
    switch (action) {
      case 'play': if (p.playing) p.pause();else await p.play();return
      case 'vocals': case 'instrumental': case 'original': case 'result':
        if (action!=='result' || this.track.marks.length) p.listen(action)
        return
      case 'context': if (m && !this.invalidBounds) await p.play(Math.max(0,m.start-toFrame(1.5)),m.end+toFrame(1.5));return
      case 'mark': s.select(el!.dataset.id); this.focusCurrent();return
      case 'new-mark': {
        const start=Math.min(p.frame,Math.max(0,this.track.frames-toFrame(.5)))
        s.newSelection({start,end:start+toFrame(.5)})
        this.focusCurrent()
        return
      }
      case 'zoom-in': this.wave.zoom(.5);return
      case 'zoom-out': this.wave.zoom(2);return
      case 'fit': this.wave.zoom(Infinity);return
      case 'undo': {
        const previous=s.draft
        s.undo()
        if (!previous && this.track.marks.length) p.listen('result')
        break
      }
      case 'redo':
        s.redo()
        if (this.track.marks.length) p.listen('result')
        break
      case 'cut':
        if (!s.draft || this.invalidBounds) return
        s.apply()
        p.listen('result')
        break
      case 'discard': s.discardSelection();break
      case 'deselect': s.select();break
      case 'next': s.next();this.focusCurrent();return
      case 'save-again': this.persist();return
      default: {
        const parts=/^(earlier|later)-(start|end)$/.exec(action)
        if (!m || !parts) return
        const side=parts[2] as 'start'|'end'
        this.changeBound(side,m[side]+toFrame(parts[1]==='later' ? .01 : -.01))
        return
      }
    }
    this.refresh(['undo','redo'].includes(action))
  }
  private changeBound(side:'start'|'end',value:number) {
    const m=this.session.current
    if (!m) return
    if (!Number.isFinite(value) || value<0 || value>this.track.frames+SR*.0005 ||
        (side==='start'?m.end-value:value-m.start)<Math.min(toFrame(.015),this.track.frames)) {
      this.ws.notice('Укажите границы внутри трека. Минимальный интервал — 15 мс.',true)
      const input=find<HTMLInputElement>('#'+side,this.host)
      input.value=(m[side]/SR).toFixed(3)
      return
    }
    if (m[side]===value) return
    this.session.update({[side]:Math.min(value,this.track.frames)})
    // Preserve the actual inputs while a blur caused by a mouse click
    // commits the number. Replacing the next target would eat that click.
    this.refresh(true,true)
  }
  // Moving past the other boundary takes two inputs. Commit only a valid
  // pair. Never cut the previous range after a rejected edit.
  editBounds(commit=false) {
    const m=this.session.current
    if (!m) return
    const a=find<HTMLInputElement>('#start',this.host)
    const b=find<HTMLInputElement>('#end',this.host)
    const pair=typedBounds(m,this.track.frames,a.value,b.value)
    if (this.invalidBounds!==!pair) {
      this.invalidBounds=!pair
      for (const field of [a,b]) field.setAttribute('aria-invalid',String(!pair))
      const label=find('#range-description',this.host)
      label.classList.toggle('fail',!pair)
      label.textContent=pair?seconds(pair.end-pair.start)+' с':
        'Укажите границы внутри трека. Минимум 15 мс. Esc — сбросить.'
      for (const el of this.host.querySelectorAll<HTMLButtonElement|HTMLSelectElement>(
        '.bounds button, [data-action=context], [data-action=cut], [data-action=discard]')) {
        el.disabled=!pair
      }
      this.summary()
    }
    if (!commit || !pair || m.start===pair.start && m.end===pair.end) return
    this.session.update(pair)
    this.refresh(true,true)
  }
  change(el:HTMLInputElement) {
    if (el.id==='start' || el.id==='end') this.editBounds(true)
  }
  key(e:KeyboardEvent) {
    if (e.target instanceof HTMLInputElement && ['start','end'].includes(e.target.id)) {
      if (e.key==='Enter') {e.preventDefault();this.editBounds(true)}
      if (e.key==='Escape') {
        e.preventDefault()
        const m=this.session.current
        if (!m) return
        for (const side of ['start','end'] as const) find<HTMLInputElement>('#'+side,this.host).value=(m[side]/SR).toFixed(3)
        this.editBounds()
      }
      return
    }
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.altKey) return
    let action=''
    if (e.metaKey || e.ctrlKey) {
      if (e.code==='KeyZ') action=e.shiftKey?'redo':'undo'
      else if (e.code==='KeyY') action='redo'
    } else if (e.code==='Space' && !(e.target instanceof HTMLButtonElement)) action='play'
    else if (e.code==='Escape') action='deselect'
    else if (/^Digit[1-4]$/.test(e.code)) action=layers[+e.code.at(-1)!-1]
    else if (e.code==='KeyA') action='original'
    else if (e.code==='KeyB') action='result'
    else if (e.code==='KeyN') action='next'
    if (action) {e.preventDefault();void this.action(action).catch(this.player.onError)}
  }
}
function ensureVisible(el:HTMLElement,box:HTMLElement) {
  const top=el.offsetTop
  if (top<box.scrollTop || top+el.offsetHeight>box.scrollTop+box.clientHeight)
    box.scrollTop=top-Math.round(box.clientHeight/2)
}
