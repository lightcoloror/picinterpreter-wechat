export interface CarePageOwnerDependencies {
  readScopePrefix(): string
  readIdentity(): { id: string; token: string } | null
  readPrivacyGeneration?(): string | null
}

// Human work belongs to a page, not to whichever profile happens to be global
// during a later render. Unlike an async operation ticket, ownership deliberately
// survives A -> B -> A. A changed login token or privacy clear still invalidates it.
export function createCarePageOwner(dependencies: CarePageOwnerDependencies) {
  let prefix = ''
  let identity: { id: string; token: string } | null = null
  let privacy: string | null = null
  let captured = false
  try {
    prefix = dependencies.readScopePrefix()
    const who = dependencies.readIdentity()
    identity = who ? { id: who.id, token: who.token } : null
    privacy = dependencies.readPrivacyGeneration?.() || null
    captured = true
  } catch (_) { /* Fail closed; do not read a foreign/unknown repository. */ }
  const isCurrent = () => {
    if (!captured) return false
    try {
      const who = dependencies.readIdentity()
      return prefix === dependencies.readScopePrefix() &&
        identity?.id === who?.id && identity?.token === who?.token &&
        privacy === (dependencies.readPrivacyGeneration?.() || null)
    } catch (_) { return false }
  }
  const assertCurrent = () => {
    if (!isCurrent()) throw Object.assign(new Error('账号、档案或本机清理状态已变化；本页已暂停，旧内容不会写入当前档案。'), {
      code: 'CARE_PAGE_SCOPE_CHANGED'
    })
  }
  return {
    keyFor: (suffix: string) => prefix + suffix,
    isCurrent,
    assertCurrent,
    guard<T extends object>(resource: T): T {
      const wrapped = Object.create(Object.getPrototypeOf(resource))
      for (const key of Reflect.ownKeys(resource)) {
        const descriptor = Object.getOwnPropertyDescriptor(resource, key)!
        if (typeof descriptor.value === 'function') {
          const method = descriptor.value
          descriptor.value = (...args: unknown[]) => {
            assertCurrent()
            return method.apply(resource, args)
          }
        } else if (descriptor.get) {
          const getter = descriptor.get
          descriptor.get = () => { assertCurrent(); return getter.call(resource) }
        }
        if (descriptor.set) {
          const setter = descriptor.set
          descriptor.set = value => { assertCurrent(); setter.call(resource, value) }
        }
        Object.defineProperty(wrapped, key, descriptor)
      }
      return wrapped as T
    }
  }
}

export type CarePageOwner = ReturnType<typeof createCarePageOwner>
