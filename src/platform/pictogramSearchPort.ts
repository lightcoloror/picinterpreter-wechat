import { currentImageOperationEpoch } from '@cboard-communication-core/imageOperationEpoch'
import {
  normalizeRuntimePictogram as normalizeCoreRuntimePictogram
} from '@cboard-communication-core/runtimePictogram'
import {
  buildPictogramSemantics,
  normalizePictogramSemantics,
  PICTOGRAM_SEMANTICS_VERSION,
  rankPictogramCandidates
} from '@cboard-communication-core/pictogramSemantics'

export interface RuntimePictogramSource {
  provider: string
  originalId: string
  name: string
  license: string
  licenseUrl: string | null
  author: string | null
  authorUrl: string | null
  sourceUrl: string
  repoKey: string | null
}

export interface RuntimePictogram {
  semantics?: import('@cboard-communication-core/pictogramSemantics').PictogramSemantics
  id: string
  label: string
  vocalization: string
  image: string
  backgroundColor: string
  source: RuntimePictogramSource
}

export interface PictogramSearchResult {
  token: string
  pictogram: RuntimePictogram
}

export interface PictogramPortResult<T> {
  ok: boolean
  message: string
  value?: T
}

export interface PictogramSearchPort {
  readonly configured: boolean
  search(tokens: string[]): Promise<PictogramPortResult<PictogramSearchResult[]>>
  cache(pictogram: RuntimePictogram): Promise<PictogramPortResult<RuntimePictogram>>
}

interface RequestResult {
  statusCode: number
  data: unknown
}

interface DownloadResult {
  statusCode: number
  tempFilePath: string
}

interface SaveResult {
  savedFilePath: string
}

interface PictogramSearchDependencies {
  verifyImage?: (source: string) => Promise<{ status: string }>
  apiBaseUrl: string
  request: (options: {
    url: string
    method: 'POST'
    data: { tokens: string[] }
    header: Record<string, string>
  }) => Promise<RequestResult>
  downloadFile: (options: { url: string }) => Promise<DownloadResult>
  saveFile: (options: { tempFilePath: string }) => Promise<SaveResult>
}

const MAX_SEARCH_TOKENS = 12
const MAX_TOKEN_LENGTH = 24

function normalizeBaseUrl(value: string) {
  return String(value || '').trim().replace(/\/+$/, '')
}

function normalizeTokens(tokens: string[]) {
  const seen = new Set<string>()

  return (Array.isArray(tokens) ? tokens : [])
    .map(token => String(token || '').trim())
    .filter(token => {
      if (!token || token.length > MAX_TOKEN_LENGTH || seen.has(token)) {
        return false
      }
      seen.add(token)
      return true
    })
    .slice(0, MAX_SEARCH_TOKENS)
}

function getApiOrigin(baseUrl: string) {
  const match = baseUrl.match(/^(https?:\/\/[^/]+)/i)
  return match ? match[1] : ''
}

export function resolveTrustedImageUrl(baseUrl: string, imageUrl: unknown) {
  baseUrl = normalizeBaseUrl(baseUrl)
  const value = String(imageUrl || '').trim()
  const origin = getApiOrigin(baseUrl)
  if (!origin || !value) return ''

  if (value.startsWith('/')) {
    if (value.startsWith('/pictograms/')) return baseUrl + value
    return origin + value
  }

  if (value.startsWith(origin + '/pictograms/'))
    return baseUrl + value.slice(origin.length)
  return value === origin || value.startsWith(origin + '/') ? value : ''
}

function normalizePictogram(baseUrl: string, value: unknown, searchToken?: string): RuntimePictogram | null {
  if (!value || typeof value !== 'object') return null

  const raw = value as Record<string, unknown>
  const image = resolveTrustedImageUrl(baseUrl, raw.image || raw.imageUrl)

  if (!image) return null

  // Invalid evidence must not disappear and become a legacy/no-evidence item.
  const hasSemantics = Object.prototype.hasOwnProperty.call(raw, 'semantics')
  const semantics = hasSemantics ? normalizePictogramSemantics(raw.semantics) : null
  if (hasSemantics && !semantics) return null
  const normalized = normalizeCoreRuntimePictogram({
    ...raw,
    image
  }) as RuntimePictogram | null
  if (!normalized || !searchToken || !semantics ||
      semantics.mappingVersion === PICTOGRAM_SEMANTICS_VERSION) return normalized

  // This observed old search contract is the only migration allowed here.
  // Stored caches and unknown versions retain the shared stale-evidence guard.
  if (semantics.mappingVersion !== '2026-10-18.1') return null
  const source = normalized.source
  const equalText = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase()
  const rawLabels = raw.labels as Record<string, unknown> | undefined
  const sourceLabels = rawLabels && rawLabels[semantics.sourceLanguage]
  if (source.provider !== 'arasaac' || !/^\d+$/.test(source.originalId) ||
      image !== baseUrl + `/pictograms/arasaac/${source.originalId}/image` ||
      !equalText(searchToken, semantics.queryText) || semantics.relation === 'conflict' ||
      !semantics.sourceLabels.length || !Array.isArray(sourceLabels) ||
      !semantics.sourceLabels.every(label => sourceLabels.some(value => typeof value === 'string' && equalText(label, value)))) return null

  // Rebuild from source identity/labels, not old ranking or concept claims.
  const rebuilt = buildPictogramSemantics({
    token: searchToken,
    // Old lookup text is also untrusted evidence (e.g. apple for 回家).
    // Audited IDs and source concepts remain available to the shared ranker.
    query: searchToken,
    locale: semantics.sourceLanguage,
    provider: source.provider,
    originalId: source.originalId,
    sourceLabels: semantics.sourceLabels,
    sourceDefinitions: semantics.sourceDefinitions,
    sourceCategories: semantics.sourceCategories
  })
  return { ...normalized, semantics: { ...rebuilt, requiresReview: true } }
}

export function createPictogramSearchPort(
  dependencies: PictogramSearchDependencies
): PictogramSearchPort {
  const apiBaseUrl = normalizeBaseUrl(dependencies.apiBaseUrl)
  const configured = Boolean(getApiOrigin(apiBaseUrl))

  return {
    configured,

    async search(tokens) {
      const queryTokens = normalizeTokens(tokens)
      if (!configured) {
        return { ok: false, message: '在线补图尚未配置，请先部署 cboard-api。' }
      }
      if (!queryTokens.length) {
        return { ok: true, message: '没有需要搜索的缺词。', value: [] }
      }

      try {
        const response = await dependencies.request({
          url: apiBaseUrl + '/pictograms/search',
          method: 'POST',
          data: { tokens: queryTokens },
          header: { 'Content-Type': 'application/json' }
        })
        if (response.statusCode < 200 || response.statusCode >= 300) {
          return { ok: false, message: '在线补图服务暂时不可用。' }
        }

        const payload = response.data as { results?: unknown[] } | null
        const payloadResults =
          payload && Array.isArray(payload.results) ? payload.results : []
        const normalizedResults = payloadResults
          .map(item => {
            if (!item || typeof item !== 'object') return null
            const raw = item as Record<string, unknown>
            const token = String(raw.token || '').trim()
            const pictogram = normalizePictogram(apiBaseUrl, raw.pictogram, token)
            return token && pictogram ? { token, pictogram } : null
          })
          .filter((item): item is PictogramSearchResult => Boolean(item))
        const results = queryTokens.flatMap(token => rankPictogramCandidates(token,
          normalizedResults.filter(item => item.token === token).map(item => item.pictogram))
          .map(pictogram => ({ token, pictogram })))

        return {
          ok: true,
          message: results.length ? '已找到候选图，请照护者确认。' : payloadResults.length
            ? '返回的候选未通过来源、版本或词义核验，尚未采用；请重新搜索或选择图片。'
            : '暂时没有找到合适图片。',
          value: results
        }
      } catch (error) {
        return { ok: false, message: '网络不可用，已保留离线沟通功能。' }
      }
    },

    async cache(pictogram) {
      const epoch = currentImageOperationEpoch()
      const normalized = normalizePictogram(apiBaseUrl, pictogram)
      if (!configured || !normalized) {
        return { ok: false, message: '候选图片来源无效，未保存。' }
      }

      try {
        const downloaded = await dependencies.downloadFile({
          url: normalized.image
        })
        if (
          downloaded.statusCode < 200 ||
          downloaded.statusCode >= 300 ||
          !downloaded.tempFilePath
        ) {
          return { ok: false, message: '候选图片下载失败，请稍后重试。' }
        }

        const saved = await dependencies.saveFile({
          tempFilePath: downloaded.tempFilePath
        })
        if (!saved.savedFilePath) {
          return { ok: false, message: '候选图片无法保存到本机。' }
        }

        if (!dependencies.verifyImage || (await dependencies.verifyImage(saved.savedFilePath)).status !== 'available') {
          return { ok: false, message: '图片文件未通过本机读取和解码核验，尚未采用，请重试。' }
        }

        if (epoch !== currentImageOperationEpoch()) return { ok: false, message: '操作范围已变化，图片未采用。' }
        return {
          ok: true,
          message: '图片已确认并保存到本机。',
          value: { ...normalized, image: saved.savedFilePath }
        }
      } catch (error) {
        return { ok: false, message: '图片缓存失败，离线沟通不受影响。' }
      }
    }
  }
}
