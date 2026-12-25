import { describe, expect, test, vi } from 'vitest'

import {
  getWeappPublicReviewImageReference,
  receiverVisualIntent,
  reviewPublicPictogramsForWeapp,
  sha256ArrayBufferHex
} from './pictogramVisualReview'
import type { RuntimePictogram } from './pictogramSearchPort'

function makePicture(id: string, image: string, provider = 'curated'): RuntimePictogram {
  return {
    id,
    label: id,
    vocalization: id,
    image,
    backgroundColor: '#ffffff',
    source: {
      provider,
      originalId: id,
      name: id,
      license: 'CC BY-SA 4.0',
      licenseUrl: null,
      author: null,
      authorUrl: null,
      sourceUrl: image,
      repoKey: null
    }
  }
}

describe('weapp pictogram visual review', () => {
  const apiBase = 'https://app.tuyujia.com.cn/api'

  test('detects high-risk receiver visual intents and rejects private images', () => {
    expect(receiverVisualIntent('眼镜盒', '请找眼镜盒，不是眼镜')).toMatchObject({
      intent: '眼镜盒'
    })
    expect(receiverVisualIntent('眼镜', '请找眼镜盒，不是眼镜')).toMatchObject({
      intent: '眼镜'
    })
    expect(receiverVisualIntent('水', '我想喝水')).toBeNull()

    expect(
      getWeappPublicReviewImageReference(
        makePicture('glasses_case', 'https://app.tuyujia.com.cn/api/pictograms/curated/glasses_case/image'),
        apiBase
      )
    ).toEqual({
      id: '/pictograms/curated/glasses_case/image',
      href: 'https://app.tuyujia.com.cn/api/pictograms/curated/glasses_case/image'
    })

    expect(
      getWeappPublicReviewImageReference(
        makePicture('private', 'https://app.tuyujia.com.cn/api/pictograms/curated/glasses_case/image', 'device-private'),
        apiBase
      )
    ).toBeNull()
    expect(
      getWeappPublicReviewImageReference(
        makePicture('external', 'https://evil.example/pictograms/curated/glasses_case/image'),
        apiBase
      )
    ).toBeNull()
  })

  test('filters conflict pictograms and promotes verified match to front', async () => {
    const wrong = makePicture(
      'wrong-glasses',
      'https://app.tuyujia.com.cn/api/pictograms/arasaac/1234/image',
      'arasaac'
    )
    const right = makePicture(
      'glasses-case',
      'https://app.tuyujia.com.cn/api/pictograms/curated/glasses_case/image',
      'curated'
    )
    const wrongBytes = new Uint8Array([1, 2, 3, 4]).buffer
    const rightBytes = new Uint8Array([5, 6, 7, 8]).buffer
    const wrongHash = sha256ArrayBufferHex(wrongBytes)
    const rightHash = sha256ArrayBufferHex(rightBytes)

    const requestReview = vi.fn(async () => ({
      ok: true,
      message: 'ok',
      value: {
        reviews: [
          {
            id: '/pictograms/arasaac/1234/image',
            sha256: wrongHash,
            verdict: 'conflict' as const,
            observed: '只有一副眼镜，没有盒子'
          },
          {
            id: '/pictograms/curated/glasses_case/image',
            sha256: rightHash,
            verdict: 'match' as const,
            observed: '眼镜盒'
          }
        ]
      }
    }))

    const outcome = await reviewPublicPictogramsForWeapp(
      [wrong, right],
      receiverVisualIntent('眼镜盒', '请找眼镜盒，不是眼镜'),
      {
        apiBase,
        fetchImageBytes: async url => (url.includes('1234') ? wrongBytes : rightBytes),
        requestReview
      }
    )

    expect(requestReview).toHaveBeenCalledTimes(1)
    expect(outcome.suggestions.map(item => item.id)).toEqual(['glasses-case'])
    expect(outcome.reviews.map(item => item.verdict)).toEqual(['conflict', 'match'])
  })

  test('falls back safely without losing candidates if review API fails', async () => {
    const pic = makePicture(
      'glasses-case',
      'https://app.tuyujia.com.cn/api/pictograms/curated/glasses_case/image'
    )
    const outcome = await reviewPublicPictogramsForWeapp(
      [pic],
      receiverVisualIntent('眼镜盒', '请找眼镜盒'),
      {
        apiBase,
        fetchImageBytes: async () => new Uint8Array([9, 9]).buffer,
        requestReview: async () => ({ ok: false, message: 'timeout' })
      }
    )
    expect(outcome.suggestions).toEqual([pic])
    expect(outcome.reviews).toEqual([])
  })
})
