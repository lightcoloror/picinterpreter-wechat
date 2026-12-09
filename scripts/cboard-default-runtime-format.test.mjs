import { test } from 'node:test'
import assert from 'node:assert/strict'
import { encodeCboardDefaultRuntimeBoards, decodeCboardDefaultRuntimeBoards } from './cboard-default-runtime-format.mjs'

test('review metadata is accepted without entering compact runtime or changing tile identity/order', () => {
  const tiles = [
    { id: 'person-a', label: '我', image: 'a.png', reviewedAt: '2026-11-22' },
    { id: 'negation', label: '不', reviewedAt: '2026-11-22' },
    { id: 'time', label: '今晚', reviewedAt: '2026-11-22' }
  ]
  const payload = encodeCboardDefaultRuntimeBoards([{ id: 'board', name: '合成', reviewedCatalogVersion: 2, tiles }])
  assert.deepEqual(decodeCboardDefaultRuntimeBoards(payload), [{ id: 'board', name: '合成', tiles: tiles.map(({ reviewedAt, ...tile }) => tile) }])
  assert.equal(JSON.stringify(payload).includes('reviewedAt'), false)
  assert.equal(JSON.stringify(payload).includes('reviewedCatalogVersion'), false)
})

test('unknown source fields still fail instead of being silently dropped', () => {
  assert.throws(() => encodeCboardDefaultRuntimeBoards([{ id: 'b', unsupported: true, tiles: [] }]), /unsupported fields/)
  assert.throws(() => encodeCboardDefaultRuntimeBoards([{ id: 'b', tiles: [{ id: 't', unknownMeaning: 'x' }] }]), /unsupported fields/)
})
