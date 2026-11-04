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
    // Model a value actually written before the caller receives a failure.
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

const KEY = 'picinterpreter.communication.navigation-intent.v1'
let intent: typeof import('./taroCommunicationNavigationIntent')['taroCommunicationNavigationIntent']
let invalidate: typeof import('@cboard-communication-core/imageOperationEpoch')['invalidateImageOperations']

beforeEach(async () => {
  vi.resetModules()
  h.values.clear()
  h.scope = 'synthetic-family:synthetic-A'
  h.session = { user: { id: 'synthetic-account' }, token: 'synthetic-token-A' }
  h.failWrite = false; h.failRemove = false; h.afterWrite = null; h.afterRemove = null
  intent = (await import('./taroCommunicationNavigationIntent')).taroCommunicationNavigationIntent
  invalidate = (await import('@cboard-communication-core/imageOperationEpoch')).invalidateImageOperations
})

test('same-owner navigation preserves the existing normalized payload and is consumed once', () => {
  expect(intent.save({ reuseSavedPhraseId: ' synthetic-phrase ', showCaregiverTools: true,
    expressionDraft: [{ id: ' synthetic-person-A ', boardId: ' synthetic-board ' }] })).toBe(true)
  const expected = {
    reuseSavedPhraseId: 'synthetic-phrase', showCaregiverTools: true,
    expressionDraft: [{ id: 'synthetic-person-A', boardId: 'synthetic-board' }]
  }
  expect(h.values.get(KEY)).toEqual(expected)
  expect(intent.take()).toEqual(expected)
  expect(h.values.has(KEY)).toBe(false)
  expect(intent.take()).toBeNull()
})

test('scope change consumes the old navigation instead of delivering it to B', () => {
  intent.save({ utilityView: 'history' })
  h.scope = 'synthetic-family:synthetic-B'
  expect(intent.take()).toBeNull()
  expect(h.values.has(KEY)).toBe(false)
})

test('A to B to A still drops the old intent through the existing operation epoch', () => {
  intent.save({ utilityView: 'phrases' })
  h.scope = 'synthetic-family:synthetic-B'; invalidate()
  h.scope = 'synthetic-family:synthetic-A'; invalidate()
  expect(intent.take()).toBeNull()
  expect(h.values.has(KEY)).toBe(false)
})

test.each(['token', 'account', 'logout'] as const)('changed %s cannot adopt navigation', change => {
  intent.save({ utilityView: 'settings' })
  h.session = change === 'logout' ? null : change === 'account'
    ? { user: { id: 'synthetic-other-account' }, token: 'synthetic-token-A' }
    : { user: { id: 'synthetic-account' }, token: 'synthetic-token-B' }
  expect(intent.take()).toBeNull()
  expect(h.values.has(KEY)).toBe(false)
})

test('privacy cleanup invalidates an intent while identity and scope remain the same', () => {
  intent.save({ utilityView: 'diagnostics' }); invalidate()
  expect(intent.take()).toBeNull()
})

test('take checks ownership after consuming the original KV store', () => {
  intent.save({ utilityView: 'emergency' })
  h.afterRemove = () => { h.scope = 'synthetic-family:synthetic-B' }
  expect(intent.take()).toBeNull()
  expect(h.values.has(KEY)).toBe(false)
})

test('the save guard belongs to the scope captured before writing', () => {
  h.afterWrite = () => { h.scope = 'synthetic-family:synthetic-B' }
  expect(intent.save({ utilityView: 'history' })).toBe(true)
  expect(intent.take()).toBeNull()
})

test('write failure does not lend an older successful guard to partially written content', () => {
  intent.save({ utilityView: 'history' })
  h.failWrite = true
  expect(() => intent.save({ utilityView: 'settings' })).toThrow('Synthetic write acknowledgement lost')
  h.failWrite = false
  expect(intent.take()).toBeNull()
})

test('a persisted payload from an earlier run has no in-memory owner and is discarded', () => {
  h.values.set(KEY, { utilityView: 'emergency', showCaregiverTools: true })
  expect(intent.take()).toBeNull()
  expect(h.values.has(KEY)).toBe(false)
})

test('clear removes the existing key and resets ownership without adding persistent metadata', () => {
  intent.save({ utilityView: 'history' }); intent.clear()
  expect(h.values.size).toBe(0)
  h.values.set(KEY, { utilityView: 'settings' })
  expect(intent.take()).toBeNull()
  expect(intent.save({ utilityView: 'phrases' })).toBe(true)
  expect(intent.take()).toEqual({ utilityView: 'phrases' })
})

test('a failed clear still invalidates the owner so retained storage cannot be adopted', () => {
  intent.save({ utilityView: 'history' }); h.failRemove = true
  expect(() => intent.clear()).toThrow('Synthetic removal failed')
  h.failRemove = false
  expect(intent.take()).toBeNull()
})
