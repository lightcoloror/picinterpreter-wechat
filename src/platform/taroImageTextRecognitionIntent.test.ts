import { beforeEach, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  scope: 'synthetic-family:synthetic-A',
  session: { user: { id: 'synthetic-account' }, token: 'synthetic-token-A' } as
    { user: { id: string }; token: string } | null,
  failWrite: false,
  failRemove: false,
  afterWrite: null as (() => void) | null,
  afterRemove: null as (() => void) | null
}))
vi.mock('@tarojs/taro', () => ({ default: {
  getStorageSync: (key: string) => h.values.get(key),
  setStorageSync: (key: string, value: unknown) => {
    h.values.set(key, value)
    h.afterWrite?.()
    if (h.failWrite) throw new Error('Synthetic write acknowledgement lost')
  },
  removeStorageSync: (key: string) => {
    if (h.failRemove) throw new Error('Synthetic removal failed')
    h.values.delete(key)
    h.afterRemove?.()
  }
} }))
vi.mock('./taroCboardAccountPort', () => ({ taroCboardSessionStore: { load: () => h.session } }))
vi.mock('./taroCareContext', () => ({ careScopedKey: (key: string) => `${h.scope}:${key}` }))

const KEY = 'picinterpreter.communication.image-text-intent.v1'
const sample = () => ({ id: 'synthetic-ocr-1', text: '  合成人物甲\n今晚不回家吃饭 ', createdAt: Date.now() })
let intent: typeof import('./taroImageTextRecognitionIntent')['taroImageTextRecognitionIntent']
let invalidate: typeof import('@cboard-communication-core/imageOperationEpoch')['invalidateImageOperations']

beforeEach(async () => {
  vi.resetModules()
  h.values.clear()
  h.scope = 'synthetic-family:synthetic-A'
  h.session = { user: { id: 'synthetic-account' }, token: 'synthetic-token-A' }
  h.failWrite = false; h.failRemove = false; h.afterWrite = null; h.afterRemove = null
  intent = (await import('./taroImageTextRecognitionIntent')).taroImageTextRecognitionIntent
  invalidate = (await import('@cboard-communication-core/imageOperationEpoch')).invalidateImageOperations
})

test('same-owner OCR retains original normalization and payload fields, then consumes once', () => {
  const input = sample()
  expect(intent.save(input)).toBe(true)
  const expected = { id: input.id, text: '合成人物甲 今晚不回家吃饭', createdAt: input.createdAt }
  expect(h.values.get(KEY)).toEqual(expected)
  expect(intent.take()).toEqual(expected)
  expect(intent.take()).toBeNull()
  expect(h.values.size).toBe(0)
})

test('cross-scope OCR is consumed but never delivered to another profile', () => {
  intent.save(sample()); h.scope = 'synthetic-family:synthetic-B'
  expect(intent.take()).toBeNull()
  expect(h.values.has(KEY)).toBe(false)
})

test('returning from B to A does not revive a previous OCR result', () => {
  intent.save(sample())
  h.scope = 'synthetic-family:synthetic-B'; invalidate()
  h.scope = 'synthetic-family:synthetic-A'; invalidate()
  expect(intent.take()).toBeNull()
})

test.each(['token', 'account', 'logout'] as const)('changed %s cannot adopt OCR text', change => {
  intent.save(sample())
  h.session = change === 'logout' ? null : change === 'account'
    ? { user: { id: 'synthetic-other-account' }, token: 'synthetic-token-A' }
    : { user: { id: 'synthetic-account' }, token: 'synthetic-token-B' }
  expect(intent.take()).toBeNull()
  expect(h.values.has(KEY)).toBe(false)
})

test('privacy cleanup invalidates OCR even with the same token and profile', () => {
  intent.save(sample()); invalidate()
  expect(intent.take()).toBeNull()
})

test('take evaluates the guard only after removing the stored OCR payload', () => {
  intent.save(sample())
  h.afterRemove = () => { h.scope = 'synthetic-family:synthetic-B' }
  expect(intent.take()).toBeNull()
  expect(h.values.has(KEY)).toBe(false)
})

test('scope capture precedes a successful OCR write', () => {
  h.afterWrite = () => { h.scope = 'synthetic-family:synthetic-B' }
  expect(intent.save(sample())).toBe(true)
  expect(intent.take()).toBeNull()
})

test('OCR write failure returns false and cannot reuse an older successful guard', () => {
  intent.save(sample()); h.failWrite = true
  expect(intent.save({ ...sample(), id: 'synthetic-ocr-2', text: '合成人物乙不喝水' })).toBe(false)
  h.failWrite = false
  expect(intent.take()).toBeNull()
})

test('invalid OCR input does not leave a previous successful owner attached', () => {
  intent.save(sample())
  expect(intent.save({ id: '', text: '', createdAt: Date.now() })).toBe(false)
  expect(intent.take()).toBeNull()
})

test('restart leftovers without a runtime guard are removed without being delivered', () => {
  h.values.set(KEY, sample())
  expect(intent.take()).toBeNull()
  expect(h.values.has(KEY)).toBe(false)
})

test('failed physical removal still consumes the runtime owner and prevents replay', () => {
  intent.save(sample()); h.failRemove = true
  expect(intent.take()?.id).toBe('synthetic-ocr-1')
  h.failRemove = false
  expect(intent.take()).toBeNull()
  expect(h.values.has(KEY)).toBe(false)
})

test('clear removes the existing key and cannot lend ownership to later raw OCR data', () => {
  intent.save(sample()); intent.clear()
  expect(h.values.size).toBe(0)
  h.values.set(KEY, sample())
  expect(intent.take()).toBeNull()
  expect(intent.save(sample())).toBe(true)
  expect(intent.take()?.id).toBe('synthetic-ocr-1')
})

test('failed clear resets the OCR guard before propagating the removal error', () => {
  intent.save(sample()); h.failRemove = true
  expect(() => intent.clear()).toThrow('Synthetic removal failed')
  h.failRemove = false
  expect(intent.take()).toBeNull()
})
