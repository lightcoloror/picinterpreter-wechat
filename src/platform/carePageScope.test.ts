import { expect, test } from 'vitest'
import { createCarePageOwner } from './carePageScope'

function fixture() {
  const state = { scope: 'A:', id: 'synthetic-account', token: 'synthetic-token', privacy: null as string | null, failed: false }
  const owner = createCarePageOwner({ readScopePrefix: () => {
    if (state.failed) throw new Error('synthetic read failure')
    return state.scope
  }, readIdentity: () => state.id ? { id: state.id, token: state.token } : null,
  readPrivacyGeneration: () => state.privacy })
  return { state, owner }
}

test('page keys stay owned by A while global scope is B; returning A can resume human work', () => {
  const { state, owner } = fixture()
  state.scope = 'B:'
  expect(owner.keyFor('draft')).toBe('A:draft')
  expect(owner.isCurrent()).toBe(false)
  state.scope = 'A:'
  expect(owner.isCurrent()).toBe(true)
})

test('repository reads and writes are blocked before the foreign target is invoked', () => {
  const { state, owner } = fixture()
  const calls: string[] = []
  const repository = owner.guard({ read() { calls.push('read'); return 'snapshot-A' }, write() { calls.push('write') } })
  expect(repository.read()).toBe('snapshot-A')
  state.scope = 'B:'
  expect(() => repository.read()).toThrow(/档案/)
  expect(() => repository.write()).toThrow(/档案/)
  expect(calls).toEqual(['read'])
})

test('guard preserves receiver identity, non-function fields and async return values', async () => {
  const { owner } = fixture()
  const resource = { value: 4, read() { return this.value }, async write(n: number) { this.value=n; return this.value } }
  const guarded = owner.guard(resource)
  expect(guarded.value).toBe(4)
  await expect(guarded.write(7)).resolves.toBe(7)
  expect(guarded.read()).toBe(7)
})

test('same-account token replacement, logout and account changes cannot reuse the old page', () => {
  const { state, owner } = fixture()
  state.token = 'synthetic-token-2'
  expect(owner.isCurrent()).toBe(false)
  state.token = 'synthetic-token'; state.id = ''
  expect(owner.isCurrent()).toBe(false)
  state.id = 'synthetic-account-2'
  expect(owner.isCurrent()).toBe(false)
})

test('privacy clearing invalidates the old page even when profile and guest identity are unchanged', () => {
  const { state, owner } = fixture()
  state.privacy = 'synthetic-new-clear-generation'
  expect(owner.isCurrent()).toBe(false)
  expect(() => owner.assertCurrent()).toThrow(/清理/)
})

test('unreadable scope or clear marker fails closed, without recapturing another owner', () => {
  const { state, owner } = fixture()
  state.failed = true
  expect(owner.isCurrent()).toBe(false)
  state.failed = false; state.scope='B:'
  expect(owner.isCurrent()).toBe(false)
  const invalid = createCarePageOwner({readScopePrefix:()=>{throw Error('synthetic')},readIdentity:()=>null})
  expect(invalid.isCurrent()).toBe(false)
})
