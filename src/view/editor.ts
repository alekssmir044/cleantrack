import { releaseSound } from '../audio/release.ts'
import { Player } from '../audio/player.ts'
import { planEdits, toFrame, type Sound } from '../audio/render.ts'
import { SR } from '../engine/runtime.ts'
import { canExport, cached, errorText, methods, pending, type Mark, type Method, type Track } from '../domain.ts'
import { counts, plural, seconds, time } from '../report.ts'
import { save } from '../storage/db.ts'
import { EditSession, typedBounds } from '../words/edits.ts'
import type { Workspace } from '../workspace.ts'
import { button, find, html, icon, paint, tool } from './ui.ts'
import type { Dialogs } from './dialogs.ts'
import { Wave, waveMarkup } from './wave.ts'

const decisions={cut:'Убираем',keep:'Оставлено',pending:'Проверить'}
const markIcon={cut:'cut',keep:'check',pending:'alert'} as const
const markColor={cut:'fail',keep:'success',pending:'warn'}

function title(t:Track,m:Mark) {
  return m.word!=null?t.words[m.word]?.text||'Слово':m.source==='activity'?'Возможный пропуск':'Выделение'
}
function label(m:Mark) {
  return `<span class="decision ${markColor[m.decision]}">${icon(markIcon[m.decision],14)}${decisions[m.decision]}</span>`
}
function boundaries(key:'start'|'end',mark:Mark,length:number) {
  const name=key==='start'?'Начало':'Конец'
  return `<div class="bounds"><label for="${key}">${name}, с</label>
    <div>${tool('earlier-'+key,name+' на 10 мс раньше','minus')}
    <input id="${key}" name="${key}" type="number" step="0.001" min="0" max="${(length/SR).toFixed(3)}" inputmode="decimal" aria-describedby="range-description" value="${(mark[key]/SR).toFixed(3)}">
    ${tool('later-'+key,name+' на 10 мс позже','plus')}</div></div>`
}

export class Editor {
  track:Track
  sound:Sound
  session:EditSession
  player:Player
  private host:HTMLElement
  private ws:Workspace
  private dialogs:Dialogs
  private wave:Wave
  private raf=0
  private word=-1
  private saving=0
  private disposed=false
  private issue=''
  private isolated=false
  private invalidBounds=false
  private lastFrame=-1
  private lastMarks?:Mark[]
  private viewportWord?:HTMLElement

  constructor(host:HTMLElement,t:Track,sound:Sound,peaks:Int16Array,ws:Workspace,dialogs:Dialogs) {
    this.host=host
    this.ws=ws
    this.dialogs=dialogs
    this.track=t
    this.sound=sound
    this.player=new Player(sound)
    this.session=new EditSession(t)
    this.host.innerHTML=`<article class="editor" data-track="${t.id}">
      <div class="editor-heading">
        <a class="btn icon-btn" href="#queue" title="К очереди" aria-label="К очереди">${icon('back')}</a>
        <div class="editor-name"><h1 title="${html(t.name)}">${html(t.name)}</h1>
          <div class="track-meta"><span>${time(t.frames,2)}</span><span>${t.channels===2?'Стерео':'Моно'}</span><span id="save-state" role="status">Сохранено</span></div>
        </div>
        <div class="editor-actions">
          ${tool('undo','Отменить правку','undo')}${tool('redo','Вернуть правку','redo')}
          ${tool('report','Отчёт по треку','report')}
          ${button('download','Скачать MP3','primary','download',!canExport(t))}
        </div>
      </div>
      <div id="editor-notice"></div>
      <div class="panel transport">
        ${waveMarkup}
        <div class="playbar">
          <div class="play-actions">${button('play','','primary play-button','play',false,'aria-label="Воспроизвести"')}
            <span class="player-time"><output id="current-time">00:00,00</output> / ${time(t.frames,2)}</span></div>
          <div class="segmented" role="group" aria-label="Версия звука">
            ${button('original','Оригинал','',undefined,false,'aria-pressed="false" title="Клавиша A"')}
            ${button('result','Результат','',undefined,false,'aria-pressed="true" title="Клавиша B"')}
          </div>
          ${button('new-mark','Выделить','secondary','plus',false,'title="Выделить фрагмент у курсора"')}
        </div>
      </div>
      <div class="workbench">
        <section class="panel marks" aria-label="Отметки">
          <div id="marks-heading"></div><div id="mark-list"></div>
        </section>
        <section class="panel inspect" aria-label="Правка фрагмента" id="inspector"></section>
      </div>
      <section class="transcript panel" aria-label="Расшифровка">
        <div class="transcript-heading"><h2>Расшифровка</h2>
          <div class="button-line">${button('dictionary','Мой словарь','text-btn','dictionary')}
          ${button('refilter','Применить фильтр','small secondary','refresh',!t.analyzed || !t.words.length)}</div></div>
        <div id="words"></div>
      </section>
      <div class="editor-summary" id="summary"></div>
    </article>`
    this.wave=new Wave(host,t,peaks)
    this.wave.seek=at=>this.player.seek(at)
    this.wave.select=id=>{this.session.select(id);this.refresh()}
    this.wave.commit=(pair,isNew)=>{
      if (isNew) this.session.newSelection(pair)
      else this.session.update(pair)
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
    this.session.onRemember=word=>void this.remember(word)
    const first=this.session.current
    // The lead-in may already fall inside another word. Bind the
    // transport only after the transcript buttons exist.
    if (first) this.player.seek(Math.max(0,first.start-toFrame(1.5)))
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
  private async remember(word:string) {
    if (this.ws.rules.custom.includes(word) || this.dialogs.root.open) return
    this.player.pause()
    const result=await this.dialogs.choose('Запомнить слово?',`<p>Вы дважды выбрали «Убрать» для слова «${html(word)}». Добавить его в словарь для следующих треков?</p>`,
      [{id:'remember',label:'Добавить в словарь',style:'primary'}])
    if (result==='remember') {
      try {
        await this.ws.configure({...this.ws.rules,custom:[...this.ws.rules.custom,word]})
        this.ws.notice('Слово добавлено. Предыдущие треки не изменились.')
      } catch (e) { this.ws.notice(errorText(e),true) }
    }
  }
  private showNotice() {
    const t=this.track
    const contents=[]
    if (!t.analyzed) contents.push(`<p class="fail">Анализ не завершён. Разметка предварительная. Экспорт станет доступен после обработки. ${html(t.error)}</p>`)
    if (this.issue) contents.push(`<p class="fail">${html(this.issue)} ${button('save-again','Повторить сохранение','text-btn')}</p>`)
    if (!t.checked) for (const issue of t.issues) contents.push(`<p class="warn">${html(issue)}</p>`)
    if (t.exported && !cached(t)) contents.push('<p>После правки прошлый MP3 устарел. При экспорте запишем новый.</p>')
    paint(find('#editor-notice',this.host),contents.join(''))
  }
  private markList() {
    const t=this.track, m=this.session
    const n=pending(t)
    if (this.isolated && !n) this.isolated=false
    const heading=`<h2>Отметки <span>${t.marks.length}</span></h2>
      ${n?button('pending-only',`Спорные · ${n}`,'text-btn',undefined,false,`aria-pressed="${this.isolated}"`):''}`
    paint(find('#marks-heading',this.host),heading)
    const list=this.isolated?t.marks.filter(item=>item.decision==='pending'):t.marks
    const items=list.map(mark=>`<button data-action="mark" data-id="${mark.id}" class="mark-row"
      aria-pressed="${!m.draft && m.selected===mark.id}">
        <span class="mark-time">${mark.untimed?'Нет времени':time(mark.start,2)}</span>
        <span class="mark-title">${html(title(t,mark))}</span>${label(mark)}
      </button>`).join('')
    const box=find('#mark-list',this.host)
    const scroll=box.scrollTop
    paint(box,items||'<p class="nothing">Отметок пока нет. Выделите фрагмент на волне или выберите слово в тексте.</p>')
    box.scrollTop=scroll
    const current=box.querySelector<HTMLElement>('[aria-pressed=true]')
    if (current) ensureVisible(current,box)
  }
  private inspector() {
    const t=this.track, session=this.session, m=session.current
    const box=find('#inspector',this.host)
    if (!m) {
      paint(box,`<div class="no-selection">${icon('cut',28)}<h2>Ручная правка</h2>
        <p>Поставьте курсор в нужное место и нажмите «Выделить». Можно также потянуть по волне.</p>
        ${button('new-mark','Выделить фрагмент','secondary','plus')}</div>`)
      return
    }
    const symbol=session.draft?'Новое выделение':decisions[m.decision]
    const allowRemove=session.draft||m.source==='selection'
    paint(box,`<div class="inspect-title">
      <div><h2>${html(title(t,m))}</h2><p id="range-description" aria-live="polite">${m.untimed?'Времени слова нет. Уточните границы на слух.':html(m.reason)+' · '+seconds(m.end-m.start)+' с'}</p></div>
      <div class="decision-tools"><span class="decision ${markColor[m.decision]}">${symbol}</span>
      ${allowRemove?tool('discard',session.draft?'Снять выделение':'Удалить выделение',session.draft?'close':'trash'):''}</div></div>
      <div class="parameters">${boundaries('start',m,t.frames)}${boundaries('end',m,t.frames)}
      <label class="method">Способ<select name="method" id="method">
        ${Object.entries(methods).map(([id,name])=>`<option value="${id}" ${m.method===id?'selected':''}>${name}</option>`).join('')}
      </select></label></div>
      <div class="decision-bar">
        ${button('context','С контекстом','secondary','headphones',false,'title="По 1,5 секунды до и после отметки"')}
        <div>${button('cut','Убрать','remove-action','cut',!!m.untimed,`aria-pressed="${m.decision==='cut'}"`)}
        ${button('keep','Оставить','keep-action','check',false,`aria-pressed="${m.decision==='keep'}"`)}
        ${button('next','Следующее','secondary','forward',!t.marks.length)}
        </div>
      </div>`)
  }
  private transcript() {
    const t=this.track, block=find('#words',this.host)
    if (!t.words.length) {
      paint(block,`<p>${html(t.transcript||'Нет распознанных слов. Используйте ручное выделение на волне.')}</p>`)
      return
    }
    const map=new Map(t.marks.map(m=>[m.word,m.decision]))
    const index=this.session.current?.word
    const scroll=block.scrollTop
    paint(block,t.words.map((word,i)=>{
      const state=map.get(i)
      const title=[word.start!=null?time(word.start,2):'',word.issue,state?decisions[state]:''].filter(Boolean).join(' · ')
      return `<button data-action="word" data-word="${i}" id="word-${i}" class="word ${state??''} ${index===i?'selected':''} ${word.issue?'unclear':''}"
        title="${html(title)}" aria-label="${html(word.text+' '+title)}">${html(word.text)}</button>`
    }).join(' '))
    block.scrollTop=scroll
    this.word=-1
    this.viewportWord=undefined
    const selected=block.querySelector<HTMLElement>('.selected')
    if (selected) ensureVisible(selected,block)
  }
  summary() {
    const t=this.track, c=counts(t)
    find<HTMLButtonElement>('[data-action="download"]',this.host).disabled=!canExport(t) || !!this.ws.busy || this.invalidBounds
    this.showNotice()
    if (!t.analyzed) {
      const part=t.partCount?`Распознавание · ${t.parts.length} из ${t.partCount}`:'Распознавание не завершено'
      paint(find('#summary',this.host),`<p>${part}. Ручные решения сохранятся.</p>
        <a class="btn secondary" href="${t.queued?'#queue':'#history'}">${t.queued?'Вернуться к обработке':'Вернуться в историю'}</a>`)
      return
    }
    paint(find('#summary',this.host),`<p>${plural(c.applied,'правка','правки','правок')} на ${seconds(c.frames)} с. ${c.pending?`Ждут решения — ${c.pending}.`:'Спорных отметок нет.'}</p>
      ${t.checked?`<span class="success">${icon('done')} Проверено вручную</span>`:
        button('finish','Завершить проверку','secondary','done',c.pending>0 || !t.analyzed || this.session.draft || this.invalidBounds)}`)
  }
  private refresh(focus=false,boundsOnly=false) {
    this.invalidBounds=false
    this.summary()
    this.markList()
    const m=this.session.current
    if (boundsOnly && m) {
      find('.inspect-title p',this.host).textContent=m.untimed?'Времени слова нет. Уточните границы на слух.':m.reason+' · '+seconds(m.end-m.start)+' с'
      find<HTMLButtonElement>('[data-action="cut"]',this.host).disabled=!!m.untimed
      for (const side of ['start','end'] as const) {
        find<HTMLInputElement>('#'+side,this.host).value=(m[side]/SR).toFixed(3)
      }
    } else this.inspector()
    this.transcript()
    this.wave.setCurrent(this.session.current,focus)
    if (this.lastMarks!==this.track.marks) {
      this.lastMarks=this.track.marks
      this.player.setEdits(planEdits(this.track.marks,this.track.frames))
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
      const index=this.track.words.findIndex(w=>w.start!=null && w.end!=null && w.start<=at && w.end>at)
      if (index!==this.word) {
        this.viewportWord?.classList.remove('speaking')
        this.word=index
        if (index>=0) {
          this.viewportWord=find('#word-'+index,this.host)
          this.viewportWord.classList.add('speaking')
          if (this.player.playing) ensureVisible(this.viewportWord,find('#words',this.host))
        }
      }
      this.lastFrame=at
    }
    if (this.player.playing) this.raf=requestAnimationFrame(this.tick)
  }
  private updatePlayer() {
    const p=this.player
    const play=find('[data-action="play"]',this.host)
    play.innerHTML=icon(p.playing?'pause':'play',19)
    play.setAttribute('aria-label',p.playing?'Пауза':'Воспроизвести')
    find('[data-action="original"]',this.host).setAttribute('aria-pressed',String(!p.result))
    find('[data-action="result"]',this.host).setAttribute('aria-pressed',String(p.result))
    this.tick()
  }
  private focusCurrent() {
    const m=this.session.current
    this.player.pause()
    if (m) this.player.seek(m.start)
    this.refresh(true)
  }
  reviewRemaining() {
    const first=this.track.marks.find(m=>m.decision==='pending')
    if (first) {
      this.session.select(first.id)
      this.focusCurrent()
      find<HTMLElement>('[data-action="context"]',this.host).focus()
    } else {
      // The warning can refer to an empty transcript with no flags.
      this.player.seek(0)
      find<HTMLElement>('#wave',this.host).focus()
    }
  }
  async action(action:string,el?:HTMLElement) {
    const m=this.session.current
    const s=this.session, p=this.player
    switch (action) {
      case 'play': if (p.playing) p.pause();else await p.play();return
      case 'original': p.listen(false);return
      case 'result': p.listen(true);return
      case 'context': if (m) await p.play(Math.max(0,m.start-toFrame(1.5)),m.end+toFrame(1.5));return
      case 'mark': s.select(el!.dataset.id); this.focusCurrent();return
      case 'word': {
        const i=Number(el!.dataset.word)
        s.selectWord(i)
        this.focusCurrent()
        const word=this.track.words[i]
        if (word.start!=null) p.seek(word.start)
        else this.ws.notice('Нет точного времени. Укажите начало и конец вручную.',true)
        return
      }
      case 'new-mark': {
        const start=Math.min(p.frame,Math.max(0,this.track.frames-toFrame(.5)))
        s.newSelection({start,end:start+toFrame(.5)})
        this.focusCurrent()
        return
      }
      case 'zoom-in': this.wave.zoom(.5);return
      case 'zoom-out': this.wave.zoom(2);return
      case 'fit': this.wave.zoom(Infinity);return
      case 'undo': s.undo(); break
      case 'redo': s.redo();break
      case 'pending-only': this.isolated=!this.isolated;this.markList();return
      case 'cut': case 'keep': s.update({decision:action});break
      case 'discard': s.discardSelection();break
      case 'next':
        if (!s.next(this.isolated)) {this.ws.notice('Других отметок нет.');return}
        this.focusCurrent()
        return
      case 'finish': s.finishReview();break
      case 'save-again': this.persist();return
      case 'refilter': {
        const choice=await this.dialogs.choose('Применить текущий фильтр?',
          '<p>Заново проверим сохранённую расшифровку по вашим настройкам и словарю. Ручные решения останутся. Распознавание не запустится.</p>',
          [{id:'filter',label:'Применить фильтр',style:'primary'}])
        if (!choice) return
        s.refilter(this.ws.rules)
        this.ws.notice('Фильтр применён. Ручные решения сохранены.')
        break
      }
      default: {
        const parts=/^(earlier|later)-(start|end)$/.exec(action)
        if (!m || !parts) return
        const side=parts[2] as 'start'|'end'
        this.changeBound(side,m[side]+toFrame(parts[1]==='later' ? .01 : -.01))
        return
      }
    }
    this.refresh(['undo','redo','refilter'].includes(action))
  }
  private changeBound(side:'start'|'end',value:number) {
    const m=this.session.current
    if (!m) return
    if (!Number.isFinite(value) || value<0 || value>this.track.frames+SR*.0005 ||
        (side==='start'?value>=m.end:value<=m.start)) {
      this.ws.notice('Начало должно быть раньше конца, обе границы — внутри трека.',true)
      const input=find<HTMLInputElement>('#'+side,this.host)
      input.value=(m[side]/SR).toFixed(3)
      return
    }
    if (m[side]===value) return
    this.session.update({[side]:value})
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
      label.textContent=pair?m.reason+' · '+seconds(pair.end-pair.start)+' с':
        'Укажите границы внутри трека. Минимум 15 мс. Esc — сбросить.'
      for (const el of this.host.querySelectorAll<HTMLButtonElement|HTMLSelectElement>(
        '#method, .bounds button, [data-action=context], [data-action=cut], [data-action=keep]')) {
        el.disabled=!pair || (el.dataset.action==='cut' && !!m.untimed && pair.start===m.start && pair.end===m.end)
      }
      this.summary()
    }
    if (!commit || !pair || m.start===pair.start && m.end===pair.end) return
    this.session.update(pair)
    this.refresh(true,true)
  }
  change(el:HTMLInputElement|HTMLSelectElement) {
    if (el.id==='method') {this.session.update({method:el.value as Method});this.refresh()}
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
    } else if (e.code==='KeyA') action='original'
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
