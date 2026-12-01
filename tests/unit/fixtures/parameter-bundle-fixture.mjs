/**
 * Deterministic test-only parameter fixture for unit tests.
 * Never imported by production `src/` runtime modules.
 */

export const FIXTURE_REF_WEIGHTS_9 = {
  선진국주식: 67.5,
  신흥국주식: 7.5,
  국내주식: 0,
  귀금속: 0,
  원자재: 0,
  인컴자산: 0,
  만기보유채권: 0,
  시장형채권: 25,
  현금성자산: 0,
}

export const FIXTURE_SAA_WEIGHTS_9 = {
  선진국주식: 45,
  신흥국주식: 3,
  국내주식: 16,
  귀금속: 7,
  원자재: 3,
  인컴자산: 5,
  만기보유채권: 13,
  시장형채권: 5,
  현금성자산: 3,
}

export const FIXTURE_TAA_WEIGHTS_9 = {
  선진국주식: 44,
  신흥국주식: 2.5,
  국내주식: 12,
  귀금속: 9,
  원자재: 5,
  인컴자산: 6,
  만기보유채권: 14,
  시장형채권: 4.5,
  현금성자산: 3,
}

export const FIXTURE_ALM_CONFIG = {
  id: 1,
  birth_year: 1984,
  retirement_year: 2045,
  glide_path: [
    { age_start: 40, age_end: 49, equity_ref_pct: 75 },
    { age_start: 50, age_end: 57, equity_ref_pct: 70 },
    { age_start: 58, age_end: 61, equity_ref_pct: 65 },
    { age_start: 62, age_end: 99, equity_ref_pct: 60 },
  ],
  liabilities: [
    {
      id: 'kb-dambo',
      name: '아파트 담보대출',
      principal_krw: 120_000_000,
      annual_rate_pct: 3.25,
      repay_at_maturity: false,
      non_pension_only: false,
    },
    {
      id: 'shinhan-mortgage',
      name: '2029 만기상환 주담대',
      principal_krw: 70_000_000,
      annual_rate_pct: 0.6,
      maturity_date: '2029-12-31',
      repay_at_maturity: true,
      non_pension_only: true,
    },
  ],
  target_equity_pct: 75,
}

function row(param_group, param_key, asset_scope, value_json) {
  return {
    id: 0,
    set_id: 1,
    param_group,
    param_key,
    asset_scope,
    value_json,
    auto_proposed_json: null,
    source_type: 'manual',
    calc_rule: 'test fixture',
    data_window: 'fixture',
    source_ref: 'unit test',
    updated_at: '2026-12-01T00:00:00Z',
  }
}

export function createFixtureRows() {
  const ltcmaDefs = {
    선진국주식: [7.5, 16.0, 7.6, 0.75, 25, 65],
    신흥국주식: [8.0, 19.5, 7.5, 0.5, 0, 15],
    국내주식: [7.0, 19.0, 6.5, 0.6, 5, 25],
    귀금속: [5.5, 15.0, 6.2, 0.65, 2, 12],
    원자재: [6.0, 17.5, 6.5, 0.6, 0, 10],
    인컴자산: [6.2, 11.5, 6.4, 0.6, 2, 12],
    만기보유채권: [3.2, 1.5, 3.2, 0.9, 10, 30],
    시장형채권: [3.8, 5.5, 3.7, 0.7, 0, 20],
    현금성자산: [2.8, 0.5, 2.8, 0.95, 1, 15],
  }
  const rows = [
    row('ltcma', 'horizon_years', '_GLOBAL', 10),
    row('ltcma', 'risk_aversion', '_GLOBAL', 2.5),
    row('ltcma', 'tau', '_GLOBAL', 0.05),
    row('ltcma', 'shrinkage_lambda', '_GLOBAL', 0.25),
  ]
  for (const [k, [er, vol, bv, conf, mn, mx]] of Object.entries(ltcmaDefs)) {
    rows.push(
      row('ltcma', 'expected_return_pct', k, er),
      row('ltcma', 'volatility_pct', k, vol),
      row('ltcma', 'bl_view_return_pct', k, bv),
      row('ltcma', 'view_confidence', k, conf),
      row('ltcma', 'min_weight_pct', k, mn),
      row('ltcma', 'max_weight_pct', k, mx)
    )
  }

  rows.push(
    row('covariance', 'corr_matrix', '_GLOBAL', [
      [1.0, 0.72, 0.66, 0.14, 0.34, 0.42, 0.05, 0.12, 0.0],
      [0.72, 1.0, 0.74, 0.2, 0.42, 0.38, 0.05, 0.14, 0.0],
      [0.66, 0.74, 1.0, 0.12, 0.3, 0.36, 0.05, 0.16, 0.0],
      [0.14, 0.2, 0.12, 1.0, 0.45, 0.16, 0.08, 0.24, 0.05],
      [0.34, 0.42, 0.3, 0.45, 1.0, 0.24, 0.02, -0.05, 0.0],
      [0.42, 0.38, 0.36, 0.16, 0.24, 1.0, 0.12, 0.38, 0.02],
      [0.05, 0.05, 0.05, 0.08, 0.02, 0.12, 1.0, 0.35, 0.4],
      [0.12, 0.14, 0.16, 0.24, -0.05, 0.38, 0.35, 1.0, 0.2],
      [0.0, 0.0, 0.0, 0.05, 0.0, 0.02, 0.4, 0.2, 1.0],
    ])
  )

  const betaEq = {
    선진국주식: 1.0,
    신흥국주식: 1.05,
    국내주식: 1.05,
    귀금속: 0.45,
    원자재: 0.6,
    인컴자산: 0.55,
    만기보유채권: 0.15,
    시장형채권: 0.05,
    현금성자산: 0.0,
  }
  for (const [k, v] of Object.entries(betaEq)) {
    rows.push(row('beta_eq', 'beta_eq', k, v))
  }

  rows.push(row('rates', 'risk_free_rate_pct', '_GLOBAL', 2.8))

  rows.push(
    row('guardrails', 'saa_beta_tol_pct', '_GLOBAL', 2.0),
    row('guardrails', 'taa_beta_tol_pct', '_GLOBAL', 7.5),
    row('guardrails', 'taa_max_asset_tilt_pct', '_GLOBAL', 5.0),
    row('guardrails', 'te_warn_pct', '_GLOBAL', 6.0),
    row('guardrails', 'rc_ratio_warn', '_GLOBAL', 2.5),
    row('guardrails', 'rc_min_weight_pct', '_GLOBAL', 3.0),
    row('guardrails', 'satellite_max_pct', '_GLOBAL', 20.0),
    row('guardrails', 'single_cluster_max_pct', '_GLOBAL', 35.0),
    row('guardrails', 'individual_stock_total_max_pct', '_GLOBAL', 15.0),
    row('guardrails', 'single_stock_max_pct', '_GLOBAL', 5.0)
  )

  rows.push(
    row('corridor', 'corridor_rule', '_GLOBAL', {
      max_abs_pct: 5.0,
      min_abs_pct: 1.5,
      relative_ratio: 0.25,
    })
  )

  rows.push(
    row('ref_policy', 'equity_total_pct', '_GLOBAL', 75.0),
    row('ref_policy', 'dm_em_split_ratio', '_GLOBAL', { dm: 0.9, em: 0.1 }),
    row('ref_policy', 'bond_asset_key', '_GLOBAL', '시장형채권')
  )

  for (const axis of ['cycle', 'inflationRates', 'valuationFx', 'policyEvent']) {
    rows.push(
      row('taa_rules', 'axis_indicators', axis, [
        {
          id: `${axis}_ind`,
          label: `${axis} test indicator`,
          source: 'FRED',
          seriesId: 'CFNAI',
          transform: 'level',
          direction: 1,
          weight: 1.0,
        },
      ])
    )
  }
  rows.push(
    row('taa_rules', 'latest_auto_scorecard', '_GLOBAL', {
      cycle: 0,
      inflationRates: 0,
      valuationFx: 0,
      policyEvent: 0,
      asOf: null,
      details: [],
    })
  )

  rows.push(
    row('taa_sensitivity', 'axis_weights', '_GLOBAL', [0.35, 0.3, 0.2, 0.15]),
    row('taa_sensitivity', 'tilt_scale_multiplier', '_GLOBAL', 2.5)
  )
  const axisSens = {
    선진국주식: [0.8, 0.6, -0.5, 0.4],
    신흥국주식: [0.9, 0.4, 0.8, 0.5],
    국내주식: [0.7, 0.4, 0.9, 0.6],
    귀금속: [-0.4, -0.9, 0.4, 0.5],
    원자재: [0.7, -0.8, 0.3, 0.4],
    인컴자산: [0.2, 0.7, 0.3, 0.1],
    만기보유채권: [-0.5, 0.5, -0.1, -0.2],
    시장형채권: [-0.8, 1.0, 0.1, -0.1],
    현금성자산: [-0.7, -0.7, -0.4, -0.6],
  }
  for (const [k, v] of Object.entries(axisSens)) {
    rows.push(row('taa_sensitivity', 'axis_sensitivity', k, v))
  }

  const ipsRules = [
    { account: '한투', owner: '본인', taxWrapper: 'general', isHub: true, withdrawalAllowed: true, allowNewContribution: true, fxOnly: false, allowForeignCurrency: false, allowIndividualStock: true, riskyAssetLimit: null, allowedMajor9: ['국내주식', '만기보유채권', '현금성자산'], sellTaxPenalty: 0.15, priorityForHtm: 1, includeInMaturityDebtBuffer: true, role: '중앙 허브' },
    { account: '금현물', owner: '본인', taxWrapper: 'gold_tax_free', isHub: false, withdrawalAllowed: true, allowNewContribution: true, fundedFromHub: '한투', fxOnly: false, allowForeignCurrency: false, allowIndividualStock: false, riskyAssetLimit: null, allowedMajor9: ['귀금속', '현금성자산'], exclusiveMajor9: '귀금속', sellTaxPenalty: 0.0, priorityForHtm: null, includeInMaturityDebtBuffer: false, role: '금현물 전용' },
    { account: '불리오', owner: '본인', taxWrapper: 'general', isHub: false, withdrawalAllowed: true, allowNewContribution: true, fundedFromHub: '한투', fxOnly: true, allowForeignCurrency: true, allowIndividualStock: true, riskyAssetLimit: null, allowedMajor9: ['선진국주식', '신흥국주식', '원자재', '인컴자산', '시장형채권', '현금성자산'], sellTaxPenalty: 0.22, priorityForHtm: null, includeInMaturityDebtBuffer: true, role: '외화 직접투자' },
    { account: '한투ISA', owner: '본인', taxWrapper: 'isa', isHub: false, withdrawalAllowed: false, allowNewContribution: false, maturityYear: 2029, fxOnly: false, allowForeignCurrency: false, allowIndividualStock: false, riskyAssetLimit: null, allowedMajor9: ['선진국주식', '신흥국주식', '국내주식', '원자재', '인컴자산', '만기보유채권', '시장형채권', '현금성자산'], sellTaxPenalty: 0.0, priorityForHtm: 2, includeInMaturityDebtBuffer: true, role: '만기 임박 ISA' },
    { account: '엔투ISA', owner: '배우자', taxWrapper: 'isa', isHub: false, withdrawalAllowed: false, allowNewContribution: true, fundedFromHub: '한투', annualContributionCapKrw: 20_000_000, remainingTotalContributionCapKrw: 60_000_000, fxOnly: false, allowForeignCurrency: false, allowIndividualStock: false, riskyAssetLimit: null, allowedMajor9: ['선진국주식', '신흥국주식', '국내주식', '원자재', '인컴자산', '시장형채권', '현금성자산'], sellTaxPenalty: 0.0, priorityForHtm: null, includeInMaturityDebtBuffer: false, role: '배우자 ISA' },
    { account: '한투연금저축', owner: '본인', taxWrapper: 'pension_savings', isHub: false, withdrawalAllowed: false, allowNewContribution: false, fxOnly: false, allowForeignCurrency: false, allowIndividualStock: false, riskyAssetLimit: null, allowedMajor9: ['선진국주식', '신흥국주식', '원자재', '인컴자산', '시장형채권', '현금성자산'], sellTaxPenalty: 0.0, priorityForHtm: null, includeInMaturityDebtBuffer: false, role: '해지 대기 연금' },
    { account: '엔투저축연금', owner: '배우자', taxWrapper: 'pension_savings', isHub: false, withdrawalAllowed: false, allowNewContribution: true, inflowHorizonYears: 13, fxOnly: false, allowForeignCurrency: false, allowIndividualStock: false, riskyAssetLimit: null, allowedMajor9: ['선진국주식', '신흥국주식', '원자재', '인컴자산', '시장형채권', '현금성자산'], sellTaxPenalty: 0.0, priorityForHtm: null, includeInMaturityDebtBuffer: false, role: '배우자 연금' },
    { account: '미래DC', owner: '본인', taxWrapper: 'dc', isHub: false, withdrawalAllowed: false, allowNewContribution: true, inflowHorizonYears: 13, fxOnly: false, allowForeignCurrency: false, allowIndividualStock: false, riskyAssetLimit: 0.7, allowedMajor9: ['선진국주식', '신흥국주식', '원자재', '인컴자산', '시장형채권', '현금성자산'], sellTaxPenalty: 0.0, priorityForHtm: null, includeInMaturityDebtBuffer: false, role: '퇴직연금 DC' },
    { account: '농협IRP', owner: '본인', taxWrapper: 'irp', isHub: false, withdrawalAllowed: false, allowNewContribution: true, inflowHorizonYears: 18, fxOnly: false, allowForeignCurrency: false, allowIndividualStock: false, riskyAssetLimit: 0.7, allowedMajor9: ['선진국주식', '신흥국주식', '원자재', '인컴자산', '시장형채권', '현금성자산'], sellTaxPenalty: 0.0, priorityForHtm: null, includeInMaturityDebtBuffer: false, role: 'IRP' },
    { account: '엔투IRP', owner: '배우자', taxWrapper: 'irp', isHub: false, withdrawalAllowed: false, allowNewContribution: true, inflowHorizonYears: 13, fxOnly: false, allowForeignCurrency: false, allowIndividualStock: false, riskyAssetLimit: 0.7, allowedMajor9: ['선진국주식', '신흥국주식', '원자재', '인컴자산', '시장형채권', '현금성자산'], sellTaxPenalty: 0.0, priorityForHtm: null, includeInMaturityDebtBuffer: false, role: '배우자 IRP' },
    { account: '엔투하영', owner: '자녀', taxWrapper: 'child_general', isHub: false, withdrawalAllowed: false, allowNewContribution: true, fundedFromHub: '한투', remainingTotalContributionCapKrw: 50_000_000, fxOnly: false, allowForeignCurrency: false, allowIndividualStock: true, riskyAssetLimit: null, allowedMajor9: ['국내주식', '현금성자산'], sellTaxPenalty: 0.15, priorityForHtm: null, includeInMaturityDebtBuffer: false, role: '자녀 계좌' },
  ]
  for (const r of ipsRules) {
    rows.push(row('account_ips', 'account_rule', r.account, r))
  }

  const buyPrio = {
    선진국주식: ['미래DC', '엔투저축연금', '농협IRP', '엔투IRP', '엔투ISA', '불리오'],
    신흥국주식: ['엔투ISA', '미래DC', '농협IRP', '엔투저축연금', '엔투IRP', '불리오'],
    국내주식: ['한투', '엔투ISA', '엔투하영'],
    귀금속: ['금현물'],
    원자재: ['엔투ISA', '미래DC', '엔투저축연금', '농협IRP', '엔투IRP'],
    인컴자산: ['엔투ISA', '미래DC', '농협IRP', '엔투저축연금', '엔투IRP'],
    만기보유채권: ['한투'],
    시장형채권: ['미래DC', '농협IRP', '엔투IRP', '엔투ISA', '엔투저축연금'],
    현금성자산: ['한투', '미래DC', '농협IRP', '엔투ISA', '엔투저축연금'],
  }
  for (const [k, v] of Object.entries(buyPrio)) {
    rows.push(row('solver', 'buy_priority', k, v))
  }
  rows.push(
    row('solver', 'hub_cash_reserve_ratio', '_GLOBAL', 0.03),
    row('solver', 'pension_safe_codes', '_GLOBAL', ['465610', '448600', '447820', '305080', '453850']),
    row('solver', 'min_rebalance_unit_krw', '_GLOBAL', 100_000)
  )

  const bms = {
    선진국주식: { primaryTicker: '360200.KS', primaryCurrency: 'KRW', proxyTicker: 'SPY', proxyCurrency: 'USD', volMode: 'market' },
    신흥국주식: { primaryTicker: 'EEM', primaryCurrency: 'USD', proxyTicker: '195980.KS', proxyCurrency: 'KRW', volMode: 'market' },
    국내주식: { primaryTicker: '069500.KS', primaryCurrency: 'KRW', proxyTicker: '^KS200', proxyCurrency: 'KRW', volMode: 'market' },
    귀금속: { primaryTicker: '411060.KS', primaryCurrency: 'KRW', proxyTicker: 'GLD', proxyCurrency: 'USD', volMode: 'market' },
    원자재: { primaryTicker: '261220.KS', primaryCurrency: 'KRW', proxyTicker: 'DBC', proxyCurrency: 'USD', volMode: 'market' },
    인컴자산: { primaryTicker: '329200.KS', primaryCurrency: 'KRW', proxyTicker: 'VNQ', proxyCurrency: 'USD', volMode: 'market' },
    만기보유채권: { primaryTicker: '114820.KS', primaryCurrency: 'KRW', proxyTicker: 'SHY', proxyCurrency: 'USD', volMode: 'htm', htmVolScale: 0.35, htmBetaCap: 0.05 },
    시장형채권: { primaryTicker: '148070.KS', primaryCurrency: 'KRW', proxyTicker: 'IEF', proxyCurrency: 'USD', volMode: 'market' },
    현금성자산: { primaryTicker: 'KRW_CASH', primaryCurrency: 'KRW', proxyTicker: 'BIL', proxyCurrency: 'USD', volMode: 'cash' },
  }
  for (const [k, v] of Object.entries(bms)) {
    rows.push(row('benchmarks', 'bm_config', k, v))
  }

  rows.push(
    row('estimation_rules', 'market_estimation_config', '_GLOBAL', {
      windowYears: 5,
      frequency: 'weekly',
      volSampleWeight: 0.7,
      volEwmaWeight: 0.3,
      ewmaLambda: 0.94,
      ewmaWindowYears: 1,
      betaBenchmarkTicker: 'ACWI',
      betaBenchmarkCurrency: 'USD',
      zScoreWindowYears: 10,
      taxRateInterest: 0.154,
      cashVolFloorPct: 0.5,
      htmVolCapPct: 2.0,
      minPrimaryCoverageRatio: 0.85,
    })
  )

  return rows
}

export function createFixtureBundle(hydrateParameterBundle, almConfig = FIXTURE_ALM_CONFIG) {
  const setRow = {
    id: 1,
    version_label: 'fixture-v1',
    as_of_date: '2026-12-01',
    status: 'active',
    trigger_source: 'manual',
    base_set_id: null,
    notes: 'Unit test fixture',
    refresh_report: null,
    created_by: 'test',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
  }
  return hydrateParameterBundle(setRow, createFixtureRows(), almConfig)
}
