// The build substitutes an immutable, complete list of public files.
// Model bytes live in a different cache, addressed by verified SHA-256.
const PREFIX = 'cleantrack-shell-'
const VERSION = PREFIX + '__VERSION__'
const FILES = new Set(__SHELL_FILES__)

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION)
    await cache.addAll([...FILES].map(path => new Request(path,{cache:'reload',credentials:'omit'})))
  })())
})
// Defer upgrades while an older tab is still using its worker chunks.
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
  const key = url.pathname === '/' || url.pathname === '/start' ? '/index.html' : url.pathname
  if (!FILES.has(key)) return
  event.respondWith((async () => {
    const cache = await caches.open(VERSION)
    const result = await cache.match(key)
    if (result) return result
    const response = await fetch(request)
    if (response.ok && response.type === 'basic') await cache.put(key,response.clone())
    return response
  })())
})
