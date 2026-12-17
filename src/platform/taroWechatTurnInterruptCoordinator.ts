import Taro from '@tarojs/taro'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils'
import { apiBaseUrlFor } from '../config/runtimeCapabilities'
import { taroCboardSessionStore } from './taroCboardAccountPort'
import { wechatSpeechPort, wechatTileAudioPort } from './taroSpeechPort'
import {
  createWechatTurnInterruptCoordinator,
  type WechatTurnRevocation
} from './wechatTurnInterruptCoordinator'

const REVOCATIONS_KEY = 'cboard-wechat-turn-revocations-v1'
const apiBaseUrl = (apiBaseUrlFor('dialectAsr') || apiBaseUrlFor('aiFeatures')).replace(/\/+$/, '')
const sessionId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
let sequence = 0

export const createWechatAudioOperationId = () => sessionId + '-' + (++sequence).toString(36)

export function wechatAudioAccountScope(session: ReturnType<typeof taroCboardSessionStore.load>) {
  if (!session) return ''
  return session.user.id ? 'user:' + session.user.id :
    'legacy:' + bytesToHex(sha256(utf8ToBytes(session.token)))
}

export function getWechatAudioAccountScope() {
  return wechatAudioAccountScope(taroCboardSessionStore.load())
}

export class WechatTurnInterruptUnsupportedError extends Error {}

export const taroWechatTurnInterruptCoordinator = createWechatTurnInterruptCoordinator({
  stopSpeech: () => wechatSpeechPort.stop(),
  stopLocalPlayer: () => wechatTileAudioPort.stop(),
  waitForTail: () => new Promise(resolve => setTimeout(resolve, 250)),
  getAccountScope: getWechatAudioAccountScope,
  createId: createWechatAudioOperationId,
  loadRevocations: () => (Taro.getStorageSync(REVOCATIONS_KEY) || []) as WechatTurnRevocation[],
  saveRevocations: operations => Taro.setStorageSync(REVOCATIONS_KEY, operations),
  onRevoke: turn => Taro.eventCenter.trigger('wechat-audio-turn-revoked', turn.turnId),
  async sendRevocation({ turnId, accountScope, opId, generation }) {
    const session = taroCboardSessionStore.load()
    if (!apiBaseUrl || !session || wechatAudioAccountScope(session) !== accountScope) throw new Error('Account changed')
    const response = await Taro.request({
      url: apiBaseUrl + '/gpt/communication/turns/' + encodeURIComponent(turnId) + '/interrupt',
      method: 'POST',
      timeout: 15_000,
      header: { Authorization: 'Bearer ' + session.token },
      data: { opId, generation }
    })
    if ([404, 405, 501].includes(response.statusCode)) throw new WechatTurnInterruptUnsupportedError()
    const ack = response.data as { revoked?: boolean; opId?: string } | null
    if (response.statusCode !== 200 || ack?.revoked !== true || ack.opId !== opId) {
      throw new Error('Revocation pending')
    }
  }
})

if (apiBaseUrl) {
  const syncRevocations = () => {
    void taroWechatTurnInterruptCoordinator.flushRevocations().catch(() => undefined)
  }
  Taro.onAppShow(syncRevocations)
  Taro.onNetworkStatusChange(({ isConnected }) => { if (isConnected) syncRevocations() })
  Taro.eventCenter.on('care-identity-changed', syncRevocations)
}
