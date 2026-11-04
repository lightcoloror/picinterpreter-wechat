import { expect, test, vi } from 'vitest'
import { apiBaseUrlFor, createRuntimeCapabilities } from '../src/config/runtimeCapabilities'
import { createCommunicationAiPort } from '../src/platform/communicationAiPort'

test('first release disabled text AI never dispatches text operations', async () => {
  const flags = createRuntimeCapabilities({ releaseChannel: 'production',
    apiBaseUrl: 'https://tuyujia.com.cn/api', enableAiFeatures: 'false', enableTextAiFeatures: 'false' })
  expect(flags.textAiFeatures).toBe(false)
  const request = vi.fn(async () => ({ statusCode: 200, data: {} }))
  const port = createCommunicationAiPort({ apiBaseUrl: apiBaseUrlFor('aiFeatures', flags),
    textApiBaseUrl: apiBaseUrlFor('textAiFeatures', flags), getAuthToken: () => 'synthetic-token', request })
  expect((await port.generateSentences({ pictogramLabels: ['喝水'] })).ok).toBe(false)
  expect((await port.resegment({ text: '我想喝水' })).ok).toBe(false)
  expect(request).not.toHaveBeenCalled()
})
