import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'

import type {
  CommunicationAiPictogramReviewItem,
  CommunicationAiResult
} from './communicationAiPort'
import type { RuntimePictogram } from './pictogramSearchPort'

export interface PictogramReviewScope {
  intent: string
  criticalFeatures: string[]
}

export interface PictogramVisualReviewEntry {
  id: string
  image: string
  sha256: string
  verdict: 'match' | 'conflict' | 'uncertain'
  observed: string
}

const PUBLIC_PROXY_IMAGE =
  /^\/pictograms\/(?:arasaac\/[0-9]+|curated\/[a-z0-9_-]{1,64}|(?:opensymbols|globalsymbols)\/[a-zA-Z0-9_-]+\.[a-f0-9]{32})\/image$/
const MAX_IMAGE_BYTES = 2 * 1024 * 1024
const MAX_CANDIDATES = 4

const INTENTS: Record<string, [string, string[]]> = {
  openWindow: ['把窗户打开', ['看得见手、动作线或箭头表示开启；仅画窗户或已经敞开的窗户不足以表达这个动作']],
  callPerson: ['叫另一个人过来', ['他人在画面中应是明确对象；一般喊叫、疼痛叫喊或电话都不足以表达这个意思']],
  candy: ['一颗糖果', ['能直接辨认一颗糖果，例如糖块或两端拧紧糖纸的包装。单独的容器与倒入液体的动作不足。']],
  glassesCase: ['眼镜盒', ['要看得到用于装眼镜的盒子；单独一副眼镜不是眼镜盒']],
  glasses: ['眼镜', ['重点是眼镜本身，不是装眼镜的盒子']],
  threeOClock: ['三点整', ['模拟钟表时针指向三，分针指向十二；不能用其他时间代替']],
  injection: ['给人打针', ['能看出注射动作；只有一支针筒或刺痛表情不足']],
  repetition: ['把同一件事再做一次', ['应有清楚的重复动作；只有一个无法判断是重复或返回的箭头不足']]
}

function reviewScope([intent, criticalFeatures]: [string, string[]]): PictogramReviewScope {
  return { intent, criticalFeatures }
}

// Only reviewed public meanings in this table are sent to the visual review API.
export function receiverVisualIntent(
  token: string,
  sourceText: string
): PictogramReviewScope | null {
  const word = String(token || '').trim()
  const source = String(sourceText || '')
  if (word === '开窗') return reviewScope(INTENTS.openWindow)
  if (word === '叫' && /(?:帮我|请你|去)叫/u.test(source)) return reviewScope(INTENTS.callPerson)
  if (word === '糖果') return reviewScope(INTENTS.candy)
  if (word === '眼镜盒') return reviewScope(INTENTS.glassesCase)
  if (word === '眼镜' && /眼镜盒/u.test(source)) return reviewScope(INTENTS.glasses)
  if (/^(?:三|3)点(?:整|钟)?$/u.test(word) && /三点|3点/u.test(source)) return reviewScope(INTENTS.threeOClock)
  if (word === '打针') return reviewScope(INTENTS.injection)
  if (word === '再' && /再(?:做|吃|喝|来|用|量|试)/u.test(source)) return reviewScope(INTENTS.repetition)
  return null
}

function hasPathTraversal(value: string): boolean {
  return value.split('/').some(segment => segment === '.' || segment === '..')
}

function parseHttpUrlParts(
  value: string
): { origin: string; pathname: string; href: string } | null {
  const match = value.match(/^(https?:\/\/[^/?#@]+)(\/[^?#]*)?$/i)
  if (!match) return null
  const origin = match[1].toLowerCase()
  const pathname = match[2] || '/'
  return { origin, pathname, href: match[1] + pathname }
}

export function getWeappPublicReviewImageReference(
  picture: RuntimePictogram | null | undefined,
  apiBase: string
): { id: string; href: string } | null {
  if (!picture || picture.source?.provider === 'device-private') return null
  const uri = String(picture.image || '').trim()
  const base = String(apiBase || '').trim().replace(/\/+$/, '')
  if (
    !uri ||
    !base ||
    /[%?#@\\\x00-\x20]/u.test(uri) ||
    hasPathTraversal(uri) ||
    uri.startsWith('//')
  ) {
    return null
  }
  const api = parseHttpUrlParts(base)
  if (!api) return null
  const image = uri.startsWith('/')
    ? parseHttpUrlParts(base + uri)
    : parseHttpUrlParts(uri)
  if (!image || image.origin !== api.origin) return null
  const prefix = api.pathname.replace(/\/$/, '')
  const id =
    prefix && image.pathname.startsWith(`${prefix}/`)
      ? image.pathname.slice(prefix.length)
      : image.pathname
  return PUBLIC_PROXY_IMAGE.test(id) ? { id, href: image.href } : null
}

export function sha256ArrayBufferHex(buffer: ArrayBuffer): string {
  if (!buffer || !buffer.byteLength || buffer.byteLength > MAX_IMAGE_BYTES) {
    throw new Error('Cannot hash invalid or oversized image buffer')
  }
  return bytesToHex(sha256(new Uint8Array(buffer)))
}

export async function reviewPublicPictogramsForWeapp(
  pictures: RuntimePictogram[],
  scope: PictogramReviewScope | null,
  dependencies: {
    apiBase: string
    fetchImageBytes: (url: string) => Promise<ArrayBuffer | null>
    requestReview: (input: {
      intent: string
      criticalFeatures: string[]
      candidates: Array<{ id: string; sha256: string }>
    }) => Promise<CommunicationAiResult<{ reviews: CommunicationAiPictogramReviewItem[] }>>
    isCurrent?: () => boolean
  }
): Promise<{
  suggestions: RuntimePictogram[]
  reviews: PictogramVisualReviewEntry[]
}> {
  const isCurrent = dependencies.isCurrent || (() => true)
  if (!scope || !Array.isArray(pictures) || !pictures.length || !isCurrent()) {
    return { suggestions: pictures, reviews: [] }
  }

  const byId = new Map<string, { id: string; href: string; picture: RuntimePictogram }>()
  for (const picture of pictures) {
    const reference = getWeappPublicReviewImageReference(picture, dependencies.apiBase)
    if (reference && !byId.has(reference.id) && byId.size < MAX_CANDIDATES) {
      byId.set(reference.id, { ...reference, picture })
    }
  }
  if (!byId.size) return { suggestions: pictures, reviews: [] }

  const hashedResults = await Promise.allSettled(
    Array.from(byId.values()).map(async item => {
      const bytes = await dependencies.fetchImageBytes(item.href)
      if (!bytes || !isCurrent()) return null
      return { id: item.id, sha256: sha256ArrayBufferHex(bytes) }
    })
  )
  const candidates = hashedResults
    .filter(
      (result): result is PromiseFulfilledResult<{ id: string; sha256: string } | null> =>
        result.status === 'fulfilled'
    )
    .map(result => result.value)
    .filter((item): item is { id: string; sha256: string } => Boolean(item))

  if (!candidates.length || !isCurrent()) {
    return { suggestions: pictures, reviews: [] }
  }

  try {
    const response = await dependencies.requestReview({
      intent: scope.intent,
      criticalFeatures: scope.criticalFeatures,
      candidates
    })
    if (!isCurrent() || !response.ok || !response.value?.reviews?.length) {
      return { suggestions: pictures, reviews: [] }
    }

    const entries: PictogramVisualReviewEntry[] = response.value.reviews
      .map(review => {
        const matched = byId.get(review.id)
        if (!matched) return null
        return {
          id: matched.picture.id,
          image: matched.picture.image,
          sha256: review.sha256,
          verdict: review.verdict,
          observed: review.observed
        }
      })
      .filter((item): item is PictogramVisualReviewEntry => Boolean(item))

    if (!entries.length) return { suggestions: pictures, reviews: [] }

    const verdictOf = (picture: RuntimePictogram) =>
      entries.find(entry => entry.id === picture.id && entry.image === picture.image)?.verdict

    const filtered = pictures.filter(picture => {
      const verdict = verdictOf(picture)
      return !verdict || verdict === 'match' || verdict === 'uncertain'
    })
    const preferred = filtered.find(picture => verdictOf(picture) === 'match')
    const ordered = preferred
      ? [preferred, ...filtered.filter(picture => picture !== preferred)]
      : filtered

    return { suggestions: ordered, reviews: entries }
  } catch (_) {
    return { suggestions: pictures, reviews: [] }
  }
}
