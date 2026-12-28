import { readFileSync, createReadStream, statSync } from 'node:fs'
import { resolve } from 'node:path'

export const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff'
}
const entries = JSON.parse(readFileSync(new URL('../src/engine/assets.json', import.meta.url)))
const paths = new Set(entries.map(f => f.path))
export const runtimeFiles = ['','.asyncify'].flatMap(suffix=>
  ['mjs','wasm'].map(ext=>`ort-wasm-simd-threaded${suffix}.${ext}`))
export const ortDir = resolve('node_modules/onnxruntime-web/dist')
export function staticFile(req, res, filename, contentType) {
  const stat = statSync(filename, {throwIfNoEntry:false})
  if (!stat?.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('404')
    return
  }
  res.writeHead(200, {
    'Content-Type':contentType, 'Content-Length':stat.size,
    'Cache-Control':'no-store'
  })
  if (req.method === 'HEAD') return res.end()
  const file = createReadStream(filename)
  file.on('error', () => res.destroy())
  res.on('close', () => file.destroy())
  file.pipe(res)
}
// Optional read-only mirror. No user directories, request bodies or external proxy.
export function seedFile(req, res, pathname) {
  const rel=pathname.slice('/model-files/'.length)
  if (!pathname.startsWith('/model-files/') || !paths.has(rel)) return false
  staticFile(req,res,resolve('.models',rel),rel.endsWith('json')?'application/json':'application/octet-stream')
  return true
}
