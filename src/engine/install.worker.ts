import { connectModel } from './connect.ts'
import { errorText } from '../domain.ts'
import { FileDigest } from '../storage/integrity.ts'
import { reserve } from '../storage/files.ts'
import { assetKey, modelCache, models, present, totalBytes } from './models.ts'

type Asset = typeof models[number]
const send = (payload:object) => self.postMessage(payload)

async function source(f:Asset, files:File[] | undefined,done:number) {
  if (files) {
    const file=files.find(v=>v.webkitRelativePath.endsWith('/'+f.path) || v.name===f.path.split('/').pop())
    if (!file) throw new Error(`В папке нет файла ${f.path}.`)
    return {stream:file.stream(), location:'Из папки'}
  }
  const opts: RequestInit = {credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer'}
  // The optional /model-files mirror exists only in the local launcher.
  if (['127.0.0.1','localhost','[::1]'].includes(location.hostname)) {
    try {
      const local=await fetch('/model-files/'+f.path,opts)
      if (local.ok && local.body && Number(local.headers.get('Content-Length'))===f.bytes) {
        return {stream:local.body, location:'С этого компьютера'}
      }
      await local.body?.cancel()
    } catch { /* Continue with the pinned public URL. */ }
  }
  const stream=await connectModel(f.url,opts,n=>{
    send({kind:'progress',done,file:f.path,label:`Повторяем подключение · ${n} из 2`})
  })
  return {stream, location:'С Hugging Face'}
}

async function verifyCached(cache:Cache,f:Asset,done:number) {
  const sha=new FileDigest()
  let bytes=0,last=0
  send({kind:'progress',done,file:f.path,label:'Сверяем SHA-256'})
  const response=await cache.match(assetKey(f))
  if (!response?.ok || !response.body) return false
  try {
    await response.body.pipeTo(new WritableStream<Uint8Array>({
      write(chunk) {
        sha.update(chunk)
        bytes+=chunk.byteLength
        if (performance.now()-last>80) {
          send({kind:'progress',done:done+bytes,file:f.path,label:'Сверяем SHA-256'})
          last=performance.now()
        }
      }
    }))
  } catch {return false}
  return bytes===f.bytes && sha.hex()===f.sha256
}

self.onmessage = async ({data}:{data:{files?:File[];verify?:boolean}})=>{
  let current = ''
  try {
    const cache=await caches.open(modelCache)
    let done=0
    if (data.verify) {
      // Read only from Cache Storage. Never contact a model host during
      // verification, separation, editing or export.
      for (const f of models) {
        current=f.path
        if (!await verifyCached(cache,f,done)) {
          await cache.delete(assetKey(f))
          throw new Error('Файл не прошёл проверку. Повторите подготовку или выберите папку с Demucs.')
        }
        done+=f.bytes
      }
      send({kind:'done',done})
      return
    }
    const missing:Asset[]=[]
    for (const f of models) {
      if (await present(cache,f)) done+=f.bytes
      else missing.push(f)
    }
    await reserve(totalBytes-done)
    for (const f of missing) {
      current=f.path
      send({kind:'progress',done,file:current,label:'Подключение'})
      const {stream,location} = await source(f,data.files,done)
      const sha=new FileDigest()
      let bytes=0, last=0, failure=''
      const verified=stream.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
        transform(chunk,controller) {
          bytes+=chunk.byteLength
          if (bytes>f.bytes) throw new Error(failure='Размер больше ожидаемого.')
          sha.update(chunk)
          controller.enqueue(chunk)
          if (performance.now()-last>80) {
            send({kind:'progress',done:done+bytes,file:current,label:location})
            last=performance.now()
          }
        },
        flush() {
          if (bytes!==f.bytes || sha.hex()!==f.sha256)
            throw new Error(failure='Размер или SHA-256 не совпадает. Файл отклонён.')
        }
      }))
      // Cache.put commits only when the verified stream closes successfully.
      try {
        await cache.put(assetKey(f),new Response(verified,{headers:{
          'Content-Type':'application/octet-stream',
          'Content-Length':String(f.bytes), 'X-Verified-SHA256':f.sha256
        }}))
      } catch (error) { throw failure ? new Error(failure) : error }
      if (!await present(cache,f)) throw new Error('Браузер не сохранил файл. Проверьте свободное место.')
      done+=bytes
      send({kind:'progress',done,file:current,label:'Проверено'})
    }
    send({kind:'done',done})
  } catch(error) {
    const reason=errorText(error)
    const message = /failed to fetch|networkerror|load failed/i.test(reason) ?
      'Не удалось скачать файл. Проверьте интернет или выберите папку с Demucs.' : reason
    send({kind:'error',message:[current,message].filter(Boolean).join(' — ')})
  }
}
