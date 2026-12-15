-- ==============================================================================
-- Migration: alm_carveout_and_account_categories
-- Purpose:
--   1. Add maturity_buffer_policy JSONB column to public.alm_config (LDI glide-path & Carve-Out)
--   2. Migrate 한투ISA, 엔투ISA from ass_account to pen_account in public.categories
--      so ass_account (비연금적격계좌) = ['금현물', '불리오', '한투']
--   3. Sync parameter_values (account_ips.account_rule) includeInMaturityDebtBuffer flags
-- ==============================================================================

-- 1. public.alm_config: add maturity_buffer_policy JSONB column and backfill
ALTER TABLE public.alm_config
ADD COLUMN IF NOT EXISTS maturity_buffer_policy JSONB NOT NULL
DEFAULT '{"ramp_start_months":36,"full_lock_months":6,"curve_type":"linear","enforce_policy":"warn_allow_save","carve_out_enabled":true}'::jsonb;

UPDATE public.alm_config
SET maturity_buffer_policy = '{"ramp_start_months":36,"full_lock_months":6,"curve_type":"linear","enforce_policy":"warn_allow_save","carve_out_enabled":true}'::jsonb
WHERE maturity_buffer_policy IS NULL;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.alm_config TO authenticated;
GRANT ALL ON public.alm_config TO service_role;

-- 2. public.categories: migrate 한투ISA, 엔투ISA from ass_account -> pen_account
UPDATE public.categories
SET key = 'pen_account'
WHERE key = 'ass_account'
  AND value IN ('한투ISA', '엔투ISA');

-- 3. public.parameter_values: sync account_ips.account_rule includeInMaturityDebtBuffer
UPDATE public.parameter_values
SET value_json = jsonb_set(
    value_json,
    '{includeInMaturityDebtBuffer}',
    CASE
        WHEN asset_scope IN ('한투', '금현물', '불리오') THEN 'true'::jsonb
        ELSE 'false'::jsonb
    END,
    true
),
updated_at = NOW()
WHERE param_group = 'account_ips'
  AND param_key = 'account_rule';
