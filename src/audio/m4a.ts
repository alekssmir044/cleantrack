// ISO BMFF audio-only files. Walk declared box boundaries instead of
// searching raw bytes: album art and metadata may contain arbitrary text.
export interface AlacTrack {
  codec:'alac'
  channels:1|2
  bits:number
  rate:number
  frameLength:number
  pb:number
  mb:number
  kb:number
  packets:Uint32Array<ArrayBuffer> // pairs of absolute byte offset and size
  total:number
  skip:number
  take:number
}
type AacTrack = {codec:'aac';seconds:number;primingAllowance:number}
type Box = {type:string;from:number;end:number}
const damaged='Повреждён или не полностью скачан файл M4A. Проверьте исходник.'
const unsupported='Для M4A нужен звук AAC или Apple Lossless без защиты.'
function expect(valid:unknown,message=damaged):asserts valid {
  if (!valid) throw new Error(message)
}

export function inspectM4a(file:Uint8Array):AacTrack|AlacTrack {
  const view=new DataView(file.buffer,file.byteOffset,file.byteLength)
  const u32=(p:number)=>view.getUint32(p)
  const u64=(p:number)=>{
    const value=u32(p)*4294967296+u32(p+4)
    expect(Number.isSafeInteger(value))
    return value
  }
  const tag=(p:number)=>String.fromCharCode(file[p],file[p+1],file[p+2],file[p+3])
  function boxes(parent:Box,skip=0) {
    const list:Box[]=[]
    let p=parent.from+skip
    while (p<parent.end) {
      expect(parent.end-p>=8 && list.length<100000)
      const type=tag(p+4)
      let size=u32(p)
      const header=size===1?16:8
      expect(p+header<=parent.end)
      if (size===1) size=u64(p+8)
      else if (!size) size=parent.end-p
      expect(size>=header && size<=parent.end-p)
      list.push({type,from:p+header,end:p+size})
      p+=size
    }
    return list
  }
  function required(list:Box[],type:string,min=0) {
    const box=list.find(b=>b.type===type)
    expect(box && box.end>=box.from+min)
    return box
  }
  function timescale(box:Box) {
    const p=box.from+(file[box.from]===1?20:12)
    expect(p+4<=box.end && u32(p))
    return u32(p)
  }
  function table(box:Box,stride:number,skip=8) {
    const n=u32(box.from+skip-4)
    expect(n && n<=Math.floor((box.end-box.from-skip)/stride))
    return n
  }
  const top=boxes({type:'file',from:0,end:file.byteLength})
  const data=top.filter(b=>b.type==='mdat' && b.end>b.from)
  expect(data.length>0)
  const moov=boxes(required(top,'moov'))
  let track:Box[]|undefined,media:Box[]|undefined
  for (const tr of moov.filter(box=>box.type==='trak')) {
    const children=boxes(tr)
    const mdia=boxes(required(children,'mdia'))
    const handler=tag(required(mdia,'hdlr',12).from+8)
    expect(handler!=='vide','В файле есть видео. Выберите аудиофайл M4A.')
    if (handler!=='soun') continue
    expect(!track,'Нужен M4A с одной звуковой дорожкой.')
    track=children
    media=mdia
  }
  expect(track && media,'В M4A нет звуковой дорожки.')
  const scale=timescale(required(media,'mdhd',16))
  const stbl=boxes(required(boxes(required(media,'minf')),'stbl'))
  const desc=required(stbl,'stsd',8)
  const entries=boxes(desc,8)
  expect(entries.length===1 && u32(desc.from+4)===1,unsupported)
  const audio=entries[0]
  expect(audio.type!=='enca' && audio.type!=='drms','Защищённые M4A не поддерживаются. Выберите файл без защиты.')
  expect(audio.type==='mp4a' || audio.type==='alac',unsupported)
  expect(audio.end-audio.from>=28)
  const version=view.getUint16(audio.from+8)
  const children=boxes(audio,version===1?44:version===2?64:28)
  expect(!children.some(b=>b.type==='sinf'),unsupported)
  // Fragmented AAC uses per-fragment data tables. The system media decoder
  // owns its timeline, including encoder priming and gapless edit lists.
  if (top.some(b=>b.type==='moof')) {
    expect(audio.type==='mp4a','Для Apple Lossless нужен обычный нефрагментированный M4A.')
    return {codec:'aac',seconds:0,primingAllowance:0}
  }
  const durations=required(stbl,'stts',8)
  const times=table(durations,8)
  let packets=0, ticks=0
  for(let i=0,p=durations.from+8;i<times;i++,p+=8) {
    const count=u32(p),duration=u32(p+4)
    packets+=count
    ticks+=count*duration
  }
  expect(ticks>0 && Number.isSafeInteger(ticks) && packets>0 && packets<=file.length)
  let skip=0,take=ticks
  const edits=track.find(b=>b.type==='edts')
  if (edits) {
    const list=boxes(edits).find(b=>b.type==='elst')
    if (list && list.end>=list.from+8) {
      const big=file[list.from]===1
      const length=table(list,big?20:12)
      const first=list.from+8
      // An edit list can trim a recording. Refuse non-linear ALAC edits
      // instead of silently shifting every annotation.
      if(length===1 && !(file[first+(big?8:4)]&128)) {
        const unit=timescale(required(moov,'mvhd',16))
        const duration=(big?u64(first):u32(first))*scale/unit
        skip=big?u64(first+8):u32(first+4)
        expect(skip<ticks)
        const rest=ticks-skip
        take=duration>0 && duration<rest-scale/unit?Math.round(duration):rest
        expect(take>0)
        if(audio.type==='alac')expect(u32(first+(big?16:8))===65536,'Неподдерживаемая скорость дорожки M4A.')
      } else {
        expect(audio.type==='mp4a','M4A содержит несколько монтажных интервалов. Экспортируйте их в один файл.')
        take=0
      }
    }
  }
  // Check that every declared packet really exists, even when the last
  // mdat uses a size of zero (until EOF). No unverified external references.
  const chunks=stbl.find(b=>b.type==='stco' || b.type==='co64')
  expect(chunks && chunks.end-chunks.from>=8)
  const stride=chunks.type==='stco'?4:8
  const chunkCount=table(chunks,stride)
  const mapping=required(stbl,'stsc',8)
  const runs=table(mapping,12)
  const sizes=stbl.find(b=>b.type==='stsz' || b.type==='stz2')
  expect(sizes && sizes.end>=sizes.from+12 && u32(sizes.from+8)===packets)
  const fixed=sizes.type==='stsz'?u32(sizes.from+4):0
  const bits=sizes.type==='stsz'?32:file[sizes.from+7]
  const begin=sizes.from+12
  if (!fixed) expect([4,8,16,32].includes(bits) && Math.ceil(packets*bits/8)<=sizes.end-begin)
  const packetSize=(i:number)=>fixed || (bits===32?u32(begin+i*4):bits===16?view.getUint16(begin+i*2):
    bits===8?file[begin+i]:(file[begin+(i>>1)]>>(i%2===0?4:0))&15)
  expect(packets<=16_000_000,'Слишком много блоков M4A. Разделите запись на несколько файлов.')
  const locations=audio.type==='alac'?new Uint32Array(2*packets):undefined
  let row=mapping.from+8,idx=0,zone=0
  expect(u32(row)===1)
  for (let chunk=1;chunk<=chunkCount;chunk++) {
    if (row+12<mapping.end && u32(row+12)===chunk) row+=12
    expect(row<mapping.from+8+runs*12 && u32(row+8)===1)
    const chunkPos=chunks.from+8+(chunk-1)*stride
    const n=u32(row+4)
    let offset=stride===4?u32(chunkPos):u64(chunkPos)
    expect(n>0 && idx+n<=packets)
    while(zone+1<data.length && data[zone].end<=offset) zone++
    expect(offset>=data[zone].from && offset<data[zone].end)
    for (let j=0;j<n;j++,idx++) {
      const size=packetSize(idx)
      expect(size>0 && size<=data[zone].end-offset)
      if (locations) {
        locations[2*idx]=offset
        locations[2*idx+1]=size
      }
      offset+=size
    }
  }
  expect(idx===packets)
  // HE-AAC may expose the lower core timescale. Limit the tolerance in
  // source ticks so the gapless decoder can remove whole priming packets.
  if (!locations) return {codec:'aac',seconds:take/scale,primingAllowance:8192/scale}
  const cfg=required(children,'alac',28).from+4
  const frameLength=u32(cfg),depth=file[cfg+5],channels=file[cfg+9],rate=u32(cfg+20)
  expect(channels===1 || channels===2,'Нужен монофайл или стереофайл.')
  expect(!file[cfg+4] && [16,20,24,32].includes(depth) && frameLength>0 && frameLength<=65536 &&
    file[cfg+8]>0 && file[cfg+8]<=16 && rate>=8000 && rate<=384000,'Неподдерживаемые параметры Apple Lossless.')
  const total=Math.round(ticks*rate/scale)
  expect(total>0 && total<=frameLength*packets)
  return {codec:'alac',frameLength,rate,channels,bits:depth,pb:file[cfg+6],mb:file[cfg+7],kb:file[cfg+8],
    packets:locations,total,skip:Math.round(skip*rate/scale),take:Math.round(take*rate/scale)}
}
