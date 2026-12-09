import { describe, expect, test } from 'vitest'

import {
  buildWaterClarificationRequest,
  readWaterClarification,
  waterClarificationDenials
} from './waterClarification'

describe('weapp online water clarification contract', () => {
  const waterPair = [{ label: '我' }, { label: '水' }]

  test('builds compose-question request only for public 我 + 水 pair', () => {
    expect(buildWaterClarificationRequest(waterPair)).toEqual({
      pictogramLabels: ['我', '水'],
      candidateMode: 'compose-question',
      meaningOptions: ['水洒了', '不想喝水', '你要冷水', '想喝热水'],
      context: { recentSentences: [], candidateFeedback: [] }
    })

    expect(buildWaterClarificationRequest([{ label: '我' }])).toBeNull()
    expect(
      buildWaterClarificationRequest([{ label: '我', personId: 'p1' }, { label: '水' }])
    ).toBeNull()
  })

  test('reads validated DeepSeek compose-question recommendation and prevents duplicate rounds', () => {
    const request = buildWaterClarificationRequest(waterPair)!
    const accepted = readWaterClarification(
      {
        candidates: ['水洒了，还是你要冷水？'],
        composedMeaningIndexes: [1, 3],
        isOfflineFallback: false
      },
      request
    )
    expect(accepted).toMatchObject({
      question: '水洒了，还是你要冷水？',
      signature: '你要冷水|水洒了'
    })
    expect(accepted?.options.map(item => item.sentence)).toEqual(['水洒了。', '我要冷水。'])

    // Offline fallback or mismatched text is rejected fail-closed.
    expect(
      readWaterClarification(
        {
          candidates: ['水洒了，还是你要冷水？'],
          composedMeaningIndexes: [1, 3],
          isOfflineFallback: true
        },
        request
      )
    ).toBeNull()
    expect(
      readWaterClarification(
        {
          candidates: ['随便编的问句？'],
          composedMeaningIndexes: [1, 3],
          isOfflineFallback: false
        },
        request
      )
    ).toBeNull()
    expect(
      readWaterClarification(
        {
          candidates: ['水洒了，还是你要冷水？'],
          composedMeaningIndexes: [1, 3],
          isOfflineFallback: false
        },
        request,
        ['你要冷水|水洒了']
      )
    ).toBeNull()
  })

  test('tracks denied meanings into round 2 and stops once exhausted', () => {
    const denials = waterClarificationDenials(['水洒了。', '我不想喝水。'])
    expect(denials).toEqual(['水洒了', '不想喝水'])
    const round2 = buildWaterClarificationRequest(waterPair, denials)
    expect(round2?.meaningOptions).toEqual(['你要冷水', '想喝热水'])
    expect(
      buildWaterClarificationRequest(waterPair, denials, ['你要冷水|想喝热水'])
    ).toBeNull()
  })
})
