-- Seed solver.asset_buy_order (_GLOBAL) for all existing COMMON parameter sets
-- (and any set that already carries solver.buy_priority).
-- Idempotent via ON CONFLICT DO NOTHING.

INSERT INTO public.parameter_values (
  set_id,
  param_group,
  param_key,
  asset_scope,
  value_json,
  auto_proposed_json,
  source_type,
  calc_rule,
  data_window,
  source_ref
)
SELECT DISTINCT
  ps.id,
  'solver',
  'asset_buy_order',
  '_GLOBAL',
  '["만기보유채권","시장형채권","선진국주식","국내주식","신흥국주식","인컴자산","귀금속","원자재"]'::jsonb,
  NULL::jsonb,
  'manual',
  '솔버 매수 우선순위 (8개 비현금 투자자산)',
  NULL,
  'migration:20261222120000_seed_solver_asset_buy_order'
FROM public.parameter_sets ps
WHERE ps.domain = 'COMMON'
   OR EXISTS (
     SELECT 1
     FROM public.parameter_values pv
     WHERE pv.set_id = ps.id
       AND pv.param_group = 'solver'
       AND pv.param_key = 'buy_priority'
   )
ON CONFLICT (set_id, param_group, param_key, asset_scope) DO NOTHING;
