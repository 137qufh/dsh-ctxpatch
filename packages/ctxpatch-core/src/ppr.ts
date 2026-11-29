import type { GraphEdge, GraphNode } from './types.js'

export interface PprGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
}

/**
 * Personalized PageRank.
 *
 * r_{t+1} = (1 - α) W r_t + α s
 *
 * α is the teleport probability (0.15). W is the column-stochastic walk
 * over undirected weighted edges, so associative cues can complete a path
 * in either direction. Directed `supersedes` edges are still stored; the
 * walk treats them as traversable because pattern completion needs to
 * reach both the replacement and the thing it replaced.
 */
export function personalizedPageRank(
  graph: PprGraph,
  seeds: Map<string, number>,
  options?: { alpha?: number; iterations?: number; tolerance?: number },
): Map<string, number> {
  const alpha = options?.alpha ?? 0.15
  const iterations = options?.iterations ?? 30
  const tolerance = options?.tolerance ?? 1e-8
  const ids = graph.nodes.map(node => node.id)
  const index = new Map(ids.map((id, i) => [id, i]))
  const n = ids.length
  const rank = new Map<string, number>()
  if (n === 0 || seeds.size === 0) return rank

  const outgoing = new Map<string, Array<{ to: string; weight: number }>>()
  for (const edge of graph.edges) {
    if (!index.has(edge.src) || !index.has(edge.dst)) continue
    const weight = edge.weight > 0 ? edge.weight : 1
    const forward = outgoing.get(edge.src) ?? []
    forward.push({ to: edge.dst, weight })
    outgoing.set(edge.src, forward)
    const back = outgoing.get(edge.dst) ?? []
    back.push({ to: edge.src, weight })
    outgoing.set(edge.dst, back)
  }

  let seedSum = 0
  for (const value of seeds.values()) seedSum += value > 0 ? value : 0
  if (seedSum <= 0) return rank
  const teleport = new Float64Array(n)
  for (const [id, value] of seeds) {
    const at = index.get(id)
    if (at === undefined || value <= 0) continue
    teleport[at] = value / seedSum
  }

  let current = Float64Array.from(teleport)
  for (let step = 0; step < iterations; step += 1) {
    const next = new Float64Array(n)
    for (let i = 0; i < n; i += 1) {
      const id = ids[i]
      if (id === undefined) continue
      const links = outgoing.get(id) ?? []
      const mass = current[i] ?? 0
      if (links.length === 0) {
        for (let j = 0; j < n; j += 1) next[j] = (next[j] ?? 0) + (1 - alpha) * mass * (teleport[j] ?? 0)
        continue
      }
      let weightSum = 0
      for (const link of links) weightSum += link.weight
      for (const link of links) {
        const to = index.get(link.to)
        if (to === undefined) continue
        next[to] = (next[to] ?? 0) + (1 - alpha) * mass * (link.weight / weightSum)
      }
    }
    for (let j = 0; j < n; j += 1) next[j] = (next[j] ?? 0) + alpha * (teleport[j] ?? 0)
    let delta = 0
    for (let j = 0; j < n; j += 1) delta += Math.abs((next[j] ?? 0) - (current[j] ?? 0))
    current = next
    if (delta < tolerance) break
  }

  for (let i = 0; i < n; i += 1) {
    const id = ids[i]
    if (id !== undefined) rank.set(id, current[i] ?? 0)
  }
  return rank
}

export function cosine(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length)
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < n; i += 1) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    dot += x * y
    na += x * x
    nb += y * y
  }
  if (na === 0 || nb === 0) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

/** Local pattern-completion pass: neighbors of high-rank nodes inherit discounted mass. */
export function completeNeighbors(
  graph: PprGraph,
  rank: Map<string, number>,
  keep: number,
): Map<string, number> {
  const boosted = new Map(rank)
  const top = [...rank.entries()].sort((a, b) => b[1] - a[1]).slice(0, keep)
  const topIds = new Set(top.map(([id]) => id))
  for (const edge of graph.edges) {
    const srcRank = topIds.has(edge.src) ? rank.get(edge.src) ?? 0 : 0
    const dstRank = topIds.has(edge.dst) ? rank.get(edge.dst) ?? 0 : 0
    if (srcRank > 0) boosted.set(edge.dst, (boosted.get(edge.dst) ?? 0) + 0.55 * srcRank * edge.weight)
    if (dstRank > 0) boosted.set(edge.src, (boosted.get(edge.src) ?? 0) + 0.55 * dstRank * edge.weight)
  }
  return boosted
}
