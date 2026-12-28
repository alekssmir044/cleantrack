import { WINDOW } from './runtime.ts'

// ONNX ModelProto.graph in the SHA-256 verified Demucs revision in assets.json.
// All edit ranges below are byte offsets in the original file. No weights
// change. tests/check-fold.cjs validates the result with ONNX's own schema.
const graphSizeOffset = 19
const graphSize = 165_612_609
type Bytes = number[]

// Only the protobuf fields needed for our small replacement nodes. Avoid
// loading a full graph parser or a second 165 MB model in the audio worker.
function varint(value:number):Bytes {
  const bytes=[]
  for (; value>=128; value>>>=7) bytes.push(128 | (value & 127))
  return [...bytes,value]
}
const encoder = new TextEncoder()
function field(key:number, value:number|string|Bytes) {
  if (typeof value==='number') return [...varint(key*8), ...varint(value)]
  const data = typeof value==='string' ? [...encoder.encode(value)] : value
  return [...varint(key*8+2), ...varint(data.length), ...data]
}
const axis = (n:number) => [...field(1,'axis'), ...field(3,n), ...field(20,2)]
const perm = (...ns:number[]) => [...field(1,'perm'), ...field(8,ns.flatMap(varint)), ...field(20,7)]

type Edit = { from:number, to:number, nodes:Bytes }
function vocalGraph():Edit[] {
  const edits:Edit[]=[]
  let nodes:Bytes=[]
  function replace(from:number,to:number) {
    edits.push({from,to,nodes})
    nodes=[]
  }
  function op(type:string,name:string,inputs:string[],attr:Bytes=[]) {
    nodes.push(...field(1,[
      ...inputs.flatMap(i=>field(1,i)), ...field(2,name), ...field(3,'cleantrack/'+name),
      ...field(4,type), ...(attr.length ? field(5,attr) : [])
    ]))
    return name
  }
  const constant=(key:string,tensor:Bytes)=>op('Constant',key,[],[
    ...field(1,'value'), ...field(5,tensor), ...field(20,4)
  ])
  const ints=(key:string,...ns:number[])=>constant(key,[
    ...field(1,varint(ns.length)), ...field(2,7), ...field(7,ns.flatMap(varint))
  ])

  // STFT: unfold 343 blocks into 340 overlapping windows of 4096 samples.
  // Multiply by the existing real/imaginary bases instead of two huge Conv.
  const ax=ints('stftAxis',1)
  const input=op('Reshape','stftInput',['/real_stft/Pad_output_0',ints('stftShape',2,343,1024)])
  const parts=[]
  for (let d=0; d<4; ++d) {
    parts.push(op('Slice','stftPart'+d,[input,ints('stftFrom'+d,d),ints('stftTo'+d,340+d),ax]))
  }
  const packed=op('Concat','stftPacked',parts,axis(2))
  const signal=op('Transpose','stftSignal',[packed],perm(0,2,1))
  function project(index:number,weight:string,output:string) {
    const basis=op('Reshape','stftW'+index,[weight,ints('stftWDims'+index,2049,4096)])
    op('MatMul',output,[basis,signal])
  }
  project(199,'/real_stft/Constant_14_output_0','/real_stft/Conv_output_0')
  replace(16_809_629,16_809_825)
  project(202,'/real_stft/Constant_15_output_0','/real_stft/Conv_1_output_0')
  replace(33_595_475,33_595_675)

  // Select vocals (stem 3) before the inverse STFT. Keep both stereo
  // channels, restore the Nyquist bin and the original frame padding.
  const one=ints('one',1), three=ints('three',3)
  const only=op('Gather','vocals',['/Add_3_output_0',three],axis(1))
  const channels=op('Reshape','channels',[only,ints('layout',2,2,2048,336)])
  const pad=op('Pad','padded',[channels,ints('pads',0,0,0,2,0,0,1,2)])
  const real=op('Gather','/real_istft/Gather_5_output_0',[pad,'/real_stft/Constant_output_0'],axis(1))
  const imag=op('Gather','/real_istft/Gather_6_output_0',[pad,'/Constant_output_0'],axis(1))
  replace(34_164_677,34_173_044)

  // Inverse STFT: the final crop is [3584,347564). Exactly 337 full
  // blocks cover it. Each combines four adjacent frames at hop 1024.
  function inverse(c:string,component:string,weight:string) {
    const x=op('Transpose',c+'in',[component],perm(0,2,1))
    const w=op('Reshape',c+'w',[weight,ints(c+'kernel',2049,4096)])
    const samples=op('MatMul',c+'mm',[x,w])
    const frames=op('Reshape',c+'frames',[samples,ints(c+'shape',2,340,4,1024)])
    const blocks=op('Transpose',c+'blocks',[frames],perm(0,2,1,3))
    let sum=''
    for (let d=3; d>=0; --d) {
      const term=op('Slice',c+'term'+d,[
        blocks,ints(c+'from'+d,d,3-d),ints(c+'to'+d,d+1,340-d),ints(c+'ax'+d,1,2)
      ])
      sum=sum ? op('Add',c+'sum'+d,[sum,term]) : term
    }
    return op('Reshape',c+'flat',[sum,ints(c+'n',2,337*1024)])
  }
  const re=inverse('re',real,'/real_istft/Constant_7_output_0')
  replace(50_958_694,50_958_925)
  const im=inverse('im',imag,'/real_istft/Constant_8_output_0')
  replace(67_744_575,67_744_810)

  // The squared Hann windows sum to 1.5f over the entire retained crop.
  // Replacing the constant branch removes 21,101 nodes including float64
  // ConstantOfShape, which is unsupported by the WebGPU runtime.
  const combined=op('Add','combined',[re,im])
  const crop=op('Slice','crop',[combined,ints('from',512),ints('to',512+WINDOW),one])
  const divisor=constant('divisor',[...field(2,1), ...field(4,[0,0,192,63])])
  const normalized=op('Div','normalized',[crop,divisor])
  const spectral=op('Reshape','spectral',[normalized,ints('resultDims',1,1,2,WINDOW)])
  replace(67_744_810,81_363_648)
  const temporal=op('Gather','temporal',['/Add_4_output_0',three],axis(1))
  op('Add','stems',[temporal,spectral])
  replace(81_364_816,81_364_874)
  return edits
}

// Mutates the worker's private buffer. The original verified cache stays
// untouched. The new output is [1,1,2,343980] for both WASM and WebGPU.
export function optimizeVocals(bytes:Uint8Array):Uint8Array {
  const edits=vocalGraph()
  if (WINDOW!==343_980 || bytes.length!==165_612_636 || bytes[graphSizeOffset]!==0xc1 ||
      edits.some(({from})=>bytes[from]!==10)) {
    throw new Error('Версия модели Demucs не подходит для оптимизации.')
  }
  let delta=0
  const moves=edits.map(({from,to,nodes},i)=>{
    const dest=from+delta
    delta+=nodes.length-(to-from)
    return {dest,nodes,start:to,end:edits[i+1]?.from ?? bytes.length,shift:delta}
  })
  // Preserve all unmodified spans before writing new nodes. Move right
  // from the end, left from the beginning, so overlapping copies are safe.
  for (let i=moves.length-1; i>=0; --i) {
    const {start,end,shift}=moves[i]
    if (shift>0) bytes.copyWithin(start+shift,start,end)
  }
  for (const {start,end,shift} of moves) {
    if (shift<0) bytes.copyWithin(start+shift,start,end)
  }
  for (const {dest,nodes} of moves) bytes.set(nodes,dest)
  bytes.set(varint(graphSize+delta),graphSizeOffset)
  return bytes.subarray(0,bytes.length+delta)
}
