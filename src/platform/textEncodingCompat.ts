// Some WeChat JavaScript hosts lack TextEncoder. Noble uses it for UTF-8
// hashing, including persistent file identities. Keep those bytes identical.
function wellFormed(text: string) {
  let result = ''
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) { result += text[i] + text[++i]; continue }
      result += '\ufffd'
    } else result += code >= 0xdc00 && code <= 0xdfff ? '\ufffd' : text[i]
  }
  return result
}

export class CompatibleTextEncoder {
  readonly encoding = 'utf-8'
  encode(input = '') {
    const text = wellFormed(String(input))
    const bytes = new Uint8Array(text.length * 3)
    let written = 0
    for (let i = 0; i < text.length; i++) {
      let code = text.charCodeAt(i)
      if (code >= 0xd800 && code <= 0xdbff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (text.charCodeAt(++i) - 0xdc00)
      }
      if (code < 0x80) bytes[written++] = code
      else if (code < 0x800) { bytes[written++] = 0xc0 | (code >> 6); bytes[written++] = 0x80 | (code & 63) }
      else if (code < 0x10000) {
        bytes[written++] = 0xe0 | (code >> 12); bytes[written++] = 0x80 | ((code >> 6) & 63); bytes[written++] = 0x80 | (code & 63)
      } else {
        bytes[written++] = 0xf0 | (code >> 18); bytes[written++] = 0x80 | ((code >> 12) & 63)
        bytes[written++] = 0x80 | ((code >> 6) & 63); bytes[written++] = 0x80 | (code & 63)
      }
    }
    return bytes.slice(0, written)
  }
  encodeInto(input: string, destination: Uint8Array) {
    const text = wellFormed(String(input))
    let read = 0, written = 0
    while (read < text.length) {
      const code = text.charCodeAt(read)
      const width = code >= 0xd800 && code <= 0xdbff ? 2 : 1
      const bytes = this.encode(text.slice(read, read + width))
      if (written + bytes.length > destination.length) break
      destination.set(bytes, written)
      read += width; written += bytes.length
    }
    return { read, written }
  }
}

export function installTextEncodingCompatibility() {
  const target = globalThis as unknown as { TextEncoder?: unknown }
  if (typeof target.TextEncoder !== 'function') target.TextEncoder = CompatibleTextEncoder
}

installTextEncodingCompatibility()
