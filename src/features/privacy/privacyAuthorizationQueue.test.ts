import { describe, expect, test, vi } from 'vitest'

import { createPrivacyAuthorizationQueue } from './privacyAuthorizationQueue'

describe('privacy authorization queue', () => {
  test('reports exposure and resumes every pending call after explicit agreement', () => {
    const onPendingChange = vi.fn()
    const first = vi.fn()
    const second = vi.fn()
    const queue = createPrivacyAuthorizationQueue(onPendingChange)

    queue.enqueue(first)
    queue.enqueue(second)
    queue.settle('agree', 'privacy-authorize-agree')

    expect(first).toHaveBeenNthCalledWith(1, {
      event: 'exposureAuthorization'
    })
    expect(first).toHaveBeenNthCalledWith(2, {
      event: 'agree',
      buttonId: 'privacy-authorize-agree'
    })
    expect(second).toHaveBeenLastCalledWith({
      event: 'agree',
      buttonId: 'privacy-authorize-agree'
    })
    expect(onPendingChange).toHaveBeenLastCalledWith(false)
    expect(queue.pendingCount()).toBe(0)
  })

  test('rejects pending calls without an agreement button id', () => {
    const resolve = vi.fn()
    const queue = createPrivacyAuthorizationQueue(vi.fn())

    queue.enqueue(resolve)
    queue.settle('disagree')

    expect(resolve).toHaveBeenLastCalledWith({ event: 'disagree' })
    expect(queue.pendingCount()).toBe(0)
  })

  test('keeps the request pending when the exposure callback throws', () => {
    const resolve = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('platform unavailable')
      })
    const queue = createPrivacyAuthorizationQueue(vi.fn())

    queue.enqueue(resolve)

    expect(queue.pendingCount()).toBe(1)
  })

  test.each(['agree', 'disagree'] as const)('one expired callback cannot block the remaining %s decisions', decision => {
    const first = vi.fn(option => {
      if (option.event !== 'exposureAuthorization') throw new Error('expired callback')
    })
    const second = vi.fn()
    const queue = createPrivacyAuthorizationQueue(vi.fn())
    queue.enqueue(first)
    queue.enqueue(second)

    expect(() => queue.settle(decision, 'privacy-authorize-agree')).not.toThrow()
    expect(second).toHaveBeenLastCalledWith(decision === 'agree'
      ? { event: 'agree', buttonId: 'privacy-authorize-agree' }
      : { event: 'disagree' })
    queue.settle(decision, 'privacy-authorize-agree')
    expect(second).toHaveBeenCalledTimes(2)
    expect(queue.pendingCount()).toBe(0)
  })

  test('a request enqueued during settlement requires its own explicit decision', () => {
    const onPendingChange = vi.fn()
    const later = vi.fn()
    const queue = createPrivacyAuthorizationQueue(onPendingChange)
    queue.enqueue(option => {
      if (option.event === 'agree') queue.enqueue(later)
    })
    queue.settle('agree', 'privacy-authorize-agree')

    expect(later).toHaveBeenCalledTimes(1)
    expect(later).toHaveBeenLastCalledWith({ event: 'exposureAuthorization' })
    expect(queue.pendingCount()).toBe(1)
    expect(onPendingChange).toHaveBeenLastCalledWith(true)
    queue.settle('disagree')
    expect(later).toHaveBeenLastCalledWith({ event: 'disagree' })
    expect(queue.pendingCount()).toBe(0)
  })

  test('empty settlement does not emit a second completion', () => {
    const pending = vi.fn()
    const queue = createPrivacyAuthorizationQueue(pending)
    queue.settle('disagree')
    expect(pending).not.toHaveBeenCalled()
  })

  test('synchronous exposure settlement cannot leave an empty authorization overlay', () => {
    const pending = vi.fn()
    const queue = createPrivacyAuthorizationQueue(pending)
    const resolve = vi.fn(option => {
      if (option.event === 'exposureAuthorization') queue.settle('disagree')
    })
    queue.enqueue(resolve)

    expect(queue.pendingCount()).toBe(0)
    expect(pending).toHaveBeenLastCalledWith(false)
    expect(resolve).toHaveBeenLastCalledWith({ event: 'disagree' })
  })
})
