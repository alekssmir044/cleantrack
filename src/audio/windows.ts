import { HOP, OVERLAP, WINDOW } from '../engine/runtime.ts'

export type Channels = [Float32Array] | [Float32Array, Float32Array]
export const windowCount = (length: number) =>
  length > 0 ? 1 + Math.ceil(Math.max(0, length - WINDOW) / HOP) : 0

export function inputBlock(channels: Channels, index: number) {
  const block = new Float32Array(2 * WINDOW)
  const offset = index * HOP
  for (let ch = 0; ch < 2; ch++) {
    const input = channels[ch] ?? channels[0]
    block.set(input.subarray(offset, offset + WINDOW), ch * WINDOW)
  }
  return block
}

const weight = Float64Array.from({ length: OVERLAP }, (_, i) =>
  .5 - .5 * Math.cos(Math.PI * (i + .5) / OVERLAP))

// A non-final window commits exactly one hop. The uncommitted tail is
// the only state needed to finish the next block. Neither outer end fades.
export function joinWindow(estimate: Float32Array, previous: Float32Array | undefined,
  index: number, length: number) {
  if (estimate.length !== WINDOW * 2 || (index > 0 && previous?.length !== OVERLAP * 2)) {
    throw new Error('Вокальная дорожка содержит неполное окно')
  }
  const count=windowCount(length)
  if (!Number.isSafeInteger(length) || !Number.isInteger(index) || index<0 || index>=count)
    throw new Error('Неверная позиция окна')
  const last = index === count - 1
  const size = last ? length - index * HOP : HOP
  if (size <= 0 || size > WINDOW) throw new Error('Неверная позиция окна')
  const block = new Float32Array(size * 2)
  for (let c = 0; c < 2; c++) {
    const out = c * size
    const base = c * WINDOW
    block.set(estimate.subarray(base, base + size), out)
    if (previous) {
      for (let i=0; i<Math.min(OVERLAP, size); ++i) {
        const a = weight[i]
        const b = weight[OVERLAP - i - 1]
        block[out+i] = (previous[c*OVERLAP+i] * b + block[out+i] * a) / (a + b)
      }
    }
  }
  return { block, tail: last ? undefined : windowTail(estimate) }
}

export function windowTail(estimate: Float32Array) {
  const tail = new Float32Array(OVERLAP * 2)
  for (let ch = 0; ch < 2; ch++) {
    tail.set(estimate.subarray(ch * WINDOW + HOP, (ch + 1) * WINDOW), ch * OVERLAP)
  }
  return tail
}
