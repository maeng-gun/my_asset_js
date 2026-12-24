export type AgentRuntimeMode = 'desktop' | 'web'

export interface DesktopAgentConfig {
  baseUrl: string
  token: string
}

declare global {
  interface Window {
    __DESKTOP_AGENT_CONFIG__?: DesktopAgentConfig
  }
}

export interface AgentModelOption {
  id: string
  label: string
  tier: 'pro' | 'flash' | string
}

export interface AgentHealthResponse {
  status: string
  auth_ready: boolean
  warnings: string[]
  models: AgentModelOption[]
  config?: {
    default_model: string
    fast_model: string
  }
}

export interface AgentAlertItem {
  severity: 'Critical' | 'Warning' | 'Info' | string
  category: string
  title: string
  detail: string
  route?: string
  tab?: string
}

export interface AgentAlertsSummary {
  count: number
  alerts: AgentAlertItem[]
  available: boolean
  checked_at?: string | null
  error?: string
}

export interface AgentUsageBucket {
  window: string
  used_pct: number
  remaining_pct: number
  reset_time?: string | null
  description?: string | null
}

export interface AgentUsageResponse {
  available: boolean
  group_name?: string | null
  five_hour?: AgentUsageBucket | null
  weekly?: AgentUsageBucket | null
  fetched_at?: string | null
  error?: string | null
}

export interface AgentSession {
  id: string
  title: string
  model: string
  source?: 'desktop' | 'web' | string
  updated_at: string
  message_count: number
}

export interface EnvelopeChart {
  id: string
  type: 'bar' | 'line' | 'waterfall' | 'pie' | 'heatmap' | 'scatter' | 'fan' | 'radar' | string
  title: string
  x_axis?: unknown[]
  y_axis?: unknown[]
  series?: Array<Record<string, unknown>>
  echarts_hint?: Record<string, unknown>
}

export interface EnvelopeDeeplink {
  label: string
  route: string
  tab?: string | null
  filters?: Record<string, unknown>
}

export interface AssetStrategyTagDraftPayload {
  ticker_code: string
  asset_name: string
  strategy_role: 'core' | 'satellite' | 'cash'
  economic_currency: string
  is_pension_safe_override: boolean
  equity_beta_override: number | null
  source_type?: 'agent_research' | 'manual' | 'preset' | 'migration_seed'
  factor_weights: Array<{
    factor_code: string
    weight_pct: number
    rationale?: string | null
  }>
  research_sources?: string[]
  summary_note?: string | null
}

export interface EnvelopeDraftAction {
  type:
    | 'allocation_matrix_override'
    | 'asset_strategy_tag_draft'
    | 'pretrade_proposal'
    | 'alert_ack'
    | string
  preview_only: boolean
  storage_key?: string
  label?: string
  payload: Record<string, unknown>
}

export interface OutputEnvelope {
  command: string
  meta?: Record<string, unknown>
  summary?: Record<string, unknown>
  tables?: Array<{
    id: string
    title: string
    columns: string[]
    rows: Array<Record<string, unknown>>
  }>
  charts: EnvelopeChart[]
  deeplinks: EnvelopeDeeplink[]
  draft_actions: EnvelopeDraftAction[]
}

export interface ToolCallBadge {
  call_id?: string
  tool_name: string
  args_summary: string
  auto_approved?: boolean
  status: 'running' | 'done' | 'blocked'
  preview?: string
}

export interface PendingApproval {
  approval_id: string
  tool_name: string
  args_summary: string
  reason: string
  timeout_seconds?: number
  resolved?: 'approved' | 'rejected' | 'expired'
}

export interface AgentMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: string
  envelopes?: OutputEnvelope[]
  tool_calls?: ToolCallBadge[]
  approvals?: PendingApproval[]
}

export interface ScreenContextSnapshot {
  context_enabled?: boolean
  route: string
  page_title?: string
  active_tab?: string | null
  filters?: Record<string, unknown>
  selected_rows?: Array<{
    account?: string
    ticker?: string
    name?: string
    extra?: Record<string, unknown>
  }>
  unsaved_overrides?: Record<string, unknown> | null
  summary?: Record<string, unknown>
  fallback_text?: string
}

export type AgentStreamState = 'idle' | 'thinking' | 'running' | 'tool_running' | 'waiting_approval'
