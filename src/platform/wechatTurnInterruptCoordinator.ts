export interface WechatTurn {
  generation: number
  turnId: string
  accountScope: string
}

export interface WechatTurnRevocation extends WechatTurn {
  opId: string
}

interface TurnInterruptDependencies {
  stopSpeech(): void
  stopLocalPlayer(): void
  waitForTail(): Promise<void>
  getAccountScope(): string
  createId(): string
  loadRevocations(): WechatTurnRevocation[]
  saveRevocations(operations: WechatTurnRevocation[]): void
  sendRevocation(operation: WechatTurnRevocation): Promise<void>
  onRevoke?(turn: WechatTurn): void
}

export function createWechatTurnInterruptCoordinator(deps: TurnInterruptDependencies) {
  let generation = 0
  let current: WechatTurn | undefined
  let micReserved = false
  let remoteTurn = false
  let syncing: Promise<void> | undefined

  function flushRevocations() {
    if (syncing) return syncing
    syncing = Promise.resolve().then(async () => {
      const accountScope = deps.getAccountScope()
      while (accountScope && accountScope === deps.getAccountScope()) {
        const operation = deps.loadRevocations().find(item => item.accountScope === accountScope)
        if (!operation) return
        deps.onRevoke?.(operation)
        await deps.sendRevocation(operation)
        deps.saveRevocations(deps.loadRevocations().filter(item => item.opId !== operation.opId))
      }
    }).finally(() => { syncing = undefined })
    return syncing
  }

  function stopAndInvalidate(revokeRemote = true) {
    const previous = current
    const revoke = remoteTurn
    // Invalidate even if one native stop fails. Its tail cannot be considered safe.
    try {
      try { deps.stopSpeech() } finally { deps.stopLocalPlayer() }
    } finally {
      generation += 1
      current = undefined
      micReserved = false
      remoteTurn = false
      if (previous?.accountScope && revoke && revokeRemote) {
        const pending = deps.loadRevocations()
        deps.saveRevocations([...pending, { ...previous, opId: deps.createId() }])
        deps.onRevoke?.(previous)
      }
    }
  }

  const isCurrent = (turn: WechatTurn) =>
    current === turn && turn.accountScope === deps.getAccountScope()

  return {
    isCurrent,
    get micReserved() { return micReserved },
    async pressToRecord(start: (turn: WechatTurn) => void) {
      stopAndInvalidate()
      const turn = { generation, turnId: deps.createId(), accountScope: deps.getAccountScope() }
      current = turn
      micReserved = true
      void flushRevocations().catch(() => undefined)
      try {
        await deps.waitForTail()
        if (!isCurrent(turn) || !micReserved) return false
        start(turn)
        return true
      } catch (error) {
        if (isCurrent(turn)) micReserved = false
        throw error
      }
    },
    markRemote(turn: WechatTurn) {
      if (isCurrent(turn)) remoteTurn = true
    },
    releaseMic(turn: WechatTurn) {
      if (isCurrent(turn)) micReserved = false
    },
    finish(turn: WechatTurn) {
      if (isCurrent(turn)) {
        micReserved = false
        remoteTurn = false
      }
    },
    play(start: (turn: WechatTurn) => void) {
      if (micReserved) return
      stopAndInvalidate()
      const turn = { generation, turnId: deps.createId(), accountScope: deps.getAccountScope() }
      current = turn
      start(turn)
    },
    cancel(revokeRemote = false) {
      stopAndInvalidate(revokeRemote)
      void flushRevocations().catch(() => undefined)
    },
    flushRevocations
  }
}
