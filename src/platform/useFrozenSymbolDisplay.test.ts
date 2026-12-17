import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { beforeEach, expect, test, vi } from 'vitest'
import type { CommunicationOutputItem } from '@cboard-communication-core/symbolMatching'
import type { FrozenSymbolRelease } from './symbolReleaseGate'
import { useFrozenSymbolDisplay } from './useFrozenSymbolDisplay'

const h = vi.hoisted(() => ({
  state: undefined as unknown,
  effect: undefined as (() => (() => void) | undefined) | undefined,
  read: vi.fn()
}))
vi.mock('react', () => ({
  useState: () => [h.state, (value: unknown) => { h.state = value }],
  useEffect: (effect: typeof h.effect) => { h.effect = effect }
}))
vi.mock('@tarojs/taro', () => ({
  default: {
    getFileSystemManager: () => ({ readFile: h.read }),
    arrayBufferToBase64: (bytes: ArrayBuffer) => Buffer.from(bytes).toString('base64')
  }
}))
vi.mock('../../compliance/symbol-release-review.json', () => ({ default: {} }))

const items = [{ id: 'cup', label: '杯子', image: '/packaged/cup.png' }] as CommunicationOutputItem[]
const bytes = new Uint8Array([1, 2, 3])
const release: FrozenSymbolRelease = {
  releaseId: 'frozen',
  revokedSourceRefs: [],
  templates: [],
  assets: [{
    releaseId: 'frozen', assetId: 'cup', file: 'packaged/cup.png', sha256: bytesToHex(sha256(bytes)),
    sourceRef: 'synthetic', sourceLicense: 'synthetic', reviewVersion: 'v1', abstainEligibility: true,
    status: 'approved'
  }]
}
const fallback = { items: [], frozenTextOnly: true }

beforeEach(() => {
  h.state = undefined
  h.effect = undefined
  h.read.mockReset().mockImplementation(({ success }) => success({ data: bytes.buffer }))
})

test('returns text-only with no configured frozen release even when a proposed image exists', () => {
  expect(useFrozenSymbolDisplay(items, '原话')).toEqual(fallback)
  expect(h.effect?.()).toBeUndefined()
  expect(h.read).not.toHaveBeenCalled()
})

test('exposes only verified bytes for the exact release, text and proposal', async () => {
  expect(useFrozenSymbolDisplay(items, '杯子', release)).toEqual(fallback)
  h.effect?.()
  await vi.waitFor(() => expect(h.state).toBeDefined())
  expect(useFrozenSymbolDisplay(items, '杯子', release)).toEqual({
    items: [{ ...items[0], image: 'data:image/png;base64,AQID' }], frozenTextOnly: false
  })
  expect(useFrozenSymbolDisplay(items, '给他', release)).toEqual(fallback)
  expect(useFrozenSymbolDisplay([...items], '杯子', release)).toEqual(fallback)
  expect(useFrozenSymbolDisplay(items, '杯子')).toEqual(fallback)
})
