export type AudioOutboxStatus =
  | 'STAGING' | 'READY' | 'UPLOADING' | 'UPLOADED'
  | 'RECOGNIZING' | 'RESULT_READY' | 'GC_PENDING' | 'DONE'
  | 'RETRY_WAIT' | 'BLOCKED'

type RetryPhase = 'STAGING' | 'UPLOADING' | 'RECOGNIZING'

export interface AudioOutboxEntry<Result> {
  audioId: string
  accountScope: string
  generation: number
  createdAt: number
  filePath: string
  totalBytes: number
  sha256: string
  status: AudioOutboxStatus
  uploadOffset: number
  tempFilePath?: string
  retryPhase?: RetryPhase
  retryAt?: number
  failures?: number
  result?: Result
  audioReceipt?: string
  abandoned?: boolean
  revoked?: boolean
  legacyTransport?: boolean
}

interface AudioOutboxDependencies<Result> {
  getAccountScope(): string
  load(): AudioOutboxEntry<Result>[]
  save(entries: AudioOutboxEntry<Result>[]): void
  createId(): string
  pathFor(audioId: string): string
  saveFile(tempFilePath: string, filePath: string): Promise<void>
  fileExists(filePath: string): Promise<boolean>
  sha256(filePath: string): Promise<string>
  readFile(filePath: string, position: number, length: number): Promise<ArrayBuffer>
  unlink(filePath: string): Promise<void>
  initialize?(entry: AudioOutboxEntry<Result>): Promise<{
    uploadOffset: number
    legacyTransport?: boolean
  } | { revoked: true }>
  upload(entry: AudioOutboxEntry<Result>, data: ArrayBuffer): Promise<{
    statusCode: number
    uploadOffset: number
  }>
  recognize(entry: AudioOutboxEntry<Result>): Promise<{ result: Result; audioReceipt?: string } | { revoked: true }>
  now(): number
  chunkBytes?: number
}

export class AudioOutboxBlockedError extends Error {}

export function createWechatAudioOutbox<Result>(deps: AudioOutboxDependencies<Result>) {
  const running = new Map<string, Promise<Result | undefined>>()
  const chunkBytes = deps.chunkBytes ?? 256 * 1024

  const store = (entry: AudioOutboxEntry<Result>) => {
    const entries = deps.load().filter(item => item.audioId !== entry.audioId)
    deps.save([...entries, entry])
    return entry
  }
  const find = (id: string) => deps.load().find(entry =>
    entry.audioId === id && entry.accountScope === deps.getAccountScope())

  const collect = async (entry: AudioOutboxEntry<Result>) => {
    try {
      if (await deps.fileExists(entry.filePath)) await deps.unlink(entry.filePath)
      const latest = deps.load().find(item => item.audioId === entry.audioId)
      if (latest?.status === 'GC_PENDING') store({ ...latest, status: 'DONE', tempFilePath: undefined })
    } catch (_) {
      // A later wake retries the recorded GC intent, including interrupted writes.
    }
    return find(entry.audioId)?.result
  }

  const markRevoked = (entry: AudioOutboxEntry<Result>) => store({
    ...entry, revoked: true, result: undefined, audioReceipt: undefined,
    retryAt: undefined, retryPhase: undefined, tempFilePath: undefined,
    status: entry.status === 'DONE' ? 'DONE' : 'GC_PENDING'
  })

  async function process(initial: AudioOutboxEntry<Result>) {
    let entry = initial
    // Older versions left revoked entries blocked and still on disk.
    if (entry.revoked && entry.status !== 'DONE' && entry.status !== 'GC_PENDING') {
      entry = markRevoked(entry)
    }
    if (entry.status === 'DONE' || entry.status === 'BLOCKED') return entry.result
    if (entry.status === 'RESULT_READY') entry = store({ ...entry, status: 'GC_PENDING' })
    if (entry.status === 'GC_PENDING') return collect(entry)
    if (entry.status === 'RETRY_WAIT' && (entry.retryAt ?? 0) > deps.now()) return

    let phase: RetryPhase = entry.retryPhase ?? 'UPLOADING'
    if (entry.status === 'STAGING') phase = 'STAGING'
    if (entry.status === 'UPLOADED' || entry.status === 'RECOGNIZING') phase = 'RECOGNIZING'

    const checkpoint = (update: Partial<AudioOutboxEntry<Result>>) => {
      const latest = deps.load().find(item => item.audioId === initial.audioId)
      if (!latest || latest.abandoned || latest.revoked || deps.getAccountScope() !== entry.accountScope) {
        throw new Error('Recording turn or account changed')
      }
      entry = store({ ...entry, ...update })
    }

    try {
      if (phase === 'STAGING') {
        // The destination is recorded before saveFile moves the recorder temp file.
        // Restart can therefore recover a move completed before READY was written.
        if (!await deps.fileExists(entry.filePath)) {
          if (!entry.tempFilePath) throw new AudioOutboxBlockedError('Missing recorder file')
          await deps.saveFile(entry.tempFilePath, entry.filePath)
        }
        const sha256 = await deps.sha256(entry.filePath)
        checkpoint({ sha256, status: 'READY', tempFilePath: undefined, retryPhase: undefined })
        phase = 'UPLOADING'
      }

      if (deps.initialize && !entry.legacyTransport) {
        const initialized = await deps.initialize(entry)
        if ('revoked' in initialized) {
          const latest = find(entry.audioId)
          return latest && !latest.abandoned && !latest.revoked ? collect(markRevoked(latest)) : undefined
        }
        if (!Number.isSafeInteger(initialized.uploadOffset) ||
          initialized.uploadOffset < 0 || initialized.uploadOffset > entry.totalBytes) {
          throw new Error('Invalid initial upload offset')
        }
        checkpoint(initialized)
        if (entry.uploadOffset < entry.totalBytes) phase = 'UPLOADING'
      }

      if (phase === 'UPLOADING') {
        checkpoint({ status: 'UPLOADING' })
        let corrections = 0
        while (!entry.legacyTransport && entry.uploadOffset < entry.totalBytes) {
          const previousOffset = entry.uploadOffset
          const length = Math.min(chunkBytes, entry.totalBytes - previousOffset)
          const data = await deps.readFile(entry.filePath, previousOffset, length)
          if (data.byteLength !== length) throw new AudioOutboxBlockedError('Recording changed')
          const latest = find(entry.audioId)
          if (!latest || latest.abandoned || latest.revoked) return
          const { statusCode, uploadOffset } = await deps.upload(entry, data)
          const conflict = statusCode === 409
          if ((!conflict && (statusCode < 200 || statusCode >= 300)) ||
            !Number.isSafeInteger(uploadOffset) || uploadOffset < 0 ||
            uploadOffset > entry.totalBytes ||
            (!conflict && (uploadOffset <= previousOffset || uploadOffset > previousOffset + length))) {
            throw new Error('Invalid upload offset')
          }
          checkpoint({ uploadOffset })
          if (conflict && (uploadOffset === previousOffset || ++corrections > 8)) {
            throw new Error('Upload offset did not converge')
          }
        }
        checkpoint({ status: 'UPLOADED' })
        phase = 'RECOGNIZING'
      }

      checkpoint({ status: 'RECOGNIZING' })
      const receipt = await deps.recognize(entry)
      if ('revoked' in receipt) {
        const latest = find(entry.audioId)
        return latest && !latest.abandoned && !latest.revoked ? collect(markRevoked(latest)) : undefined
      }
      checkpoint({ ...receipt, status: 'RESULT_READY', failures: undefined,
        retryAt: undefined, retryPhase: undefined })
    } catch (error) {
      const latest = find(entry.audioId)
      if (latest && !latest.abandoned && !latest.revoked) {
        const failures = (entry.failures ?? 0) + 1
        store({
          ...entry, failures, retryPhase: phase,
          status: error instanceof AudioOutboxBlockedError ? 'BLOCKED' : 'RETRY_WAIT',
          retryAt: deps.now() + Math.min(300_000, 2_000 * 2 ** Math.min(failures - 1, 8))
        })
      }
      throw error
    }

    return collect(store({ ...entry, status: 'GC_PENDING' }))
  }

  function run(id: string): Promise<Result | undefined> {
    const existing = running.get(id)
    if (existing) return existing
    const task = Promise.resolve().then(() => {
      const entry = find(id)
      return entry ? process(entry) : undefined
    }).finally(() => running.delete(id))
    running.set(id, task)
    return task
  }

  return {
    enqueue(accountScope: string, tempFilePath: string, totalBytes: number, turn?: { turnId: string; generation: number }) {
      if (!accountScope || accountScope !== deps.getAccountScope()) throw new Error('Account changed')
      const audioId = turn?.turnId ?? deps.createId()
      store({ audioId, accountScope, generation: turn?.generation ?? 0, createdAt: deps.now(),
        tempFilePath, totalBytes, filePath: deps.pathFor(audioId), status: 'STAGING', sha256: '', uploadOffset: 0 })
      return audioId
    },
    run,
    status: (id: string) => find(id)?.status,
    async resume() {
      const entries = deps.load().filter(entry => entry.accountScope === deps.getAccountScope())
      for (const entry of entries) {
        if (entry.status !== 'DONE') await run(entry.audioId).catch(() => undefined)
      }
    },
    revoke(id: string) {
      const entry = find(id)
      if (!entry || entry.revoked) return
      const revoked = markRevoked(entry)
      if (revoked.status === 'DONE') return
      // A staging task may still be moving the recorder file to the durable path.
      const active = running.get(id)
      if (active) void active.catch(() => undefined).then(() => run(id)).catch(() => undefined)
      else void run(id).catch(() => undefined)
    },
    async abandon(id: string) {
      const entry = find(id)
      if (!entry || entry.status === 'DONE') return
      store({ ...entry, status: 'GC_PENDING', result: undefined, abandoned: true, tempFilePath: undefined })
      // A saveFile may still be moving the recording. Wait before collecting.
      await running.get(id)?.catch(() => undefined)
      await run(id)
    },
    pending() {
      return deps.load().filter(entry => entry.accountScope === deps.getAccountScope() && !entry.result && !entry.revoked &&
        entry.status !== 'DONE' && entry.status !== 'GC_PENDING')
        .sort((first, second) => first.createdAt - second.createdAt)
    },
    results() {
      return deps.load().filter(entry => entry.accountScope === deps.getAccountScope() && entry.result)
    },
    acknowledge(id: string) {
      const entry = find(id)
      if (entry?.result) store({ ...entry, result: undefined })
    }
  }
}
