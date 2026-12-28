// The build substitutes an immutable, complete list of public files.
// Model bytes live in a different cache, addressed by verified SHA-256.
const PREFIX = 'cleantrack-shell-'
const VERSION = PREFIX + '14d3fab66ad3826fa384'
const FILES = new Set(["/assets/alac.worker-LwZi1rp5.js","/assets/demucs.worker-Bhw0-I_r.js","/assets/encode.worker-BO45_JWH.js","/assets/index-CmQAzQvL.js","/assets/index-rbU87AIj.css","/assets/install.worker-ymvxOYwV.js","/assets/mp3-BxzrsqzD.wasm","/assets/ort.wasm.min-SsNiB_Fu.js","/assets/ort.webgpu.min-DqARBeNR.js","/assets/rolldown-runtime-I1t7kcUN.js","/assets/source.worker-Bv_WXEDJ.js","/cleantrack.svg","/fonts/OFL.txt","/fonts/golos-cyrillic.woff2","/fonts/golos-latin.woff2","/index.html","/licenses/ALAC-NOTICE.txt","/licenses/LAME-COPYING.txt","/licenses/ORT-LICENSE.txt","/licenses/ORT-NOTICES.txt","/licenses/index.txt","/licenses/swc-helpers.txt","/licenses/wasm-media-encoders.txt","/licenses/zip.js-zip.js.txt","/runtime/ort-wasm-simd-threaded.asyncify.mjs","/runtime/ort-wasm-simd-threaded.asyncify.wasm","/runtime/ort-wasm-simd-threaded.mjs","/runtime/ort-wasm-simd-threaded.wasm","/tape.svg"])

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION)
    await cache.addAll([...FILES].map(path => new Request(path,{cache:'reload',credentials:'omit'})))
  })())
})
// The application holds an exclusive browser lock. A new entrypoint on
// /stems can safely replace the earlier cache once its own files are ready.
self.addEventListener('message', event => {
  if (event.data?.type === 'probe-shell') {
    // The old controller can remain active during an upgrade. Only the
    // controller with the same bundle and a complete cache may report ready.
    if (!FILES.has(event.data.entry)) return
    event.waitUntil((async () => {
      const cache = await caches.open(VERSION)
      const stored = new Set((await cache.keys()).map(request => new URL(request.url).pathname))
      if ([...FILES].every(path => stored.has(path))) {
        event.source?.postMessage({type:'shell-ready',entry:event.data.entry})
      }
    })())
    return
  }
  if (event.data?.type !== 'check-entry') return
  const path = event.data.entry
  if (typeof path === 'string' && /^\/assets\/index-[\w-]+\.js$/.test(path) && FILES.has(path)) {
    event.waitUntil(self.skipWaiting())
  } else event.source?.postMessage({type:'update-pending'})
})
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(PREFIX) && key !== VERSION) await caches.delete(key)
    }
    await self.clients.claim()
  })())
})
self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname === '/mix.html') {
    url.pathname = '/'
    event.respondWith(Response.redirect(url,302))
    return
  }
  const key = url.pathname === '/' || url.pathname === '/start' || url.pathname === '/stems' ? '/index.html' : url.pathname
  if (!FILES.has(key)) return
  event.respondWith((async () => {
    if ((url.pathname === '/stems' || url.pathname === '/') && request.mode === 'navigate') {
      try {
        const current = await fetch(request)
        if (current.ok) return current
      } catch { /* Offline restart with the last complete shell. */ }
    }
    const cache = await caches.open(VERSION)
    const result = await cache.match(key)
    if (result) {
      // Static hosts may canonicalize /index.html to /. A navigation with
      // manual redirects must receive the final document without a URL list.
      if (result.redirected && request.mode === 'navigate')
        return new Response(result.body,{headers:result.headers,status:result.status})
      return result
    }
    const response = await fetch(request)
    if (response.ok && response.type === 'basic') await cache.put(key,response.clone())
    return response
  })())
})
