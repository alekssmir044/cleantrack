import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectM4a } from '../src/audio/m4a.ts'
import { decodeAlac } from '../src/audio/alac.ts'
import { validateInput } from '../src/audio/decode.ts'
import { audioSuffix } from '../src/audio/formats.ts'
import { audioName, uniqueBases } from '../src/report.ts'

// Generate tiny non-musical raw packets in memory. No fixture, encoder,
// browser or external library is needed for npm test.
function u32(n){const b=Buffer.alloc(4);b.writeUInt32BE(n);return b}
function atom(type,...parts) {
  const b=Buffer.concat(parts.map(p=>typeof p==='string'?Buffer.from(p):typeof p==='number'?u32(p):p))
  return Buffer.concat([u32(b.length+8),Buffer.from(type),b])
}
function packet(values,channels=1) {
  const n=values.length/channels
  const bits=(channels===1?'000':'001')+'0'.repeat(16)+'1001'+n.toString(2).padStart(32,'0')+
    values.map(x=>(x&65535).toString(2).padStart(16,'0')).join('')+'111'
  const out=Buffer.alloc(Math.ceil(bits.length/8))
  for(let i=0;i<bits.length;i++) if(bits[i]==='1')out[i>>3]|=128>>(i%8)
  return out
}
function m4a({codec='alac',stereo=false,video=false,badOffset=false,trim=false,compact=false}={}) {
  const compressed=packet(stereo?[-32768,32767,16384,-16000,1,-1]:[-32768,0,32767],stereo?2:1)
  const ftyp=atom('ftyp','M4A ',0,'M4A isom')
  const mdat=atom('mdat',compressed)
  const header=Buffer.alloc(28)
  header.writeUInt16BE(1,6)
  header.writeUInt16BE(stereo?2:1,16)
  header.writeUInt16BE(16,18)
  header.writeUInt16BE(44100,24)
  const magic=atom('alac',0,4096,0x0010280a,stereo?0x0e0200ff:0x0e0100ff,0,0,44100)
  const desc=atom('stsd',0,1,atom(codec,header,magic))
  const offset=ftyp.length+(badOffset?mdat.length:8)
  const stbl=atom('stbl',desc,atom('stts',0,1,1,3),atom('stsc',0,1,1,1,1),
    compact?atom('stz2',0,8,1,Buffer.from([compressed.length])):atom('stsz',0,compressed.length,1),
    compact?atom('co64',0,1,0,offset):atom('stco',0,1,offset))
  const mdia=atom('mdia',atom('mdhd',0,0,0,44100,3),atom('hdlr',0,0,video?'vide':'soun'),atom('minf',stbl))
  const extra=trim?atom('edts',atom('elst',0,1,2,1,65536)):atom('udta','ignore metadata mdat enca alac')
  const moov=atom('moov',atom('mvhd',0,0,0,44100,3),atom('trak',extra,mdia))
  return Buffer.concat([ftyp,mdat,moov])
}
test('Accept input suffixes without mistaking plain MP4 video, M4P or fake filenames for audio',()=>{
  for(const name of ['Имя.M4A','запись.mp3','name.FLAC','x.m4a']) assert.ok(audioSuffix.test(name))
  for(const name of ['x.mp4','x.m4p','a.m4a.txt','x.aac','x.m4a/'])assert.ok(!audioSuffix.test(name))
  const names=uniqueBases(['Микс.M4A','Микс.flac','Микс.mp3'])
  assert.deepEqual(names,['Микс','Микс (2)','Микс (3)'])
  assert.equal(audioName(names[0],'vocals','wav'),'Микс — Вокал.wav')
  assert.equal(audioName(names[1],'instrumental','mp3'),'Микс (2) — Инструментал.mp3')
  assert.equal(audioName(names[2],'result','wav'),'Микс (3) — С правками.wav')
  assert.throws(()=>validateInput(m4a(),'test.flac'))
  assert.throws(()=>validateInput(new Uint8Array([0,5,4]),'test.m4a'),/M4A/)
})
test('Parse mono ALAC with actual sample offsets, skip metadata, restore integer range and trim edits',()=>{
  for(const trim of [false,true]) {
    const file=m4a({trim})
    const meta=validateInput(file,'sample.M4A')
    assert.equal(meta.codec,'alac')
    assert.equal(meta.channels,1)
    const [samples]=decodeAlac(file,meta)
    assert.deepEqual([...samples],[-1,0,32767/32768].slice(+trim))
  }
})
test('Read 64-bit chunk offsets, compact sizes and stereo ALAC in subarray views',()=>{
  const bytes=m4a({stereo:true,compact:true})
  const file=Buffer.concat([Buffer.alloc(13),bytes]).subarray(13)
  const meta=inspectM4a(file)
  const [l,r]=decodeAlac(file,meta)
  assert.deepEqual([...l],[-1,.5,1/32768])
  assert.deepEqual([...r],[32767/32768,-16000/32768,-1/32768])
})
test('Recognize AAC timing and isolate unsupported codecs and video',()=>{
  assert.equal(inspectM4a(m4a({codec:'mp4a'})).seconds,3/44100)
  for(const codec of ['drms','enca'])assert.throws(()=>inspectM4a(m4a({codec})),/Защищённые/)
  assert.throws(()=>inspectM4a(m4a({codec:'ac-3'})),/AAC/)
  assert.throws(()=>inspectM4a(m4a({video:true})),/видео/)
})
test('Reject truncated files, out-of-bounds packets, invalid frame lengths and missing terminators',()=>{
  const file=m4a()
  for(let i=0;i<file.length;i++) assert.throws(()=>inspectM4a(file.subarray(0,i)),/M4A/)
  assert.throws(()=>inspectM4a(m4a({badOffset:true})),/M4A/)
  const cfg=inspectM4a(file)
  assert.throws(()=>decodeAlac(file,{...cfg,frameLength:1}),/Lossless/)
  cfg.packets[1]--
  assert.throws(()=>decodeAlac(file,cfg),/Lossless/)
})
