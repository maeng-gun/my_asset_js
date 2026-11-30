-- ==============================================================================
-- Migration: extend_alm_cashflow_schedules_types
-- Purpose:
--   Unify cashflow management onto public.alm_cashflow_schedules by adding:
--     - flow_type: 'other_inflow', 'other_outflow'
--     - cadence: 'annual' (annual on start_date's month/day)
--   Zero impact on existing ledger tables; preserves public.inflow untouched.
-- ==============================================================================

ALTER TABLE public.alm_cashflow_schedules
  DROP CONSTRAINT IF EXISTS alm_cashflow_schedules_flow_type_check;

ALTER TABLE public.alm_cashflow_schedules
  ADD CONSTRAINT alm_cashflow_schedules_flow_type_check
  CHECK (flow_type IN (
    'salary_saving',
    'employer_pension',
    'personal_pension',
    'debt_interest',
    'debt_principal',
    'child_handover',
    'other_inflow',
    'other_outflow'
  ));

ALTER TABLE public.alm_cashflow_schedules
  DROP CONSTRAINT IF EXISTS alm_cashflow_schedules_cadence_check;

ALTER TABLE public.alm_cashflow_schedules
  ADD CONSTRAINT alm_cashflow_schedules_cadence_check
  CHECK (cadence IN ('monthly', 'annual', 'annual_jan', 'annual_dec', 'one_off'));
