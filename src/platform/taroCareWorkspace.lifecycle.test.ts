import { beforeEach, expect, test, vi } from 'vitest'

// Exercise the public workspace orchestration with the REAL shared Care engine.
// Map get/CAS mirrors the existing mini adapter's synchronous comparison: the
// first missing value remains null across cleanup. SDK durability, authentication
// and the product's clear button are covered by separate actual-runtime tests.
const h = vi.hoisted(() => {
  const values = new Map<string, unknown>()
  const disk = new Map<string, string>()
  const state = {
    who: null as { id: string; token: string } | null,
    context: null as any
  }
  const scoped = (key: string) => {
    const context = state.context
    return context
      ? `scope:${context.accountId}:${context.familyId}:${context.profileId}:${key}`
      : `guest:${key}`
  }
  const transport: Array<{ path: string; token: string | null }> = []
  const storage = {
    get: vi.fn(async (key: string) => disk.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => { disk.set(key, value) }),
    setIfUnchanged: vi.fn(async (key: string, expected: string | null, value: string) => {
      if ((disk.get(key) ?? null) !== expected) return false
      disk.set(key, value)
      return true
    })
  }
  const repository = {
    loadCommunicationSavedPhrases: vi.fn(() => []),
    overwriteCommunicationSavedPhrases: vi.fn(),
    overwritePersonalImagePreferences: vi.fn()
  }
  const library = { load: vi.fn(() => []), save: vi.fn(), reset: vi.fn() }
  const ordering = { load: vi.fn(() => ({})), save: vi.fn() }
  const projectBoards = vi.fn(() => [])
  const saveSelection = vi.fn()
  const request = vi.fn()
  const favoriteState = { revision: 1, phrases: [], deletedIds: [], pending: null }
  return {
    values, disk, state, scoped, transport, storage, repository, library, ordering,
    projectBoards, saveSelection, request, favoriteState,
    commitFavorite: vi.fn(), modal: vi.fn(), trigger: vi.fn()
  }
})

vi.mock('@tarojs/taro', () => ({ default: {
  getStorageSync: (key: string) => h.values.get(key),
  setStorageSync: (key: string, value: unknown) => h.values.set(key, value),
  removeStorageSync: (key: string) => h.values.delete(key),
  showModal: h.modal,
  eventCenter: { trigger: h.trigger, on: vi.fn(), off: vi.fn() },
  addInterceptor: vi.fn(), reLaunch: vi.fn(async () => {}),
  env: { USER_DATA_PATH: 'wxfile://usr/synthetic-workspace-lifecycle' },
  getFileSystemManager: () => { throw new Error('This text-only fixture must not access image files') }
} }))
// Deliberately do not mock @cboard-communication-core/careSync.
vi.mock('@cboard-communication-core/careProjection', () => ({
  projectCareBoards: h.projectBoards, queueCareBoards: vi.fn()
}))
vi.mock('@cboard-communication-core/careMediaValues', async importOriginal => ({
  ...await importOriginal<typeof import('@cboard-communication-core/careMediaValues')>(),
  encodeCareMedia: async (value: unknown) => value,
  decodeCareMedia: (value: unknown) => value
}))
vi.mock('./taroCareContext', () => ({
  currentCareContext: () => h.state.context,
  careScopedKey: h.scoped,
  saveCareSelection: h.saveSelection,
  withCareHydration: (action: () => unknown) => action()
}))
vi.mock('./taroCareRuntime', () => ({ runtime: {
  identity: () => h.state.who,
  storage: h.storage,
  request: (...args: any[]) => {
    h.transport.push({ path: args[0], token: h.state.who?.token ?? null })
    return h.request(...args)
  },
  newId: async () => 'synthetic-operation',
  enabled: true,
  watch: vi.fn(() => () => {}), funding: () => null
} }))
vi.mock('./taroFavoriteLocalFileStorage', () => ({ createTaroFavoriteStateStore: () => ({
  read: () => h.favoriteState, commit: h.commitFavorite
}) }))
vi.mock('./taroPictureLibraryStore', () => ({ taroPictureLibraryStore: h.library }))
vi.mock('./taroCommunicationRepository', () => ({ createTaroCommunicationRepository: () => h.repository }))
vi.mock('./taroPictogramOrderingStore', () => ({ taroPictogramOrderingStore: h.ordering }))
vi.mock('./communicationCloudSync', () => ({ configureCareCloudSync: vi.fn() }))
vi.mock('../config/runtimeCapabilities', () => ({ apiBaseUrlFor: () => undefined }))
vi.mock('./taroCareBuiltinImages', () => ({ careBuiltinImages: { reference: () => null, resolve: () => '' } }))
vi.mock('./taroCommunicationAiPort', () => ({ assertCareAiRequestScope: vi.fn() }))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const profile = (suffix: string) => ({
  accountId: 'synthetic-account', familyId: 'synthetic-family', profileId: `synthetic-patient-${suffix}`,
  selection: {
    id: `synthetic-patient-${suffix}`, familyId: 'synthetic-family', name: `合成档案${suffix}`,
    relationship: { role: 'relative', defaultMode: 'receiver' }, permissions: ['read'], locked: false
  }
})
const keyFor = (suffix: string) => `care-v1:synthetic-account:synthetic-family:synthetic-patient-${suffix}`
const snapshot = (rate: number) => ({
  familyId: 'synthetic-family', cursor: 1, permissions: ['read'],
  resources: [{ kind: 'preference', id: 'speechRate', version: 1, value: { value: rate } }]
})
function ordinaryReply(path: string, method: string) {
  if (method !== 'GET') throw new Error('This fixture must not publish a command')
  if (path.endsWith('/favorites')) return { items: [] }
  if (/^\/care\/profiles\/synthetic-patient-[AB](?:\?since=\d+)?$/.test(path))
    return snapshot(path.includes('patient-B') ? 1.3 : 0.7)
  throw new Error(`Unexpected synthetic route: ${path}`)
}
const fullRequests = (suffix: string) => h.transport.filter(item =>
  item.path === `/care/profiles/synthetic-patient-${suffix}` ||
  item.path.startsWith(`/care/profiles/synthetic-patient-${suffix}?since=`))
function expectNoProjection() {
  expect(h.projectBoards).not.toHaveBeenCalled()
  expect(h.saveSelection).not.toHaveBeenCalled()
  expect(h.repository.overwriteCommunicationSavedPhrases).not.toHaveBeenCalled()
  expect(h.library.save).not.toHaveBeenCalled()
  expect(h.library.reset).not.toHaveBeenCalled()
  expect(h.values.has(h.scoped('care-patient-defaults'))).toBe(false)
}
function persistedRate(suffix: string) {
  const raw = h.disk.get(keyFor(suffix))
  expect(raw).toBeDefined()
  return JSON.parse(raw as string).resources['preference:speechRate'].value.value
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  h.values.clear(); h.disk.clear(); h.transport.length = 0
  h.state.who = { id: 'synthetic-account', token: 'synthetic-original-token' }
  h.state.context = profile('A')
  h.request.mockReset().mockImplementation(async (path: string, method: string) => ordinaryReply(path, method))
})

test('an ordinary first pull from missing storage persists and projects the real shared engine result', async () => {
  const { synchronizeCareWorkspace } = await import('./taroCareWorkspace')
  expect(h.disk.has(keyFor('A'))).toBe(false)

  await synchronizeCareWorkspace({ automatic: true })

  expect(persistedRate('A')).toBe(0.7)
  expect(h.projectBoards).toHaveBeenCalledTimes(1)
  expect(h.values.get(h.scoped('care-patient-defaults'))).toEqual({ speechRate: 0.7 })
  expect(h.transport.map(item => item.path)).toEqual([
    '/care/profiles/synthetic-patient-A', '/care/profiles/synthetic-patient-A/favorites'
  ])
})

const lateOutcomes = ['success', 'unavailable', 'login-required', 'access-revoked', 'media-quota'] as const
test.each(['privacy-clear', 'same-account-token'].flatMap(reason => lateOutcomes.map(outcome => ({ reason, outcome }))))(
  'a first-null pull invalidated by $reason / $outcome cannot recreate Care data or project, while a new B operation remains usable',
  async ({ reason, outcome }) => {
    const late = deferred<ReturnType<typeof snapshot>>()
    const entered = deferred<void>()
    h.request.mockImplementation(async (path: string, method: string) => {
      if (path === '/care/profiles/synthetic-patient-A') {
        entered.resolve()
        return late.promise
      }
      return ordinaryReply(path, method)
    })
    const epoch = await import('@cboard-communication-core/imageOperationEpoch')
    const { synchronizeCareWorkspace } = await import('./taroCareWorkspace')
    const old = synchronizeCareWorkspace({ automatic: true })
    const oldSettled = old.catch(() => undefined)
    try {
      await entered.promise
      // This is the new case. No ready()/previous successful snapshot seeds a
      // nonempty record; the old CAS comparison really captured null.
      expect(h.disk.has(keyFor('A'))).toBe(false)
      expect(h.transport[0].token).toBe('synthetic-original-token')
      if (reason === 'privacy-clear') {
        epoch.invalidateImageOperations()
        h.disk.clear(); h.values.clear()
        h.state.who = null; h.state.context = null
        await flush()
      }
      h.state.who = { id: 'synthetic-account', token: 'synthetic-new-token' }
      h.state.context = profile('A')
      if (outcome === 'success') late.resolve(snapshot(0.7))
      else late.reject(Object.assign(new Error('Synthetic late failure'), {
        status: outcome === 'login-required' ? 401 : outcome === 'access-revoked' ? 403 : outcome === 'media-quota' ? 413 : 503,
        data: { code: outcome === 'access-revoked' ? 'PROFILE_ACCESS_DENIED' : outcome === 'media-quota' ? 'FAMILY_MEDIA_QUOTA_EXCEEDED' : 'SYNTHETIC_LATE_FAILURE' }
      }))
      await oldSettled

      expect(h.disk.has(keyFor('A'))).toBe(false)
      expectNoProjection()
      expect(h.modal).not.toHaveBeenCalled()

      h.state.context = profile('B')
      await synchronizeCareWorkspace()
      expect(persistedRate('B')).toBe(1.3)
      expect(h.values.get(h.scoped('care-patient-defaults'))).toEqual({ speechRate: 1.3 })
      expect(h.saveSelection).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'synthetic-patient-B' }))
      expect(h.disk.has(keyFor('A'))).toBe(false)
    } finally {
      late.resolve(snapshot(0.7))
      await oldSettled
    }
  }
)

test('an invalid old pending operation does not block new B, and its finally cannot release B deduplication', async () => {
  const oldReply = deferred<ReturnType<typeof snapshot>>()
  const newReply = deferred<ReturnType<typeof snapshot>>()
  const enteredOld = deferred<void>()
  h.request.mockImplementation(async (path: string, method: string) => {
    if (path === '/care/profiles/synthetic-patient-A') {
      enteredOld.resolve()
      return oldReply.promise
    }
    if (path === '/care/profiles/synthetic-patient-B') return newReply.promise
    return ordinaryReply(path, method)
  })
  const epoch = await import('@cboard-communication-core/imageOperationEpoch')
  const { synchronizeCareWorkspace } = await import('./taroCareWorkspace')
  const jobs: Promise<unknown>[] = []
  const old = synchronizeCareWorkspace({ automatic: true }).catch(() => undefined)
  jobs.push(old)
  try {
    await enteredOld.promise
    expect(h.disk.has(keyFor('A'))).toBe(false)
    epoch.invalidateImageOperations()
    h.disk.clear(); h.values.clear()
    h.state.who = { id: 'synthetic-account', token: 'synthetic-new-token' }
    h.state.context = profile('B')
    const next = synchronizeCareWorkspace().catch(() => undefined)
    jobs.push(next)
    await flush()
    // All fixture I/O before this point consists of resolved microtasks. B must
    // reach its own held GET without waiting for the obsolete A response.
    expect(fullRequests('B')).toHaveLength(1)

    oldReply.resolve(snapshot(0.7))
    await old
    expect(h.disk.has(keyFor('A'))).toBe(false)
    expectNoProjection()
    const repeated = synchronizeCareWorkspace().catch(() => undefined)
    jobs.push(repeated)
    await flush()
    expect(fullRequests('B')).toHaveLength(1)
    newReply.resolve(snapshot(1.3))
    await Promise.all(jobs)

    // If old.finally cleared the newer pending handle, the repeated explicit
    // sync would enqueue a second real-engine B GET after this one completes.
    expect(fullRequests('B')).toHaveLength(1)
    expect(persistedRate('B')).toBe(1.3)
    expect(h.values.get(h.scoped('care-patient-defaults'))).toEqual({ speechRate: 1.3 })
    expect(h.disk.has(keyFor('A'))).toBe(false)
  } finally {
    oldReply.resolve(snapshot(0.7)); newReply.resolve(snapshot(1.3))
    await Promise.all(jobs)
  }
})

test('a local-only waiter from A cannot adopt B after its awaited operation is invalidated', async () => {
  const oldReply = deferred<ReturnType<typeof snapshot>>()
  const newReply = deferred<ReturnType<typeof snapshot>>()
  const enteredOld = deferred<void>()
  h.request.mockImplementation(async (path: string, method: string) => {
    if (path === '/care/profiles/synthetic-patient-A') {
      enteredOld.resolve()
      return oldReply.promise
    }
    if (path === '/care/profiles/synthetic-patient-B') return newReply.promise
    return ordinaryReply(path, method)
  })
  const epoch = await import('@cboard-communication-core/imageOperationEpoch')
  const { synchronizeCareWorkspace } = await import('./taroCareWorkspace')
  const jobs: Promise<unknown>[] = []
  const old = synchronizeCareWorkspace({ automatic: true }).catch(() => undefined)
  jobs.push(old)
  try {
    await enteredOld.promise
    expect(h.disk.has(keyFor('A'))).toBe(false)
    // This public call starts while A is still the current scope and waits for
    // A's already-running network work, as the existing local export flush does.
    const waiter = synchronizeCareWorkspace({ localOnly: true }).catch(() => undefined)
    jobs.push(waiter)
    await flush()

    epoch.invalidateImageOperations()
    h.disk.clear(); h.values.clear()
    h.state.who = { id: 'synthetic-account', token: 'synthetic-new-token' }
    h.state.context = profile('B')
    const explicitB = synchronizeCareWorkspace().catch(() => undefined)
    jobs.push(explicitB)
    await flush()
    expect(fullRequests('B')).toHaveLength(1)

    oldReply.resolve(snapshot(0.7))
    await old
    expectNoProjection()
    newReply.resolve(snapshot(1.3))
    await Promise.all(jobs)

    expect(persistedRate('B')).toBe(1.3)
    expect(h.disk.has(keyFor('A'))).toBe(false)
    expect(fullRequests('B')).toHaveLength(1)
    // A stale localOnly recursion sends no extra GET, so transport counts alone
    // miss the bug: it would perform a second B flush/projection after B ends.
    expect(h.projectBoards).toHaveBeenCalledTimes(1)
    expect(h.saveSelection).toHaveBeenCalledTimes(1)
    expect(h.values.get(h.scoped('care-patient-defaults'))).toEqual({ speechRate: 1.3 })
  } finally {
    oldReply.resolve(snapshot(0.7)); newReply.resolve(snapshot(1.3))
    await Promise.all(jobs)
  }
})
