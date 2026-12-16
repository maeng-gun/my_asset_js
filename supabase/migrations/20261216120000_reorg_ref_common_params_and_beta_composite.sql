-- ==============================================================================
-- Migration: reorg_ref_common_params_and_beta_composite
-- Purpose:
--   1. Move market-estimation infrastructure ('rates', 'beta_eq', 'benchmarks',
--      'estimation_rules') from COMMON domain to REF domain ("1. Ref·공통 파라미터").
--   2. Extract 'z_score_window_years' into TAA domain ('taa_rules').
--   3. Remove 'betaBenchmarkTicker', 'betaBenchmarkCurrency', 'zScoreWindowYears'
--      from estimation_rules.market_estimation_config (switching beta_eq OLS
--      benchmark exclusively to Ref DM:EM composite equity returns).
--   4. Leave 'COMMON' domain strictly with execution rules ('corridor',
--      'account_ips', 'solver') -> UI "4. 실행 파라미터".
-- ==============================================================================

DO $$
DECLARE
    v_active_common_id BIGINT;
    v_active_ref_id BIGINT;
    v_z_window INT := 10;
    v_raw_z TEXT;
    r_set RECORD;
BEGIN
    -- Resolve active COMMON & REF set IDs dynamically
    SELECT id INTO v_active_common_id
    FROM public.parameter_sets
    WHERE domain = 'COMMON' AND status = 'active'
    ORDER BY id DESC
    LIMIT 1;

    SELECT id INTO v_active_ref_id
    FROM public.parameter_sets
    WHERE domain = 'REF' AND status = 'active'
    ORDER BY id DESC
    LIMIT 1;

    -- Read legacy zScoreWindowYears before stripping
    SELECT (pv.value_json ->> 'zScoreWindowYears')
    INTO v_raw_z
    FROM public.parameter_values pv
    JOIN public.parameter_sets ps ON ps.id = pv.set_id
    WHERE pv.param_group = 'estimation_rules'
      AND pv.param_key = 'market_estimation_config'
      AND ps.status = 'active'
    ORDER BY ps.id DESC
    LIMIT 1;

    IF v_raw_z ~ '^\d+$' THEN
        v_z_window := GREATEST(1, LEAST(30, v_raw_z::INT));
    END IF;

    -- 1. Move active COMMON market groups -> active REF set (idempotent)
    IF v_active_common_id IS NOT NULL AND v_active_ref_id IS NOT NULL THEN
        UPDATE public.parameter_values src
        SET set_id = v_active_ref_id,
            updated_at = NOW()
        WHERE src.set_id = v_active_common_id
          AND src.param_group IN ('rates', 'beta_eq', 'benchmarks', 'estimation_rules')
          AND NOT EXISTS (
              SELECT 1
              FROM public.parameter_values dst
              WHERE dst.set_id = v_active_ref_id
                AND dst.param_group = src.param_group
                AND dst.param_key = src.param_key
                AND dst.asset_scope = src.asset_scope
          );

        -- Update notes on active REF and active COMMON
        UPDATE public.parameter_sets
        SET notes = '1층 Ref 기준선(글라이드패스·DM:EM·기준채권) · 금리 · Ref 합성주식 대비 β_eq · 9대 BM · 시장 추정규칙',
            updated_at = NOW()
        WHERE id = v_active_ref_id;

        UPDATE public.parameter_sets
        SET notes = '실행 파라미터 (비례 리밸런싱 밴드 · 11계좌 IPS 제약 · 절세 로케이션 솔버)',
            updated_at = NOW()
        WHERE id = v_active_common_id;
    END IF;

    -- 2. Move/backfill any proposed or draft COMMON/REF sets consistently
    IF v_active_ref_id IS NOT NULL THEN
        FOR r_set IN
            SELECT id
            FROM public.parameter_sets
            WHERE domain = 'COMMON' AND status IN ('proposed', 'draft')
        LOOP
            UPDATE public.parameter_values src
            SET set_id = v_active_ref_id,
                updated_at = NOW()
            WHERE src.set_id = r_set.id
              AND src.param_group IN ('rates', 'beta_eq', 'benchmarks', 'estimation_rules')
              AND NOT EXISTS (
                  SELECT 1
                  FROM public.parameter_values dst
                  WHERE dst.set_id = v_active_ref_id
                    AND dst.param_group = src.param_group
                    AND dst.param_key = src.param_key
                    AND dst.asset_scope = src.asset_scope
              );

            DELETE FROM public.parameter_values
            WHERE set_id = r_set.id
              AND param_group IN ('rates', 'beta_eq', 'benchmarks', 'estimation_rules');
        END LOOP;

        FOR r_set IN
            SELECT id
            FROM public.parameter_sets
            WHERE domain = 'REF' AND status IN ('proposed', 'draft')
        LOOP
            INSERT INTO public.parameter_values (
                set_id, param_group, param_key, asset_scope,
                value_json, auto_proposed_json, source_type,
                calc_rule, data_window, source_ref, updated_at
            )
            SELECT
                r_set.id, pv.param_group, pv.param_key, pv.asset_scope,
                pv.value_json, pv.auto_proposed_json, pv.source_type,
                pv.calc_rule, pv.data_window, pv.source_ref, NOW()
            FROM public.parameter_values pv
            WHERE pv.set_id = v_active_ref_id
              AND pv.param_group IN ('rates', 'beta_eq', 'benchmarks', 'estimation_rules')
            ON CONFLICT (set_id, param_group, param_key, asset_scope) DO NOTHING;
        END LOOP;
    END IF;

    -- 3. Seed taa_rules.z_score_window_years into active/proposed/draft TAA sets
    FOR r_set IN
        SELECT id
        FROM public.parameter_sets
        WHERE domain = 'TAA' AND status IN ('active', 'proposed', 'draft')
    LOOP
        INSERT INTO public.parameter_values (
            set_id, param_group, param_key, asset_scope,
            value_json, auto_proposed_json, source_type,
            calc_rule, data_window, source_ref, updated_at
        ) VALUES (
            r_set.id,
            'taa_rules',
            'z_score_window_years',
            '_GLOBAL',
            to_jsonb(v_z_window),
            NULL,
            'manual',
            'TAA 4축 거시지표 Z-Score 롤링 산출 기간(년)',
            v_z_window::text || '년',
            '초기 설계 기준',
            NOW()
        )
        ON CONFLICT (set_id, param_group, param_key, asset_scope) DO NOTHING;
    END LOOP;

    -- 4. Strip deprecated keys from estimation_rules.market_estimation_config on active/proposed/draft REF sets
    UPDATE public.parameter_values
    SET value_json = (value_json - 'betaBenchmarkTicker' - 'betaBenchmarkCurrency' - 'zScoreWindowYears'),
        auto_proposed_json = CASE
            WHEN auto_proposed_json IS NOT NULL
            THEN (auto_proposed_json - 'betaBenchmarkTicker' - 'betaBenchmarkCurrency' - 'zScoreWindowYears')
            ELSE NULL
        END,
        calc_rule = '자동 산출 시장 통계 추정 규칙 (5Y 표본 70% + 1Y EWMA 30%, Ref 합성주식 β_eq, 세율 15.4%)',
        updated_at = NOW()
    WHERE param_group = 'estimation_rules'
      AND param_key = 'market_estimation_config'
      AND set_id IN (
          SELECT id
          FROM public.parameter_sets
          WHERE domain = 'REF' AND status IN ('active', 'proposed', 'draft')
      );
END $$;
