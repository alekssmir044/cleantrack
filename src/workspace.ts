import { clearOldExports } from './audio/export.ts'
import { audioSuffix, inputFormats } from './audio/formats.ts'
import { complete, canExport, errorText, isAbort, newTrack, phaseNames, type Track } from './domain.ts'
import { forget, readTracks, save } from './storage/db.ts'
import { diskSpace, folder, exportPath, legacyPath, inspectVocal, maybeFile, removeEntry } from './storage/files.ts'
import { compatible, reuse } from './engine/reuse.ts'
import { analyze, type Progress } from './engine/analyze.ts'
import { install, saveSource, type InstallProgress } from './engine/jobs.ts'
import { installedBytes, totalBytes } from './engine/models.ts'
import type { Format } from './audio/render.ts'
import { tracksLabel } from './report.ts'

export type Job = 'saving' | 'install' | 'process' | 'editor' | 'export' | 'maintenance'
export const readyToRun = (t:Track) => t.sourceReady && (t.phase==='queued' || t.phase==='paused')
export const recoverable = canExport

export class Workspace {
  tracks:Track[]=[]
  format:Format='wav'
  setFormat(format:Format) {
    this.format=format
    try {localStorage.setItem('cleantrack-export',format)} catch { /* Per-session preference. */ }
    this.change()
  }
  modelsSize=0
  preparation?:InstallProgress
  modelError=''
  storage?:Awaited<ReturnType<typeof diskSpace>>
  busy?: Job
  active?: Track
  activeSince=0
  progress:Progress={label:'',value:0}
  notice:(text:string,bad?:boolean)=>void = ()=>{}
  change:()=>void = ()=>{}
  progressChanged:()=>void = ()=>{}
  private controller?:AbortController
  private stopMode?:'pause'|'skip'|'stop'
  private remaining=new Map<string,File>()
  private autoStart=false

  get queue() {return this.tracks.filter(t=>t.queued)}
  get waiting() {return this.queue.filter(readyToRun)}
  get modelsReady() {return this.modelsSize===totalBytes}
  get scheduled() {return this.autoStart}

  async init() {
    // A closed tab may have left temporary ZIP downloads. No project points
    // to these. Leave recent files to any download still finishing.
    void this.clearTemporaryArchives().catch(()=>{})
    this.modelsSize=await installedBytes()
    this.storage=await diskSpace()
    try {if(localStorage.getItem('cleantrack-export')==='mp3') this.format='mp3'} catch { /* Default WAV. */ }
    this.tracks=await readTracks()
    for (const t of this.tracks) {
      let dirty=false
      if (['separate','decode','saving'].includes(t.phase)) {
        t.phase='paused'
        dirty=true
      }
      const file=await maybeFile(t.id,'source')
      if (!file || file.size!==t.size || !t.fingerprint) {
        if (t.sourceReady || t.phase==='paused') {
          t.phase='missing'
          t.error='Локальная копия недоступна. Выберите тот же файл.'
          t.sourceReady=false
          dirty=true
        }
      } else if (!t.sourceReady) {
        t.sourceReady=true
        t.phase=t.analyzed && complete(t)?'done':'paused'
        t.error=''
        dirty=true
      }
      if (t.legacyExport) {
        const old=await maybeFile(t.id,legacyPath(t.legacyExport.revision))
        if (old?.size!==t.legacyExport.bytes) {t.legacyExport=undefined;dirty=true}
      }
      if (t.exported) {
        const out=await maybeFile(t.id,exportPath(t.exported.revision,t.exported.layer,t.exported.format))
        if (out?.size!==t.exported.bytes) {t.exported=undefined;dirty=true}
      }
      if (dirty) await save(t)
      await clearOldExports(t).catch(()=>{})
    }
  }

  private async clearTemporaryArchives() {
    const dir=await folder('archives',false)
    for await (const [name,handle] of dir.entries()) {
      if (handle.kind!=='file' || !/^download-[a-f0-9-]+\.zip$/.test(name)) continue
      const f=await maybeFile('archives',name)
      if (f && Date.now()-f.lastModified > 300_000) await removeEntry('archives',name)
    }
  }

  update = (progress:Progress) => {
    this.progress=progress
    this.progressChanged()
  }

  async task<T>(job:Job, run:(signal:AbortSignal)=>Promise<T>) {
    if (this.busy) throw new Error('Дождитесь текущего действия или поставьте очередь на паузу.')
    this.busy=job
    this.stopMode=undefined
    this.progress={label:'',value:0}
    this.controller=new AbortController()
    this.change()
    try { return await run(this.controller.signal) }
    finally {
      this.busy=undefined
      this.active=undefined
      this.activeSince=0
      this.controller=undefined
      this.progress={label:'',value:0}
      this.change()
      void diskSpace().then(storage=>{this.storage=storage;this.progressChanged()}).catch(()=>{})
    }
  }

  stop(mode:'pause'|'skip'|'stop'='stop') {
    this.stopMode=mode
    this.autoStart=false
    this.controller?.abort()
  }

  async prepare(files?:File[],verify=false) {
    this.modelError=''
    this.preparation=undefined
    try {
      await this.task('install',async signal=>{
        try {
          const result=await install(signal,e=>{
            this.preparation=e
            this.progressChanged()
          },files,verify)
          this.modelsSize=result.done
        } finally {
          this.modelsSize=await installedBytes()
          this.preparation=undefined
        }
      })
      return this.modelsReady
    } catch (error) {
      this.modelError=isAbort(error)?
        (verify?'Проверка остановлена. Её можно запустить заново.':'Подготовка остановлена. Проверенные файлы сохранены.'):
        errorText(error)
      this.change()
      return false
    }
  }

  private fail(t:Track, stage:string, error:unknown) {
    t.error=stage+' — '+errorText(error)
    t.failures.push(t.error)
    t.phase=t.sourceReady?'error':'missing'
  }

  private async copy(t:Track,file:File,signal:AbortSignal) {
    const start=performance.now()
    const result=await saveSource(t.id,file,t.fingerprint,signal,async msg=>{
      if (msg.kind==='fingerprint') {
        t.fingerprint=msg.hash
        await save(t)
      } else this.update({value:msg.value,label:msg.value<.5?'Проверяем файл':'Копируем в браузер'})
    })
    t.fingerprint=result.hash
    t.sourceReady=true
    t.error=''
    t.phase=t.analyzed && complete(t)?'done':'queued'
    t.timings.copy=Math.round(performance.now()-start)
  }

  async add(files:File[]) {
    if (this.busy && this.busy!=='saving') throw new Error('Поставьте очередь на паузу перед добавлением файлов.')
    let rejected=0
    const entries:Track[]=[]
    for (const file of files) {
      if (!audioSuffix.test(file.name)) { rejected++;continue }
      const t=newTrack(file,Math.max(Date.now(),(this.tracks.at(-1)?.created||0)+1))
      this.tracks.push(t)
      entries.push(t)
      this.remaining.set(t.id,file)
    }
    if (rejected) this.notice(`Пропущено файлов: ${rejected}. Поддерживаются ${inputFormats}.`,true)
    if (!entries.length) return
    this.change()
    if (this.busy==='saving') return
    await this.task('saving',async signal=>{
      for (const [id,file] of this.remaining) {
        const t=this.tracks.find(track=>track.id===id)!
        this.remaining.delete(id)
        this.active=t
        this.progress={value:0,label:'Проверяем файл'}
        this.change()
        try {
          if (!t.size) {
            t.error='Файл пуст. Выберите другой MP3, FLAC или M4A.'
            t.failures.push(t.error)
            t.phase='error'
          } else if (signal.aborted) {
            t.error='Копирование остановлено. Добавьте файл заново.'
            t.phase='cancelled'
          } else {
            await save(t)
            await this.copy(t,file,signal)
          }
        } catch (error) {
          if (isAbort(error)) {
            t.phase='cancelled'
            t.error='Копирование остановлено.'
          } else this.fail(t,'Копирование',error)
        }
        await save(t)
      }
    })
    if (this.autoStart) {this.autoStart=false;await this.start()}
  }

  async bind(t:Track,file:File) {
    if (t.size!==file.size) throw new Error('Размер не совпадает. Выберите исходный файл.')
    if (!t.fingerprint) throw new Error('При первом импорте файл не был прочитан. Добавьте его заново.')
    await this.task('maintenance',async signal=>{
      this.active=t
      await this.copy(t,file,signal)
      await save(t)
      if (t.phase==='done') await this.checkFiles(t)
    })
    this.notice('Совпадение SHA-256 подтверждено. Исходник снова доступен.')
  }

  async start(single?:Track) {
    if (this.busy==='saving') { this.autoStart=true; this.change(); return }
    const selected=single?[single]:this.waiting
    if (!selected.length) return
    if (this.modelsReady) {
      this.modelsSize=await installedBytes()
      if (!this.modelsReady) {
        this.modelError='Модель недоступна. Восстановите Demucs перед разделением.'
        this.change()
        return
      }
    }
    if (!this.modelsReady && !await this.prepare()) return
    // One heavy worker at a time, even when the previous track failed.
    await this.task('process',async()=>{
      for (const t of selected) {
        if (this.stopMode==='pause' || this.stopMode==='stop') break
        if (!single && (!t.queued || !readyToRun(t))) continue
        this.stopMode=undefined
        const local=new AbortController()
        this.controller=local
        this.active=t
        this.activeSince=performance.now()
        this.progress={label:'Подготовка',value:0}
        this.change()
        try {
          const match=this.tracks.find(source=>compatible(source,t))
          if (!match || !await reuse(match,t,local.signal,this.update)) {
            local.signal.throwIfAborted()
            await analyze(t,local.signal,this.update)
          }
        } catch (error) {
          if (isAbort(error)) {
            t.phase=this.stopMode==='pause'?'paused':'cancelled'
          } else {
            const stage=t.phase
            // A missing model is shared by the entire queue. Stop only
            // for that verifiable condition, not a bad individual track.
            if (stage==='separate') {
              this.modelsSize=await installedBytes().catch(()=>this.modelsSize)
              if (!this.modelsReady) {
                this.modelError='Повторите подготовку Demucs и продолжите разделение.'
                this.stopMode='pause'
                error=new Error('Файл модели недоступен. Подготовьте Demucs и повторите с сохранённого этапа.')
              }
            }
            this.fail(t,phaseNames[stage],error)
          }
          await save(t)
        }
        this.change()
      }
    })
  }

  async retry(t:Track) {
    if (!t.sourceReady) throw new Error('Сначала привяжите исходник.')
    if (canExport(t)) return
    t.queued=true
    t.phase='queued'
    await save(t)
    await this.start(t)
  }

  async toggleQueue(t:Track,enabled:boolean) {
    if (this.active===t || t.phase==='saving') throw new Error('Сначала остановите обработку файла.')
    t.queued=enabled
    await save(t)
    this.change()
  }
  async archiveFinished() {
    for (const t of this.queue) if (canExport(t) || ['error','cancelled','missing'].includes(t.phase)) {
      t.queued=false
      await save(t)
    }
    this.change()
  }
  async remove(t:Track) {
    await this.task('maintenance',async()=>{
      await removeEntry(t.id)
      await forget(t.id)
      this.tracks=this.tracks.filter(row=>row!==t)
    })
  }
  async skip(t:Track) {
    if (t===this.active) {this.stop('skip');return}
    if (!readyToRun(t)) return
    t.phase='cancelled'
    await save(t)
    this.change()
  }
  async checkFiles(t:Track) {
    const file=await maybeFile(t.id,'source')
    if (!file || file.size!==t.size) {
      t.sourceReady=false
      t.phase='missing'
      t.error='Локальная копия недоступна. Выберите тот же файл.'
      await save(t)
      throw new Error(t.error)
    }
    const found=await inspectVocal(t.id,t.vocalBlocks)
    if (found.count!==t.vocalBlocks) {
      t.vocalBlocks=found.count
      t.vocalBytes=found.bytes
      t.error='Нет части вокала. Нажмите «Восстановить» в очереди или истории.'
      t.failures.push(t.error)
      t.phase='error'
      await save(t)
      throw new Error(t.error)
    }
  }
  describe() {
    const ready=this.queue.filter(t=>t.phase==='done').length
    return `${tracksLabel(this.queue.length)} в очереди. Готово ${ready}.`
  }
}
