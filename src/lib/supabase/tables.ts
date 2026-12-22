/**
 * Supabase 테이블 동적 라우팅
 * NEXT_PUBLIC_TABLE_PREFIX 환경변수에 따라 운영(빈 문자열) 또는 개발('dev_') 테이블로 라우팅합니다.
 */
const PREFIX = process.env.NEXT_PUBLIC_TABLE_PREFIX || ''

export const TABLES = {
  assets: `${PREFIX}assets`,
  assets_daily: `${PREFIX}assets_daily`,
  latest_portfolio_summary: `${PREFIX}latest_portfolio_summary`,
  return: `${PREFIX}return`,
  holdings: `${PREFIX}holdings`,
  asset_ratio: `${PREFIX}asset_ratio`,
  eval_profit: `${PREFIX}eval_profit`,
  groups: 'groups',
  inflow: 'inflow',
  categories: 'categories',
  allo_table: 'allo_table',
  alm_config: 'alm_config',
  alm_cashflow_schedules: 'alm_cashflow_schedules',
  liabilities: 'liabilities',
  liability_transactions: 'liability_transactions',
  allocation_policies: 'allocation_policies',
  asset_strategy_tags: 'asset_strategy_tags',
  risk_factors: 'risk_factors',
  asset_factor_weights: 'asset_factor_weights',
  parameter_sets: 'parameter_sets',
  parameter_values: 'parameter_values',
  asset_classification_history: 'asset_classification_history',
  rebalancing_execution_plans: 'rebalancing_execution_plans',
  cio_agent_sessions: 'cio_agent_sessions',
  cio_agent_messages: 'cio_agent_messages',
  cio_runtime_snapshots: 'cio_runtime_snapshots',
} as const
