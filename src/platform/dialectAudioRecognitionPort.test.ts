import { describe, expect, test, vi } from 'vitest'

import {
  createDialectAudioRecognitionPort,
  ensureWav16kMonoBuffer,
  parseSenseVoiceDetectedLang,
  DialectRecognitionRequestError,
  parseDialectResponseData,
  type DialectAudioRecorderError,
  type DialectAudioRecorderStopEvent
} from './dialectAudioRecognitionPort'
import {
  normalizeDialectAudioRecognitionResponse,
  type DialectAudioRecognitionResponse
} from '@cboard-communication-core/dialectAudioRecognition'
import { createWechatAudioOutbox, type AudioOutboxEntry } from './wechatAudioOutbox'

function createHarness() {
  let onStop:
    | ((event: DialectAudioRecorderStopEvent) => void)
    | undefined
  let onError:
    | ((error: DialectAudioRecorderError) => void)
    | undefined
  const manager = {
    onStart: vi.fn(),
    onStop: vi.fn(callback => {
      onStop = callback
    }),
    onError: vi.fn(callback => {
      onError = callback
    }),
    offStart: vi.fn(),
    offStop: vi.fn(),
    offError: vi.fn(),
    start: vi.fn(),
    stop: vi.fn()
  }
  const uploadFile = vi.fn(async () => ({
    statusCode: 200,
    data: JSON.stringify({
      text: '我想饮水',
      dialect: 'cantonese',
      engine: '16k_yue',
      provider: 'tencentcloud-asr',
      audioDurationMs: 1260,
      audioStored: false,
      providerProcessing: true
    })
  }))
  const unlinkFile = vi.fn(async (_path: string) => {})
  const saveFile = vi.fn(async (_temp: string, _saved: string) => {})
  const uploadChunk = vi.fn(async (entry: AudioOutboxEntry<DialectAudioRecognitionResponse>, data: ArrayBuffer) => ({
    statusCode: 200, uploadOffset: entry.uploadOffset + data.byteLength
  }))
  let entries: AudioOutboxEntry<DialectAudioRecognitionResponse>[] = []
  const outbox = createWechatAudioOutbox<DialectAudioRecognitionResponse>({
    getAccountScope: () => 'acct',
    load: () => entries,
    save: value => { entries = structuredClone(value) },
    createId: () => 'audio-1',
    pathFor: () => 'wxfile://usr/saved.mp3',
    saveFile,
    fileExists: async () => saveFile.mock.calls.length > 0,
    sha256: async () => 'hash',
    readFile: async (_path, _offset, length) => new ArrayBuffer(length),
    unlink: unlinkFile,
    upload: uploadChunk,
    recognize: async () => {
      const result = await uploadFile()
      if (result.statusCode >= 300) throw new DialectRecognitionRequestError(result.statusCode, result.data)
      const value = normalizeDialectAudioRecognitionResponse(parseDialectResponseData(result.data) || {})
      if (!value) throw new Error('Invalid test response')
      return { result: value }
    },
    now: () => 1000
  })
  const getRecorderManager = vi.fn(() => manager)
  const getFileSize = vi.fn(async () => 4096)
  const port = createDialectAudioRecognitionPort({
    apiBaseUrl: 'https://api.example.test/',
    getAuthToken: () => 'session-token',
    getRecorderManager,
    getFileSize,
    getAccountScope: () => 'acct',
    outbox,
    unlinkFile,
    setTimer: setTimeout,
    clearTimer: clearTimeout,
    cancelCleanupDelayMs: 10
  })

  return {
    port,
    manager,
    getRecorderManager,
    getFileSize,
    uploadFile,
    saveFile,
    uploadChunk,
    entries: () => entries,
    unlinkFile,
    finish: (event: DialectAudioRecorderStopEvent) => onStop?.(event),
    fail: () => onError?.({ errMsg: 'record failed' })
  }
}

describe('dialect audio recognition port', () => {
  test('requires one-time consent before opening the microphone', async () => {
    const harness = createHarness()

    await expect(
      harness.port.start({ consent: false })
    ).resolves.toEqual({
      ok: false,
      message: expect.stringContaining('先同意')
    })
    expect(harness.getRecorderManager).not.toHaveBeenCalled()
    expect(harness.uploadFile).not.toHaveBeenCalled()
  })

  test('records a bounded MP3 and returns source text without local matching', async () => {
    const harness = createHarness()
    const result = harness.port.start({ consent: true })

    expect(harness.manager.start).toHaveBeenCalledWith({
      duration: 30_000,
      sampleRate: 16000,
      numberOfChannels: 1,
      encodeBitRate: 48000,
      format: 'mp3'
    })
    harness.port.stop()
    expect(harness.manager.stop).toHaveBeenCalledOnce()
    harness.finish({
      tempFilePath: 'wxfile://caregiver.mp3',
      duration: 1250,
      fileSize: 4096
    })

    await expect(result).resolves.toEqual({
      ok: true,
      message: '粤语识别原文已返回，请人工确认。',
      audioId: 'audio-1',
      value: {
        text: '我想饮水',
        dialect: 'cantonese',
        engine: '16k_yue',
        provider: 'tencentcloud-asr',
        audioDurationMs: 1260,
        audioStored: false,
        providerProcessing: true
      }
    })
    expect(harness.getFileSize).not.toHaveBeenCalled()
    expect(harness.saveFile).toHaveBeenCalledWith('wxfile://caregiver.mp3', 'wxfile://usr/saved.mp3')
    expect(harness.uploadChunk).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: 'wxfile://usr/saved.mp3', sha256: 'hash', uploadOffset: 0 }),
      expect.any(ArrayBuffer)
    )
    expect(harness.unlinkFile).toHaveBeenCalledWith('wxfile://usr/saved.mp3')
  })

  test('accepts the Volcengine bigmodel response through the same review flow', async () => {
    const harness = createHarness()
    harness.uploadFile.mockResolvedValueOnce({
      statusCode: 200,
      data: JSON.stringify({
        text: '我想饮水',
        dialect: 'cantonese',
        engine: 'bigmodel',
        provider: 'volcengine-bigasr',
        audioDurationMs: 980,
        audioStored: false,
        providerProcessing: true
      })
    })
    const result = harness.port.start({ consent: true })

    harness.finish({
      tempFilePath: 'wxfile://caregiver.mp3',
      duration: 970,
      fileSize: 4096
    })

    await expect(result).resolves.toEqual({
      ok: true,
      message: '粤语识别原文已返回，请人工确认。',
      audioId: 'audio-1',
      value: {
        text: '我想饮水',
        dialect: 'cantonese',
        engine: 'bigmodel',
        provider: 'volcengine-bigasr',
        audioDurationMs: 980,
        audioStored: false,
        providerProcessing: true
      }
    })
  })

  test('rejects an oversized recording before upload and removes it', async () => {
    const harness = createHarness()
    const result = harness.port.start({ consent: true })

    harness.finish({
      tempFilePath: 'wxfile://large.mp3',
      duration: 30_000,
      fileSize: 3 * 1024 * 1024 + 1
    })

    await expect(result).resolves.toEqual({
      ok: false,
      message: '粤语录音不能超过 3 MiB。'
    })
    expect(harness.uploadFile).not.toHaveBeenCalled()
    expect(harness.unlinkFile).toHaveBeenCalledWith(
      'wxfile://large.mp3'
    )
  })

  test('maps an unconfigured provider response to a caregiver message', async () => {
    const harness = createHarness()
    harness.uploadFile.mockResolvedValueOnce({
      statusCode: 503,
      data: '{}'
    })
    const result = harness.port.start({ consent: true })

    harness.finish({
      tempFilePath: 'wxfile://caregiver.mp3',
      duration: 800,
      fileSize: 2048
    })

    await expect(result).resolves.toEqual({
      ok: false,
      message: '服务端尚未配置粤语录音识别，请继续手工输入。'
    })
  })

  test('keeps the saved audio and upload offset when recognition fails', async () => {
    const harness = createHarness()
    harness.uploadFile.mockRejectedValueOnce(new Error('offline'))
    const result = harness.port.start({ consent: true })
    harness.finish({ tempFilePath: 'wxfile://caregiver.mp3', duration: 800, fileSize: 2048 })

    await expect(result).resolves.toMatchObject({ ok: false })
    expect(harness.unlinkFile).not.toHaveBeenCalled()
    expect(harness.entries()).toEqual([expect.objectContaining({
      audioId: 'audio-1', accountScope: 'acct', filePath: 'wxfile://usr/saved.mp3',
      totalBytes: 2048, sha256: 'hash', status: 'RETRY_WAIT', uploadOffset: 2048, retryAt: 3000
    })])
  })

  test('keeps manual input available after the monthly quota is used', async () => {
    const harness = createHarness()
    harness.uploadFile.mockResolvedValueOnce({
      statusCode: 429,
      data: JSON.stringify({
        error: { code: 'COMMUNICATION_MONTHLY_QUOTA_EXCEEDED' }
      })
    })
    const result = harness.port.start({ consent: true })

    harness.finish({
      tempFilePath: 'wxfile://caregiver.mp3',
      duration: 800,
      fileSize: 2048
    })

    await expect(result).resolves.toEqual({
      ok: false,
      message: expect.stringContaining('本月增强服务额度已用完')
    })
    await expect(result).resolves.toEqual({
      ok: false,
      message: expect.stringContaining('手工输入')
    })
  })

  test('settles cancellation and ignores the later recorder result', async () => {
    const harness = createHarness()
    const result = harness.port.start({ consent: true })

    harness.port.cancel()
    await expect(result).resolves.toEqual({
      ok: false,
      message: '粤语录音识别已取消。'
    })
    expect(harness.manager.stop).toHaveBeenCalledOnce()

    harness.finish({
      tempFilePath: 'wxfile://cancelled.mp3',
      duration: 500,
      fileSize: 1024
    })
    await vi.waitFor(() => {
      expect(harness.unlinkFile).toHaveBeenCalledWith(
        'wxfile://cancelled.mp3'
      )
    })
    expect(harness.uploadFile).not.toHaveBeenCalled()
  })

  test('reports microphone errors without attempting an upload', async () => {
    const harness = createHarness()
    const result = harness.port.start({ consent: true })

    harness.fail()

    await expect(result).resolves.toEqual({
      ok: false,
      message: '粤语录音失败，请检查麦克风权限后重试。'
    })
    expect(harness.uploadFile).not.toHaveBeenCalled()
  })

  test('sensevoice mode records 16kHz PCM, wraps RIFF WAV header, and posts to /sensevoice?lang=auto without login (Cantonese)', async () => {
    let onStop: ((event: DialectAudioRecorderStopEvent) => void) | undefined
    const manager = {
      onStart: vi.fn(),
      onStop: vi.fn(cb => {
        onStop = cb
      }),
      onError: vi.fn(),
      offStart: vi.fn(),
      offStop: vi.fn(),
      offError: vi.fn(),
      start: vi.fn(),
      stop: vi.fn()
    }
    const pcm = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer
    const readFileArrayBuffer = vi.fn(async () => pcm)
    const requestBinary = vi.fn(async () => ({
      statusCode: 200,
      data: {
        text: '我唔舒服，想飲水',
        raw: '<|yue|><|NEUTRAL|><|Speech|>我唔舒服，想飲水',
        duration: 1.4,
        cost_ms: 420
      }
    }))
    const unlinkFile = vi.fn(async () => {})
    const port = createDialectAudioRecognitionPort({
      provider: 'sensevoice',
      apiBaseUrl: 'https://app.tuyujia.com.cn/api/',
      getAuthToken: () => '',
      getRecorderManager: () => manager,
      getFileSize: async () => 8,
      readFileArrayBuffer,
      requestBinary,
      unlinkFile,
      setTimer: setTimeout,
      clearTimer: clearTimeout,
      cancelCleanupDelayMs: 10
    })

    expect(port.provider).toBe('sensevoice')
    const task = port.start({ consent: true })
    expect(manager.start).toHaveBeenCalledWith({
      duration: 14_000,
      sampleRate: 16000,
      numberOfChannels: 1,
      encodeBitRate: 48000,
      format: 'PCM'
    })
    onStop?.({ tempFilePath: 'wxfile://yue.pcm', duration: 1400, fileSize: 8 })

    await expect(task).resolves.toEqual({
      ok: true,
      message: '语音识别原文已返回，请人工确认。',
      detectedLang: 'yue',
      value: {
        text: '我唔舒服，想飲水',
        dialect: 'cantonese',
        engine: 'sensevoice-small',
        provider: 'sensevoice',
        audioDurationMs: 1400,
        audioStored: false,
        providerProcessing: true
      }
    })
    expect(requestBinary).toHaveBeenCalledTimes(1)
    const sent = requestBinary.mock.calls[0][0]
    expect(sent.url).toBe('https://app.tuyujia.com.cn/api/sensevoice?lang=auto')
    expect(sent.header).toEqual({ 'Content-Type': 'audio/wav' })
    expect(sent.data.byteLength).toBe(44 + 8)
    const headerAscii = String.fromCharCode(...new Uint8Array(sent.data, 0, 12))
    expect(headerAscii.startsWith('RIFF')).toBe(true)
    expect(headerAscii.slice(8, 12)).toBe('WAVE')
    expect(unlinkFile).toHaveBeenCalledWith('wxfile://yue.pcm')
  })

  test('sensevoice mode parses <|zh|> Mandarin and unknown tags into detectedLang while preserving shared response schema', async () => {
    let onStop: ((event: DialectAudioRecorderStopEvent) => void) | undefined
    const manager = {
      onStart: vi.fn(),
      onStop: vi.fn(cb => {
        onStop = cb
      }),
      onError: vi.fn(),
      offStart: vi.fn(),
      offStop: vi.fn(),
      offError: vi.fn(),
      start: vi.fn(),
      stop: vi.fn()
    }
    const requestBinary = vi.fn(async () => ({
      statusCode: 200,
      data: {
        text: '我想喝水',
        raw: '<|zh|><|NEUTRAL|><|Speech|>我想喝水',
        duration: 1.1,
        cost_ms: 210
      }
    }))
    const unlinkFile = vi.fn(async () => {})
    const port = createDialectAudioRecognitionPort({
      provider: 'sensevoice',
      apiBaseUrl: 'https://app.tuyujia.com.cn/api',
      getAuthToken: () => '',
      getRecorderManager: () => manager,
      getFileSize: async () => 16,
      readFileArrayBuffer: async () => new Uint8Array(16).buffer,
      requestBinary,
      unlinkFile,
      setTimer: setTimeout,
      clearTimer: clearTimeout,
      cancelCleanupDelayMs: 10
    })

    const zhTask = port.start({ consent: true })
    onStop?.({ tempFilePath: 'wxfile://zh.pcm', duration: 1100, fileSize: 16 })

    await expect(zhTask).resolves.toEqual({
      ok: true,
      message: '语音识别原文已返回，请人工确认。',
      detectedLang: 'zh',
      value: {
        text: '我想喝水',
        dialect: 'cantonese',
        engine: 'sensevoice-small',
        provider: 'sensevoice',
        audioDurationMs: 1100,
        audioStored: false,
        providerProcessing: true
      }
    })
    expect(requestBinary.mock.calls[0][0].url).toBe(
      'https://app.tuyujia.com.cn/api/sensevoice?lang=auto'
    )
    expect(unlinkFile).toHaveBeenCalledWith('wxfile://zh.pcm')

    expect(parseSenseVoiceDetectedLang('<|yue|>想飲水')).toBe('yue')
    expect(parseSenseVoiceDetectedLang('<|zh|>我想喝水')).toBe('zh')
    expect(parseSenseVoiceDetectedLang('<|en|>hello')).toBe('auto')
    expect(parseSenseVoiceDetectedLang(undefined)).toBe('auto')
  })

  test('ensureWav16kMonoBuffer preserves existing RIFF WAV buffers untouched', () => {
    const wrapped = ensureWav16kMonoBuffer(new Uint8Array([9, 8, 7, 6]).buffer)
    expect(wrapped.byteLength).toBe(48)
    const second = ensureWav16kMonoBuffer(wrapped)
    expect(second).toBe(wrapped)
    expect(second.byteLength).toBe(48)
  })

  test('sensevoice mode rejects audio longer than 15s and maps empty transcript to retry prompt', async () => {
    let onStop: ((event: DialectAudioRecorderStopEvent) => void) | undefined
    const manager = {
      onStart: vi.fn(),
      onStop: vi.fn(cb => {
        onStop = cb
      }),
      onError: vi.fn(),
      offStart: vi.fn(),
      offStop: vi.fn(),
      offError: vi.fn(),
      start: vi.fn(),
      stop: vi.fn()
    }
    const requestBinary = vi.fn(async () => ({
      statusCode: 200,
      data: { text: '   ', duration: 0.6 }
    }))
    const unlinkFile = vi.fn(async () => {})
    const port = createDialectAudioRecognitionPort({
      provider: 'sensevoice',
      apiBaseUrl: 'https://app.tuyujia.com.cn/api',
      getAuthToken: () => '',
      getRecorderManager: () => manager,
      getFileSize: async () => 64,
      readFileArrayBuffer: async () => new Uint8Array(64).buffer,
      requestBinary,
      unlinkFile,
      setTimer: setTimeout,
      clearTimer: clearTimeout,
      cancelCleanupDelayMs: 10
    })

    const longTask = port.start({ consent: true })
    onStop?.({ tempFilePath: 'wxfile://too-long.pcm', duration: 15_500, fileSize: 64 })
    await expect(longTask).resolves.toEqual({
      ok: false,
      message: '单段录音请控制在 15 秒以内，请重新录制。'
    })
    expect(requestBinary).not.toHaveBeenCalled()
    expect(unlinkFile).toHaveBeenCalledWith('wxfile://too-long.pcm')

    const emptyTask = port.start({ consent: true })
    onStop?.({ tempFilePath: 'wxfile://quiet.pcm', duration: 600, fileSize: 64 })
    await expect(emptyTask).resolves.toEqual({
      ok: false,
      message: '没有识别到语音，请靠近麦克风重试。'
    })
    expect(unlinkFile).toHaveBeenCalledWith('wxfile://quiet.pcm')
  })
})
