import assets from './assets.json'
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
export async function installedBytes() {
  const cache=await caches.open(modelCache)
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
    throw new Error('В кеше нет проверенного файла '+file.path+'. Повторите подготовку моделей.')
  }
  return new Response(null,{status:404})
}
