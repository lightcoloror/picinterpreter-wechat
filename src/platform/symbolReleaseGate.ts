import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { findProtectedDialectSpans } from '@cboard-communication-core/layeredDialectLexicon'

export type SymbolCompositionKind = 'quantity' | 'negation' | 'medication' | 'role-direction'
const ROLE_DIRECTION = /给|給|递|遞|送|交给|交給|拿给|拿給|畀|俾|帮|幫|替|向|朝|从|從|左|右|对[我你他她佢]|對[我你他她佢]|[我你他她佢](?:们|們|哋)?[^。！？!?；;\s]+|\b(?:give|receive|to|from|for|left|right|you|he|she|they)\b/i
type ReviewStatus = 'approved' | 'unchecked' | 'revoked'

export interface SymbolReleaseIdentity {
  releaseId: string
  assetId: string
  sha256: string
  sourceRef: string
  sourceLicense: string
  reviewVersion: string
  abstainEligibility: boolean
}

export interface FrozenSymbolRelease {
  releaseId: string
  assets: (SymbolReleaseIdentity & { file: string; status: ReviewStatus })[]
  revokedSourceRefs: string[]
  templates: {
    releaseId: string
    templateId: string
    reviewVersion: string
    status: ReviewStatus
    kinds: SymbolCompositionKind[]
    text: string
    assetIds: string[]
  }[]
}

interface SymbolCandidate {
  assetId: string
  bytes: Uint8Array
}

type AbstainReason =
  | 'release-mismatch'
  | 'asset-not-frozen'
  | 'source-revoked'
  | 'asset-unchecked'
  | 'byte-drift'
  | 'composition-unreviewed'

export function decideSymbolRelease({
  release, releaseId, candidates, text, requiredKinds = [], requireTemplate = false
}: {
  release: FrozenSymbolRelease
  releaseId: string
  candidates: SymbolCandidate[]
  text: string
  requiredKinds?: SymbolCompositionKind[]
  requireTemplate?: boolean
}): { decision: 'allow' } | { decision: 'abstain'; reason: AbstainReason; preserveText: string } {
  const abstain = (reason: AbstainReason) => ({ decision: 'abstain' as const, reason, preserveText: text })
  if (!releaseId || releaseId !== release.releaseId) return abstain('release-mismatch')
  if (!candidates.length) return abstain('asset-not-frozen')

  for (const candidate of candidates) {
    const matches = release.assets.filter(asset => asset.assetId === candidate.assetId)
    if (matches.length !== 1) return abstain('asset-not-frozen')
    const [asset] = matches
    if (asset.releaseId !== releaseId) return abstain('release-mismatch')
    if (asset.status === 'revoked' || release.revokedSourceRefs.includes(asset.sourceRef)) {
      return abstain('source-revoked')
    }
    if (asset.status !== 'approved' || !asset.sourceRef || !asset.sourceLicense || !asset.reviewVersion ||
        asset.abstainEligibility !== true) return abstain('asset-unchecked')
    if (!candidate.bytes.length || bytesToHex(sha256(candidate.bytes)) !== asset.sha256) {
      return abstain('byte-drift')
    }
  }

  // Every sequence needs review. An unclassified sequence can still change order, scope or agency.
  if (requireTemplate || candidates.length > 1 || requiredKinds.length > 0) {
    const approved = release.templates.some(template =>
      template.releaseId === releaseId && template.status === 'approved' &&
      template.reviewVersion.trim() && template.text === text &&
      template.assetIds.length === candidates.length &&
      template.assetIds.every((assetId, index) => assetId === candidates[index].assetId) &&
      requiredKinds.every(kind => template.kinds.includes(kind))
    )
    if (!approved) return abstain('composition-unreviewed')
  }

  return { decision: 'allow' }
}

export async function prepareFrozenSymbolDisplay<T extends {
  image?: string
  label: string
  mediaType?: string
}>(release: FrozenSymbolRelease, items: T[], text: string, read: (file: string) => Promise<ArrayBuffer>,
  toBase64: (bytes: ArrayBuffer) => string): Promise<T[]> {
  try {
    const candidates = await Promise.all(items.map(async item => {
      const asset = release.assets.find(entry => item.image === `/${entry.file}`)
      if (!asset || item.mediaType === 'video') throw new Error('Unfrozen image')
      const bytes = await read(asset.file)
      return { assetId: asset.assetId, bytes: new Uint8Array(bytes), buffer: bytes, file: asset.file }
    }))
    const requiredKinds = new Set<SymbolCompositionKind>()
    for (const span of findProtectedDialectSpans(text)) {
      span.kinds.forEach(kind => requiredKinds.add(kind))
    }
    if (ROLE_DIRECTION.test(text)) requiredKinds.add('role-direction')
    const result = decideSymbolRelease({
      release, releaseId: release.releaseId, candidates, text,
      requiredKinds: [...requiredKinds],
      requireTemplate: items.length === 1 && items[0].label !== text
    })
    if (result.decision === 'abstain') return []

    // Use the verified byte snapshot for rendering and sharing.
    return items.map((item, index) => {
      const { buffer, file } = candidates[index]
      const extension = file.slice(file.lastIndexOf('.') + 1)
      const type = extension === 'jpg' ? 'jpeg' : extension
      return { ...item, image: `data:image/${type};base64,${toBase64(buffer)}` }
    })
  } catch {
    return []
  }
}
