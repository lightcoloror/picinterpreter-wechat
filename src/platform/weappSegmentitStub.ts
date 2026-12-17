// Mini-program main package is hard-capped at 2 MiB by WeChat.
// The 3.8 MiB desktop/web Segmentit dictionary cannot be bundled into the mini-program.
// linguisticSupport.js explicitly handles unavailable Segmentit by returning
// LINGUISTIC_SUPPORT_UNAVAILABLE (fail-closed review prompt) rather than false pass.
export const POSTAG = {}

export class Segment {
  modules = { tokenizer: [] as unknown[] }
}

export function useDefault<T>(segment: T): T {
  return segment
}
