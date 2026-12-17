import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  decideSymbolRelease, prepareFrozenSymbolDisplay,
  type FrozenSymbolRelease, type SymbolCompositionKind
} from './symbolReleaseGate'

const bytes = new Uint8Array([0, 6, 255])
const asset: FrozenSymbolRelease['assets'][number] = {
  releaseId: 'release-1',
  assetId: 'cup',
  file: 'assets/cboard-default/cup.png',
  sha256: createHash('sha256').update(bytes).digest('hex'),
  sourceRef: 'synthetic:cup',
  sourceLicense: 'synthetic',
  reviewVersion: 'review-1',
  abstainEligibility: true,
  status: 'approved'
}
const release: FrozenSymbolRelease = {
  releaseId: 'release-1',
  assets: [asset, { ...asset, assetId: 'number', file: 'assets/cboard-default/number.png' }],
  templates: [],
  revokedSourceRefs: []
}
const candidate = { assetId: 'cup', bytes }
const original = '  两杯，别给我。 '
const input = { release, releaseId: release.releaseId, candidates: [candidate], text: original }
const rejected = (reason: string) => ({ decision: 'abstain', reason, preserveText: original })

describe('symbol release gate', () => {
  it('allows approved bytes from the named release', () => {
    expect(decideSymbolRelease(input)).toEqual({ decision: 'allow' })
    expect(decideSymbolRelease({ ...input, releaseId: 'older' })).toEqual(rejected('release-mismatch'))
  })

  it('rejects changed bytes with the same asset ID', () => {
    expect(decideSymbolRelease({
      ...input, candidates: [{ ...candidate, bytes: new Uint8Array([0, 6, 254]) }]
    })).toEqual(rejected('byte-drift'))
  })

  it('rejects a withdrawn source even when its approval and bytes match', () => {
    expect(decideSymbolRelease({
      ...input, release: { ...release, revokedSourceRefs: [asset.sourceRef] }
    })).toEqual(rejected('source-revoked'))
  })

  it('rejects unchecked and revoked assets', () => {
    for (const [status, reason] of [['unchecked', 'asset-unchecked'], ['revoked', 'source-revoked']] as const) {
      expect(decideSymbolRelease({
        ...input, release: { ...release, assets: [{ ...asset, status, abstainEligibility: false }] }
      })).toEqual(rejected(reason))
    }
  })

  it('rejects approved assets that are ineligible for automatic display', () => {
    expect(decideSymbolRelease({
      ...input, release: { ...release, assets: [{ ...asset, abstainEligibility: false }] }
    })).toEqual(rejected('asset-unchecked'))
  })

  it.each<SymbolCompositionKind>(['quantity', 'negation', 'role-direction'])(
    'preserves original text until the %s composition is reviewed',
    kind => {
      const candidates = [{ ...candidate, assetId: 'number' }, candidate]
      const proposal = { ...input, candidates, requiredKinds: [kind] }
      const template: FrozenSymbolRelease['templates'][number] = {
        releaseId: release.releaseId, templateId: 'two-cups', reviewVersion: 'review-1',
        status: 'approved', kinds: [kind], text: original, assetIds: ['number', 'cup']
      }
      expect(decideSymbolRelease(proposal)).toEqual(rejected('composition-unreviewed'))
      const reviewed = { ...proposal, release: { ...release, templates: [template] } }
      expect(decideSymbolRelease(reviewed)).toEqual({ decision: 'allow' })
      expect(decideSymbolRelease({ ...reviewed, candidates: candidates.slice().reverse() }))
        .toEqual(rejected('composition-unreviewed'))
      expect(decideSymbolRelease({ ...reviewed, text: '两杯给我' }))
        .toEqual({ decision: 'abstain', reason: 'composition-unreviewed', preserveText: '两杯给我' })
    }
  )

  it('displays only the verified snapshot and falls back for an unreviewed sequence', async () => {
    const items = [{ label: '杯子', image: '/' + asset.file }]
    const read = async () => bytes.slice().buffer
    const encode = (buffer: ArrayBuffer) => Buffer.from(buffer).toString('base64')
    expect(await prepareFrozenSymbolDisplay(release, items, '杯子', read, encode))
      .toEqual([{ label: '杯子', image: 'data:image/png;base64,AAb/' }])
    expect(await prepareFrozenSymbolDisplay(release, [...items, ...items], '两杯', read, encode)).toEqual([])
    expect(await prepareFrozenSymbolDisplay(release, items, '不要杯子', read, encode)).toEqual([])
    expect(await prepareFrozenSymbolDisplay(release, items, '杯子', async () => new ArrayBuffer(0), encode))
      .toEqual([])
  })

  it.each([
    ['不要', 'negation'], ['两杯', 'quantity'], ['吃药', 'medication'], ['给他', 'role-direction']
  ] as const)('requires a %s single-card template with the matching kind', async (text, kind) => {
    const items = [{ label: text, image: '/' + asset.file }]
    const read = async () => bytes.slice().buffer
    const encode = (buffer: ArrayBuffer) => Buffer.from(buffer).toString('base64')
    const template: FrozenSymbolRelease['templates'][number] = {
      releaseId: release.releaseId, templateId: 'single', reviewVersion: 'review-1',
      status: 'approved', kinds: [], text, assetIds: [asset.assetId]
    }
    expect(await prepareFrozenSymbolDisplay(release, items, text, read, encode)).toEqual([])
    expect(await prepareFrozenSymbolDisplay(
      { ...release, templates: [template] }, items, text, read, encode
    )).toEqual([])
    expect(await prepareFrozenSymbolDisplay(
      { ...release, templates: [{ ...template, kinds: [kind] }] }, items, text, read, encode
    )).toEqual([{ label: text, image: 'data:image/png;base64,AAb/' }])
  })

  // This integration case launches multiple Node processes and can be slower in a parallel run.
  it('exercises the build checker with synthetic legacy and frozen releases', { timeout: 20_000 }, () => {
    const prefix = path.resolve('.symbol-release-test-')
    const root = mkdtempSync(prefix)
    try {
      const result = spawnSync(process.execPath, ['scripts/check-symbol-licenses.test.mjs'], {
        env: { ...process.env, TEST_TMP_ROOT: root }, encoding: 'utf8', windowsHide: true, timeout: 15_000
      })
      expect(result.status, result.error?.message ?? result.stderr).toBe(0)
    } finally {
      if (path.dirname(root) === path.dirname(prefix) && root.startsWith(prefix)) {
        rmSync(root, { recursive: true, force: true })
      }
    }
  })
})
