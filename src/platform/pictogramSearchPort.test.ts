import { describe, expect, test, vi } from 'vitest'

import { createPictogramSearchPort, resolveTrustedImageUrl } from './pictogramSearchPort'
import { buildPictogramSemantics, isPictogramSemanticMatchAllowed, PICTOGRAM_SEMANTICS_VERSION } from '@cboard-communication-core/pictogramSemantics'

test('cached preview uses the same API mount as downloads', () => {
  const base = 'https://api.example.test/api/'
  const path = '/pictograms/arasaac/123/image'
  expect(resolveTrustedImageUrl(base, 'https://api.example.test' + path)).toBe(base.slice(0, -1) + path)
  expect(resolveTrustedImageUrl(base, base.slice(0, -1) + path)).toBe(base.slice(0, -1) + path)
  expect(resolveTrustedImageUrl(base, 'https://foreign.invalid' + path)).toBe('')
})

const apiPictogram = {
  id: 'runtime_arasaac_123',
  imageUrl: '/pictograms/arasaac/123/image',
  labels: { zh: ['苹果'], en: ['apple'] },
  source: {
    provider: 'arasaac',
    originalId: '123',
    name: 'ARASAAC',
    license: 'CC BY-NC-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    author: 'Sergio Palao',
    authorUrl: 'https://arasaac.org/',
    sourceUrl: 'https://arasaac.org/pictograms/123'
  }
}

const openSymbolsApiPictogram = {
  id: 'runtime_opensymbols_medicine',
  imageUrl:
    '/pictograms/opensymbols/signed-candidate.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/image',
  labels: { zh: ['药瓶'], en: ['medicine bottle'] },
  source: {
    provider: 'opensymbols',
    originalId: 'medicine-bottle',
    name: 'OpenSymbols / mulberry',
    license: 'CC BY-SA 2.0 UK',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/2.0/uk/',
    author: 'Paxtoncrafts Charitable Trust',
    authorUrl: 'https://mulberrysymbols.org/',
    sourceUrl:
      'https://www.opensymbols.org/symbols/mulberry/medicine-bottle',
    repoKey: 'mulberry'
  }
}

function createHarness(apiBaseUrl = 'https://api.example.test') {
  const request = vi.fn(async () => ({
    statusCode: 200,
    data: { results: [{ token: '苹果', pictogram: apiPictogram }] }
  }))
  const downloadFile = vi.fn(async () => ({
    statusCode: 200,
    tempFilePath: 'wxfile://temp/apple.png'
  }))
  const saveFile = vi.fn(async () => ({
    savedFilePath: 'wxfile://saved/apple.png'
  }))

  return {
    request,
    downloadFile,
    saveFile,
    port: createPictogramSearchPort({verifyImage: async () => ({status: 'available'}),
      apiBaseUrl,
      request,
      downloadFile,
      saveFile
    })
  }
}

describe('pictogramSearchPort', () => {
  function oldReturnCandidate(id = '29714', label = 'return') {
    return {
      ...apiPictogram,
      id: `runtime_arasaac_${id}`,
      imageUrl: `/pictograms/arasaac/${id}/image`,
      label,
      labels: { zh: [], en: [label, ...(label === 'return' ? ['come back'] : [])] },
      source: { ...apiPictogram.source, originalId: id, sourceUrl: `https://arasaac.org/pictograms/${id}` },
      semantics: {
        ...buildPictogramSemantics({ token: '回家', query: label, provider: 'arasaac', originalId: id,
          locale: 'en', sourceLabels: [label, ...(label === 'return' ? ['come back'] : [])] }),
        mappingVersion: '2026-10-18.1'
      }
    }
  }

  test('rechecks known server mapping against source identity and keeps manual review', async () => {
    const h = createHarness()
    h.request.mockResolvedValue({ statusCode: 200, data: { results: [
      { token: '回家', pictogram: oldReturnCandidate('16805', 'arrive') },
      { token: '回家', pictogram: oldReturnCandidate() }
    ] } })
    const result = await h.port.search(['回家'])
    expect(result.value?.map(item => item.pictogram.source.originalId)).toEqual(['29714', '16805'])
    expect(result.value?.map(item => item.pictogram.semantics?.candidateMatch)).toEqual(['strong', 'approximate'])
    expect(result.value?.every(item => item.pictogram.semantics?.mappingVersion === PICTOGRAM_SEMANTICS_VERSION && item.pictogram.semantics.requiresReview)).toBe(true)
    expect(h.downloadFile).not.toHaveBeenCalled()
  })

  test.each(['2099-01-01.1', 'unknown', ''])('does not migrate unrecognized mapping %s', async mappingVersion => {
    const h = createHarness(); const candidate = oldReturnCandidate()
    candidate.semantics.mappingVersion = mappingVersion
    h.request.mockResolvedValue({ statusCode: 200, data: { results: [{ token: '回家', pictogram: candidate }] } })
    const result = await h.port.search(['回家'])
    expect(result.value).toEqual([])
    expect(result.message).toContain('未通过')
    expect(result.message).not.toContain('没有找到')
  })

  test.each([
    ['invalid schema', (p: any) => { p.semantics.schemaVersion = 2 }],
    ['null schema', (p: any) => { p.semantics = null }],
    ['array schema', (p: any) => { p.semantics = [] }],
    ['different original query', (p: any) => { p.semantics.queryText = '离家' }],
    ['explicit conflict', (p: any) => { p.semantics.relation = 'conflict' }],
    ['empty source labels', (p: any) => { p.semantics.sourceLabels = [] }],
    ['conflicting source labels', (p: any) => { p.semantics.sourceLabels = ['leave home']; p.labels.en = ['leave home'] }],
    ['source labels disagree', (p: any) => { p.labels.en = ['apple'] }],
    ['source identity disagrees with image', (p: any) => { p.source.originalId = '123' }]
  ])('rejects %s instead of downgrading it into a legacy candidate', async (_name, change) => {
    const h = createHarness(); const candidate = oldReturnCandidate(); change(candidate)
    h.request.mockResolvedValue({ statusCode: 200, data: { results: [{ token: '回家', pictogram: candidate }] } })
    expect((await h.port.search(['回家'])).value).toEqual([])
  })

  test('even an audited ID remains review-required after known-version migration', async () => {
    const h = createHarness(); const candidate = oldReturnCandidate('37828', 'quiet')
    candidate.semantics = { ...buildPictogramSemantics({ token: '安静', provider: 'arasaac', originalId: '37828', locale: 'en', sourceLabels: ['quiet'] }), mappingVersion: '2026-10-18.1' }
    expect(candidate.semantics.requiresReview).toBe(false)
    h.request.mockResolvedValue({ statusCode: 200, data: { results: [{ token: '安静', pictogram: candidate }] } })
    const result = (await h.port.search(['安静'])).value![0]
    expect(result.pictogram.semantics?.requiresReview).toBe(true)
    expect(isPictogramSemanticMatchAllowed('安静', result.pictogram.semantics)).toBe(false)
  })

  test('forged old ranking evidence cannot promote an unrelated source', async () => {
    const h = createHarness(); const candidate = oldReturnCandidate('123', 'apple')
    Object.assign(candidate.semantics, { conceptId: 'aac:go-home', candidateMatch: 'strong', candidateEvidence: 'arasaac:29714:2026-10-14', relation: 'reviewed', requiresReview: false })
    h.request.mockResolvedValue({ statusCode: 200, data: { results: [{ token: '回家', pictogram: candidate }] } })
    expect((await h.port.search(['回家'])).value).toEqual([])
  })

  test('does not migrate a stored cache item outside the fresh search boundary', async () => {
    const h = createHarness(); const candidate = oldReturnCandidate()
    const cached = await h.port.cache({ ...candidate, vocalization: candidate.label, image: 'https://api.example.test'+candidate.imageUrl, backgroundColor: '#ffffff', source: { ...candidate.source, repoKey: null } })
    expect(cached.value?.semantics?.mappingVersion).toBe('2026-10-18.1')
  })

  test('keeps current mapping and original reviewed constraint', async () => {
    const h = createHarness(); const candidate = oldReturnCandidate()
    candidate.semantics.mappingVersion = PICTOGRAM_SEMANTICS_VERSION
    h.request.mockResolvedValue({ statusCode: 200, data: { results: [{ token: '回家', pictogram: candidate }] } })
    expect((await h.port.search(['回家'])).value?.[0].pictogram.semantics?.candidateMatch).toBe('strong')
  })
  test.each([
    '/pictograms/arasaac/123/image',
    'https://api.example.test/pictograms/arasaac/123/image',
    'https://api.example.test/api/pictograms/arasaac/123/image'
  ])('preserves the production API mount when downloading %s', async imageUrl => {
    const h = createHarness('https://api.example.test/api')
    h.request.mockResolvedValue({statusCode: 200, data: {results: [{token: '苹果', pictogram: {...apiPictogram, imageUrl}}]}})
    const result = await h.port.search(['苹果'])
    expect(result.value![0].pictogram.image).toBe('https://api.example.test/api/pictograms/arasaac/123/image')
    await h.port.cache(result.value![0].pictogram)
    expect(h.downloadFile).toHaveBeenCalledWith({url: 'https://api.example.test/api/pictograms/arasaac/123/image'})
  })
  test('sends only bounded missing tokens to cboard-api', async () => {
    const harness = createHarness()
    const result = await harness.port.search([
      '苹果',
      '苹果',
      '',
      ...Array.from({ length: 20 }, (_, index) => `词${index}`)
    ])

    expect(result.ok).toBe(true)
    expect(result.value?.[0].pictogram.image).toBe(
      'https://api.example.test/pictograms/arasaac/123/image'
    )
    expect(harness.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://api.example.test/pictograms/search',
        data: { tokens: expect.any(Array) }
      })
    )
    expect(harness.request.mock.calls[0][0].data.tokens).toHaveLength(12)
  })

  test('rejects third-party image URLs returned outside the API domain', async () => {
    const harness = createHarness()
    harness.request.mockResolvedValueOnce({
      statusCode: 200,
      data: {
        results: [
          {
            token: '苹果',
            pictogram: { ...apiPictogram, imageUrl: 'https://evil.test/a.png' }
          }
        ]
      }
    })

    await expect(harness.port.search(['苹果'])).resolves.toEqual(
      expect.objectContaining({ ok: true, value: [] })
    )
  })

  test('rejects AI images until a reviewed attribution contract exists', async () => {
    const harness = createHarness()
    harness.request.mockResolvedValueOnce({
      statusCode: 200,
      data: {
        results: [
          {
            token: '苹果',
            pictogram: {
              ...apiPictogram,
              source: {
                ...apiPictogram.source,
                provider: 'ai-generated',
                name: 'AI 生成图片'
              }
            }
          }
        ]
      }
    })

    await expect(harness.port.search(['苹果'])).resolves.toEqual(
      expect.objectContaining({ ok: true, value: [] })
    )
    expect(harness.downloadFile).not.toHaveBeenCalled()
  })

  test('downloads and saves a confirmed candidate for offline reuse', async () => {
    const harness = createHarness()
    const search = await harness.port.search(['苹果'])
    const result = await harness.port.cache(search.value![0].pictogram)

    expect(result).toEqual(
      expect.objectContaining({
        ok: true,
        value: expect.objectContaining({ image: 'wxfile://saved/apple.png' })
      })
    )
    expect(harness.downloadFile).toHaveBeenCalledWith({
      url: 'https://api.example.test/pictograms/arasaac/123/image'
    })
  })

  test('preserves OpenSymbols attribution and caches its API proxy locally', async () => {
    const harness = createHarness()
    harness.request.mockResolvedValueOnce({
      statusCode: 200,
      data: {
        results: [
          { token: '药瓶', pictogram: openSymbolsApiPictogram }
        ]
      }
    })

    const search = await harness.port.search(['药瓶'])
    expect(search.value?.[0].pictogram).toEqual(
      expect.objectContaining({
        image:
          'https://api.example.test/pictograms/opensymbols/signed-candidate.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/image',
        source: expect.objectContaining({
          provider: 'opensymbols',
          name: 'OpenSymbols / mulberry',
          license: 'CC BY-SA 2.0 UK',
          repoKey: 'mulberry'
        })
      })
    )

    const cached = await harness.port.cache(search.value![0].pictogram)
    expect(cached).toEqual(
      expect.objectContaining({
        ok: true,
        value: expect.objectContaining({
          image: 'wxfile://saved/apple.png',
          source: expect.objectContaining({
            provider: 'opensymbols',
            originalId: 'medicine-bottle'
          })
        })
      })
    )
    expect(harness.downloadFile).toHaveBeenCalledWith({
      url:
        'https://api.example.test/pictograms/opensymbols/signed-candidate.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/image'
    })
  })

  test('keeps offline communication available when no API is configured', async () => {
    const harness = createHarness('')
    await expect(harness.port.search(['苹果'])).resolves.toEqual(
      expect.objectContaining({ ok: false, message: expect.stringContaining('尚未配置') })
    )
    expect(harness.request).not.toHaveBeenCalled()
  })
})
