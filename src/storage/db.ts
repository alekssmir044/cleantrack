import type { Track } from '../domain.ts'
import { migrateTrack } from './migration.ts'

const legacy='legacyTracksV1'

let connection: Promise<IDBDatabase> | undefined
function database() {
  return connection ??= new Promise<IDBDatabase>((resolve,reject)=>{
    const req=indexedDB.open('cleantrack',2)
    req.onupgradeneeded=()=>{
      const db=req.result
      const tx=req.transaction!
      if (db.objectStoreNames.contains('prefs')) tx.objectStore('prefs').name='legacyPrefsV1'
      if (!db.objectStoreNames.contains('tracks')) {
        db.createObjectStore('tracks',{keyPath:'id'})
        return
      }
      // Rename instead of copying the old metadata. Any failure while
      // writing the new records rolls back the entire version change.
      const previous=tx.objectStore('tracks')
      previous.name=legacy
      const tracks=db.createObjectStore('tracks',{keyPath:'id'})
      const scan=previous.openCursor()
      scan.onsuccess=()=>{
        const cursor=scan.result
        if (!cursor) return
        tracks.add(migrateTrack(cursor.value))
        cursor.continue()
      }
    }
    req.onerror=()=>reject(req.error)
    req.onsuccess=()=>{
      req.result.onversionchange=()=>{req.result.close();connection=undefined}
      resolve(req.result)
    }
  })
}
async function request<T>(mode:IDBTransactionMode, operation:(s:IDBObjectStore)=>IDBRequest<T>, removeLegacy?:string) {
  const db=await database()
  return new Promise<T>((resolve,reject)=>{
    const both=removeLegacy!==undefined && db.objectStoreNames.contains(legacy)
    const tx=db.transaction(both ? ['tracks',legacy] : 'tracks',mode)
    const req=operation(tx.objectStore('tracks'))
    if (both) tx.objectStore(legacy).delete(removeLegacy)
    tx.oncomplete=()=>resolve(req.result)
    tx.onabort=()=>reject(tx.error ?? req.error)
  })
}
export async function readTracks():Promise<Track[]> {
  const rows = await request('readonly',s=>s.getAll())
  return rows.sort((a,b)=>a.created-b.created)
}
export function save(t:Track) {
  t.updated=Date.now()
  return request('readwrite',s=>s.put(t))
}
export function forget(id:string) {
  return request('readwrite',s=>s.delete(id),id)
}
