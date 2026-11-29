/** Natural handoff phrases. Matched against the latest user turn, not the system prefix. */
const HANDOFF_PATTERNS: RegExp[] = [
  /这个对话满了/,
  /上下文满了/,
  /开新对话继续/,
  /从下一个对话开始/,
  /我们从下一个对话开始/,
  /session is full/i,
  /continue in (?:the )?next session/i,
  /context (?:is )?full/i,
  /start a new (?:chat|session)/i,
]

export function isHandoffPhrase(text: string): boolean {
  const normalized = text.normalize('NFKC').trim()
  if (!normalized) return false
  return HANDOFF_PATTERNS.some(pattern => pattern.test(normalized))
}
