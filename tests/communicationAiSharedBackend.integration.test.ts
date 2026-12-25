import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'

import { createTaroCommunicationAiPort } from '../src/platform/taroCommunicationAiPort'

const fixtureFile = process.env.CBOARD_SYNTHETIC_AI_FIXTURE
const harness = vi.hoisted(() => ({
  storage: new Map<string, unknown>(),
  base: '',
  token: '',
  actor: '',
  request: vi.fn()
}))

vi.mock('@tarojs/taro', () => ({ default: {
  getStorageSync: (key: string) => harness.storage.get(key),
  setStorageSync: (key: string, value: unknown) => harness.storage.set(key, value),
  request: harness.request
} }))
vi.mock('../src/config/runtimeCapabilities', () => ({
  apiBaseUrlFor: (capability: string) => capability === 'textAiFeatures' ? harness.base : ''
}))
vi.mock('../src/platform/taroCboardAccountPort', () => ({ taroCboardSessionStore: {
  load: () => ({ user: { id: harness.actor }, token: harness.token }),
  getAuthToken: () => harness.token
} }))

async function waitForState<T>(read: () => Promise<T>, matches: (state: T) => boolean) {
  const deadline = Date.now() + 5000
  do {
    const state = await read()
    if (matches(state)) return state
    await new Promise(resolve => setTimeout(resolve, 25))
  } while (Date.now() < deadline)
  throw new Error('Timed out waiting for the isolated backend state')
}

test.skipIf(!fixtureFile)('mini text AI recovers the same backend result after losing the response and settles only once', async () => {
  const fixture = JSON.parse(readFileSync(fixtureFile!, 'utf8'))
  expect(fixture.syntheticOnly).toBe(true)
  const base = new URL(fixture.base)
  expect(base.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  expect(base.href).toBe(base.origin + '/')
  harness.base = base.origin
  harness.token = fixture.token
  harness.actor = fixture.actor
  harness.storage.set(`care-selection-v1:${fixture.actor}`, { familyId: fixture.family, id: fixture.profile })
  harness.storage.set(`care-funding-v1:${fixture.actor}:${fixture.profile}`, fixture.funding)
  vi.stubEnv('TARO_APP_CARE_COLLABORATION', 'true')

  const headers = { Authorization: `Bearer ${fixture.controlToken}`, 'Content-Type': 'application/json' }
  const control = async (path: 'state' | 'provider', data?: unknown) => {
    const response = await fetch(new URL('/_synthetic/' + path, base), {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
      ...(data ? { method: 'POST', body: JSON.stringify(data) } : {})
    })
    expect(response.status).toBe(200)
    return response.json()
  }

  const replayHeaders: boolean[] = []
  let loseResponse = true
  harness.request.mockImplementation(async options => {
    const url = new URL(options.url)
    expect(url.origin).toBe(base.origin)
    expect(url.pathname).toBe('/gpt/communication/sentences')
    expect(options.data.context.recentSentences).toEqual([])
    const abort = new AbortController()
    const pending = fetch(url, {
      method: options.method,
      headers: options.header,
      body: JSON.stringify(options.data),
      redirect: 'error',
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(6000)])
    })
    if (loseResponse) {
      loseResponse = false
      const outcome = pending.then(response => ({ response }), error => ({ error }))
      await waitForState(() => control('state'), state => state.provider.calls === 1)
      abort.abort()
      expect(await outcome).toHaveProperty('error')
      throw new Error('request:fail timeout')
    }
    const response = await pending
    replayHeaders.push(response.headers.get('x-care-idempotency-replayed') === 'true')
    return { statusCode: response.status, data: await response.json() }
  })

  try {
    const before = await control('state')
    expect(before.provider.calls).toBe(0)
    expect(before.funding.weeklyUsed).toBe(0)
    await control('provider', { operation: 'sentences', mode: 'delay' })
    const input = {
      pictogramLabels: ['我', '喝水'],
      candidateCount: 2,
      context: { recentSentences: ['合成本地历史，不应发送'] }
    }
    const result = await createTaroCommunicationAiPort().generateSentences(input)
    expect(result).toMatchObject({ ok: false, code: 'AI_REQUEST_RESULT_UNKNOWN' })

    const settled = await waitForState(() => control('state'), state =>
      state.receipts.some((row: { status: string; hasResult: boolean }) => row.status === 'settled' && row.hasResult))
    const reopened = createTaroCommunicationAiPort()
    const recovered = await reopened.generateSentences(input)
    expect(recovered).toMatchObject({ ok: true, value: { candidates: ['我喝水。', '我的意思是：我喝水。'] } })
    expect(await reopened.generateSentences(input)).toEqual(recovered)
    expect(replayHeaders).toEqual([true, true])

    const requestKeys = harness.request.mock.calls.map(([options]) => options.header['Idempotency-Key'])
    expect(requestKeys).toHaveLength(3)
    expect(requestKeys[0]).toMatch(/^cai_[a-f0-9]{64}$/)
    expect(new Set(requestKeys).size).toBe(1)
    const after = await control('state')
    expect(after).toEqual(settled)
    expect(after.provider).toMatchObject({ calls: 1, unexpected: 0, invalidAuthorization: 0 })
    expect(after.requestCount).toBe(1)
    expect(after.funding.weeklyUsed).toBe(3)
    expect(after.receipts).toHaveLength(1)
    expect(after.receipts[0]).toMatchObject({ requestId: requestKeys[0], status: 'settled', actual: 3, hasResult: true })
  } finally {
    vi.unstubAllEnvs()
  }
}, 18000)
