import './notices.mjs'

import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { resolve, relative, sep } from 'node:path'

const dist = resolve('dist')
async function list(dir) {
  const results=[]
  for (const entry of await readdir(dir,{withFileTypes:true})) {
    const path = resolve(dir,entry.name)
    if (entry.isDirectory()) results.push(...await list(path))
    else if (entry.isFile() && entry.name !== 'sw.js') results.push('/'+relative(dist,path).split(sep).join('/'))
  }
  return results
}
const files = (await list(dist)).sort()
const template = await readFile(new URL('./sw.js',import.meta.url),'utf8')
const hash = createHash('sha256').update(template)
let bytes = 0
for (const path of files) {
  if (!/\.(?:m?js|html|css|wasm|woff2|svg|txt)$/.test(path) || /(^|\/)(?:qa|samples|test-output|\.work|\.models)\//.test(path)) {
    throw Error('Файл за пределами состава приложения: '+path)
  }
  const b = await readFile(dist+path)
  hash.update(path).update('\0').update(b)
  bytes += b.length
}
const version = hash.digest('hex').slice(0,20)
await writeFile(resolve(dist,'sw.js'),template.replace('__VERSION__',version).replace('__SHELL_FILES__',JSON.stringify(files)))
console.log(`Кеш приложения ${version} · ${files.length} файлов · ${(bytes/1e6).toFixed(2)} МБ`)
