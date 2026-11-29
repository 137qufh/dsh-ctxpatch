import { STATIC_SYSTEM_INSTRUCTIONS } from '@dsh-ctxpatch/core'

/**
 * Byte-stable system section. The frozen capsule is NOT placed here:
 * dsh rebuilds system text when a section callback changes, which would
 * invalidate the DeepSeek prefix. The capsule is injected once at boot.
 */
export const HIPPOCAMPUS_SECTION = `${STATIC_SYSTEM_INSTRUCTIONS}
Tools: ctx_recall, ctx_restore, ctx_ledger, ctx_sessions.
Commands: /handoff, /recall, /ctx-status.
Workspace memory defaults to this workspace. Do not invent episodes.`

export const SECTION_NAME = 'ctxpatch:hippocampus'
