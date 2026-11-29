import type {
  CommandRegistration,
  CompactionBackend,
  DshContext,
  PreStepEvent,
  PromptSection,
  SessionEvent,
  SessionHandle,
  ToolRegistration,
} from '../src/host.js'

type Listener = (...args: any[]) => unknown

/**
 * Small Cordis-shaped host: emit for session events, serial waterfall for
 * agent/pre-step, and effect-scoped registrations.
 */
export class MockDsh {
  readonly commands = new Map<string, CommandRegistration>()
  readonly tools = new Map<string, ToolRegistration>()
  readonly sections: PromptSection[] = []
  readonly injected: Array<{ sessionId: string; text: string }> = []
  backend: CompactionBackend | undefined
  private readonly listeners = new Map<string, Listener[]>()
  private readonly disposers: Array<() => void> = []

  context(): DshContext {
    return {
      on: (event, listener) => {
        const list = this.listeners.get(event) ?? []
        list.push(listener)
        this.listeners.set(event, list)
        return () => {
          const current = this.listeners.get(event) ?? []
          this.listeners.set(event, current.filter(item => item !== listener))
        }
      },
      effect: (fn) => {
        const dispose = fn()
        if (typeof dispose === 'function') this.disposers.push(dispose)
      },
      commands: {
        register: (command) => {
          this.commands.set(command.name, command)
          return () => this.commands.delete(command.name)
        },
      },
      tools: {
        register: (tool) => {
          this.tools.set(tool.name, tool)
          return () => this.tools.delete(tool.name)
        },
      },
      systemPrompt: {
        section: (section) => {
          this.sections.push(section)
          return () => {
            const index = this.sections.indexOf(section)
            if (index >= 0) this.sections.splice(index, 1)
          }
        },
      },
      compaction: {
        registerBackend: (backend) => {
          this.backend = backend
          return () => {
            if (this.backend === backend) this.backend = undefined
          }
        },
      },
    }
  }

  agent(session: SessionHandle) {
    return {
      id: `agent-${session.id}`,
      sessionId: session.id,
      inject: (message: { content: Array<{ text: string }> }) => {
        const text = message.content.map(block => block.text).join('\n')
        this.injected.push({ sessionId: session.id, text })
      },
    }
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args)
  }

  async preStep(event: PreStepEvent): Promise<void> {
    const listeners = [...(this.listeners.get('agent/pre-step') ?? [])]
    let index = 0
    const next = (): unknown => {
      const listener = listeners[index]
      index += 1
      if (!listener) return undefined
      return listener(event, next)
    }
    await next()
  }

  sectionText(): string {
    return this.sections.map(section => typeof section.text === 'function' ? section.text() : section.text).join('\n')
  }

  dispose(): void {
    for (const dispose of [...this.disposers].reverse()) dispose()
  }
}
