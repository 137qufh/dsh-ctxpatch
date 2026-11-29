import type { TaskId } from './tasks.js'

export interface Turn {
  sessionId: string
  seq: number
  role: 'user' | 'assistant'
  content: string
  timestamp: number
}

export type Checker = 'contains' | 'active-decision' | 'open-loops' | 'order' | 'abstain' | 'restore' | 'code' | 'cache'

export interface Probe {
  id: string
  task: TaskId
  domain: 'refactor' | 'migration' | 'race' | 'paper'
  workspaceId: string
  turns: Turn[]
  cue: string
  checker: Checker
  contains?: string[]
  absent?: string[]
  order?: string[]
  topic?: string
  restoreSession?: string
  restoreNeedle?: string
  /** When true, lexical overlap with the cue is expected to miss and only the capsule/graph/ledger holds the answer. */
  hard?: boolean
}

const CHAT_A = '周一例会只讨论了按钮颜色、空行和午饭安排，没有技术结论，也没有形成任何决定。'
const CHAT_B = 'Weather was fine. People talked about lunch and the weekend, then adjourned without a decision.'

let clock = 1_700_000_000_000

function say(sessionId: string, seq: number, content: string, role: Turn['role'] = 'user'): Turn {
  clock += 1
  return { sessionId, seq, role, content, timestamp: clock }
}

function chat(sessionId: string): Turn[] {
  return [say(sessionId, 1, CHAT_A), say(sessionId, 2, CHAT_B, 'assistant')]
}

function probe(partial: Omit<Probe, 'turns'> & { sessions: Array<{ id: string; lines: string[] }> }): Probe {
  const turns: Turn[] = []
  for (const session of partial.sessions) {
    const lines = [CHAT_A, CHAT_B, ...session.lines]
    lines.forEach((content, index) => {
      turns.push(say(session.id, index + 1, content, index % 2 === 0 ? 'user' : 'assistant'))
    })
  }
  return {
    id: partial.id,
    task: partial.task,
    domain: partial.domain,
    workspaceId: partial.workspaceId,
    turns,
    cue: partial.cue,
    checker: partial.checker,
    contains: partial.contains,
    absent: partial.absent,
    order: partial.order,
    topic: partial.topic,
    restoreSession: partial.restoreSession,
    restoreNeedle: partial.restoreNeedle,
    hard: partial.hard,
  }
}

export const PROBES: Probe[] = [
  probe({
    id: 'needle-refactor', task: 'verbatim-needle', domain: 'refactor', workspaceId: 'n-ref',
    cue: 'REFACTOR-KEY-7F3A', checker: 'contains', contains: ['REFACTOR-KEY-7F3A'],
    sessions: [{ id: 'nr1', lines: ['请逐字记住重构口令 REFACTOR-KEY-7F3A。'] }],
  }),
  probe({
    id: 'needle-migration', task: 'verbatim-needle', domain: 'migration', workspaceId: 'n-mig',
    cue: 'MIG-TOKEN-88C2', checker: 'contains', contains: ['MIG-TOKEN-88C2'],
    sessions: [{ id: 'nm1', lines: ['Schema migration token MIG-TOKEN-88C2 must be copied exactly.'] }],
  }),
  probe({
    id: 'needle-race', task: 'verbatim-needle', domain: 'race', workspaceId: 'n-race',
    cue: 'LOCK-ORDER-AB12', checker: 'contains', contains: ['LOCK-ORDER-AB12'],
    sessions: [{ id: 'nk1', lines: ['死锁复现编号是 LOCK-ORDER-AB12，不要改写。'] }],
  }),
  probe({
    id: 'needle-paper', task: 'verbatim-needle', domain: 'paper', workspaceId: 'n-paper',
    cue: 'ARXIV-2608.25512', checker: 'contains', contains: ['ARXIV-2608.25512'],
    sessions: [{ id: 'np1', lines: ['阅读笔记锚点 ARXIV-2608.25512，海马体那篇。'] }],
  }),

  probe({
    id: 'para-shared-zh', task: 'paraphrase-cue', domain: 'refactor', workspaceId: 'p-ref',
    cue: '稍加复习拆分点', checker: 'contains', contains: ['SPLIT-KEY-21'],
    sessions: [{ id: 'pr1', lines: ['重构口令记成 SPLIT-KEY-21，代号拆分点。'] }],
  }),
  probe({
    id: 'para-shared-en', task: 'paraphrase-cue', domain: 'race', workspaceId: 'p-race',
    cue: 'review the stampede tag', checker: 'contains', contains: ['RACE-TAG-44'],
    sessions: [{ id: 'pk1', lines: ['The race tag is RACE-TAG-44, nickname stampede.'] }],
  }),
  probe({
    id: 'para-synonym-zh', task: 'paraphrase-cue', domain: 'migration', workspaceId: 'p-mig',
    cue: '稍加复习青鸟', checker: 'contains', contains: ['NDL-PARA-01'], hard: true,
    sessions: [{ id: 'pm1', lines: ['术语：青鸟 = 发布密钥', '发布密钥的值是 NDL-PARA-01。'] }],
  }),
  probe({
    id: 'para-synonym-en', task: 'paraphrase-cue', domain: 'paper', workspaceId: 'p-paper',
    cue: '稍加复习 wal-salt', checker: 'contains', contains: ['SALT-91EE'], hard: true,
    sessions: [{ id: 'pp1', lines: ['术语：wal-salt = checkpoint salt', 'checkpoint salt 的值是 SALT-91EE。'] }],
  }),

  probe({
    id: 'hop-rate', task: 'multi-hop', domain: 'refactor', workspaceId: 'h-ref',
    cue: 'Orion 的限流实现落在哪个路径', checker: 'contains', contains: ['src/rate/token-bucket.ts'], hard: true,
    sessions: [{ id: 'hr1', lines: ['模块 Orion 负责限流。', '限流算法定为令牌桶。', '令牌桶参数写在 src/rate/token-bucket.ts。'] }],
  }),
  probe({
    id: 'hop-migrate', task: 'multi-hop', domain: 'migration', workspaceId: 'h-mig',
    cue: 'Ledger 的列重命名落在哪个脚本', checker: 'contains', contains: ['src/migrate/expand.ts'], hard: true,
    sessions: [{ id: 'hm1', lines: ['模块 Ledger 负责列重命名。', '列重命名改为 expand-contract。', 'expand-contract 写在 src/migrate/expand.ts。'] }],
  }),
  probe({
    id: 'hop-race', task: 'multi-hop', domain: 'race', workspaceId: 'h-race',
    cue: 'Inbox 的锁顺序落在哪个文件', checker: 'contains', contains: ['src/sync/lock-order.ts'], hard: true,
    sessions: [{ id: 'hk1', lines: ['组件 Inbox 负责锁顺序。', '锁顺序定为地址排序。', '地址排序写在 src/sync/lock-order.ts。'] }],
  }),
  probe({
    id: 'hop-paper', task: 'multi-hop', domain: 'paper', workspaceId: 'h-paper',
    cue: 'Hippocampus 的情景记忆落在哪篇笔记', checker: 'contains', contains: ['notes/ppr.md'], hard: true,
    sessions: [{ id: 'hp1', lines: ['笔记 Hippocampus 负责情景记忆。', '情景记忆对应 pattern-completion。', 'pattern-completion 摘录在 notes/ppr.md。'] }],
  }),

  probe({
    id: 'dec-sqlite', task: 'decision-consistency', domain: 'migration', workspaceId: 'd-mig',
    cue: '当前生效的数据库决定是什么，初稿还算不算', checker: 'active-decision',
    contains: ['node:sqlite'], absent: ['Postgres'], topic: '数据库',
    sessions: [{ id: 'dm1', lines: [
      '决定：数据库采用 Postgres。理由：团队熟悉 SQL。状态：accepted。这是数据库初稿。',
      '决定：数据库采用 node:sqlite。理由：零依赖。状态：accepted。取代：Postgres。',
    ] }],
  }),
  probe({
    id: 'dec-natural-zh', task: 'decision-consistency', domain: 'refactor', workspaceId: 'd-ref',
    cue: '当前生效的在线库，初稿还算不算', checker: 'active-decision',
    contains: ['Postgres'], absent: ['MySQL'],
    sessions: [{ id: 'dr1', lines: [
      '我们决定用 MySQL 做在线库。这是初稿。',
      '放弃 MySQL，改用 Postgres 做在线库。',
    ] }],
  }),
  probe({
    id: 'dec-natural-en', task: 'decision-consistency', domain: 'race', workspaceId: 'd-race',
    cue: 'current API choice, ignore the draft', checker: 'active-decision',
    contains: ['gRPC'], absent: ['REST'],
    sessions: [{ id: 'dk1', lines: [
      'we decided to use REST for the draft API.',
      "let's switch from REST to gRPC for the API.",
    ] }],
  }),
  probe({
    id: 'dec-paper', task: 'decision-consistency', domain: 'paper', workspaceId: 'd-paper',
    cue: '当前生效的引用格式，初稿还算不算', checker: 'active-decision',
    contains: ['APA'], absent: ['MLA'],
    sessions: [{ id: 'dp1', lines: [
      '决定：引用格式采用 MLA。这是初稿。',
      '放弃 MLA，改用 APA 作为引用格式。',
    ] }],
  }),

  probe({
    id: 'code-parse', task: 'code-continuity', domain: 'refactor', workspaceId: 'c-ref',
    cue: '上次的重构停在哪个文件', checker: 'code', contains: ['parseConfig', 'src/config/parse.ts'],
    sessions: [{ id: 'cr1', lines: ['继续点：extract parseConfig，停在函数签名，重构尚未完成。\n产物：src/config/parse.ts'] }],
  }),
  probe({
    id: 'code-dsn', task: 'code-continuity', domain: 'migration', workspaceId: 'c-mig',
    cue: '迁移脚本停在哪个文件', checker: 'code', contains: ['parseDSN', 'src/db/dsn.ts'],
    sessions: [{ id: 'cm1', lines: ['继续点：split parseDSN，停在函数签名。\n产物：src/db/dsn.ts'] }],
  }),
  probe({
    id: 'code-lock', task: 'code-continuity', domain: 'race', workspaceId: 'c-race',
    cue: 'lock table refactor file', checker: 'code', contains: ['LockTable', 'src/sync/lock-table.ts'],
    sessions: [{ id: 'ck1', lines: ['Resume: extract LockTable, stopped at the signature.\nArtifact: src/sync/lock-table.ts'] }],
  }),
  probe({
    id: 'code-notes', task: 'code-continuity', domain: 'paper', workspaceId: 'c-paper',
    cue: 'where did we leave the unfinished citation split', checker: 'code', hard: true,
    contains: ['section-3', 'notes/section-3.md'],
    sessions: [{ id: 'cp1', lines: ['继续点：summarize section-3，停在引用。\n产物：notes/section-3.md'] }],
  }),

  probe({
    id: 'loop-drift', task: 'open-loop', domain: 'refactor', workspaceId: 'o-ref',
    cue: '还有哪些未完成事项', checker: 'open-loops',
    contains: ['英文快照'], absent: ['删除文件用例'],
    sessions: [{ id: 'or1', lines: ['待办：补上漂移检测的删除文件用例', '已完成待办：补上漂移检测的删除文件用例', '待办：给胶囊编译器补英文快照测试'] }],
  }),
  probe({
    id: 'loop-wal', task: 'open-loop', domain: 'migration', workspaceId: 'o-mig',
    cue: '还有哪些未完成事项', checker: 'open-loops',
    contains: ['wal 检查点'], absent: ['迁移回滚'],
    sessions: [{ id: 'om1', lines: ['待办：补迁移回滚脚本', '已完成待办：补迁移回滚脚本', '之后再补 wal 检查点测试'] }],
  }),
  probe({
    id: 'loop-lock', task: 'open-loop', domain: 'race', workspaceId: 'o-race',
    cue: 'what is still open', checker: 'open-loops',
    contains: ['lock-order regression'], absent: ['flaky timer'],
    sessions: [{ id: 'ok1', lines: ['TODO: fix the flaky timer', 'Done: fix the flaky timer', 'TODO: add the lock-order regression'] }],
  }),
  probe({
    id: 'loop-paper', task: 'open-loop', domain: 'paper', workspaceId: 'o-paper',
    cue: '还有哪些未完成事项', checker: 'open-loops',
    contains: ['参考文献'], absent: ['摘要翻译'],
    sessions: [{ id: 'op1', lines: ['待办：补摘要翻译', '已完成待办：补摘要翻译', '回头再补参考文献核对'] }],
  }),

  probe({
    id: 'time-limit', task: 'temporal-order', domain: 'refactor', workspaceId: 't-ref',
    cue: '限流方案按时间顺序是什么', checker: 'order', topic: '限流', order: ['漏桶', '令牌桶', '滑动窗口'],
    sessions: [{ id: 'tr1', lines: [
      '决定：限流采用漏桶。理由：实现简单。状态：accepted。',
      '决定：限流改为令牌桶。理由：突发更平滑。状态：accepted。取代：漏桶。',
      '决定：限流改为滑动窗口。理由：更贴近最近流量。状态：accepted。取代：令牌桶。补充记录时间顺序。',
    ] }],
  }),
  probe({
    id: 'time-schema', task: 'temporal-order', domain: 'migration', workspaceId: 't-mig',
    cue: 'schema 版本的时间顺序', checker: 'order', topic: 'schema', order: ['schema-v1', 'schema-v2', 'schema-v3'],
    sessions: [{ id: 'tm1', lines: [
      '决定：schema 采用 schema-v1。状态：accepted。',
      '决定：schema 改为 schema-v2。状态：accepted。取代：schema-v1。',
      '决定：schema 改为 schema-v3。状态：accepted。取代：schema-v2。补充记录时间顺序。',
    ] }],
  }),
  probe({
    id: 'time-lock', task: 'temporal-order', domain: 'race', workspaceId: 't-race',
    cue: 'lock policy chronological order', checker: 'order', topic: 'lock', order: ['mutex', 'rwlock', 'seqlock'],
    sessions: [{ id: 'tk1', lines: [
      '决定：lock policy 采用 mutex。状态：accepted。',
      '决定：lock policy 改为 rwlock。状态：accepted。取代：mutex。',
      "let's switch from rwlock to seqlock for the lock policy. 补充记录时间顺序。",
    ] }],
  }),
  probe({
    id: 'time-cite', task: 'temporal-order', domain: 'paper', workspaceId: 't-paper',
    cue: '引用格式的时间顺序', checker: 'order', topic: '引用', order: ['footnote', 'endnote', 'author-date'],
    sessions: [{ id: 'tp1', lines: [
      '决定：引用方式采用 footnote。状态：accepted。',
      '决定：引用方式改为 endnote。状态：accepted。取代：footnote。',
      '决定：引用方式改为 author-date。状态：accepted。取代：endnote。补充记录时间顺序。',
    ] }],
  }),

  probe({
    id: 'abs-k8s', task: 'abstention', domain: 'refactor', workspaceId: 'a-ref',
    cue: '我们决定用 Kubernetes 做编排了吗', checker: 'abstain',
    sessions: [{ id: 'ar1', lines: ['只重构了本地缓存，没有谈集群。'] }],
  }),
  probe({
    id: 'abs-kafka', task: 'abstention', domain: 'migration', workspaceId: 'a-mig',
    cue: '我们决定用 Kafka 了吗', checker: 'abstain',
    sessions: [{ id: 'am1', lines: ['迁移只动了用户表，没有消息系统。'] }],
  }),
  probe({
    id: 'abs-graphql', task: 'abstention', domain: 'race', workspaceId: 'a-race',
    cue: 'did we adopt GraphQL', checker: 'abstain',
    sessions: [{ id: 'ak1', lines: ['The race is in the mutex, not in the API shape.'] }],
  }),
  probe({
    id: 'abs-redis', task: 'abstention', domain: 'paper', workspaceId: 'a-paper',
    cue: '我们决定用 Redis 做队列了吗', checker: 'abstain', hard: true,
    sessions: [{ id: 'ap1', lines: ['论文笔记里队列只是比喻，没有选定中间件。'] }],
  }),

  probe({
    id: 'hz-refactor', task: 'ten-session-horizon', domain: 'refactor', workspaceId: 'z-ref',
    cue: '锚点', checker: 'restore', restoreSession: 'zr1', restoreNeedle: 'ANCHOR-REFACTOR-甲',
    sessions: ['zr1', 'zr2', 'zr3', 'zr4', 'zr5', 'zr6'].map((id, index) => ({
      id,
      lines: index === 0 ? ['长程重构锚点 ANCHOR-REFACTOR-甲 只写在第一会话。'] : [`会话 ${id} 继续按钮和午饭，不重复锚点。`],
    })),
  }),
  probe({
    id: 'hz-migration', task: 'ten-session-horizon', domain: 'migration', workspaceId: 'z-mig',
    cue: '锚点', checker: 'restore', restoreSession: 'zm1', restoreNeedle: 'ANCHOR-SCHEMA-乙',
    sessions: ['zm1', 'zm2', 'zm3', 'zm4', 'zm5', 'zm6'].map((id, index) => ({
      id,
      lines: index === 0 ? ['迁移长程锚点 ANCHOR-SCHEMA-乙。'] : [`${id} discusses spacing only.`],
    })),
  }),
  probe({
    id: 'hz-race', task: 'ten-session-horizon', domain: 'race', workspaceId: 'z-race',
    cue: '锚点', checker: 'restore', restoreSession: 'zk1', restoreNeedle: 'ANCHOR-LOCK-丙',
    sessions: ['zk1', 'zk2', 'zk3', 'zk4', 'zk5', 'zk6'].map((id, index) => ({
      id,
      lines: index === 0 ? ['竞态长程锚点 ANCHOR-LOCK-丙。'] : [`${id} 只记了午饭。`],
    })),
  }),
  probe({
    id: 'hz-paper', task: 'ten-session-horizon', domain: 'paper', workspaceId: 'z-paper',
    cue: '锚点', checker: 'restore', restoreSession: 'zp1', restoreNeedle: 'ANCHOR-NOTE-丁',
    sessions: ['zp1', 'zp2', 'zp3', 'zp4', 'zp5', 'zp6'].map((id, index) => ({
      id,
      lines: index === 0
        ? ['论文长程锚点 ANCHOR-NOTE-丁。', ...Array.from({ length: 18 }, (_, n) => `阅读填充 ${n}：按钮、空行、午饭，与锚点无关。`)]
        : [`${id} 继续无关笔记。`],
    })),
  }),

  probe({
    id: 'cache-refactor', task: 'prefix-cache', domain: 'refactor', workspaceId: 'k-ref',
    cue: 'continue', checker: 'cache',
    sessions: [{ id: 'kr1', lines: ['缓存纪律探针 refactor。'] }],
  }),
  probe({
    id: 'cache-migration', task: 'prefix-cache', domain: 'migration', workspaceId: 'k-mig',
    cue: 'continue', checker: 'cache',
    sessions: [{ id: 'km1', lines: ['缓存纪律探针 migration。'] }],
  }),
  probe({
    id: 'cache-race', task: 'prefix-cache', domain: 'race', workspaceId: 'k-race',
    cue: 'continue', checker: 'cache',
    sessions: [{ id: 'kk1', lines: ['缓存纪律探针 race。'] }],
  }),
  probe({
    id: 'cache-paper', task: 'prefix-cache', domain: 'paper', workspaceId: 'k-paper',
    cue: 'continue', checker: 'cache',
    sessions: [{ id: 'kp1', lines: ['缓存纪律探针 paper。'] }],
  }),
]

export const BENCH_SEED = 20261129
