import { afterEach, expect, test, vi } from 'vitest'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { createExpressionLocalFileStorage, EXPRESSION_LOCAL_KEYS } from '../src/platform/expressionLocalFileStorage'
import { CompatibleTextEncoder, installTextEncodingCompatibility } from '../src/platform/textEncodingCompat'

afterEach(() => vi.unstubAllGlobals())

test('cold expression storage works without a platform TextEncoder and preserves file identity', () => {
  const expectedHash = bytesToHex(sha256('expression-local'))
  const disk = new Map<string, string>()
  const make = () => createExpressionLocalFileStorage({ rootPath: '/synthetic', getScopeKey: () => 'expression-local',
    legacy: { getStorageSync: () => undefined }, files: {
      readFileSync(path) { if (!disk.has(path)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return disk.get(path)! },
      writeFileSync(path, text) { disk.set(path, text) },
      renameSync(from, to) { disk.set(to, disk.get(from)!); disk.delete(from) },
      readdirSync: () => []
    } })
  vi.stubGlobal('TextEncoder', undefined)
  installTextEncodingCompatibility()
  expect(() => make().getStorageSync(EXPRESSION_LOCAL_KEYS[0])).not.toThrow()
  expect(disk.has(`/synthetic/picinterpreter-expression-local-${expectedHash}.json`)).toBe(true)
})

test('encoding preserves native UTF-8 bytes and existing hashes for Unicode and malformed UTF-16', () => {
  const native = new TextEncoder()
  const fallback = new CompatibleTextEncoder()
  for (const text of ['', 'expression-local', '家人档案', 'é', 'e\u0301', '😀', '\ud800', '\udc00', '\ud800A\udc00']) {
    expect(fallback.encode(text)).toEqual(native.encode(text))
  }
  const destination = new Uint8Array(3)
  expect(fallback.encodeInto('A😀', destination)).toEqual({ read: 1, written: 1 })
  expect(destination).toEqual(new Uint8Array([65, 0, 0]))
})

test('bootstrap preserves an existing native TextEncoder', () => {
  const native = globalThis.TextEncoder
  installTextEncodingCompatibility()
  expect(globalThis.TextEncoder).toBe(native)
})
