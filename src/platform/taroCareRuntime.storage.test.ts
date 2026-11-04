import { beforeEach, expect, test, vi } from 'vitest'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { createCareSync } from '@cboard-communication-core/careSync'

const h = vi.hoisted(() => ({
  disk: new Map<string, string | ArrayBuffer>(), writes: [] as string[],
  readError: false, renameSilent: false, corruptWrite: false, finalReadError: false,
  renamed: false, receiptLost: false
}))
vi.mock('@tarojs/taro', () => ({ default: {
  env: { USER_DATA_PATH: '/synthetic-care' },
  getFileSystemManager: () => ({
    readFileSync: (path: string) => {
      if (h.readError || (h.finalReadError && h.renamed && !path.endsWith('.tmp')))
        throw Object.assign(new Error('synthetic read failure'), { code: 'EIO' })
      if (!h.disk.has(path)) throw Object.assign(new Error('synthetic absent file'), { code: 'ENOENT' })
      return h.disk.get(path)!
    },
    writeFileSync: (path: string, text: string) => {
      h.writes.push(path); h.disk.set(path, h.corruptWrite ? text.slice(0, -2) : text)
    },
    renameSync: (from: string, to: string) => {
      if (h.renameSilent) return
      if (!h.disk.has(from)) throw Object.assign(new Error('synthetic absent temporary'), { code: 'ENOENT' })
      h.disk.set(to, h.disk.get(from)!); h.disk.delete(from); h.renamed = true
      if (h.receiptLost) { h.receiptLost = false; throw new Error('synthetic receipt lost after file replacement') }
    }
  })
} }))
vi.mock('./taroCboardAccountPort', () => ({ taroCboardSessionStore: { load: () => null, clear: vi.fn() } }))
vi.mock('./taroCareContext', () => ({ saveCareSelection: vi.fn() }))
vi.mock('./taroSpeechPort', () => ({ wechatSpeechPort: {} }))
vi.mock('../config/runtimeCapabilities', () => ({ apiBaseUrlFor: () => null }))
import { runtime } from './taroCareRuntime'

const key = 'care-v1:synthetic-member:synthetic-family:synthetic-patient'
const path = '/synthetic-care/care-' + bytesToHex(sha256(key)) + '.json'
const old = JSON.stringify({ cursor: 0, resources: {}, queue: [], conflicts: [], media: {}, permissions: ['read', 'preferences.edit'], locked: false })
const next = JSON.stringify({ cursor: 1, resources: {}, queue: [], conflicts: [], media: {}, permissions: ['read'], locked: false })
beforeEach(() => {
  h.disk.clear(); h.writes = []; h.readError = false; h.renameSilent = false
  h.corruptWrite = false; h.finalReadError = false; h.renamed = false; h.receiptLost = false
  h.disk.set(path, old)
})

test('keeps the existing hashed filename and exact JSON format while reading back a successful write', async () => {
  await runtime.storage.set(key, next)
  expect(await runtime.storage.get(key)).toBe(next)
  expect(h.disk.get(path)).toBe(next)
  expect(h.writes).toEqual([path + '.tmp'])
})

test('returns absent only for a real missing file; read failure cannot become an empty state', async () => {
  h.disk.delete(path); expect(await runtime.storage.get(key)).toBeNull()
  h.disk.set(path, old); h.readError = true
  await expect(runtime.storage.get(key)).rejects.toMatchObject({ code: 'CARE_LOCAL_STORAGE_UNAVAILABLE' })
  expect(h.disk.get(path)).toBe(old); expect(h.writes).toEqual([])
})

test.each(['', '{', 'null', '[]', '"synthetic-string"', '1', 'true'])('preserves invalid Care JSON instead of treating it as absent: %s', async text => {
  h.disk.set(path, text)
  await expect(runtime.storage.get(key)).rejects.toMatchObject({ code: 'CARE_LOCAL_DATA_INVALID' })
  expect(h.disk.get(path)).toBe(text); expect(h.writes).toEqual([])
})

test('does not replace the last valid file when the temporary write is corrupted', async () => {
  h.corruptWrite = true
  await expect(runtime.storage.set(key, next)).rejects.toMatchObject({ code: 'CARE_LOCAL_STORAGE_UNAVAILABLE' })
  expect(h.disk.get(path)).toBe(old)
})

test('cannot acknowledge a silent replacement failure', async () => {
  h.renameSilent = true
  await expect(runtime.storage.set(key, next)).rejects.toMatchObject({ code: 'CARE_LOCAL_STORAGE_UNAVAILABLE' })
  expect(h.disk.get(path)).toBe(old)
})

test('reports final readback failure rather than claiming the new file is saved', async () => {
  h.finalReadError = true
  await expect(runtime.storage.set(key, next)).rejects.toMatchObject({ code: 'CARE_LOCAL_STORAGE_UNAVAILABLE' })
  expect(h.disk.get(path)).toBe(next)
  h.finalReadError = false; expect(await runtime.storage.get(key)).toBe(next)
})

test('rejects invalid outgoing data before any file is written', async () => {
  await expect(runtime.storage.set(key, 'null')).rejects.toMatchObject({ code: 'CARE_LOCAL_DATA_INVALID' })
  expect(h.writes).toEqual([]); expect(h.disk.get(path)).toBe(old)
})

test('conditional save verifies a matching file and retains the exact existing JSON format', async () => {
  await expect(runtime.storage.setIfUnchanged(key, old, next)).resolves.toBe(true)
  expect(h.disk.get(path)).toBe(next); expect(h.writes).toEqual([path + '.tmp'])
})

test.each(['missing', 'changed'])('conditional save cannot recreate or overwrite %s local Care data', async mode => {
  if (mode === 'missing') h.disk.delete(path)
  else h.disk.set(path, next)
  await expect(runtime.storage.setIfUnchanged(key, old, next)).resolves.toBe(false)
  expect(h.writes).toEqual([])
  expect(h.disk.get(path)).toBe(mode === 'missing' ? undefined : next)
})

test('conditional creation accepts only an actually absent local file', async () => {
  await expect(runtime.storage.setIfUnchanged(key, null, next)).resolves.toBe(false)
  h.disk.delete(path)
  await expect(runtime.storage.setIfUnchanged(key, null, next)).resolves.toBe(true)
  expect(h.disk.get(path)).toBe(next)
})

test('conditional save still rejects a silent final replacement failure', async () => {
  h.renameSilent = true
  await expect(runtime.storage.setIfUnchanged(key, old, next)).rejects.toMatchObject({ code: 'CARE_LOCAL_STORAGE_UNAVAILABLE' })
  expect(h.disk.get(path)).toBe(old)
})

test('a write-complete lost receipt retries the existing Care intention without a second identity or network call', async () => {
  const request = vi.fn(), newId = vi.fn(async () => 'synthetic-care-stable-intent')
  const engine = createCareSync({ accountId: 'synthetic-member', familyId: 'synthetic-family', profileId: 'synthetic-patient',
    storage: runtime.storage, request, newId, currentAccount: () => 'synthetic-member' })
  await engine.init(); h.receiptLost = true
  await expect(engine.edit('preference', 'speechRate', { value: 1.3 })).rejects.toBeDefined()
  const persisted = JSON.parse(String(h.disk.get(path)))
  expect(persisted.queue.map((v: any) => v.operationId)).toEqual(['synthetic-care-stable-intent'])
  await engine.edit('preference', 'speechRate', { value: 1.3 })
  expect(engine.view().queue).toHaveLength(1); expect(newId).toHaveBeenCalledTimes(1)
  expect(request).not.toHaveBeenCalled()
})
