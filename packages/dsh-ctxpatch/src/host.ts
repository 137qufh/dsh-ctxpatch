/**
 * Structural view of the dsh Cordis host.
 *
 * These types mirror the documented seams (session/event, agent/pre-step,
 * ctx.commands, ctx.tools.register, ctx.systemPrompt.section, ctx.compaction)
 * without importing @deepseek-ai/* packages, so the plugin typechecks on its own.
 * Caveats versus dsh 0.2.3-alpha are recorded in docs/ARCHITECTURE.md.
 */

export interface TextBlock {
  type: 'text'
  text: string
}

export interface InjectMessage {
  content: TextBlock[]
  source: { kind: 'ctxpatch' }
}

export interface AgentHandle {
  id?: string
  sessionId?: string
  inject: (message: InjectMessage) => void
}

export interface SessionHandle {
  id: string
  workspaceId?: string
  cwd?: string
  title?: string
}

export interface SessionEvent {
  type: string
  seq?: number
  data?: {
    role?: string
    content?: string | Array<{ type?: string; text?: string }>
    text?: string
    toolCalls?: Array<{ id?: string; name: string; arguments?: unknown }>
    seq?: number
  }
}

export interface PreStepEvent {
  agent?: AgentHandle
  session?: SessionHandle
  userText?: string
  turn?: { userText?: string; messages?: Array<{ role?: string; content?: string }> }
}

export type NextFn = () => unknown

export interface CommandInvocation {
  rawInput: string
  agent?: AgentHandle
  session?: SessionHandle
  signal?: AbortSignal
  commandId?: string
}

export interface CommandResult {
  kind: 'success' | 'error'
  text: string
}

export interface CommandRegistration {
  definitionId: string
  name: string
  description: string
  handler: (invocation: CommandInvocation) => Promise<CommandResult> | CommandResult
}

export interface ToolExecution {
  signal?: AbortSignal
  agent?: AgentHandle
}

export interface ToolRegistration {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute: (args: Record<string, unknown>, exec?: ToolExecution) => Promise<unknown> | unknown
}

export interface PromptSection {
  name: string
  order: number
  text: string | (() => string)
  interpolate: false
  retirement: string
}

export interface CompactionRequest {
  sessionId: string
  seqStart?: number
  seqEnd?: number
  tokenCount?: number
  limit?: number
}

export interface CompactionBackend {
  compactIfNeeded(request: CompactionRequest): Promise<CompactionOutcome | null>
  compactNow(request: CompactionRequest): Promise<CompactionOutcome | null>
  compactRegion(request: CompactionRequest): Promise<CompactionOutcome>
}

export interface CompactionOutcome {
  summaryText: string
  shadowedSeqs: number[]
  ledgerIds: string[]
}

export interface CompactionRegistry {
  registerBackend: (backend: CompactionBackend) => () => void
  backend?: CompactionBackend
}

export interface DshContext {
  on: (event: string, listener: (...args: any[]) => unknown) => () => void
  effect: (fn: () => void | (() => void)) => void
  commands: { register: (command: CommandRegistration) => () => void }
  tools: { register: (tool: ToolRegistration) => () => void }
  systemPrompt: { section: (section: PromptSection) => () => void }
  compaction?: CompactionRegistry
}

export function eventText(event: SessionEvent): {
  role: 'user' | 'assistant' | 'tool' | 'system'
  content: string
  seq: number
  toolCalls: Array<{ id?: string; name: string; arguments?: unknown }> | null
} | null {
  const data = event.data ?? {}
  const fromBlocks = Array.isArray(data.content)
    ? data.content.map(block => block.text ?? '').join('')
    : typeof data.content === 'string'
      ? data.content
      : data.text ?? ''
  const content = fromBlocks.trim()
  if (!content && event.type !== 'tool/call') return null
  const role = data.role === 'assistant' || event.type.startsWith('assistant')
    ? 'assistant'
    : data.role === 'tool' || event.type.startsWith('tool')
      ? 'tool'
      : data.role === 'system' || event.type.startsWith('system')
        ? 'system'
        : 'user'
  const seq = event.seq ?? data.seq ?? 0
  return { role, content, seq, toolCalls: data.toolCalls ?? null }
}

export function preStepText(event: PreStepEvent): string {
  if (event.userText && event.userText.trim()) return event.userText
  if (event.turn?.userText && event.turn.userText.trim()) return event.turn.userText
  const messages = event.turn?.messages ?? []
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message && (message.role === undefined || message.role === 'user') && message.content) return message.content
  }
  return ''
}
