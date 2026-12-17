import {
  MAX_DIALECT_AUDIO_DURATION_MS,
  normalizeDialectAudioRecognitionResponse,
  validateDialectAudioFile,
  type DialectAudioRecognitionResponse
} from '@cboard-communication-core/dialectAudioRecognition'
import { getCommunicationEnhancementLimitMessage } from './communicationEnhancementError'

export type DetectedSpeechLanguage = 'yue' | 'zh' | 'auto'

export interface DialectAudioRecognitionResult {
  ok: boolean
  message: string
  value?: DialectAudioRecognitionResponse
  detectedLang?: DetectedSpeechLanguage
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
  provider?: DialectAudioProviderMode
  apiBaseUrl: string
  getAuthToken: () => string
  getRecorderManager: () => DialectAudioRecorderManager
  getFileSize: (filePath: string) => Promise<number>
  uploadFile: (options: {
    url: string
    filePath: string
    name: 'audio'
    header: Record<string, string>
    timeout: number
  }) => Promise<{ statusCode: number; data: unknown }>
  readFileArrayBuffer?: (filePath: string) => Promise<ArrayBuffer>
  requestBinary?: (options: {
    url: string
    data: ArrayBuffer
    header: Record<string, string>
    timeout: number
  }) => Promise<{ statusCode: number; data: unknown }>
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
  cancelled: boolean
  stopping: boolean
  phase: 'recording' | 'uploading'
  tempFilePath: string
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

function parseResponseData(value: unknown): Record<string, unknown> | null {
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

function getErrorMessage(
  statusCode: number,
  responseData: unknown,
  provider: DialectAudioProviderMode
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

export function createDialectAudioRecognitionPort(
  dependencies: DialectAudioRecognitionDependencies
): DialectAudioRecognitionPort {
  const provider: DialectAudioProviderMode =
    dependencies.provider === 'sensevoice' ? 'sensevoice' : 'cboard-api'
  const apiBaseUrl = normalizeBaseUrl(dependencies.apiBaseUrl)
  const configured =
    hasHttpOrigin(apiBaseUrl) &&
    (provider === 'cboard-api' ||
      Boolean(dependencies.readFileArrayBuffer && dependencies.requestBinary))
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

  const isSenseVoice = provider === 'sensevoice'

  const cancel = () => {
    const request = active
    if (!request || request.cancelled) return

    request.cancelled = true
    settle(request, {
      ok: false,
      message: isSenseVoice ? '语音识别已取消。' : '粤语录音识别已取消。'
    })

    if (request.phase === 'recording') {
      try {
        request.manager.stop()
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
    configured,
    provider,

    start({ consent }) {
      if (!consent) {
        return Promise.resolve({
          ok: false,
          message: '请先同意本次录音发送到服务端和外部语音提供方。'
        })
      }
      if (!configured) {
        return Promise.resolve({
          ok: false,
          message: isSenseVoice
            ? '语音识别服务尚未配置，请继续手工输入。'
            : '粤语录音识别服务尚未配置，请继续手工输入。'
        })
      }
      const token = String(dependencies.getAuthToken() || '').trim()
      if (provider === 'cboard-api' && !token) {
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
            request.tempFilePath = filePath
            request.phase = 'uploading'
            if (request.cancelTimer) {
              dependencies.clearTimer(request.cancelTimer)
              request.cancelTimer = null
            }

            if (
              request.cancelled ||
              active !== request ||
              request.generation !== requestGeneration
            ) {
              await safeUnlink(filePath)
              clearActive(request)
              return
            }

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

              let response: { statusCode: number; data: unknown }
              if (isSenseVoice) {
                const rawAudio = await dependencies.readFileArrayBuffer!(
                  filePath
                )
                const wavBuffer = ensureWav16kMonoBuffer(rawAudio)
                const wavValidation = validateDialectAudioFile({
                  type: 'audio/wav',
                  size: wavBuffer.byteLength
                })
                if (!wavValidation.valid) {
                  settle(request, {
                    ok: false,
                    message:
                      wavValidation.message || '没有读取到有效的语音录音。'
                  })
                  return
                }
                response = await dependencies.requestBinary!({
                  url: apiBaseUrl + '/sensevoice?lang=auto',
                  data: wavBuffer,
                  header: {
                    'Content-Type': 'audio/wav'
                  },
                  timeout: UPLOAD_TIMEOUT_MS
                })
              } else {
                response = await dependencies.uploadFile({
                  url: apiBaseUrl + '/gpt/communication/dialect-asr',
                  filePath,
                  name: 'audio',
                  header: {
                    Authorization: `Bearer ${token}`
                  },
                  timeout: UPLOAD_TIMEOUT_MS
                })
              }
              if (
                request.cancelled ||
                active !== request ||
                request.generation !== requestGeneration
              ) {
                return
              }
              if (
                response.statusCode < 200 ||
                response.statusCode >= 300
              ) {
                settle(request, {
                  ok: false,
                  message: getErrorMessage(
                    response.statusCode,
                    response.data,
                    provider
                  )
                })
                return
              }

              const payload = parseResponseData(response.data)
              const detectedLang = isSenseVoice
                ? parseSenseVoiceDetectedLang(payload && payload.raw)
                : undefined
              const normalizedPayload =
                isSenseVoice && payload
                  ? (() => {
                      const text = String(payload.text || '').trim()
                      if (!text) return null
                      const serverDurationSec = Number(payload.duration)
                      const durationMs =
                        Number.isFinite(serverDurationSec) &&
                        serverDurationSec > 0
                          ? Math.round(serverDurationSec * 1000)
                          : Number.isFinite(duration) && duration > 0
                            ? Math.round(duration)
                            : 0
                      return {
                        text,
                        dialect: 'cantonese',
                        engine: 'sensevoice-small',
                        provider: 'sensevoice',
                        audioDurationMs: durationMs,
                        audioStored: false,
                        providerProcessing: true
                      }
                    })()
                  : payload
              if (isSenseVoice && !normalizedPayload) {
                settle(request, {
                  ok: false,
                  message: '没有识别到语音，请靠近麦克风重试。'
                })
                return
              }
              const value = normalizeDialectAudioRecognitionResponse(
                normalizedPayload || {}
              )
              if (!value) {
                settle(request, {
                  ok: false,
                  message: isSenseVoice
                    ? '服务端返回的语音识别结果无效，请继续手工输入。'
                    : '服务端返回的粤语识别结果无效，请继续手工输入。'
                })
                return
              }

              if (isSenseVoice) {
                settle(request, {
                  ok: true,
                  message: '语音识别原文已返回，请人工确认。',
                  value,
                  detectedLang
                })
              } else {
                settle(request, {
                  ok: true,
                  message: '粤语识别原文已返回，请人工确认。',
                  value
                })
              }
            } catch (error) {
              settle(request, {
                ok: false,
                message: isSenseVoice
                  ? '录音读取或上传失败，请检查网络后重试。'
                  : '粤语录音读取或上传失败，请检查网络后重试。'
              })
            } finally {
              await safeUnlink(filePath)
              clearActive(request)
            }
          })()
        }

        const handleError = () => {
          settle(request, {
            ok: false,
            message: isSenseVoice
              ? '语音录音失败，请检查麦克风权限后重试。'
              : '粤语录音失败，请检查麦克风权限后重试。'
          })
          void safeUnlink(request.tempFilePath)
          clearActive(request)
        }

        request = {
          generation: requestGeneration,
          manager,
          resolve,
          settled: false,
          cancelled: false,
          stopping: false,
          phase: 'recording',
          tempFilePath: '',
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
          message: isSenseVoice
            ? '无法结束录音，请重新录制。'
            : '无法结束粤语录音，请重新录制。'
        })
        clearActive(request)
      }
    },

    cancel
  }
}
