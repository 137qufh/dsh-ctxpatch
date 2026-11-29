const STOPWORDS = new Set([
  '的', '了', '和', '与', '或', '及', '在', '是', '我', '我们', '你', '他', '她', '它',
  '这', '这个', '那', '一个', '一下', '不', '也', '就', '都', '要', '会', '把', '被',
  '从', '对', '为', '以', '而', '但', '并', '其', '中', '上', '下', '后', '前', '让',
  '稍加', '复习', '一下', '什么', '怎么', '如何', '哪个', '哪些', '哪里', '为什么',
  '决定', '采用', '使用', '改为', '负责', '模块', '算法', '参数', '当前', '生效',
  '方案', '时间', '顺序', '实现', '路径', '继续', '函数', '签名', '是否', '有没有',
  'the', 'a', 'an', 'of', 'to', 'for', 'and', 'or', 'in', 'on', 'at', 'by', 'with',
  'is', 'are', 'was', 'were', 'be', 'as', 'that', 'this', 'it', 'we', 'you', 'from',
  'into', 'about', 'please', 'what', 'which', 'where', 'when', 'how',
])

export interface TokenSet {
  tokens: string[]
  identifiers: string[]
}

const IDENTIFIER = /[A-Za-z_][A-Za-z0-9_.:/-]{2,}/g
const PATH = /(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]+/g
const CODE = /\b[A-Z0-9]+(?:-[A-Z0-9]+){1,}\b/g

function segmenter(): Intl.Segmenter {
  return new Intl.Segmenter('zh', { granularity: 'word' })
}

function pushToken(out: Set<string>, raw: string): void {
  const token = raw.normalize('NFKC').trim().toLowerCase()
  if (token.length < 2) return
  if (STOPWORDS.has(token)) return
  if (/^\d+$/.test(token)) return
  out.add(token)
}

/**
 * Bilingual tokens for L3.
 * Intl.Segmenter('zh') is the word segmenter. ICU often splits compounds
 * (密钥 → 密|钥), so continuous CJK runs also contribute overlapping bigrams.
 * That is standard Chinese IR, not a second segmenter.
 */
export function tokenize(text: string): TokenSet {
  const tokens = new Set<string>()
  const identifiers = new Set<string>()
  const source = text.normalize('NFKC')

  for (const match of source.matchAll(PATH)) {
    identifiers.add(match[0])
    pushToken(tokens, match[0])
    for (const part of match[0].split(/[/.]/)) pushToken(tokens, part)
  }
  for (const match of source.matchAll(CODE)) {
    identifiers.add(match[0])
    pushToken(tokens, match[0])
    for (const part of match[0].split('-')) pushToken(tokens, part)
  }
  for (const match of source.matchAll(IDENTIFIER)) {
    identifiers.add(match[0])
    pushToken(tokens, match[0])
  }

  const words: string[] = []
  for (const part of segmenter().segment(source)) {
    if (!part.isWordLike) continue
    words.push(part.segment)
    pushToken(tokens, part.segment)
  }

  const cjkRuns = source.match(/[\p{Script=Han}]+/gu) ?? []
  for (const run of cjkRuns) {
    const chars = [...run]
    for (let i = 0; i < chars.length - 1; i += 1) {
      pushToken(tokens, `${chars[i] ?? ''}${chars[i + 1] ?? ''}`)
    }
  }

  return {
    tokens: [...tokens].sort(),
    identifiers: [...identifiers].sort(),
  }
}

/** Rough DeepSeek-style count: a CJK character is about one token. */
export function estimateTokens(text: string): number {
  let tokens = 0
  for (const ch of text) {
    if (/\s/u.test(ch)) tokens += 0.15
    else if (/\p{Script=Han}/u.test(ch)) tokens += 1
    else tokens += 0.28
  }
  return Math.max(0, Math.ceil(tokens))
}

export function snippet(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  return `${flat.slice(0, max - 1)}…`
}

export function ftsQuery(tokens: string[]): string {
  return tokens.map(token => `"${token.replaceAll('"', '""')}"`).join(' OR ')
}

export function overlapScore(query: string[], doc: string[], idf: (token: string) => number): number {
  if (query.length === 0 || doc.length === 0) return 0
  const have = new Set(doc)
  let score = 0
  for (const token of query) {
    if (have.has(token)) score += idf(token)
  }
  return score
}

export function jaccard(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 1
  const left = new Set(a)
  const right = new Set(b)
  let inter = 0
  for (const token of left) if (right.has(token)) inter += 1
  const union = left.size + right.size - inter
  return union === 0 ? 0 : inter / union
}
