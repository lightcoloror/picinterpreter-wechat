import Taro from '@tarojs/taro'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import {
  normalizeDialectAudioRecognitionResponse,
  type DialectAudioRecognitionResponse
} from '@cboard-communication-core/dialectAudioRecognition'
import { apiBaseUrlFor } from '../config/runtimeCapabilities'
import {
  createDialectAudioRecognitionPort,
  DialectRecognitionRequestError,
  parseDialectResponseData,
  type DialectAudioRecorderManager
} from './dialectAudioRecognitionPort'
import { taroCboardSessionStore } from './taroCboardAccountPort'
import { currentCareContext } from './taroCareContext'
import {
  createWechatAudioOperationId,
  getWechatAudioAccountScope,
  taroWechatTurnInterruptCoordinator,
  wechatAudioAccountScope,
  WechatTurnInterruptUnsupportedError
} from './taroWechatTurnInterruptCoordinator'
import {
  AudioOutboxBlockedError,
  createWechatAudioOutbox,
  type AudioOutboxEntry
} from './wechatAudioOutbox'

type Entry = AudioOutboxEntry<DialectAudioRecognitionResponse>
const STORAGE_KEY = 'cboard-wechat-audio-outbox-v1'
const apiBaseUrl = apiBaseUrlFor('dialectAsr').replace(/\/+$/, '')
const communicationUrl = apiBaseUrl + '/gpt/communication'
const uploadUrl = (audioId: string) => communicationUrl + '/audio-uploads/' + encodeURIComponent(audioId)
const timeout = 45_000
let online = true
let retryTimer: ReturnType<typeof setTimeout> | undefined
let waking: Promise<void> | undefined
const listeners = new Set<() => void>()

function readFile(filePath: string, position?: number, length?: number) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    Taro.getFileSystemManager().readFile({
      filePath, position, length,
      success: result => {
        if (typeof result.data === 'string') reject(new Error('Expected binary audio'))
        else resolve(result.data)
      },
      fail: reject
    })
  })
}

function unlink(filePath: string) {
  return new Promise<void>((resolve, reject) => {
    Taro.getFileSystemManager().unlink({ filePath, success: () => resolve(), fail: reject })
  })
}

async function authHeader(entry: Entry) {
  if (!online) throw new Error('Offline')
  // Drain control messages before transferring audio. Older servers still
  // support multipart ASR, so keep the revocations queued if the route is absent.
  try {
    await taroWechatTurnInterruptCoordinator.flushRevocations()
  } catch (error) {
    if (!(error instanceof WechatTurnInterruptUnsupportedError)) throw error
  }
  const session = taroCboardSessionStore.load()
  if (!session || wechatAudioAccountScope(session) !== entry.accountScope) throw new Error('Account changed')
  const latest = getEntries().find(item => item.audioId === entry.audioId)
  if (!latest || latest.abandoned || latest.revoked) throw new Error('Audio turn cancelled')
  return { Authorization: 'Bearer ' + session.token }
}

function getEntries() {
  return (Taro.getStorageSync(STORAGE_KEY) || []) as Entry[]
}

function scheduleRetry(entries: Entry[]) {
  clearTimeout(retryTimer)
  const account = getWechatAudioAccountScope()
  if (!online || !apiBaseUrl || !account || waking) return
  const times = entries.filter(entry => entry.accountScope === account &&
    entry.status === 'RETRY_WAIT' && entry.retryAt !== undefined)
  if (!times.length) return
  const retryAt = Math.min(...times.map(entry => entry.retryAt!))
  retryTimer = setTimeout(wake, Math.max(0, retryAt - Date.now()))
}

const outbox = createWechatAudioOutbox<DialectAudioRecognitionResponse>({
  getAccountScope: getWechatAudioAccountScope,
  load: getEntries,
  save(entries) {
    const live = entries.filter(entry => entry.status !== 'DONE' || entry.result)
    const history = entries.filter(entry => entry.status === 'DONE' && !entry.result).slice(-25)
    Taro.setStorageSync(STORAGE_KEY, [...live, ...history])
    scheduleRetry(entries)
    listeners.forEach(listener => listener())
  },
  createId: createWechatAudioOperationId,
  pathFor(audioId) {
    if (!Taro.env.USER_DATA_PATH) throw new Error('Wechat user data path is unavailable')
    return Taro.env.USER_DATA_PATH + '/cboard-asr-' + audioId + '.mp3'
  },
  saveFile: (tempFilePath, filePath) => new Promise<void>((resolve, reject) => {
    Taro.getFileSystemManager().saveFile({ tempFilePath, filePath,
      success: () => resolve(), fail: reject })
  }),
  fileExists: filePath => new Promise<boolean>((resolve, reject) => {
    Taro.getFileSystemManager().access({ path: filePath,
      success: () => resolve(true),
      fail: error => {
        if (/no such file|not exist|ENOENT/i.test(error.errMsg)) resolve(false)
        else reject(error)
      }
    })
  }),
  async sha256(filePath) {
    return bytesToHex(sha256(new Uint8Array(await readFile(filePath))))
  },
  readFile,
  unlink,
  async initialize(entry) {
    const response = await Taro.request({
      url: uploadUrl(entry.audioId),
      method: 'POST',
      timeout,
      header: await authHeader(entry),
      data: {
        sha256: entry.sha256, totalBytes: entry.totalBytes, contentType: 'audio/mpeg',
        turnId: entry.audioId, generation: entry.generation
      }
    })
    // The pre-Wave-2 API exposes only the legacy multipart endpoint.
    if (!entry.uploadOffset && [404, 405, 501].includes(response.statusCode)) {
      return { uploadOffset: 0, legacyTransport: true }
    }
    checkResponse(response)
    if (parseDialectResponseData(response.data)?.recognitionStatus === 'revoked') return { revoked: true }
    return { uploadOffset: responseOffset(response) }
  },
  async upload(entry, data) {
    const response = await Taro.request({
      url: uploadUrl(entry.audioId),
      method: 'PUT',
      timeout,
      data,
      header: {
        ...await authHeader(entry),
        'Content-Type': 'application/octet-stream',
        'Upload-Offset': String(entry.uploadOffset),
        'X-Chunk-Sha256': bytesToHex(sha256(new Uint8Array(data)))
      }
    })
    if (response.statusCode !== 409 || !Number.isSafeInteger(responseOffset(response))) {
      checkResponse(response)
    }
    return { statusCode: response.statusCode, uploadOffset: responseOffset(response) }
  },
  async recognize(entry) {
    const header = await authHeader(entry)
    const response = entry.legacyTransport
      ? await Taro.uploadFile({
        url: communicationUrl + '/dialect-asr', filePath: entry.filePath, name: 'audio', timeout,
        header: { ...header, 'X-Turn-Id': entry.audioId, 'X-Turn-Generation': String(entry.generation) }
      })
      : await Taro.request({
        url: uploadUrl(entry.audioId) + '/commit', method: 'POST',
        header: { ...header, ...careCommitHeaders(entry.audioId) }, timeout
      })
    checkResponse(response)
    const receipt = parseDialectResponseData(response.data)
    if (!entry.legacyTransport && receipt?.recognitionStatus === 'revoked') return { revoked: true }
    if (!entry.legacyTransport && receipt?.recognitionStatus === 'failed') {
      throw new AudioOutboxBlockedError('Server recognition failed')
    }
    const result = normalizeDialectAudioRecognitionResponse(entry.legacyTransport
      ? receipt || {} : parseDialectResponseData(receipt?.recognitionResult) || {})
    const audioReceipt = typeof receipt?.audioReceipt === 'string' ? receipt.audioReceipt : undefined
    if (!result || (!entry.legacyTransport && (!audioReceipt || receipt?.recognitionStatus !== 'completed'))) {
      throw new Error('Recognition receipt pending')
    }
    return { result, audioReceipt }
  },
  now: Date.now
})

function careCommitHeaders(audioId: string) {
  const header: Record<string, string> = { 'Idempotency-Key': audioId }
  const context = currentCareContext()
  if (context?.profileId) {
    const fundingId = Taro.getStorageSync(`care-funding-v1:${context.accountId}:${context.profileId}`)
    if (typeof fundingId === 'string' && fundingId) {
      header['X-Care-Profile-Id'] = context.profileId
      header['X-Care-Funding-Id'] = fundingId
    }
  }
  return header
}

function checkResponse(response: { statusCode: number; data: unknown }) {
  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw new DialectRecognitionRequestError(response.statusCode, response.data)
  }
}

function responseOffset(response: { data: unknown; header?: Record<string, unknown> }) {
  const raw = parseDialectResponseData(response.data)?.uploadOffset ??
    Object.entries(response.header ?? {}).find(([key]) => key.toLowerCase() === 'upload-offset')?.[1]
  return typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw)) ? Number(raw) : NaN
}

function wake() {
  if (waking || !apiBaseUrl || !getWechatAudioAccountScope()) return
  waking = (async () => {
    if (online) await taroWechatTurnInterruptCoordinator.flushRevocations().catch(() => undefined)
    await outbox.resume()
  })().catch(() => undefined).finally(() => {
    waking = undefined
    scheduleRetry(getEntries())
  })
}

if (apiBaseUrl) {
  Taro.onAppShow(wake)
  Taro.onNetworkStatusChange(({ isConnected }) => {
    online = isConnected
    if (online) wake()
    else clearTimeout(retryTimer)
  })
  Taro.eventCenter.on('care-identity-changed', () => {
    listeners.forEach(listener => listener())
    wake()
  })
  Taro.eventCenter.on('wechat-audio-turn-revoked', outbox.revoke)
}

const recording = createDialectAudioRecognitionPort({
  provider: () => getWechatAudioAccountScope() ? 'cboard-api' : 'sensevoice',
  apiBaseUrl,
  getAuthToken: () => taroCboardSessionStore.getAuthToken(),
  getAccountScope: getWechatAudioAccountScope,
  getRecorderManager: () =>
    Taro.getRecorderManager() as unknown as DialectAudioRecorderManager,
  getFileSize: async filePath => {
    const result = await Taro.getFileInfo({ filePath })
    if (!('size' in result)) throw new Error('Wechat did not return an audio size')
    return Number(result.size)
  },
  outbox,
  readFileArrayBuffer: readFile,
  requestBinary: options => Taro.request({
    ...options,
    method: 'POST',
    dataType: 'json'
  }),
  unlinkFile: unlink,
  setTimer: setTimeout,
  clearTimer: clearTimeout,
  cancelCleanupDelayMs: 1500
})

export const taroDialectAudioRecognitionPort = Object.assign(recording, {
  accountScope: getWechatAudioAccountScope,
  resume: wake,
  results: outbox.results,
  pending: outbox.pending,
  status: outbox.status,
  acknowledge: outbox.acknowledge,
  abandon: outbox.abandon,
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
})
