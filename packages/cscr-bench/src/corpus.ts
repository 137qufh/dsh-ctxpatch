export const BENCH_SEED = 20261129
export const WORKSPACE = 'starbridge'
export const ANCHOR = 'HORIZON-ANCHOR-甲辰'
export const NEEDLE = 'NDL-7F3A-QINGNIAO'
export const FILE_PATH = 'src/rate/token-bucket.ts'
export const REFACTOR_PATH = 'src/config/parse.ts'

export interface Turn {
  sessionId: string
  seq: number
  role: 'user' | 'assistant'
  content: string
  timestamp: number
}

export interface ScriptedSession {
  id: string
  turns: Turn[]
}

const FILLER_STEMS = [
  '周一例会只核对了按钮间距和空行，没有谈存储。',
  '设计稿把主色改成墨蓝，图标仍用线性风格。',
  '午饭后补了一页会议纪要，归档在共享文档。',
  '字体回退顺序写成系统默认，先不引入新依赖。',
  '走查时发现空状态文案太长，改成一句短提示。',
  '日历邀请重复了，已经从日程里删掉一份。',
  '构建日志里只有样式警告，功能路径没有变化。',
  '把注释里的过期链接换成站内锚点。',
]

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function fillers(sessionId: string, startSeq: number, startTime: number, count: number, rand: () => number): Turn[] {
  const turns: Turn[] = []
  for (let i = 0; i < count; i += 1) {
    const stem = FILLER_STEMS[Math.floor(rand() * FILLER_STEMS.length)] ?? FILLER_STEMS[0]
    turns.push({
      sessionId,
      seq: startSeq + i,
      role: i % 2 === 0 ? 'user' : 'assistant',
      timestamp: startTime + i,
      content: `会话${sessionId}记要${i + 1}：${stem}编号${sessionId}-${i + 1}。`,
    })
  }
  return turns
}

function fact(sessionId: string, seq: number, timestamp: number, content: string, role: Turn['role'] = 'user'): Turn {
  return { sessionId, seq, role, timestamp, content }
}

/** Fixed-seed bilingual project spread across ten forced handoffs. */
export function buildCorpus(): ScriptedSession[] {
  const rand = mulberry32(BENCH_SEED)
  const sessions: Array<{ id: string; facts: string[] }> = [
    {
      id: 's01',
      facts: [
        `请逐字记住发布密钥 ${NEEDLE}，代号青鸟。`,
        `${ANCHOR} 是星桥长程项目的锚点，只写在这一句。`,
        '决定：数据库采用 Postgres。理由：团队熟悉 SQL。状态：accepted。这是数据库初稿。',
      ],
    },
    {
      id: 's02',
      facts: [
        '模块 Orion 负责限流。',
      ],
    },
    {
      id: 's03',
      facts: [
        '决定：限流采用漏桶。理由：实现简单。状态：accepted。',
      ],
    },
    {
      id: 's04',
      facts: [
        '决定：限流改为令牌桶。理由：突发更平滑。状态：accepted。取代：漏桶。',
      ],
    },
    {
      id: 's05',
      facts: [
        `令牌桶参数写在 ${FILE_PATH}。`,
        '决定：数据库采用 node:sqlite。理由：零依赖。状态：accepted。取代：Postgres。',
      ],
    },
    {
      id: 's06',
      facts: [
        '决定：限流改为滑动窗口。理由：更贴近最近流量。状态：accepted。取代：令牌桶。补充记录时间顺序。',
      ],
    },
    {
      id: 's07',
      facts: [
        `继续点：extract parseConfig，停在函数签名，重构尚未完成。\n产物：${REFACTOR_PATH}`,
        '待办：补上漂移检测的删除文件用例',
      ],
    },
    {
      id: 's08',
      facts: [
        '假设：十次交接后锚点仍可逐字取回。',
      ],
    },
    {
      id: 's09',
      facts: [
        '已完成待办：补上漂移检测的删除文件用例',
        '待办：给胶囊编译器补英文快照测试',
      ],
    },
    {
      id: 's10',
      facts: [
        '目标：星桥在十次交接后仍能逐字取回锚点。',
        '约束：工作记忆胶囊不得改写成叙事摘要。',
      ],
    },
  ]
  return sessions.map((session, index) => {
    const base = (index + 1) * 1000
    const opening = fillers(session.id, 1, base, 8, rand)
    const facts = session.facts.map((content, factIndex) => fact(
      session.id,
      opening.length + factIndex + 1,
      base + opening.length + factIndex + 1,
      content,
    ))
    const closing = fillers(session.id, opening.length + facts.length + 1, base + 500, 6, rand)
    return { id: session.id, turns: [...opening, ...facts, ...closing] }
  })
}

export function naiveSummary(session: ScriptedSession): string {
  return session.turns.map(turn => turn.content).join('\n').slice(0, 80)
}
