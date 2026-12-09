import type { BoardDTO, TileDTO } from '@cboard-communication-core/dto'

export interface WaterClarificationChoice {
  meaning: string
  sentence: string
  cardLabels: string[]
}

export interface WaterClarificationRequest {
  pictogramLabels: ['我', '水']
  candidateMode: 'compose-question'
  meaningOptions: string[]
  context: {
    recentSentences: string[]
    candidateFeedback: Array<{ sentence: string; feedback: 'up' | 'down' }>
  }
}

export interface WaterClarificationRecommendation {
  question: string
  signature: string
  options: WaterClarificationChoice[]
}

const CHOICES: WaterClarificationChoice[] = [
  { meaning: '水洒了', sentence: '水洒了。', cardLabels: ['水', '洒了'] },
  { meaning: '不想喝水', sentence: '我不想喝水。', cardLabels: ['我', '不', '喝', '水'] },
  { meaning: '你要冷水', sentence: '我要冷水。', cardLabels: ['我', '要', '冷水'] },
  { meaning: '想喝热水', sentence: '我想喝热水。', cardLabels: ['我', '喝', '热水'] }
]

export const WATER_CLARIFICATION_CHOICES: ReadonlyArray<WaterClarificationChoice> = CHOICES

function isPrivateCard(item: unknown): boolean {
  if (!item || typeof item !== 'object') return false
  const tile = item as Record<string, unknown>
  if (tile.personId || tile.textOnly) return true
  const personalReference = tile.personalReference as Record<string, unknown> | undefined
  if (personalReference && personalReference.personId) return true
  const attribution = tile.pictogramAttribution as Record<string, unknown> | undefined
  if (attribution && attribution.provider === 'device-private') return true
  return false
}

export function waterClarificationDenials(sentences: string[] = []): string[] {
  const normalized = new Set(
    sentences.map(sentence => String(sentence || '').trim().replace(/[。！？.!?]$/u, ''))
  )
  return CHOICES
    .filter(choice => normalized.has(choice.sentence.slice(0, -1)))
    .map(choice => choice.meaning)
}

export interface WaterClarificationOutputTile {
  label?: string
  personId?: string
  textOnly?: boolean
  personalReference?: { personId?: string }
  pictogramAttribution?: { provider?: string }
}

// Keep raw context and private aliases on-device; only send reviewed public meanings.
export function buildWaterClarificationRequest(
  output: ReadonlyArray<WaterClarificationOutputTile>,
  rejected: string[] = [],
  previousQuestions: string[] = []
): WaterClarificationRequest | null {
  if (
    !Array.isArray(output) ||
    output.length !== 2 ||
    output[0]?.label !== '我' ||
    output[1]?.label !== '水' ||
    output.some(isPrivateCard)
  ) {
    return null
  }
  const meaningOptions = CHOICES
    .map(choice => choice.meaning)
    .filter(meaning => !rejected.includes(meaning))
  if (
    meaningOptions.length < 2 ||
    (meaningOptions.length === 2 &&
      previousQuestions.includes(meaningOptions.slice().sort().join('|')))
  ) {
    return null
  }
  return {
    pictogramLabels: ['我', '水'],
    candidateMode: 'compose-question',
    meaningOptions,
    context: { recentSentences: [], candidateFeedback: [] }
  }
}

export function readWaterClarification(
  response: {
    candidates?: string[]
    composedMeaningIndexes?: number[]
    isOfflineFallback?: boolean
  } | null | undefined,
  request: WaterClarificationRequest,
  previousQuestions: string[] = []
): WaterClarificationRecommendation | null {
  const indexes = response?.composedMeaningIndexes
  if (
    response?.isOfflineFallback !== false ||
    !Array.isArray(indexes) ||
    indexes.length < 2 ||
    indexes.length > 3 ||
    new Set(indexes).size !== indexes.length ||
    indexes.some(
      index => !Number.isInteger(index) || index < 1 || index > request.meaningOptions.length
    )
  ) {
    return null
  }
  const meanings = indexes.map(index => request.meaningOptions[index - 1])
  const question = `${meanings.join('，还是')}？`
  const signature = meanings.slice().sort().join('|')
  if (response.candidates?.[0] !== question || previousQuestions.includes(signature)) {
    return null
  }
  const options = meanings
    .map(meaning => CHOICES.find(choice => choice.meaning === meaning))
    .filter((item): item is WaterClarificationChoice => Boolean(item))
  return options.length === meanings.length ? { question, signature, options } : null
}

export function resolveWaterClarificationTiles(
  boards: BoardDTO[],
  choice: WaterClarificationChoice
): TileDTO[] {
  const allTiles = boards.flatMap(board => board.tiles || [])
  const findTileByLabel = (label: string): TileDTO | null => {
    const exact = allTiles.find(
      tile =>
        !tile.loadBoardId &&
        (tile.label === label || tile.vocalization === label) &&
        !isPrivateCard(tile)
    )
    if (exact) return exact
    const synonymMatch = allTiles.find(
      tile =>
        !tile.loadBoardId &&
        Array.isArray(tile.communication?.synonyms) &&
        tile.communication.synonyms.includes(label) &&
        !isPrivateCard(tile)
    )
    return synonymMatch || null
  }

  return choice.cardLabels
    .map(label => findTileByLabel(label))
    .filter((tile): tile is TileDTO => Boolean(tile))
}
