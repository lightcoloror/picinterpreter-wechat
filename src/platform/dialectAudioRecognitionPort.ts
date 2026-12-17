import {
  MAX_DIALECT_AUDIO_DURATION_MS,
  normalizeDialectAudioRecognitionResponse,
  validateDialectAudioFile,
  type DialectAudioRecognitionResponse
} from '@cboard-communication-core/dialectAudioRecognition'
import { getCommunicationEnhancementLimitMessage } from './communicationEnhancementError'
import type { createWechatAudioOutbox } from './wechatAudioOutbox'

export type DetectedSpeechLanguage = 'yue' | 'zh' | 'auto'

export interface DialectAudioRecognitionResult {
  ok: boolean
  message: string
  value?: DialectAudioRecognitionResponse
  detectedLang?: DetectedSpeechLanguage
  audioId?: string
}

export interface DialectAudioRecorderStopEvent {
  tempFilePath?: string
  duration?: number
  fileSize?: number
}

export interface DialectAudioRecorderError {
  errMsg?: string
}

export type DialectAudioProviderMode = 'cboard-api' | 'sensevoice'

export interface DialectAudioRecorderManager {
  onStart(callback: () => void): void
  onStop(callback: (event: DialectAudioRecorderStopEvent) => void): void
  onError(callback: (error: DialectAudioRecorderError) => void): void
  offStart?(callback: () => void): void
  offStop?(callback: (event: DialectAudioRecorderStopEvent) => void): void
  offError?(callback: (error: DialectAudioRecorderError) => void): void
  start(options: {
    duration: number
    sampleRate: 16000
    numberOfChannels: 1
    encodeBitRate: 48000
    format: 'mp3' | 'PCM' | 'wav'
  }): void
  stop(): void
}

interface DialectAudioRecognitionDependencies {
  provider?: DialectAudioProviderMode | (() => DialectAudioProviderMode)
  apiBaseUrl: string
  getAuthToken: () => string
  getRecorderManager: () => DialectAudioRecorderManager
  getFileSize: (filePath: string) => Promise<number>
  readFileArrayBuffer?: (filePath: string) => Promise<ArrayBuffer>
  requestBinary?: (options: {
    url: string
    data: ArrayBuffer
    header: Record<string, string>
    timeout: number
  }) => PromiseLike<{ statusCode: number; data: unknown }> & { abort?: () => void }
  getAccountScope?: () => string
  outbox?: ReturnType<typeof createWechatAudioOutbox<DialectAudioRecognitionResponse>>
  unlinkFile: (filePath: string) => Promise<void>
  setTimer: (
    callback: () => void,
    delay: number
  ) => ReturnType<typeof setTimeout>
  clearTimer: (timer: ReturnType<typeof setTimeout>) => void
  cancelCleanupDelayMs: number
}

interface ActiveRequest {
  generation: number
  manager: DialectAudioRecorderManager
  resolve: (result: DialectAudioRecognitionResult) => void
  settled: boolean
  provider: DialectAudioProviderMode
  abortUpload?: () => void
  cancelled: boolean
  stopping: boolean
  phase: 'recording' | 'uploading'
  cancelTimer: ReturnType<typeof setTimeout> | null
  handleStart: () => void
  handleStop: (event: DialectAudioRecorderStopEvent) => void
  handleError: (error: DialectAudioRecorderError) => void
}

export interface DialectAudioRecognitionPort {
  readonly configured: boolean
  readonly provider: DialectAudioProviderMode
  start(options: {
    consent: boolean
    turn?: { turnId: string; generation: number }
  }): Promise<DialectAudioRecognitionResult>
  stop(): void
  cancel(): void
}

const RECORDING_DURATION_MS = 30_000
const SENSEVOICE_RECORDING_DURATION_MS = 14_000
const SENSEVOICE_MAX_DURATION_MS = 15_000
const SENSEVOICE_SAMPLE_RATE = 16000
const UPLOAD_TIMEOUT_MS = 45_000

function isWavBuffer(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 44 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x41 && // A
    bytes[10] === 0x56 && // V
    bytes[11] === 0x45 // E
  )
}

export function ensureWav16kMonoBuffer(input: ArrayBuffer): ArrayBuffer {
  const source = new Uint8Array(input)
  if (isWavBuffer(source)) return input

  const dataLength = source.byteLength
  const buffer = new ArrayBuffer(44 + dataLength)
  const view = new DataView(buffer)
  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i))
    }
  }

  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataLength, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM fmt chunk size
  view.setUint16(20, 1, true) // PCM format
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, SENSEVOICE_SAMPLE_RATE, true)
  view.setUint32(28, SENSEVOICE_SAMPLE_RATE * 2, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  writeAscii(36, 'data')
  view.setUint32(40, dataLength, true)
  new Uint8Array(buffer, 44).set(source)
  return buffer
}

function normalizeBaseUrl(value: string) {
  return String(value || '').trim().replace(/\/+$/, '')
}

function hasHttpOrigin(value: string) {
  return /^https?:\/\/[^/]+/i.test(value)
}

export function parseDialectResponseData(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  if (typeof value !== 'string') return null
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch (error) {
    return null
  }
}

export function parseSenseVoiceDetectedLang(
  raw: unknown
): DetectedSpeechLanguage {
  const text = String(raw || '')
  if (/<\|yue\|>/i.test(text)) return 'yue'
  if (/<\|zh\|>/i.test(text)) return 'zh'
  return 'auto'
}

function getDialectRecognitionErrorMessage(
  statusCode: number,
  responseData: unknown,
  provider: DialectAudioProviderMode = 'cboard-api'
) {
  const isSenseVoice = provider === 'sensevoice'
  const limitMessage = getCommunicationEnhancementLimitMessage(
    statusCode,
    responseData,
    '请继续手工输入，或稍后重试录音识别。'
  )
  if (limitMessage) return limitMessage
  if (statusCode === 401 || statusCode === 403) {
    return isSenseVoice
      ? '登录已失效，请重新登录后使用语音识别。'
      : '登录已失效，请重新登录后使用粤语录音识别。'
  }
  if (statusCode === 413) {
    return isSenseVoice ? '录音不能超过 3 MiB。' : '粤语录音不能超过 3 MiB。'
  }
  if (statusCode === 415) return '录音格式无效，请重新录制。'
  if (statusCode === 422) {
    return isSenseVoice
      ? '没有识别到语音，请靠近麦克风重试。'
      : '没有识别到粤语，请靠近麦克风重试。'
  }
  if (statusCode === 503) {
    return isSenseVoice
      ? '服务端尚未配置语音识别，请继续手工输入。'
      : '服务端尚未配置粤语录音识别，请继续手工输入。'
  }
  return isSenseVoice
    ? '语音识别暂时不可用，请继续手工输入。'
    : '粤语录音识别暂时不可用，请继续手工输入。'
}

export class DialectRecognitionRequestError extends Error {
  constructor(readonly statusCode: number, readonly data: unknown) {
    super('Dialect recognition request failed')
  }
}

export function createDialectAudioRecognitionPort(
  dependencies: DialectAudioRecognitionDependencies
): DialectAudioRecognitionPort {
  const currentProvider = () => typeof dependencies.provider === 'function'
    ? dependencies.provider()
    : dependencies.provider ?? 'cboard-api'
  const apiBaseUrl = normalizeBaseUrl(dependencies.apiBaseUrl)
  const isConfigured = (provider: DialectAudioProviderMode) => hasHttpOrigin(apiBaseUrl) &&
    (provider === 'sensevoice'
      ? Boolean(dependencies.readFileArrayBuffer && dependencies.requestBinary)
      : Boolean(dependencies.outbox && dependencies.getAccountScope))
  let generation = 0
  let active: ActiveRequest | null = null

  const safeUnlink = async (filePath: string) => {
    if (!filePath) return
    try {
      await dependencies.unlinkFile(filePath)
    } catch (error) {
      // Temporary recorder cleanup must not overwrite the recognition result.
    }
  }

  const detachListeners = (request: ActiveRequest) => {
    if (typeof request.manager.offStart === 'function') {
      request.manager.offStart(request.handleStart)
    }
    if (typeof request.manager.offStop === 'function') {
      request.manager.offStop(request.handleStop)
    }
    if (typeof request.manager.offError === 'function') {
      request.manager.offError(request.handleError)
    }
  }

  const clearActive = (request: ActiveRequest) => {
    if (request.cancelTimer) {
      dependencies.clearTimer(request.cancelTimer)
      request.cancelTimer = null
    }
    detachListeners(request)
    if (active === request) active = null
  }

  const settle = (
    request: ActiveRequest,
    result: DialectAudioRecognitionResult
  ) => {
    if (request.settled) return
    request.settled = true
    request.resolve(result)
  }

  const cancel = () => {
    const request = active
    if (!request || request.cancelled) return

    request.cancelled = true
    settle(request, {
      ok: false,
      message: request.provider === 'sensevoice' ? '语音识别已取消。' : '粤语录音识别已取消。'
    })

    if (request.phase === 'uploading') {
      try { request.abortUpload?.() } finally { clearActive(request) }
      return
    }
    if (request.phase === 'recording') {
      try {
        if (!request.stopping) request.manager.stop()
        if (active !== request || request.phase !== 'recording') return
        request.cancelTimer = dependencies.setTimer(
          () => clearActive(request),
          dependencies.cancelCleanupDelayMs
        )
      } catch (error) {
        clearActive(request)
      }
    }
  }

  return {
    get configured() { return isConfigured(currentProvider()) },
    get provider() { return currentProvider() },

    start({ consent, turn }) {
      const provider = currentProvider()
      const isSenseVoice = provider === 'sensevoice'
      if (!consent) {
        return Promise.resolve({
          ok: false,
          message: '请先同意本次录音发送到服务端和外部语音提供方。'
        })
      }
      if (!isConfigured(provider)) {
        return Promise.resolve({
          ok: false,
          message: isSenseVoice
            ? '语音识别服务尚未配置，请继续手工输入。'
            : '粤语录音识别服务尚未配置，请继续手工输入。'
        })
      }
      const token = String(dependencies.getAuthToken() || '').trim()
      const accountScope = dependencies.getAccountScope?.() || ''
      if (!isSenseVoice && (!token || !accountScope)) {
        return Promise.resolve({
          ok: false,
          message: '登录后可使用粤语录音识别，当前仍可手工输入。'
        })
      }
      if (active) {
        return Promise.resolve({
          ok: false,
          message: isSenseVoice
            ? '上一段录音仍在结束，请稍后再试。'
            : '上一段粤语录音仍在结束，请稍后再试。'
        })
      }

      let manager: DialectAudioRecorderManager
      try {
        manager = dependencies.getRecorderManager()
      } catch (error) {
        return Promise.resolve({
          ok: false,
          message: '无法打开麦克风，请检查权限后重试。'
        })
      }

      generation += 1
      const requestGeneration = generation

      return new Promise(resolve => {
        const handleStart = () => {}
        let request: ActiveRequest

        const handleStop = (event: DialectAudioRecorderStopEvent) => {
          void (async () => {
            const filePath = String(event.tempFilePath || '').trim()
            if (active !== request || request.phase !== 'recording') return
            request.phase = 'uploading'
            if (request.cancelled || request.generation !== generation) {
              await safeUnlink(filePath)
              clearActive(request)
              return
            }

            const isCurrent = () => active === request && !request.cancelled &&
              request.generation === generation && (dependencies.getAccountScope?.() || '') === accountScope
            let queued = false
            try {
              const maxDurationMs =
                isSenseVoice
                  ? SENSEVOICE_MAX_DURATION_MS
                  : MAX_DIALECT_AUDIO_DURATION_MS
              const duration = Number(event.duration)
              if (
                Number.isFinite(duration) &&
                (duration < 0 || duration > maxDurationMs)
              ) {
                settle(request, {
                  ok: false,
                  message:
                    isSenseVoice
                      ? '单段录音请控制在 15 秒以内，请重新录制。'
                      : '录音时长无效，请重新录制。'
                })
                return
              }

              let fileSize = Number(event.fileSize)
              if (!Number.isFinite(fileSize) || fileSize <= 0) {
                fileSize = await dependencies.getFileSize(filePath)
              }
              const validation = validateDialectAudioFile({
                type: isSenseVoice ? 'audio/wav' : 'audio/mpeg',
                size: fileSize
              })
              if (!isCurrent()) return
              if (!filePath || !validation.valid) {
                settle(request, {
                  ok: false,
                  message:
                    validation.message ||
                    (isSenseVoice
                      ? '没有读取到有效的语音录音。'
                      : '没有读取到有效的粤语录音。')
                })
                return
              }

              if (!isSenseVoice) {
                const audioId = dependencies.outbox!.enqueue(accountScope, filePath, fileSize, turn)
                queued = true
                const value = await dependencies.outbox!.run(audioId)
                if (!isCurrent()) return
                const status = dependencies.outbox!.status(audioId)
                settle(request, value
                  ? { ok: true, message: '粤语识别原文已返回，请人工确认。', value, audioId }
                  : status === 'DONE' || status === 'GC_PENDING'
                  ? { ok: false, message: '本轮录音已撤销。' }
                  : { ok: false, message: '录音已保存，将在可连接时重试。' })
                return
              }

              const rawAudio = await dependencies.readFileArrayBuffer!(filePath)
              if (!isCurrent()) return
              const wavBuffer = ensureWav16kMonoBuffer(rawAudio)
              const wavValidation = validateDialectAudioFile({ type: 'audio/wav', size: wavBuffer.byteLength })
              if (!wavValidation.valid) {
                settle(request, { ok: false, message: wavValidation.message || '没有读取到有效的语音录音。' })
                return
              }

              const upload = dependencies.requestBinary!({
                url: apiBaseUrl + '/sensevoice?lang=auto',
                data: wavBuffer,
                header: { 'Content-Type': 'audio/wav' },
                timeout: UPLOAD_TIMEOUT_MS
              })
              request.abortUpload = upload.abort?.bind(upload)
              const response = await upload
              if (!isCurrent()) return
              if (response.statusCode < 200 || response.statusCode >= 300) {
                settle(request, {
                  ok: false,
                  message: getDialectRecognitionErrorMessage(response.statusCode, response.data, provider)
                })
                return
              }

              const payload = parseDialectResponseData(response.data)
              const text = String(payload?.text || '').trim()
              if (!text) {
                settle(request, { ok: false, message: '没有识别到语音，请靠近麦克风重试。' })
                return
              }
              const serverDurationSec = Number(payload?.duration)
              const audioDurationMs = Number.isFinite(serverDurationSec) && serverDurationSec > 0
                ? Math.round(serverDurationSec * 1000)
                : Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0
              const value = normalizeDialectAudioRecognitionResponse({
                text, dialect: 'cantonese', engine: 'sensevoice-small', provider: 'sensevoice',
                audioDurationMs, audioStored: false, providerProcessing: true
              })
              settle(request, value
                ? { ok: true, message: '语音识别原文已返回，请人工确认。', value,
                    detectedLang: parseSenseVoiceDetectedLang(payload?.raw) }
                : { ok: false, message: '服务端返回的语音识别结果无效，请继续手工输入。' })
            } catch (error) {
              if (isCurrent()) settle(request, {
                ok: false,
                message: error instanceof DialectRecognitionRequestError
                  ? getDialectRecognitionErrorMessage(error.statusCode, error.data, provider)
                  : isSenseVoice
                    ? '录音读取或上传失败，请检查网络后重试。'
                    : '粤语录音保存或识别失败，请检查存储空间或网络。'
              })
            } finally {
              if (!queued) await safeUnlink(filePath)
              if (!request.settled) settle(request, { ok: false, message: '粤语录音识别已取消。' })
              clearActive(request)
            }
          })()
        }

        const handleError = () => {
          if (active !== request || request.phase !== 'recording') return
          settle(request, {
            ok: false,
            message: isSenseVoice
              ? '语音录音失败，请检查麦克风权限后重试。'
              : '粤语录音失败，请检查麦克风权限后重试。'
          })
          clearActive(request)
        }

        request = {
          generation: requestGeneration,
          manager,
          resolve,
          settled: false,
          provider,
          cancelled: false,
          stopping: false,
          phase: 'recording',
          cancelTimer: null,
          handleStart,
          handleStop,
          handleError
        }
        active = request
        manager.onStart(handleStart)
        manager.onStop(handleStop)
        manager.onError(handleError)

        try {
          manager.start(
            isSenseVoice
              ? {
                  duration: SENSEVOICE_RECORDING_DURATION_MS,
                  sampleRate: SENSEVOICE_SAMPLE_RATE,
                  numberOfChannels: 1,
                  encodeBitRate: 48000,
                  format: 'PCM'
                }
              : {
                  duration: RECORDING_DURATION_MS,
                  sampleRate: 16000,
                  numberOfChannels: 1,
                  encodeBitRate: 48000,
                  format: 'mp3'
                }
          )
        } catch (error) {
          settle(request, {
            ok: false,
            message: isSenseVoice
              ? '无法开始录音，请检查麦克风权限后重试。'
              : '无法开始粤语录音，请检查麦克风权限后重试。'
          })
          clearActive(request)
        }
      })
    },

    stop() {
      const request = active
      if (
        !request ||
        request.cancelled ||
        request.stopping ||
        request.phase !== 'recording'
      ) {
        return
      }
      request.stopping = true
      try {
        request.manager.stop()
      } catch (error) {
        settle(request, {
          ok: false,
          message: request.provider === 'sensevoice'
            ? '无法结束录音，请重新录制。'
            : '无法结束粤语录音，请重新录制。'
        })
        clearActive(request)
      }
    },

    cancel
  }
}
