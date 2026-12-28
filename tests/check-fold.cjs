// Run from the repository root with the original file under .models/.
// Optional positional argument selects an existing model elsewhere.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { onnx } = require('../node_modules/onnxruntime-web/lib/onnxjs/ort-schema/protobuf/onnx.js')
const { optimizeVocals } = require('../src/engine/fold.ts')
const [asset] = require('../src/engine/assets.json')
const bytes = readFileSync(process.argv[2] || '.models/' + asset.path)
assert.equal(createHash('sha256').update(bytes).digest('hex'), asset.sha256)

const source = onnx.ModelProto.decode(bytes).graph
const { node } = source
const first = node.findIndex(n => n.name === '/real_istft/Shape_5')
const after = node.findIndex(n => n.name === '/real_istft/Div')
assert.equal(after - first, 21_101)
const values = new Map(node.map(n => [n.output[0], n]))
const constant = id => values.get(id).attribute[0].t.rawData
const index = id => Number(constant(id).readBigInt64LE())
const crop = node.find(n => n.name === '/Slice_5')
const offset = index(values.get(node[after].input[0]).input[1])
const start = offset + index(crop.input[1])
const end = offset + index(crop.input[2])
assert.equal(end - start, 343_980)

// Each frame has two consecutive ScatterND assignments of the very same
// sum. Reconstruct the overlap from the file's actual offsets and windows.
const chain = node.slice(first, after)
const frames = chain.filter(n => n.opType === 'ScatterND')
assert.equal(frames.length, 680)
const sum = new Float64Array(339 * 1024 + 4096)
function update(scatter) {
  const reshape = values.get(scatter.input[2])
  const expand = values.get(reshape.input[0])
  return values.get(expand.input[0])
}
for (let i = 0; i < frames.length; i += 2) {
  const add = update(frames[i])
  assert.equal(add.opType, 'Add')
  assert.equal(update(frames[i + 1]).name, add.name)
  const slice = values.get(add.input[0])
  const base = index(slice.input[1])
  assert.equal(base, i / 2 * 1024)
  assert.equal(index(slice.input[2]), base + 4096)
  const window = constant(add.input[1])
  assert.equal(window.length, 4096 * 8)
  for (let j = 0; j < 4096; ++j) sum[base+j] += window.readDoubleLE(8*j)
}
const divisor = Math.fround(sum[start])
assert.equal(divisor, 1.5)
assert.ok(sum.subarray(start, end).every(sample => Math.fround(sample) === divisor))

// The original model stores its trained parameters in initializers and
// its four STFT bases in float16 Constant nodes. Fingerprint them before
// mutating the source buffer — the protobuf reader returns shared views.
function weights(graph) {
  const bases = graph.node.filter(n => n.opType === 'Constant' && n.attribute[0].t?.dataType === 10)
  assert.equal(bases.length, 4)
  const hash = createHash('sha256')
  for (const t of [...graph.initializer, ...bases.map(n => n.attribute[0].t)]) {
    hash.update(t.name).update(String(t.dataType)).update(t.dims.join(',')).update(t.rawData)
  }
  return hash.digest('hex')
}
const before = weights(source)
const result = optimizeVocals(bytes)
assert.equal(result.buffer, bytes.buffer)
assert.equal(result.length, 151_991_090)
// Golden graph was generated independently using ONNX's protobuf schema
// and exercised in ONNX Runtime. Pin the full content, including offsets.
assert.equal(createHash('sha256').update(result).digest('hex'),
  'e36a25b66904d7ee1a387ab76bb3b65afc6f1ab0c8fe357d63e0e073b0b52391')
assert.throws(() => optimizeVocals(result), /Demucs/)
assert.throws(() => optimizeVocals(bytes), /Demucs/)

const graph = onnx.ModelProto.decode(result).graph
assert.equal(weights(graph), before)
assert.equal(graph.node.length, 3794)
const available = new Set([...graph.initializer, ...graph.input].map(t => t.name))
for (const n of graph.node) {
  for (const input of n.input) if (input) assert.ok(available.has(input), n.name + ' missing ' + input)
  for (const output of n.output) {
    assert.ok(!available.has(output), 'Duplicate output ' + output)
    available.add(output)
  }
}
assert.equal(graph.output.length, 1)
assert.equal(graph.output[0].name, 'stems')
const optimized = new Map(graph.node.map(n => [n.output[0], n]))
const tensor = name => optimized.get(name).attribute[0].t
const ints = name => tensor(name).int64Data.map(Number)
assert.equal(tensor('divisor').floatData[0], divisor)
assert.deepEqual(ints('three'), [3])
assert.deepEqual(optimized.get('vocals').input, ['/Add_3_output_0', 'three'])
assert.deepEqual(optimized.get('temporal').input, ['/Add_4_output_0', 'three'])
assert.deepEqual(optimized.get('stems').input, ['temporal', 'spectral'])
assert.deepEqual(ints('resultDims'), [1,1,2,343980])
const shape = graph.output[0].type.tensorType.shape.dim
assert.equal(shape.length, 4)
shape.forEach((dim, i) => assert.ok(dim.dimParam || Number(dim.dimValue) === ints('resultDims')[i]))

// Check each direct STFT window and inverse overlap term against the
// sample positions of the original stride-1024 convolution pair.
assert.deepEqual(ints('stftShape'), [2,343,1024])
assert.deepEqual(ints('layout'), [2,2,2048,336])
assert.deepEqual(ints('pads'), [0,0,0,2,0,0,1,2])
for (let d=0; d<4; ++d) {
  assert.deepEqual(ints('stftFrom'+d), [d])
  assert.deepEqual(ints('stftTo'+d), [340+d])
  for (const c of ['re','im']) {
    assert.deepEqual(ints(c+'shape'), [2,340,4,1024])
    assert.deepEqual(ints(c+'ax'+d), [1,2])
    assert.deepEqual(ints(c+'from'+d), [d,3-d])
    assert.deepEqual(ints(c+'to'+d), [d+1,340-d])
  }
}
assert.deepEqual(ints('from'), [start - 3*1024])
assert.deepEqual(ints('to'), [end - 3*1024])
console.log('Verified Demucs weights, %d nodes, %d samples and %d model bytes', graph.node.length, end-start, result.length)
