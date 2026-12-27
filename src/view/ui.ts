// SVG paths share a 24 px grid, round joins and the surrounding text color.
const icons = {
  locate:'M12 2v3m0 14v3M2 12h3m14 0h3M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  wave:'M2 10v4m4-8v12m4-15v18m4-14v10m4-12v14m4-9v4',
  edit:'M4 3v18M20 3v18M8 10v4m4-7v10m4-8v6',
  history:'M3 11a9 9 0 1 1 2.4 7M3 5v6h6m3-4v5l3 2',
  play:'M6 4.8q0-1.6 1.4-.8l12 7.2q1.4.8 0 1.6l-12 7.2q-1.4.8-1.4-.8Z',
  pause:'M6 4h3.5v16H6zM14.5 4H18v16h-3.5z',
  check:'m4 12 5 5L20 6',
  done:'M21 12a9 9 0 1 1-3-6.7M8 12l3 3L21 5',
  plus:'M5 12h14M12 5v14', minus:'M5 12h14',
  upload:'M4 16v3q0 1 1 1h14q1 0 1-1v-3M12 15V4M7 9l5-5 5 5',
  download:'M4 16v3q0 1 1 1h14q1 0 1-1v-3M12 3v12M7 10l5 5 5-5',
  folder:'M2 6q0-2 2-2h6l2 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V6z',
  lock:'M7 10V7a5 5 0 0 1 10 0v3M5 10h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1ZM12 14v3',
  info:'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M12 11v5m0-9v.4',
  help:'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M9.3 9a2.8 2.8 0 1 1 4.1 2.5q-1.4.7-1.4 2.1M12 17v.1',
  chip:'M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm2 4h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  close:'m6 6 12 12M6 18 18 6',
  next:'m9 6 6 6-6 6', back:'M20 12H4m7-7-7 7 7 7',
  forward:'M4 12h16m-7-7 7 7-7 7',
  refresh:'M21 11a9 9 0 1 0-1 5m1-11v6h-6',
  trash:'M3 6h18M9 6V3h6v3m-10 0 1 14h12l1-14M10 10v6m4-6v6',
  search:'M18 10.5a7.5 7.5 0 1 0-15 0 7.5 7.5 0 0 0 15 0zm-2 5.5 5 5',
  alert:'M10.6 4.2q1.4-2.4 2.8 0l8.4 14.5q.7 1.4-1.1 1.4H3.3q-1.8 0-1.1-1.4ZM12 9v4m0 3.3v.2',
  undo:'M3 5v6h6M3 11l4-4a8 8 0 1 1 0 11',
  redo:'M21 5v6h-6m6 0-4-4a8 8 0 1 0 0 11',
  headphones:'M3 15v-3a9 9 0 1 1 18 0v3M3 14q0-2 2-2h2v8H5q-2 0-2-2Zm18 0q0-2-2-2h-2v8h2q2 0 2-2Z',
  file:'M5 3h10l4 4v14H5zM9 12v3m3-5v7m3-5v3',
  cut:'M9 6a3 3 0 1 0-6 0 3 3 0 0 0 6 0zm0 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0zm-1-10L20 20M8 16 20 4',
  keep:'M4 13h3l3-7 4 12 3-7 1 2h3',
  more:'M5 12v.1M12 12v.1M19 12v.1',
  zip:'M4 8h16v13H4zM3 4h18v4H3zM10 12h4',
  arrowDown:'m6 9 6 6 6-6',
  monitor:'M4 4h16q1 0 1 1v11H3V5q0-1 1-1zM9 20h6m-3-4v4',
  mark:'M6 21V4h12v17l-6-4-6 4Z',
  fit:'M8 4H4v4m12-4h4v4M8 20H4v-4m12 4h4v-4M8 12h8',
  clock:'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M12 7v5l3 2',
}
export type Icon = keyof typeof icons
export const icon = (name:Icon,size=18) =>
  `<svg aria-hidden="true" focusable="false" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${name==='play'||name==='pause'?'currentColor':'none'}" stroke="currentColor" stroke-width="${name==='more'?3.8:1.75}" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[name]}"/></svg>`

export const html = (str:unknown) => String(str??'').replace(/[&<>"']/g,ch=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
})[ch]!)
export function button(action:string,label:string,style='',symbol?:Icon,disabled=false,extra='') {
  return `<button type="button" class="btn ${style}" data-action="${action}" ${disabled?'disabled':''} ${extra}>${symbol?icon(symbol):''}${html(label)}</button>`
}
export function tool(action:string,label:string,symbol:Icon,disabled=false,extra='') {
  return button(action,'','icon-btn',symbol,disabled,`aria-label="${html(label)}" title="${html(label)}" ${extra}`)
}
export function find<T extends HTMLElement=HTMLElement>(selector:string,root:ParentNode=document) {
  const node=root.querySelector<T>(selector)
  if (!node) throw new Error(`Не найден элемент ${selector}`)
  return node
}

export function paint(host:HTMLElement,markup:string) {
  if (host.innerHTML===markup) return
  const el=document.activeElement
  const focus=el instanceof HTMLElement && host.contains(el) ? el : undefined
  const parent=focus?.closest<HTMLElement>('[data-track]')
  const match=parent && host.contains(parent)?parent.dataset.track:undefined
  const detail=focus?.dataset.id?`[data-id="${CSS.escape(focus.dataset.id)}"]`:''
  const key=focus?.id ? '#'+CSS.escape(focus.id) :
    focus?.dataset.action ? `[data-action="${CSS.escape(focus.dataset.action)}"]${detail}` : undefined
  const selection=focus instanceof HTMLInputElement && ['text','search'].includes(focus.type) ?
    [focus.selectionStart,focus.selectionEnd] : undefined
  const saved=focus instanceof HTMLInputElement && selection?focus.value:undefined
  host.innerHTML=markup
  if (key) {
    const next=host.querySelector<HTMLElement>((match?`[data-track="${CSS.escape(match)}"] `:'')+key)
    next?.focus({preventScroll:true})
    if (selection && next instanceof HTMLInputElement && saved!==undefined) {
      next.value=saved
      next.setSelectionRange(selection[0],selection[1])
    }
  }
}

export function registerNotice() {
  const toast=find('#toast')
  let timer=0
  return (message:string,bad=false)=>{
    clearTimeout(timer)
    const status=document.querySelector<HTMLElement>('#export-state')
    if (status) {
      toast.classList.remove('visible')
      status.textContent=message
      status.classList.toggle('fail',bad)
      timer=window.setTimeout(()=>{status.textContent=''},bad?8500:4500)
      return
    }
    toast.className=bad?'bad':''
    toast.innerHTML=icon(bad?'alert':'done')+`<span>${html(message)}</span>`+tool('dismiss','Закрыть сообщение','close')
    toast.classList.add('visible')
    timer=window.setTimeout(()=>toast.classList.remove('visible'),bad?8500:4500)
  }
}
