import type { CommentAuthor } from './types.ts'

export type HostId = 'claude-code' | 'antigravity'

export interface HostCapabilities {
  usageBars: boolean
  manualUsageControls: boolean
  autoCompact: boolean
  compactReminder: boolean
  subagentBriefing: boolean
  gitToolHooks: boolean
  prPolling: boolean
  promptFill: 'direct' | 'context-pill'
  deleteConversation: boolean
  sessionIds: boolean
  // the host times a pause's resume itself, so an open page doesn't have to
  scheduledResume: boolean
  // lists the session's MCP servers and switches them on and off (core/mcp.ts); absent from plugins before 0.54
  mcpControl?: boolean
  // opens sibling sessions in their own tabs and hands them tasks and notes (core/handoff.ts); absent before 0.57
  siblingSessions?: boolean
  // keeps the repository's own tree under project/ and binds a session to a level of it (core/repo.ts); absent before 0.70
  repositoryTree?: boolean
}

export interface HostProfile {
  id: HostId
  agentName: string
  defaultAuthor: CommentAuthor
  tasksToolName: string
  questionToolName: string
  capabilities: HostCapabilities
}

export const CLAUDE_CODE_HOST: HostProfile = {
  id: 'claude-code',
  agentName: 'Claude',
  defaultAuthor: 'claude',
  tasksToolName: 'mcp__vscode-llm-manager__tasks',
  questionToolName: 'AskUserQuestion',
  capabilities: {
    usageBars: true,
    manualUsageControls: true,
    autoCompact: true,
    compactReminder: false,
    subagentBriefing: true,
    gitToolHooks: true,
    prPolling: true,
    promptFill: 'direct',
    deleteConversation: true,
    sessionIds: true,
    scheduledResume: true,
    mcpControl: true,
    siblingSessions: true,
    repositoryTree: true,
  },
}

export const ANTIGRAVITY_HOST: HostProfile = {
  id: 'antigravity',
  agentName: 'Agent',
  defaultAuthor: 'agent',
  tasksToolName: 'tasks',
  questionToolName: 'ask_question',
  capabilities: {
    usageBars: false,
    manualUsageControls: true,
    autoCompact: false,
    compactReminder: true,
    subagentBriefing: true,
    gitToolHooks: true,
    prPolling: true,
    promptFill: 'context-pill',
    deleteConversation: true,
    sessionIds: false,
    scheduledResume: false,
    mcpControl: false,
    siblingSessions: false,
  },
}
