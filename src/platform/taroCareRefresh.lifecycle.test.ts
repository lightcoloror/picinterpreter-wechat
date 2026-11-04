import { afterEach, beforeEach, expect, test, vi } from 'vitest'

// Run the actual hook with the existing lightweight React/Taro hook approach.
// The event bus really invokes subscribers and propagates their errors. This
// fixture checks hidden-page delivery, not native rendering or cross-scope show.
const h = vi.hoisted(() => ({
  scope: 'synthetic-A',
  listeners: new Map<string, Set<(...args: any[]) => void>>(),
  shows: [] as Array<() => void>,
  hides: [] as Array<() => void>,
  cleanups: [] as Array<{ run: () => void; called: boolean }>
}))
vi.mock('react', () => ({
  useRef: (initial: unknown) => ({ current: initial }),
  useMemo: (factory: () => unknown) => factory(),
  useEffect: (effect: () => void | (() => void)) => {
    const cleanup = effect()
    if (typeof cleanup === 'function') h.cleanups.push({ run: cleanup, called: false })
  }
}))
vi.mock('@tarojs/taro', () => ({
  useDidShow: (callback: () => void) => { h.shows.push(callback) },
  useDidHide: (callback: () => void) => { h.hides.push(callback) },
  default: {
    eventCenter: {
      on(name: string, callback: (...args: any[]) => void) {
        if (!h.listeners.has(name)) h.listeners.set(name, new Set())
        h.listeners.get(name)!.add(callback)
      },
      off(name: string, callback: (...args: any[]) => void) {
        h.listeners.get(name)?.delete(callback)
      },
      trigger(name: string, ...args: any[]) {
        for (const callback of [...(h.listeners.get(name) || [])]) callback(...args)
      }
    },
    getStorageSync: () => undefined, setStorageSync: vi.fn(), removeStorageSync: vi.fn()
  }
}))
// The background worker is not the subject of these hook tests. Its runtime is
// disabled so no timer, request, engine, storage adapter or image API starts.
vi.mock('./taroCareRuntime', () => ({ runtime: { enabled: false } }))
vi.mock('./taroCareContext', () => ({
  currentCareContext: () => ({ accountId: 'synthetic-account', familyId: 'synthetic-family', profileId: h.scope }),
  careScopedKey: (key: string) => `${h.scope}:${key}`,
  saveCareSelection: vi.fn(), withCareHydration: (action: () => unknown) => action()
}))
vi.mock('./taroFavoriteLocalFileStorage', () => ({ createTaroFavoriteStateStore: vi.fn() }))
vi.mock('./taroPictureLibraryStore', () => ({ taroPictureLibraryStore: {} }))
vi.mock('./taroCommunicationRepository', () => ({ createTaroCommunicationRepository: vi.fn() }))
vi.mock('./taroPictogramOrderingStore', () => ({ taroPictogramOrderingStore: {} }))
vi.mock('./communicationCloudSync', () => ({ configureCareCloudSync: vi.fn() }))
vi.mock('../config/runtimeCapabilities', () => ({ apiBaseUrlFor: () => undefined }))
vi.mock('./taroCareBuiltinImages', () => ({ careBuiltinImages: {} }))
vi.mock('./taroCommunicationAiPort', () => ({ assertCareAiRequestScope: vi.fn() }))

function subscriberFixture() {
  const owner = h.scope
  const draft = {
    sentence: '合成姓名甲今晚不回家吃饭', rejected: true,
    output: [{ id: 'synthetic-person', personId: 'synthetic-person-A' }, { id: 'synthetic-action' }],
    candidates: ['合成句子一', '合成句子二', '合成句子三']
  }
  const originalDraft = JSON.stringify(draft)
  const reads = vi.fn(() => {
    if (h.scope !== owner) throw Object.assign(new Error('旧页不能读取另一个档案'), { code: 'FAVORITE_STORAGE_FAILED' })
    return draft
  })
  const writes = vi.fn()
  const callback = vi.fn(() => { writes(reads()) })
  return { owner, draft, originalDraft, reads, writes, callback }
}

async function mount(callback: () => void) {
  const { useCareRefresh } = await import('./taroCareWorkspace')
  const showStart = h.shows.length, hideStart = h.hides.length, cleanupStart = h.cleanups.length
  useCareRefresh(callback)
  const shows = h.shows.slice(showStart), hides = h.hides.slice(hideStart)
  const cleanups = h.cleanups.slice(cleanupStart)
  return {
    show: () => shows.forEach(show => show()),
    hide: () => hides.forEach(hide => hide()),
    unmount: () => cleanups.forEach(cleanup => {
      if (!cleanup.called) { cleanup.called = true; cleanup.run() }
    })
  }
}
function emit() {
  for (const callback of [...(h.listeners.get('care-content-changed') || [])]) callback()
}
function resetObservations(fixture: ReturnType<typeof subscriberFixture>) {
  fixture.callback.mockClear(); fixture.reads.mockClear(); fixture.writes.mockClear()
}
function expectUntouched(fixture: ReturnType<typeof subscriberFixture>) {
  expect(fixture.callback).not.toHaveBeenCalled()
  expect(fixture.reads).not.toHaveBeenCalled()
  expect(fixture.writes).not.toHaveBeenCalled()
  expect(JSON.stringify(fixture.draft)).toBe(fixture.originalDraft)
}

beforeEach(() => {
  vi.resetModules()
  h.scope = 'synthetic-A'
  h.listeners.clear(); h.shows = []; h.hides = []; h.cleanups = []
})
afterEach(() => {
  for (const cleanup of h.cleanups) {
    if (!cleanup.called) { cleanup.called = true; cleanup.run() }
  }
})

test('hidden A ignores a B content event without invoking the old callback or accessing its draft', async () => {
  const fixture = subscriberFixture(), originalCallback = fixture.callback
  const page = await mount(originalCallback)
  resetObservations(fixture)
  page.hide()
  h.scope = 'synthetic-B'

  expect(() => emit()).not.toThrow()

  expectUntouched(fixture)
  expect(fixture.callback).toBe(originalCallback)
})

test('returning to the same scope keeps the existing callback usable without recreating its draft', async () => {
  const fixture = subscriberFixture(), originalDraft = fixture.draft
  const page = await mount(fixture.callback)
  resetObservations(fixture)
  page.hide()
  emit()
  expectUntouched(fixture)

  page.show()
  // A page may also refresh on show through its own existing callback. The
  // contract here is that subsequent content events still work exactly once.
  resetObservations(fixture)
  emit()

  expect(fixture.callback).toHaveBeenCalledTimes(1)
  expect(fixture.reads).toHaveBeenCalledTimes(1)
  expect(fixture.writes).toHaveBeenCalledTimes(1)
  expect(fixture.writes.mock.calls[0][0]).toBe(originalDraft)
  expect(fixture.draft).toBe(originalDraft)
  expect(JSON.stringify(fixture.draft)).toBe(fixture.originalDraft)
})

test('an already queued event handler is inert after hide even if it fires later', async () => {
  const fixture = subscriberFixture(), page = await mount(fixture.callback)
  const queued = [...(h.listeners.get('care-content-changed') || [])]
  expect(queued).toHaveLength(1)
  resetObservations(fixture)
  page.hide()
  h.scope = 'synthetic-B'

  expect(() => queued.forEach(deliver => deliver())).not.toThrow()

  expectUntouched(fixture)
})

test('unmount unsubscribes and also invalidates a previously queued handler', async () => {
  const fixture = subscriberFixture(), page = await mount(fixture.callback)
  const queued = [...(h.listeners.get('care-content-changed') || [])]
  expect(queued).toHaveLength(1)
  resetObservations(fixture)
  page.unmount()
  h.scope = 'synthetic-B'

  expect(h.listeners.get('care-content-changed')?.size || 0).toBe(0)
  expect(() => { emit(); queued.forEach(deliver => deliver()) }).not.toThrow()
  expectUntouched(fixture)
  expect(() => page.unmount()).not.toThrow()
})

test('a new visible B subscriber works while an older hidden A subscriber remains untouched', async () => {
  const old = subscriberFixture(), pageA = await mount(old.callback)
  resetObservations(old)
  pageA.hide()
  h.scope = 'synthetic-B'
  const current = subscriberFixture(), pageB = await mount(current.callback)
  pageB.show()
  resetObservations(current)

  expect(() => emit()).not.toThrow()

  expectUntouched(old)
  expect(current.callback).toHaveBeenCalledTimes(1)
  expect(current.reads).toHaveBeenCalledTimes(1)
  expect(current.writes).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(current.draft)).toBe(current.originalDraft)
})
