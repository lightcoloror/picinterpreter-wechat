import { describe, expect, test, vi } from 'vitest'
import { createCarePageOperationContext } from './carePageOperationContext'

describe('Care page operation context', () => {
  test('hide invalidates a captured operation and notifies synchronously once', () => {
    const page = createCarePageOperationContext()
    const operation = page.capture()
    const notified = vi.fn(() => {
      expect(operation.isCurrent()).toBe(false)
    })
    operation.onInvalidate(notified)
    expect(operation.isCurrent()).toBe(true)

    page.hide()

    expect(operation.isCurrent()).toBe(false)
    expect(notified).toHaveBeenCalledTimes(1)
    page.hide()
    expect(notified).toHaveBeenCalledTimes(1)
  })

  test('show permits a new operation without reviving the earlier one', () => {
    const page = createCarePageOperationContext()
    const old = page.capture()
    const oldNotice = vi.fn()
    old.onInvalidate(oldNotice)
    page.hide()
    expect(page.capture().isCurrent()).toBe(false)

    page.show()
    const next = page.capture()
    const nextNotice = vi.fn()
    next.onInvalidate(nextNotice)

    expect(next.isCurrent()).toBe(true)
    expect(old.isCurrent()).toBe(false)
    expect(oldNotice).toHaveBeenCalledTimes(1)
    expect(nextNotice).not.toHaveBeenCalled()
    page.hide()
    expect(next.isCurrent()).toBe(false)
    expect(nextNotice).toHaveBeenCalledTimes(1)
    expect(oldNotice).toHaveBeenCalledTimes(1)
  })

  test('a hidden capture cannot become current merely because the page is shown', () => {
    const page = createCarePageOperationContext()
    page.hide()
    page.hide()
    const hidden = page.capture()
    expect(hidden.isCurrent()).toBe(false)

    page.show()

    expect(hidden.isCurrent()).toBe(false)
    expect(page.capture().isCurrent()).toBe(true)
  })

  test('unsubscribe removes notification without keeping the old operation alive', () => {
    const page = createCarePageOperationContext()
    const operation = page.capture()
    const removed = vi.fn()
    const retained = vi.fn()
    const unsubscribe = operation.onInvalidate(removed)
    operation.onInvalidate(retained)

    unsubscribe()
    unsubscribe()
    page.hide()

    expect(removed).not.toHaveBeenCalled()
    expect(retained).toHaveBeenCalledTimes(1)
    expect(operation.isCurrent()).toBe(false)
  })

  test('dispose invalidates all pending captures once and remains terminal', () => {
    const page = createCarePageOperationContext()
    const first = page.capture()
    const second = page.capture()
    const firstNotice = vi.fn()
    const secondNotice = vi.fn()
    first.onInvalidate(firstNotice)
    second.onInvalidate(secondNotice)

    page.dispose()

    expect(first.isCurrent()).toBe(false)
    expect(second.isCurrent()).toBe(false)
    expect(firstNotice).toHaveBeenCalledTimes(1)
    expect(secondNotice).toHaveBeenCalledTimes(1)
    expect(() => { page.dispose(); page.hide(); page.hide(); page.show() }).not.toThrow()
    expect(firstNotice).toHaveBeenCalledTimes(1)
    expect(secondNotice).toHaveBeenCalledTimes(1)
    expect(page.capture().isCurrent()).toBe(false)
  })

  test('dispose after hide does not send an earlier cancellation again', () => {
    const page = createCarePageOperationContext()
    const operation = page.capture()
    const notified = vi.fn()
    operation.onInvalidate(notified)
    page.hide()

    page.dispose()
    page.dispose()

    expect(notified).toHaveBeenCalledTimes(1)
    expect(operation.isCurrent()).toBe(false)
    expect(page.capture().isCurrent()).toBe(false)
  })
})
