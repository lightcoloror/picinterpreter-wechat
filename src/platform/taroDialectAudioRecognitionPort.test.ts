import { expect, test, vi } from 'vitest'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'

const h = vi.hoisted(() => {
  const storage = new Map<string, unknown>()
  const files = new Map<string, ArrayBuffer>()
  let stop: (event: { tempFilePath: string; fileSize: number; duration: number }) => void
  let show: () => void
  return {
    storage,
    files,
    account: { id: 'account' },
    request: vi.fn(),
    uploadFile: vi.fn(),
    saveFile: vi.fn(({ tempFilePath, filePath, success }) => {
      files.set(filePath, files.get(tempFilePath)!)
      files.delete(tempFilePath)
      success()
    }),
    readFile: vi.fn(({ filePath, position = 0, length, success }) => {
      success({ data: files.get(filePath)!.slice(position, length === undefined ? undefined : position + length) })
    }),
    unlink: vi.fn(({ filePath, success }) => { files.delete(filePath); success() }),
    recorder: {
      onStart: vi.fn(),
      onStop: (callback: typeof stop) => { stop = callback },
      onError: vi.fn(),
      start: vi.fn(),
      stop: vi.fn()
    },
    stopEvent: (tempFilePath: string, fileSize: number) => stop({ tempFilePath, fileSize, duration: 900 }),
    onAppShow: (callback: typeof show) => {
      const previous = show
      show = () => { previous?.(); callback() }
    },
    show: () => show()
  }
})

vi.mock('@tarojs/taro', () => ({
  default: {
    env: { USER_DATA_PATH: 'wxfile://usr' },
    getStorageSync: (key: string) => structuredClone(h.storage.get(key)),
    setStorageSync: (key: string, value: unknown) => h.storage.set(key, structuredClone(value)),
    getRecorderManager: () => h.recorder,
    request: h.request,
    uploadFile: h.uploadFile,
    getFileSystemManager: () => ({
      saveFile: h.saveFile, readFile: h.readFile, unlink: h.unlink,
      access: ({ path, success, fail }) => h.files.has(path) ? success() : fail({ errMsg: 'no such file' })
    }),
    onAppShow: h.onAppShow,
    onNetworkStatusChange: vi.fn(),
    eventCenter: { on: vi.fn(), trigger: vi.fn() }
  }
}))
vi.mock('../config/runtimeCapabilities', () => ({
  apiBaseUrlFor: () => 'https://api.example.test'
}))
vi.mock('./taroCboardAccountPort', () => ({
  taroCboardSessionStore: {
    getAuthToken: () => h.account.id ? 'token' : '',
    load: () => h.account.id ? { token: 'token', user: { id: h.account.id } } : null
  }
}))
vi.mock('./taroSpeechPort', () => ({
  wechatSpeechPort: { stop: vi.fn() },
  wechatTileAudioPort: { stop: vi.fn() }
}))

test('WeChat runtime uses the API init, PUT and commit contract, then recognizes after onShow', async () => {
  vi.useFakeTimers()
  vi.stubEnv('TARO_APP_CARE_COLLABORATION', 'true')
  h.storage.set('care-selection-v1:account', { id: 'profile-42', familyId: 'family-42' })
  h.storage.set('care-funding-v1:account:profile-42', 'funding-42')
  try {
    const { taroDialectAudioRecognitionPort: port } = await import('./taroDialectAudioRecognitionPort')
    const { taroWechatTurnInterruptCoordinator: turns } = await import('./taroWechatTurnInterruptCoordinator')
    const source = 'wxfile://tmp/recording.mp3'
    const audio = new Uint8Array([5, 27, 2, 79, 60, 9, 18, 14])
    h.files.set(source, audio.buffer)
    const root = 'https://api.example.test/gpt/communication/audio-uploads/turn-42'
    const recognitionResult = {
      text: '我想饮水', dialect: 'cantonese', engine: '16k_yue',
      provider: 'tencentcloud-asr', audioDurationMs: 900, audioStored: false, providerProcessing: true
    }
    h.request.mockResolvedValueOnce({ statusCode: 200, data: { uploadOffset: 0 } })
      .mockResolvedValueOnce({ statusCode: 409, header: { 'Upload-Offset': '3' } })
      .mockResolvedValueOnce({ statusCode: 200, data: { uploadOffset: 8 } })
      .mockRejectedValueOnce(new Error('connection lost'))

    const result = port.start({ consent: true, turn: { turnId: 'turn-42', generation: 4 } })
    h.stopEvent(source, audio.byteLength)
    await expect(result).resolves.toMatchObject({ ok: false })
    expect(h.saveFile).toHaveBeenCalledWith(expect.objectContaining({
      tempFilePath: source, filePath: 'wxfile://usr/cboard-asr-turn-42.mp3'
    }))
    expect(h.unlink).not.toHaveBeenCalled()

    expect(h.request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      url: root, method: 'POST', data: {
        sha256: bytesToHex(sha256(audio)), totalBytes: 8, contentType: 'audio/mpeg', turnId: 'turn-42', generation: 4
      }
    }))
    expect(h.request).toHaveBeenNthCalledWith(3, expect.objectContaining({
      url: root, method: 'PUT', data: audio.buffer.slice(3),
      header: expect.objectContaining({
        'Upload-Offset': '3', 'X-Chunk-Sha256': bytesToHex(sha256(audio.subarray(3)))
      })
    }))
    expect(h.readFile).toHaveBeenCalledWith(expect.objectContaining({ position: 3, length: 5 }))

    h.request.mockRejectedValueOnce(new Error('offline while stopping speech'))
    let interruptedTurnId = ''
    turns.play(turn => { interruptedTurnId = turn.turnId; turns.markRemote(turn) })
    turns.cancel(true)
    await expect(turns.flushRevocations()).rejects.toThrow('offline')
    const [{ opId, generation }] = h.storage.get('cboard-wechat-turn-revocations-v1') as
      { opId: string; generation: number }[]
    h.request.mockResolvedValueOnce({ statusCode: 200, data: { opId, revoked: true } })
      .mockResolvedValueOnce({ statusCode: 200, data: { uploadOffset: 8 } })
      .mockResolvedValueOnce({
        statusCode: 200, data: { recognitionStatus: 'completed', audioReceipt: 'audio_receipt_42', recognitionResult }
      })

    vi.setSystemTime(Date.now() + 2000)
    h.show()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.request).toHaveBeenNthCalledWith(6, expect.objectContaining({
      url: 'https://api.example.test/gpt/communication/turns/' + interruptedTurnId + '/interrupt',
      method: 'POST', data: { opId, generation }
    }))
    for (const call of [4, 8]) {
      expect(h.request).toHaveBeenNthCalledWith(call, expect.objectContaining({
        url: root + '/commit', method: 'POST',
        header: {
          Authorization: 'Bearer token', 'X-Care-Profile-Id': 'profile-42',
          'X-Care-Funding-Id': 'funding-42', 'Idempotency-Key': 'turn-42'
        }
      }))
    }
    expect(port.results()).toMatchObject([{
      status: 'DONE', audioReceipt: 'audio_receipt_42', result: { text: recognitionResult.text }
    }])
    expect(h.uploadFile).not.toHaveBeenCalled()
    expect(h.unlink).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  }
})

test('a guest uses PCM/WAV directly and cancellation aborts the request without using the outbox', async () => {
  const { taroDialectAudioRecognitionPort: port } = await import('./taroDialectAudioRecognitionPort')
  h.account.id = ''
  h.request.mockClear()
  h.saveFile.mockClear()
  const source = 'wxfile://tmp/guest.pcm'
  const abort = vi.fn()
  let finish!: (response: { statusCode: number; data: unknown }) => void
  const upload = Object.assign(new Promise<{ statusCode: number; data: unknown }>(resolve => {
    finish = resolve
  }), { abort })
  h.request.mockReturnValueOnce(upload)

  try {
    expect(port.provider).toBe('sensevoice')
    h.files.set(source, new Uint8Array([1, 2, 3, 4]).buffer)
    await expect(port.start({ consent: false })).resolves.toMatchObject({ ok: false })
    expect(h.request).not.toHaveBeenCalled()
    const result = port.start({ consent: true })
    expect(h.recorder.start).toHaveBeenLastCalledWith(expect.objectContaining({ sampleRate: 16000, format: 'PCM' }))
    h.stopEvent(source, 4)
    await vi.waitFor(() => expect(h.request).toHaveBeenCalledOnce())
    const [request] = h.request.mock.calls[0]
    expect(request).toMatchObject({
      url: 'https://api.example.test/sensevoice?lang=auto',
      header: { 'Content-Type': 'audio/wav' }
    })
    expect(request.header).not.toHaveProperty('Authorization')
    expect(new DataView(request.data).getUint32(24, true)).toBe(16000)
    expect(h.saveFile).not.toHaveBeenCalled()
    port.cancel()
    expect(abort).toHaveBeenCalledOnce()
    await expect(result).resolves.toMatchObject({ ok: false })
    finish({ statusCode: 200, data: { text: '迟到结果' } })
    await vi.waitFor(() => expect(h.files.has(source)).toBe(false))
  } finally {
    h.account.id = 'account'
  }
})

test('a revoked commit receipt removes the uploaded recording and never retries recognition', async () => {
  vi.useFakeTimers()
  try {
    const { taroDialectAudioRecognitionPort: port } = await import('./taroDialectAudioRecognitionPort')
    const source = 'wxfile://tmp/revoked.mp3'
    const durable = 'wxfile://usr/cboard-asr-turn-revoked.mp3'
    h.files.set(source, new Uint8Array([5, 27, 2, 79]).buffer)
    h.request.mockReset()
      .mockResolvedValueOnce({ statusCode: 200, data: { uploadOffset: 0 } })
      .mockResolvedValueOnce({ statusCode: 200, data: { uploadOffset: 4 } })
      .mockResolvedValueOnce({ statusCode: 200, data: { recognitionStatus: 'revoked' } })
    const result = port.start({ consent: true, turn: { turnId: 'turn-revoked', generation: 7 } })
    h.stopEvent(source, 4)
    await expect(result).resolves.toEqual({ ok: false, message: '本轮录音已撤销。' })
    expect(port.status('turn-revoked')).toBe('DONE')
    expect(port.pending()).toEqual([])
    expect(port.results().map(entry => entry.audioId)).not.toContain('turn-revoked')
    expect(h.files.has(durable)).toBe(false)
    expect(h.unlink).toHaveBeenCalledWith(expect.objectContaining({ filePath: durable }))
    await vi.advanceTimersByTimeAsync(300_000)
    expect(h.request).toHaveBeenCalledTimes(3)
  } finally {
    vi.useRealTimers()
  }
})
