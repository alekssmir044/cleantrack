import assets from './assets.json' with {type:'json'}
import type { ModelReader } from './runtime.ts'

export const models = assets
export const totalBytes = assets.reduce((n,f)=>n+f.bytes,0)
export const modelCache = 'cleantrack-models-v1'
export const assetKey = (f:typeof assets[number]) => '/_weights/' + f.sha256
function validHeaders(response:Response|undefined, f:typeof assets[number]) {
  return !!response && response.ok && +(response.headers.get('Content-Length')||0) === f.bytes &&
    response.headers.get('X-Verified-SHA256') === f.sha256
}
export async function present(cache:Cache, f:typeof assets[number]) {
  const response = await cache.match(assetKey(f))
  const valid=validHeaders(response,f)
  await response?.body?.cancel()
  return valid
}
// Only these exact, obsolete v1 downloads may be evicted. Other weights,
// projects and the working Demucs entry stay intact across the upgrade.
const retired = [
  '/_weights/c0908c1ef2326f5487d1f77e56c6925f910ae56c87fa269ed885682ac851e588',
  '/_weights/c831996a6d5a535cf17447b0d7ecc36da6b72696e6fb906852ba6136b9199abb',
  '/_weights/457854d452f17661e197d74aee12b8e74fb75ba30ebfaa7426d0d61ea1e08a18',
  '/_weights/a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d',
  '/_weights/27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566',
  '/_weights/2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce',
  '/_weights/f538b28220c6a6d6f1af1458d4141cacb4ef4963df3de98a19490440c412ddf0',
]
let cleanup:Promise<unknown> | undefined

export async function installedBytes() {
  const cache=await caches.open(modelCache)
  // A failure to reclaim disk space must not prevent opening a saved project.
  cleanup ??= Promise.allSettled(retired.map(path=>cache.delete(path)))
  await cleanup
  let count=0
  for (const f of assets) if (await present(cache,f)) count+=f.bytes
  return count
}
export const readModel:ModelReader = async path=>{
  const file=assets.find(f=>f.path===path)
  if (file) {
    const cached=await (await caches.open(modelCache)).match(assetKey(file))
    if (cached && validHeaders(cached,file)) return cached
    await cached?.body?.cancel()
    throw new Error('В кеше нет проверенного файла '+file.path+'. Повторите подготовку Demucs.')
  }
  return new Response(null,{status:404})
}
