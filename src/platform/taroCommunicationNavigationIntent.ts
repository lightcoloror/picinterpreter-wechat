import Taro from '@tarojs/taro'
import { captureCareOperation } from '@cboard-communication-core/careOperationContext'

import { createCommunicationNavigationIntentStore, type CommunicationNavigationIntent } from '../features/communication/communicationNavigationIntent'
import { taroCboardSessionStore } from './taroCboardAccountPort'
import { careScopedKey } from './taroCareContext'

const store = createCommunicationNavigationIntentStore({
  getStorageSync: key => Taro.getStorageSync(key),
  setStorageSync: (key, value) => Taro.setStorageSync(key, value),
  removeStorageSync: key => Taro.removeStorageSync(key)
})
const identity = () => {
  const session = taroCboardSessionStore.load()
  return session ? { id: session.user.id, token: session.token } : null
}
// Ownership is deliberately runtime-only. A previous run's persisted payload
// cannot become a new account/profile's navigation instruction.
let pendingGuard: (() => boolean) | null = null

export const taroCommunicationNavigationIntent = {
  save(intent: CommunicationNavigationIntent) {
    pendingGuard = null
    const scope = careScopedKey('navigation-intent')
    const current = captureCareOperation({
      identity,
      isCurrent: () => careScopedKey('navigation-intent') === scope
    })
    const saved = store.save(intent)
    if (saved) pendingGuard = current
    return saved
  },
  take() {
    const current = pendingGuard
    pendingGuard = null
    // Consume the original store before checking ownership: even a scope
    // switch during removal must not leak a once-valid instruction.
    const intent = store.take()
    if (!intent || !current) return null
    try { return current() ? intent : null } catch (_) { return null }
  },
  clear() {
    pendingGuard = null
    // The existing invalid/empty-intent path removes its original KV key.
    store.save({})
  }
}
