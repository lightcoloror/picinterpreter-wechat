import Taro from '@tarojs/taro'
import { captureCareOperation } from '@cboard-communication-core/careOperationContext'

import {
  createImageTextRecognitionIntentStore,
  IMAGE_TEXT_RECOGNITION_INTENT_STORAGE_KEY,
  type ImageTextRecognitionIntent
} from '../features/communication/imageTextRecognitionIntent'
import { taroCboardSessionStore } from './taroCboardAccountPort'
import { careScopedKey } from './taroCareContext'

const store = createImageTextRecognitionIntentStore({
  getStorageSync: key => Taro.getStorageSync(key),
  setStorageSync: (key, value) => Taro.setStorageSync(key, value),
  removeStorageSync: key => Taro.removeStorageSync(key)
})
const identity = () => {
  const session = taroCboardSessionStore.load()
  return session ? { id: session.user.id, token: session.token } : null
}
let pendingGuard: (() => boolean) | null = null

export const taroImageTextRecognitionIntent = {
  save(intent: ImageTextRecognitionIntent) {
    pendingGuard = null
    const scope = careScopedKey('image-text-intent')
    const current = captureCareOperation({
      identity,
      isCurrent: () => careScopedKey('image-text-intent') === scope
    })
    const saved = store.save(intent)
    if (saved) pendingGuard = current
    return saved
  },
  take() {
    const current = pendingGuard
    pendingGuard = null
    const intent = store.take()
    if (!intent || !current) return null
    try { return current() ? intent : null } catch (_) { return null }
  },
  clear() {
    pendingGuard = null
    Taro.removeStorageSync(IMAGE_TEXT_RECOGNITION_INTENT_STORAGE_KEY)
  }
}
