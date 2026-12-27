import { defaultRules, type Rules, type Track } from '../domain.ts'

let connection: Promise<IDBDatabase> | undefined
function database() {
  return connection ??= new Promise<IDBDatabase>((resolve,reject)=>{
    const req=indexedDB.open('cleantrack',1)
    req.onupgradeneeded=()=>{
      req.result.createObjectStore('tracks',{keyPath:'id'})
      req.result.createObjectStore('prefs')
    }
    req.onerror=()=>reject(req.error)
    req.onsuccess=()=>{
      req.result.onversionchange=()=>req.result.close()
      resolve(req.result)
    }
  })
}
async function request<T>(store:string, mode:IDBTransactionMode, operation:(s:IDBObjectStore)=>IDBRequest<T>) {
  const db=await database()
  return new Promise<T>((resolve,reject)=>{
    const tx=db.transaction(store,mode)
    const req=operation(tx.objectStore(store))
    tx.oncomplete=()=>resolve(req.result)
    tx.onabort=()=>reject(tx.error ?? req.error)
  })
}
export async function readTracks():Promise<Track[]> {
  const rows = await request('tracks','readonly',s=>s.getAll())
  return rows.sort((a,b)=>a.created-b.created)
}
export function save(t:Track) {
  t.updated=Date.now()
  return request('tracks','readwrite',s=>s.put(t))
}
export function forget(id:string) {
  return request('tracks','readwrite',s=>s.delete(id))
}
export async function readRules():Promise<Rules> {
  return { ...defaultRules(), ...await request('prefs','readonly',s=>s.get('rules')) }
}
export function saveRules(r:Rules) {
  return request('prefs','readwrite',s=>s.put(r,'rules'))
}
