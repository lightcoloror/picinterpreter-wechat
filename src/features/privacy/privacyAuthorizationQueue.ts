export type PrivacyAuthorizationDecision = 'agree' | 'disagree'

export type PrivacyAuthorizationResolver = (option: {
  event: 'exposureAuthorization' | PrivacyAuthorizationDecision
  buttonId?: string
}) => void

export function createPrivacyAuthorizationQueue(
  onPendingChange: (pending: boolean) => void
) {
  const pendingResolvers = new Set<PrivacyAuthorizationResolver>()

  return {
    enqueue(resolve: PrivacyAuthorizationResolver) {
      pendingResolvers.add(resolve)
      // Exposure may synchronously settle the request. Publish pending first so
      // its final decision cannot be overwritten by a late pending=true.
      onPendingChange(true)
      try {
        resolve({ event: 'exposureAuthorization' })
      } catch {
        // A failed exposure report must not discard the blocked privacy call.
      }
    },

    settle(
      decision: PrivacyAuthorizationDecision,
      buttonId?: string
    ) {
      const resolvers = [...pendingResolvers]
      if (resolvers.length === 0) return
      pendingResolvers.clear()
      onPendingChange(false)

      resolvers.forEach(resolve => {
        try {
          resolve(
            decision === 'agree'
              ? { event: 'agree', buttonId }
              : { event: 'disagree' }
          )
        } catch {
          // A stale platform callback must not strand other pending requests.
        }
      })
    },

    pendingCount() {
      return pendingResolvers.size
    }
  }
}
