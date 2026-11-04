// Page-local glue for the existing shared operation guard. Hide must invalidate
// synchronously: a retained Taro page is not necessarily React-unmounted.
export function createCarePageOperationContext() {
  let active = true
  let revision = 0
  let disposed = false
  const listeners = new Set<() => void>()
  const hide = () => {
    if (!active) return
    active = false
    revision += 1
    const pending = [...listeners]
    listeners.clear()
    for (const listener of pending) listener()
  }
  return {
    capture() {
      const captured = revision
      const eligible = active && !disposed
      const isCurrent = () => eligible && active && !disposed && captured === revision
      return { isCurrent, onInvalidate(listener: () => void) {
        if (!isCurrent()) { listener(); return () => {} }
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      } }
    },
    hide,
    show: () => { if (!disposed) active = true },
    dispose: () => { hide(); disposed = true; listeners.clear() }
  }
}
