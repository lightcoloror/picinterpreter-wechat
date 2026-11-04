import { clearSavedPhraseUndoSession } from '@cboard-communication-core/savedPhraseUse'
import Taro from '@tarojs/taro'

import { apiBaseUrlFor } from '../config/runtimeCapabilities'
import { createCboardAccountPort } from './cboardAccountPort'
import { createCboardSessionStore } from './cboardSession'

export async function revokeCurrentCboardSession(token: string) {
  const base = apiBaseUrlFor('cloudFeatures')
  if (!base) return false
  try {
    const response = await Taro.request({ url: base.replace(/\/$/, '') + '/user/logout', method: 'POST',
      timeout: 10000, data: {}, header: { Authorization: `Bearer ${token}` } })
    return response.statusCode === 200 || response.statusCode === 401
  } catch (_) { return false }
}

export const taroCboardAccountPort = createCboardAccountPort({
  apiBaseUrl: apiBaseUrlFor('cloudFeatures'),
  request: async options => {
    const response = await Taro.request({
      url: options.url,
      method: options.method,
      data: options.data,
      header: options.header
    })
    return { statusCode: response.statusCode, data: response.data }
  }
})

const sessionStore = createCboardSessionStore({
  getStorageSync: key => Taro.getStorageSync(key),
  setStorageSync: (key, value) => Taro.setStorageSync(key, value),
  removeStorageSync: key => Taro.removeStorageSync(key)
})
function notifyPersistedIdentityChange() {
  // A UI listener must not turn a verified credential removal into a failed
  // logout, nor prevent the other independent invalidation notification.
  try { clearSavedPhraseUndoSession() } catch (_) {}
  try { Taro.eventCenter.trigger('care-identity-changed') } catch (_) {}
}
export const taroCboardSessionStore = {
  ...sessionStore,
  save(value: Parameters<typeof sessionStore.save>[0]) {
    const previous = sessionStore.load()?.user.id
    const result = sessionStore.save(value)
    // Failed save may either preserve old credentials or clear them during
    // rollback. Observe the persisted outcome instead of assuming null = logout.
    if (previous !== sessionStore.load()?.user.id) notifyPersistedIdentityChange()
    return result
  },
  clear() {
    const cleared = sessionStore.clear()
    if (cleared) notifyPersistedIdentityChange()
    return cleared
  }
}
