// Retry only before a model body is handed to CacheStorage. A mid-file
// error, a digest mismatch and a lack of space require an explicit retry.
// Terminating the installation worker also cancels a pending backoff.
export async function connectModel(url:string,opts:RequestInit,again:(attempt:number)=>void,
  pause:(ms:number)=>Promise<void>=ms=>new Promise(resolve=>setTimeout(resolve,ms))) {
  const delays=[1200,3000]
  for(let attempt=0;;attempt++) {
    if(attempt) {
      again(attempt)
      await pause(delays[attempt-1])
    }
    const controller=new AbortController()
    const timer=setTimeout(()=>controller.abort(),30000)
    let response:Response
    try {
      response=await fetch(url,{...opts,signal:controller.signal})
    } catch (error) {
      if(attempt<delays.length && (controller.signal.aborted || error instanceof TypeError))continue
      if(controller.signal.aborted)throw new Error('Время подключения истекло. Проверьте сеть или выберите папку с моделями.')
      throw error
    } finally { clearTimeout(timer) }
    if(response.ok && response.body) return response.body
    await response.body?.cancel()
    if(attempt<delays.length && [408,500,502,504].includes(response.status))continue
    throw new Error(`Hugging Face вернул HTTP ${response.status}. Повторите позже или выберите папку с моделями.`)
  }
}
