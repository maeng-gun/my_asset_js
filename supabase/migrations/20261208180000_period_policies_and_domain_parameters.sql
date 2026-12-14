-- ==============================================================================
-- Migration: period_policies_and_domain_parameters
-- Purpose:
--   1. Split public.parameter_sets into 4 independent versioned domains:
--      COMMON, REF, SAA, TAA (each with independent domain_version & active index)
--   2. Add period-scoped columns to public.allocation_policies:
--      start_date, end_date, period_type, period_label + btree_gist no-overlap constraint
--   3. Remove 2026-11-26 dev seed rows and migrate 2026 historical policies from allo_table
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ==============================================================================
-- 1. public.parameter_sets 4-domain split
-- ==============================================================================
ALTER TABLE public.parameter_sets
    ADD COLUMN IF NOT EXISTS domain TEXT NOT NULL DEFAULT 'COMMON'
        CHECK (domain IN ('COMMON', 'REF', 'SAA', 'TAA')),
    ADD COLUMN IF NOT EXISTS domain_version INTEGER NOT NULL DEFAULT 1;

DROP INDEX IF EXISTS public.uq_parameter_sets_active;

DO $$
DECLARE
    v_common_id BIGINT;
    v_ref_id BIGINT;
    v_saa_id BIGINT;
    v_taa_id BIGINT;
    v_as_of DATE;
    v_trigger TEXT;
    v_approved TIMESTAMPTZ;
    v_ver INT := 2;
    r_other RECORD;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.parameter_sets WHERE domain = 'REF') THEN
        SELECT id, as_of_date, trigger_source, approved_at
        INTO v_common_id, v_as_of, v_trigger, v_approved
        FROM public.parameter_sets
        WHERE status = 'active'
        ORDER BY id ASC
        LIMIT 1;

        IF v_common_id IS NOT NULL THEN
            UPDATE public.parameter_sets
            SET domain = 'COMMON',
                domain_version = 1,
                version_label = 'COMMON #1 (초기 시드)',
                notes = '공통 인프라 파라미터 (BM · 추정규칙 · 금리 · β_eq · 리밸런싱 밴드 · 11계좌 IPS · 솔버)',
                updated_at = NOW()
            WHERE id = v_common_id;

            FOR r_other IN
                SELECT id FROM public.parameter_sets
                WHERE id <> v_common_id
                ORDER BY id ASC
            LOOP
                UPDATE public.parameter_sets
                SET domain = 'COMMON',
                    domain_version = v_ver,
                    status = 'archived',
                    updated_at = NOW()
                WHERE id = r_other.id;
                v_ver := v_ver + 1;
            END LOOP;

            INSERT INTO public.parameter_sets (
                domain, domain_version, version_label, as_of_date, status, trigger_source, notes, approved_at
            ) VALUES (
                'REF', 1, 'REF #1 (초기 시드)', v_as_of, 'active', v_trigger,
                '1층 Ref 레퍼런스 규칙 (선진/신흥 분할 · 기준 채권 · 글라이드패스 연계)', v_approved
            ) RETURNING id INTO v_ref_id;

            INSERT INTO public.parameter_sets (
                domain, domain_version, version_label, as_of_date, status, trigger_source, notes, approved_at
            ) VALUES (
                'SAA', 1, 'SAA #1 (초기 시드)', v_as_of, 'active', v_trigger,
                '2층-A SAA 모델 (LTCMA · 상관계수 행렬 · SAA/TPA 리스크 가드레일)', v_approved
            ) RETURNING id INTO v_saa_id;

            INSERT INTO public.parameter_sets (
                domain, domain_version, version_label, as_of_date, status, trigger_source, notes, approved_at
            ) VALUES (
                'TAA', 1, 'TAA #1 (초기 시드)', v_as_of, 'active', v_trigger,
                '2층-B TAA 모델 (4축 거시지표 · 민감도 매트릭스 · TAA 틸트 한도)', v_approved
            ) RETURNING id INTO v_taa_id;

            UPDATE public.parameter_values
            SET set_id = v_ref_id
            WHERE set_id = v_common_id AND param_group = 'ref_policy';

            UPDATE public.parameter_values
            SET set_id = v_saa_id
            WHERE set_id = v_common_id
              AND (
                param_group IN ('ltcma', 'covariance')
                OR (param_group = 'guardrails' AND param_key NOT IN ('taa_beta_tol_pct', 'taa_max_asset_tilt_pct'))
              );

            UPDATE public.parameter_values
            SET set_id = v_taa_id
            WHERE set_id = v_common_id
              AND (
                param_group IN ('taa_rules', 'taa_sensitivity')
                OR (param_group = 'guardrails' AND param_key IN ('taa_beta_tol_pct', 'taa_max_asset_tilt_pct'))
              );
        END IF;
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_parameter_sets_active_per_domain
    ON public.parameter_sets (domain)
    WHERE status = 'active';

CREATE UNIQUE INDEX IF NOT EXISTS uq_parameter_sets_domain_version
    ON public.parameter_sets (domain, domain_version);

-- ==============================================================================
-- 2. public.allocation_policies period-scoped schema & 2026 history migration
-- ==============================================================================
ALTER TABLE public.allocation_policies
    ADD COLUMN IF NOT EXISTS start_date DATE,
    ADD COLUMN IF NOT EXISTS end_date DATE,
    ADD COLUMN IF NOT EXISTS period_type TEXT CHECK (period_type IN ('annual', 'quarterly', 'half_year', 'custom', 'glide_path')),
    ADD COLUMN IF NOT EXISTS period_label TEXT;

DROP INDEX IF EXISTS public.uq_allocation_policies_current;
ALTER TABLE public.allocation_policies ALTER COLUMN is_current SET DEFAULT false;

DO $$
DECLARE
    v_saa_set_id BIGINT;
    v_taa_set_id BIGINT;
BEGIN
    IF EXISTS (SELECT 1 FROM public.allocation_policies WHERE start_date IS NULL)
       OR NOT EXISTS (SELECT 1 FROM public.allocation_policies) THEN

        -- Remove development seed rows (2026-11-26)
        DELETE FROM public.allocation_policies
        WHERE effective_date = '2026-11-26'::date AND start_date IS NULL;

        SELECT id INTO v_saa_set_id
        FROM public.parameter_sets
        WHERE domain = 'SAA' AND status = 'active'
        LIMIT 1;

        SELECT id INTO v_taa_set_id
        FROM public.parameter_sets
        WHERE domain = 'TAA' AND status = 'active'
        LIMIT 1;

        -- Migrate 2026 actual historical policies from allo_table if not yet present
        IF NOT EXISTS (SELECT 1 FROM public.allocation_policies WHERE policy_type = 'SAA' AND period_label = '2026') THEN
            INSERT INTO public.allocation_policies (
                effective_date, start_date, end_date, period_type, period_label,
                policy_type, weights_9, corridor_rule, ltcma_inputs, taa_scorecard,
                equity_eq_beta_pct, parameter_set_id, rationale, is_current
            ) VALUES (
                '2025-12-21'::date, '2026-01-01'::date, '2026-12-31'::date, 'annual', '2026',
                'SAA',
                '{"선진국주식":45.5,"신흥국주식":3.08,"국내주식":16.42,"귀금속":5.92,"원자재":2.53,"인컴자산":4.55,"만기보유채권":17.4,"시장형채권":2.6,"현금성자산":2.0}'::jsonb,
                '{"max_abs_pct": 5.0, "min_abs_pct": 1.5, "relative_ratio": 0.25}'::jsonb,
                NULL, NULL,
                75.40, v_saa_set_id,
                '2026년 연간 SAA (2025-12-21 allo_table 실제 적용 이력 이관 · 세부 국내/신흥 및 귀금속/원자재 비중 수정 가능)',
                true
            );
        END IF;

        IF NOT EXISTS (SELECT 1 FROM public.allocation_policies WHERE policy_type = 'TAA' AND period_label = '2026H1') THEN
            INSERT INTO public.allocation_policies (
                effective_date, start_date, end_date, period_type, period_label,
                policy_type, weights_9, corridor_rule, ltcma_inputs, taa_scorecard,
                equity_eq_beta_pct, parameter_set_id, rationale, is_current
            ) VALUES (
                '2026-02-21'::date, '2026-01-01'::date, '2026-06-30'::date, 'half_year', '2026H1',
                'TAA',
                '{"선진국주식":46.2,"신흥국주식":3.76,"국내주식":20.04,"귀금속":4.76,"원자재":2.04,"인컴자산":3.7,"만기보유채권":14.9,"시장형채권":2.6,"현금성자산":2.0}'::jsonb,
                '{"max_abs_pct": 5.0, "min_abs_pct": 1.5, "relative_ratio": 0.25}'::jsonb,
                NULL, NULL,
                78.96, v_taa_set_id,
                '2026년 상반기(Q1~Q2) TAA (2026-02-21 allo_table 실제 적용 이력 이관)',
                false
            );
        END IF;

        IF NOT EXISTS (SELECT 1 FROM public.allocation_policies WHERE policy_type = 'TAA' AND period_label = '2026H2') THEN
            INSERT INTO public.allocation_policies (
                effective_date, start_date, end_date, period_type, period_label,
                policy_type, weights_9, corridor_rule, ltcma_inputs, taa_scorecard,
                equity_eq_beta_pct, parameter_set_id, rationale, is_current
            ) VALUES (
                '2026-05-11'::date, '2026-07-01'::date, '2026-12-31'::date, 'half_year', '2026H2',
                'TAA',
                '{"선진국주식":45.5,"신흥국주식":3.08,"국내주식":16.42,"귀금속":4.06,"원자재":1.74,"인컴자산":3.2,"만기보유채권":17.0,"시장형채권":3.0,"현금성자산":6.0}'::jsonb,
                '{"max_abs_pct": 5.0, "min_abs_pct": 1.5, "relative_ratio": 0.25}'::jsonb,
                NULL, NULL,
                73.31, v_taa_set_id,
                '2026년 하반기(Q3~Q4) TAA (2026-05-11 allo_table 실제 적용 이력 이관)',
                true
            );
        END IF;

        -- Defensive backfill if any other rows exist with NULL dates
        UPDATE public.allocation_policies
        SET start_date = effective_date,
            end_date = effective_date,
            period_type = 'custom',
            period_label = TO_CHAR(effective_date, 'YYYY.MM.DD')
        WHERE start_date IS NULL;
    END IF;
END $$;

ALTER TABLE public.allocation_policies
    ALTER COLUMN start_date SET NOT NULL,
    ALTER COLUMN end_date SET NOT NULL,
    ALTER COLUMN period_type SET NOT NULL,
    ALTER COLUMN period_label SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_allocation_policies_date_order'
    ) THEN
        ALTER TABLE public.allocation_policies
            ADD CONSTRAINT chk_allocation_policies_date_order CHECK (start_date <= end_date);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'excl_allocation_policies_no_overlap'
    ) THEN
        ALTER TABLE public.allocation_policies
            ADD CONSTRAINT excl_allocation_policies_no_overlap
            EXCLUDE USING gist (policy_type WITH =, daterange(start_date, end_date, '[]') WITH &&);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_allocation_policies_type_dates
    ON public.allocation_policies (policy_type, start_date, end_date);
