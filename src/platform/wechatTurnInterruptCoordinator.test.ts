import { describe, expect, test, vi } from 'vitest'
import {
  createWechatTurnInterruptCoordinator, type WechatTurn, type WechatTurnRevocation
} from './wechatTurnInterruptCoordinator'

function harness() {
  let pending: WechatTurnRevocation[] = []
  let id = 0
  const events: string[] = []
  const tails: (() => void)[] = []
  const sendRevocation = vi.fn(async (_operation: WechatTurnRevocation) => {})
  const dependencies = {
    stopSpeech: () => { events.push('stop speech') },
    stopLocalPlayer: () => { events.push('stop local audio') },
    waitForTail: () => new Promise<void>(resolve => { events.push('tail gate'); tails.push(resolve) }),
    getAccountScope: () => 'acct',
    createId: () => String(++id),
    loadRevocations: () => structuredClone(pending),
    saveRevocations: (value: typeof pending) => { pending = structuredClone(value) },
    sendRevocation
  }
  return { dependencies, sendRevocation, events, tails, pending: () => pending,
    turns: createWechatTurnInterruptCoordinator(dependencies) }
}

describe('Wechat turn interrupt coordinator', () => {
  test('stops both players immediately and gates recording after invalidating the playback generation', async () => {
    const f = harness()
    let previous!: WechatTurn
    f.turns.play(turn => { previous = turn; f.events.push('play') })
    f.events.length = 0
    const start = vi.fn((turn: WechatTurn) => expect(turn.generation).toBe(previous.generation + 1))
    const press = f.turns.pressToRecord(start)
    expect(f.events).toEqual(['stop speech', 'stop local audio', 'tail gate'])
    const lateTts = vi.fn()
    if (f.turns.isCurrent(previous)) lateTts()
    expect(lateTts).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    f.tails[0]()
    await press
    expect(start).toHaveBeenCalledOnce()
    const latePlayback = vi.fn()
    f.turns.play(latePlayback)
    expect(latePlayback).not.toHaveBeenCalled()
  })

  test('filters late ASR and persists the same revocation opId through offline restart', async () => {
    const f = harness()
    let previous!: WechatTurn
    const first = f.turns.pressToRecord(turn => { previous = turn; f.turns.markRemote(turn) })
    f.tails[0]()
    await first
    await f.turns.flushRevocations()
    f.sendRevocation.mockRejectedValueOnce(new Error('offline'))
    const second = f.turns.pressToRecord(() => {})
    f.tails[1]()
    await second
    const lateAsr = vi.fn()
    if (f.turns.isCurrent(previous)) lateAsr()
    expect(lateAsr).not.toHaveBeenCalled()
    const [pending] = f.pending()
    expect(pending).toMatchObject({ turnId: previous.turnId, generation: previous.generation, opId: expect.any(String) })

    const reopened = createWechatTurnInterruptCoordinator(f.dependencies)
    await reopened.flushRevocations()
    expect(f.sendRevocation).toHaveBeenNthCalledWith(1, pending)
    expect(f.sendRevocation).toHaveBeenNthCalledWith(2, pending)
    expect(f.pending()).toEqual([])
  })

  test('a superseded tail gate cannot open the microphone', async () => {
    const f = harness()
    const open = vi.fn()
    const press = f.turns.pressToRecord(open)
    f.turns.cancel()
    f.tails[0]()
    await expect(press).resolves.toBe(false)
    expect(open).not.toHaveBeenCalled()
  })

  test('releases the mic after a queued retry but sends the old turn revocation on the next recording', async () => {
    const f = harness()
    let retrying!: WechatTurn
    const first = f.turns.pressToRecord(turn => { retrying = turn; f.turns.markRemote(turn) })
    f.tails[0]()
    await first
    f.turns.releaseMic(retrying)
    expect(f.turns.micReserved).toBe(false)
    const second = f.turns.pressToRecord(() => {})
    f.tails[1]()
    await second
    await f.turns.flushRevocations()
    expect(f.sendRevocation).toHaveBeenCalledExactlyOnceWith({
      ...retrying, opId: expect.any(String)
    })
  })
})
