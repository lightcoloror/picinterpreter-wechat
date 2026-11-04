declare module '@cboard-communication-core/careOperationContext' {
  export function captureCareOperation(options?: {
    identity?: () => { id?: string; token?: string } | null | undefined
    isCurrent?: () => boolean
  }): () => boolean
  export function assertCareOperation(isCurrent: () => boolean): void
}
