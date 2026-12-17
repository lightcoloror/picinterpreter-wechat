import { describe, expect, test, vi } from 'vitest'
import { createWechatAudioOutbox, type AudioOutboxEntry } from './wechatAudioOutbox'

function harness() {
  let entries: AudioOutboxEntry<string>[] = []
  let scope = 'account-a'
  let now = 1_000
  const states: string[] = []
  const files = new Set<string>()
  const readFile = vi.fn(async (_path: string, _offset: number, length: number) => new ArrayBuffer(length))
  const upload = vi.fn(async (entry: AudioOutboxEntry<string>, data: ArrayBuffer) => ({
    statusCode: 200, uploadOffset: entry.uploadOffset + data.byteLength
  }))
  const recognize = vi.fn(async () => ({ result: 'receipt', audioReceipt: 'server-receipt' }))
  const unlink = vi.fn(async (path: string) => { files.delete(path) })
  const dependencies = {
    getAccountScope: () => scope,
    load: () => structuredClone(entries),
    save: (value: typeof entries) => { entries = structuredClone(value); states.push(value[0].status) },
    createId: () => 'audio-1',
    pathFor: () => 'usr/audio.mp3',
    saveFile: vi.fn(async (_temp: string, path: string) => { files.add(path) }),
    fileExists: async (path: string) => files.has(path),
    sha256: vi.fn(async () => 'sha256'),
    readFile, upload, recognize, unlink,
    now: () => now,
    chunkBytes: 4
  }
  const outbox = createWechatAudioOutbox(dependencies)
  const id = outbox.enqueue(scope, 'temp/audio.mp3', 10)
  return {
    outbox, id, states, readFile, upload, recognize, unlink, files, dependencies,
    entry: () => entries[0],
    advance: () => { now += 2_000 },
    useOtherAccount: () => { scope = 'account-b' }
  }
}

describe('Wechat audio outbox', () => {
  test('uses the durable destination, follows a 409 offset and resumes after restart', async () => {
    const f = harness()
    f.upload.mockResolvedValueOnce({ statusCode: 409, uploadOffset: 3 })
      .mockResolvedValueOnce({ statusCode: 200, uploadOffset: 7 })
      .mockRejectedValueOnce(new Error('offline'))
    await expect(f.outbox.run(f.id)).rejects.toThrow('offline')
    expect(f.states).toContain('READY')
    expect(f.dependencies.saveFile).toHaveBeenCalledWith('temp/audio.mp3', 'usr/audio.mp3')
    expect(f.entry()).toMatchObject({ status: 'RETRY_WAIT', uploadOffset: 7, retryAt: 3_000 })
    expect(f.unlink).not.toHaveBeenCalled()

    const recovered = createWechatAudioOutbox(f.dependencies)
    await recovered.resume()
    expect(f.upload).toHaveBeenCalledTimes(3)
    f.advance()
    await recovered.resume()
    expect(f.readFile.mock.calls).toEqual([
      ['usr/audio.mp3', 0, 4], ['usr/audio.mp3', 3, 4],
      ['usr/audio.mp3', 7, 3], ['usr/audio.mp3', 7, 3]
    ])
    expect(f.states.slice(-5)).toEqual(['UPLOADED', 'RECOGNIZING', 'RESULT_READY', 'GC_PENDING', 'DONE'])
    expect(recovered.results()).toMatchObject([{ result: 'receipt' }])
    expect(f.unlink).toHaveBeenCalledOnce()
  })

  test('recovers an already-moved STAGING recording after the app restarts', async () => {
    const f = harness()
    f.dependencies.sha256.mockRejectedValueOnce(new Error('interrupted after saveFile'))
    await expect(f.outbox.run(f.id)).rejects.toThrow()
    expect(f.entry()).toMatchObject({ retryPhase: 'STAGING', status: 'RETRY_WAIT' })
    expect(f.files.has('usr/audio.mp3')).toBe(true)
    expect(f.unlink).not.toHaveBeenCalled()
    f.advance()
    await createWechatAudioOutbox(f.dependencies).resume()
    expect(f.dependencies.saveFile).toHaveBeenCalledOnce()
    expect(f.entry()).toMatchObject({ status: 'DONE', audioReceipt: 'server-receipt' })
  })

  test('reuploads from server offset zero if a server restart loses the upload session', async () => {
    const f = harness()
    f.recognize.mockRejectedValueOnce(new Error('session expired'))
    const initialize = vi.fn(async () => ({ uploadOffset: 0 }))
    const outbox = createWechatAudioOutbox({ ...f.dependencies, initialize })
    await expect(outbox.run(f.id)).rejects.toThrow()
    expect(f.entry()).toMatchObject({ status: 'RETRY_WAIT', uploadOffset: 10 })
    f.advance()
    await outbox.resume()
    expect(f.readFile.mock.calls.map(([, offset]) => offset)).toEqual([0, 4, 8, 0, 4, 8])
    expect(f.entry().status).toBe('DONE')
  })

  test('records GC intent before unlink and keeps it after an unlink failure', async () => {
    const f = harness()
    f.unlink.mockImplementationOnce(async () => {
      expect(f.entry()).toMatchObject({ status: 'GC_PENDING', result: 'receipt' })
      throw new Error('storage temporarily busy')
    })
    await expect(f.outbox.run(f.id)).resolves.toBe('receipt')
    expect(f.entry().status).toBe('GC_PENDING')
    expect(f.files.has('usr/audio.mp3')).toBe(true)
    await f.outbox.resume()
    expect(f.entry().status).toBe('DONE')
    expect(f.recognize).toHaveBeenCalledOnce()
  })

  test('only discards failed audio after an explicit abandon', async () => {
    const f = harness()
    f.upload.mockRejectedValueOnce(new Error('offline'))
    await expect(f.outbox.run(f.id)).rejects.toThrow()
    expect(f.unlink).not.toHaveBeenCalled()
    await f.outbox.abandon(f.id)
    expect(f.states.slice(-2)).toEqual(['GC_PENDING', 'DONE'])
    expect(f.entry()).toMatchObject({ status: 'DONE', abandoned: true })
  })

  test('does not retry another account or replay a revoked turn', async () => {
    const f = harness()
    f.upload.mockRejectedValueOnce(new Error('offline'))
    await expect(f.outbox.run(f.id)).rejects.toThrow()
    f.outbox.revoke(f.id)
    f.advance()
    await f.outbox.resume()
    expect(f.entry()).toMatchObject({ status: 'DONE', revoked: true })
    f.useOtherAccount()
    await f.outbox.abandon(f.id)
    expect(f.unlink).toHaveBeenCalledOnce()
    expect(f.upload).toHaveBeenCalledOnce()
  })

  test('hides revoked work immediately and waits for an in-flight save before deleting the file', async () => {
    const f = harness()
    let completeSave!: () => void
    f.dependencies.saveFile.mockImplementationOnce((_source, path) => new Promise(resolve => {
      completeSave = () => { f.files.add(path); resolve() }
    }))
    const active = f.outbox.run(f.id)
    await vi.waitFor(() => expect(completeSave).toBeTypeOf('function'))
    f.outbox.revoke(f.id)
    expect(f.entry()).toMatchObject({ status: 'GC_PENDING', revoked: true })
    expect(f.outbox.pending()).toEqual([])
    completeSave()
    await expect(active).rejects.toThrow('turn or account changed')
    await vi.waitFor(() => expect(f.entry().status).toBe('DONE'))
    expect(f.files.size).toBe(0)
    expect(f.upload).not.toHaveBeenCalled()
  })

  test('cleans up legacy persisted BLOCKED revocations on wake', async () => {
    const f = harness()
    f.files.add(f.entry().filePath)
    f.dependencies.save([{ ...f.entry(), status: 'BLOCKED', revoked: true }])
    expect(f.outbox.pending()).toEqual([])
    await f.outbox.resume()
    expect(f.entry()).toMatchObject({ status: 'DONE', revoked: true })
    expect(f.files.size).toBe(0)
    expect(f.upload).not.toHaveBeenCalled()
  })

  test('rejects an impossible offset without deleting the audio', async () => {
    const f = harness()
    f.upload.mockResolvedValueOnce({ statusCode: 409, uploadOffset: 11 })
    await expect(f.outbox.run(f.id)).rejects.toThrow('Invalid upload offset')
    expect(f.entry()).toMatchObject({ status: 'RETRY_WAIT', uploadOffset: 0 })
    expect(f.unlink).not.toHaveBeenCalled()
  })
})
