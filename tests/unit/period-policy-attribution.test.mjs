import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createFixtureBundle } from './fixtures/parameter-bundle-fixture.mjs'

const require = createRequire(import.meta.url)

// Compiled via tsc into .tmp-test during verification
const types = require('../../.tmp-test/alm-tpa-types.js')
const ptypes = require('../../.tmp-test/parameter-types.js')
const almProj = require('../../.tmp-test/alm-projection.js')
const resolver = require('../../.tmp-test/policy-resolver.js')
const attr = require('../../.tmp-test/attribution-engine.js')

const BUNDLE = createFixtureBundle(ptypes.hydrateParameterBundle)

function makeWeights(overrides = {}) {
  const w = types.createZeroWeights9()
  for (const [k, v] of Object.entries(overrides)) {
    w[k] = v
  }
  return w
}

function makeAlmConfig(glidePath) {
  return {
    id: 'default',
    birth_year: 1984,
    accumulation_end_age: 60,
    pension_start_age: 65,
    max_tolerable_mdd_pct: -28,
    liabilities: [],
    glide_path: glidePath,
    tax_offsets: {},
    updated_at: '2026-12-08T00:00:00Z',
  }
}

test('resolveGlidePathEquityPct maintains 100% parity across alm-projection and parameter-types', () => {
  const almCfg = makeAlmConfig([
    { stage: '축적기', age_start: 20, age_end: 54, equity_ref_pct: 75, bond_ref_pct: 25, annual_step_pct: 0 },
    { stage: '전환1', age_start: 55, age_end: 59, equity_ref_pct: 68, bond_ref_pct: 32, annual_step_pct: -2 },
    { stage: '전환2', age_start: 60, age_end: 64, equity_ref_pct: 62, bond_ref_pct: 38, annual_step_pct: -1 },
    { stage: '인출기', age_start: 65, age_end: 100, equity_ref_pct: 57.5, bond_ref_pct: 42.5, annual_step_pct: 0 },
  ])

  for (const age of [18, 42, 54, 55, 59, 60, 64, 65, 80, 105]) {
    const base = types.resolveGlidePathEquityPct(age, almCfg)
    const proj = almProj.getGlidePathEquityPct(age, almCfg)
    const derived = ptypes.deriveGlidePathEquityPct(almCfg, almCfg.birth_year + age)
    assert.equal(proj, base, `alm-projection mismatch at age ${age}`)
    assert.equal(derived, base, `parameter-types mismatch at age ${age}`)
  }

  assert.equal(types.resolveGlidePathEquityPct(42, almCfg), 75)
  assert.equal(types.resolveGlidePathEquityPct(55, almCfg), 73)
  assert.equal(types.resolveGlidePathEquityPct(57, almCfg), 69)
  assert.equal(types.resolveGlidePathEquityPct(62, almCfg), 65)
  assert.equal(types.resolveGlidePathEquityPct(70, almCfg), 57.5)
  assert.equal(types.resolveGlidePathEquityPct(15, almCfg), 75)
  assert.equal(types.resolveGlidePathEquityPct(110, almCfg), 57.5)

  assert.equal(types.resolveGlidePathEquityPct(42, makeAlmConfig([])), null)
  assert.equal(ptypes.deriveGlidePathEquityPct(makeAlmConfig([]), 2026), null)
})

test('formatPolicyPeriodLabel, inferPeriodType, and buildPeriodPreset classify annual/half/quarterly/custom accurately', () => {
  assert.equal(types.formatPolicyPeriodLabel('2026-01-01', '2026-12-31'), '2026')
  assert.equal(types.inferPeriodType('2026-01-01', '2026-12-31'), 'annual')

  assert.equal(types.formatPolicyPeriodLabel('2026-01-01', '2026-06-30'), '2026H1')
  assert.equal(types.formatPolicyPeriodLabel('2026-07-01', '2026-12-31'), '2026H2')
  assert.equal(types.inferPeriodType('2026-01-01', '2026-06-30'), 'half_year')
  assert.equal(types.inferPeriodType('2026-07-01', '2026-12-31'), 'half_year')

  assert.equal(types.formatPolicyPeriodLabel('2026-01-01', '2026-03-31'), '2026Q1')
  assert.equal(types.formatPolicyPeriodLabel('2026-04-01', '2026-06-30'), '2026Q2')
  assert.equal(types.formatPolicyPeriodLabel('2026-07-01', '2026-09-30'), '2026Q3')
  assert.equal(types.formatPolicyPeriodLabel('2026-10-01', '2026-12-31'), '2026Q4')
  assert.equal(types.inferPeriodType('2026-10-01', '2026-12-31'), 'quarterly')

  assert.equal(types.inferPeriodType('2026-02-15', '2026-05-10'), 'custom')
  assert.equal(types.formatPolicyPeriodLabel('2026-02-15', '2026-05-10'), '2026.02.15~05.10')

  const q3 = types.buildPeriodPreset('quarterly', 2026, 3)
  assert.deepEqual(q3, {
    startDate: '2026-07-01',
    endDate: '2026-09-30',
    periodType: 'quarterly',
    periodLabel: '2026Q3',
  })
})

test('resolvePolicyForDate handles glide_path, REF override, backfill, carry_forward, and saa_neutral', () => {
  const saa2026Weights = makeWeights({
    선진국주식: 45,
    신흥국주식: 3,
    국내주식: 16,
    귀금속: 7,
    원자재: 3,
    인컴자산: 5,
    만기보유채권: 13,
    시장형채권: 5,
    현금성자산: 3,
  })
  const taa2026H1Weights = makeWeights({
    선진국주식: 46,
    신흥국주식: 4,
    국내주식: 14,
    귀금속: 6,
    원자재: 3,
    인컴자산: 5,
    만기보유채권: 13,
    시장형채권: 5,
    현금성자산: 4,
  })
  const taa2026H2Weights = makeWeights({
    선진국주식: 42,
    신흥국주식: 2.5,
    국내주식: 15,
    귀금속: 8,
    원자재: 2.5,
    인컴자산: 4.5,
    만기보유채권: 15,
    시장형채권: 5.5,
    현금성자산: 5,
  })
  const refOverride2025Weights = makeWeights({
    선진국주식: 63,
    신흥국주식: 7,
    시장형채권: 30,
  })

  const policies = [
    {
      id: 1,
      effective_date: '2026-01-01',
      start_date: '2026-01-01',
      end_date: '2026-12-31',
      period_type: 'annual',
      period_label: '2026',
      policy_type: 'SAA',
      weights_9: saa2026Weights,
      parameter_set_id: 8,
      is_current: true,
    },
    {
      id: 2,
      effective_date: '2026-01-01',
      start_date: '2026-01-01',
      end_date: '2026-06-30',
      period_type: 'half_year',
      period_label: '2026H1',
      policy_type: 'TAA',
      weights_9: taa2026H1Weights,
      parameter_set_id: 9,
      is_current: false,
    },
    {
      id: 3,
      effective_date: '2026-07-01',
      start_date: '2026-07-01',
      end_date: '2026-12-31',
      period_type: 'half_year',
      period_label: '2026H2',
      policy_type: 'TAA',
      weights_9: taa2026H2Weights,
      parameter_set_id: 9,
      is_current: true,
    },
    {
      id: 4,
      effective_date: '2025-01-01',
      start_date: '2025-01-01',
      end_date: '2025-12-31',
      period_type: 'annual',
      period_label: '2025 Ref Override',
      policy_type: 'REF',
      weights_9: refOverride2025Weights,
      parameter_set_id: 7,
      is_current: false,
    },
  ]

  const almCfg = makeAlmConfig([
    { stage: '축적', age_start: 20, age_end: 42, equity_ref_pct: 75, bond_ref_pct: 25, annual_step_pct: 0 },
    { stage: '안정', age_start: 43, age_end: 100, equity_ref_pct: 70, bond_ref_pct: 30, annual_step_pct: 0 },
  ])

  const ctx = {
    policies,
    almConfig: almCfg,
    refPolicy: BUNDLE.refPolicy,
    parameterSets: [
      { id: 7, domain: 'REF', domain_version: 1, version_label: 'ref-v1', status: 'active' },
      { id: 8, domain: 'SAA', domain_version: 1, version_label: 'saa-v1', status: 'active' },
      { id: 9, domain: 'TAA', domain_version: 1, version_label: 'taa-v1', status: 'active' },
    ],
  }

  // 1) REF explicit override vs glide_path fallback
  const ref2025 = resolver.resolvePolicyForDate('2025-06-15', 'REF', ctx, 'attribution')
  assert.equal(ref2025.source, 'explicit')
  assert.equal(ref2025.weights9['선진국주식'], 63)
  assert.equal(ref2025.modelLabel, 'REF #1')

  // Age in 2026 is 2026 - 1984 = 42 -> glide equityPct 75
  const ref2026 = resolver.resolvePolicyForDate('2026-08-01', 'REF', ctx, 'attribution')
  assert.equal(ref2026.source, 'glide_path')
  assert.equal(ref2026.weights9['선진국주식'] + ref2026.weights9['신흥국주식'], 75)

  // Age in 2027 is 2027 - 1984 = 43 -> glide equityPct 70
  const ref2027 = resolver.resolvePolicyForDate('2027-02-01', 'REF', ctx, 'operational')
  assert.equal(ref2027.source, 'glide_path')
  assert.equal(ref2027.weights9['선진국주식'] + ref2027.weights9['신흥국주식'], 70)

  // 2) Pre-earliest backfill for 2024
  const saa2024 = resolver.resolvePolicyForDate('2024-09-01', 'SAA', ctx, 'attribution')
  assert.equal(saa2024.source, 'backfill')
  assert.equal(saa2024.weights9['국내주식'], 16)

  const taa2024 = resolver.resolvePolicyForDate('2024-09-01', 'TAA', ctx, 'attribution')
  assert.equal(taa2024.source, 'backfill')
  assert.equal(taa2024.weights9['선진국주식'], 46)

  // 3) Explicit H1/H2 TAA switching
  const taaH1 = resolver.resolvePolicyForDate('2026-05-15', 'TAA', ctx, 'attribution')
  assert.equal(taaH1.source, 'explicit')
  assert.equal(taaH1.periodLabel, '2026H1')

  const taaH2 = resolver.resolvePolicyForDate('2026-08-15', 'TAA', ctx, 'attribution')
  assert.equal(taaH2.source, 'explicit')
  assert.equal(taaH2.periodLabel, '2026H2')

  // 4) Unregistered future date (2027): operational carry_forward vs attribution saa_neutral
  const opSummary = resolver.resolveOperationalPoliciesAsOf('2027-01-15', ctx)
  assert.equal(opSummary.saa.source, 'carry_forward')
  assert.equal(opSummary.taa.source, 'carry_forward')
  assert.equal(opSummary.hasUnregisteredSaa, true)
  assert.equal(opSummary.hasUnregisteredTaa, true)

  const attrTaa2027 = resolver.resolvePolicyForDate('2027-01-15', 'TAA', ctx, 'attribution')
  assert.equal(attrTaa2027.source, 'saa_neutral')
  assert.equal(attrTaa2027.weights9['선진국주식'], saa2026Weights['선진국주식'])
  assert.equal(attrTaa2027.weights9['국내주식'], saa2026Weights['국내주식'])

  // 5) Reset dates
  assert.equal(resolver.getTierResetDateForQuery('2026-08-15', ref2026, 'REF'), '2026-01-01')
  assert.equal(
    resolver.getTierResetDateForQuery(
      '2026-08-15',
      resolver.resolvePolicyForDate('2026-08-15', 'SAA', ctx, 'attribution'),
      'SAA'
    ),
    '2026-01-01'
  )
  assert.equal(resolver.getTierResetDateForQuery('2026-08-15', taaH2, 'TAA'), '2026-07-01')
})

test('Period Buy-and-Hold matches analytical sum(w0 * R_cum) and warmUpDrift preserves mid-period state', () => {
  const dates = ['2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05']
  const zeroRet = [0, 0, 0, 0]
  const bmDailyReturns = {}
  for (const key of types.MAJOR_9_KEYS) {
    bmDailyReturns[key] = [...zeroRet]
  }
  // Note: index 0 is the baseline date; compounded returns accrue over i >= 1
  bmDailyReturns['선진국주식'] = [0.05, -0.02, 0.04, 0.03]
  bmDailyReturns['시장형채권'] = [0.01, 0.01, -0.005, 0.015]
  bmDailyReturns['국내주식'] = [-0.03, 0.02, 0.01, 0.02]

  const refWeights = makeWeights({ 선진국주식: 75, 시장형채권: 25 })
  const saaWeights = makeWeights({ 선진국주식: 50, 국내주식: 20, 시장형채권: 30 })
  const taaWeights = makeWeights({ 선진국주식: 40, 국내주식: 30, 시장형채권: 30 })

  const actualDailyWeights = dates.map(() => saaWeights)
  const myPfDailyReturns = dates.map((_, idx) => {
    return (
      0.5 * bmDailyReturns['선진국주식'][idx] +
      0.2 * bmDailyReturns['국내주식'][idx] +
      0.3 * bmDailyReturns['시장형채권'][idx]
    )
  })

  const res = attr.computeFiveStageAttribution({
    dates,
    bmDailyReturns,
    myPfDailyReturns,
    actualDailyWeights,
    refWeights,
    saaWeights,
    taaWeights,
    rebalanceMode: 'period_buy_and_hold',
  })

  // Exact analytical Buy-and-Hold over i >= 1: sum_i (w0_i * (prod_{t>=1} (1 + r_{i,t}) - 1)) * 100
  const cumAssetRet = {}
  for (const key of types.MAJOR_9_KEYS) {
    let prod = 1
    for (let t = 1; t < bmDailyReturns[key].length; t++) prod *= 1 + bmDailyReturns[key][t]
    cumAssetRet[key] = prod - 1
  }
  const analyticalRefPct = (0.75 * cumAssetRet['선진국주식'] + 0.25 * cumAssetRet['시장형채권']) * 100
  const analyticalSaaPct =
    (0.5 * cumAssetRet['선진국주식'] +
      0.2 * cumAssetRet['국내주식'] +
      0.3 * cumAssetRet['시장형채권']) *
    100
  const analyticalTaaPct =
    (0.4 * cumAssetRet['선진국주식'] +
      0.3 * cumAssetRet['국내주식'] +
      0.3 * cumAssetRet['시장형채권']) *
    100

  assert.ok(
    Math.abs(res.breakdown.refReturnPct - analyticalRefPct) < 1e-2,
    `ref ${res.breakdown.refReturnPct} != ${analyticalRefPct}`
  )
  assert.ok(
    Math.abs(res.breakdown.saaReturnPct - analyticalSaaPct) < 1e-2,
    `saa ${res.breakdown.saaReturnPct} != ${analyticalSaaPct}`
  )
  assert.ok(
    Math.abs(res.breakdown.taaReturnPct - analyticalTaaPct) < 1e-2,
    `taa ${res.breakdown.taaReturnPct} != ${analyticalTaaPct}`
  )

  // Warm-up drift equivalence check: query [2026-01-04..2026-01-05] with warmUpDrift from 2026-01-02
  const warmRef = attr.simulateWarmUpDriftedWeights(refWeights, dates, bmDailyReturns, '2026-01-02', '2026-01-04')
  const warmSaa = attr.simulateWarmUpDriftedWeights(saaWeights, dates, bmDailyReturns, '2026-01-02', '2026-01-04')
  const warmTaa = attr.simulateWarmUpDriftedWeights(taaWeights, dates, bmDailyReturns, '2026-01-02', '2026-01-04')

  const subRes = attr.computeFiveStageAttribution({
    dates: dates.slice(2),
    bmDailyReturns: Object.fromEntries(
      types.MAJOR_9_KEYS.map((k) => [k, bmDailyReturns[k].slice(2)])
    ),
    myPfDailyReturns: myPfDailyReturns.slice(2),
    actualDailyWeights: actualDailyWeights.slice(2),
    refWeights,
    saaWeights,
    taaWeights,
    warmUpDrift: {
      refInitialWeights: warmRef,
      saaInitialWeights: warmSaa,
      taaInitialWeights: warmTaa,
    },
    rebalanceMode: 'period_buy_and_hold',
  })

  // Total 3-return factor == (1 + [0..2] return) * (1 + [2..3] warmed return)
  const firstTwoRes = attr.computeFiveStageAttribution({
    dates: dates.slice(0, 3),
    bmDailyReturns: Object.fromEntries(
      types.MAJOR_9_KEYS.map((k) => [k, bmDailyReturns[k].slice(0, 3)])
    ),
    myPfDailyReturns: myPfDailyReturns.slice(0, 3),
    actualDailyWeights: actualDailyWeights.slice(0, 3),
    refWeights,
    saaWeights,
    taaWeights,
    rebalanceMode: 'period_buy_and_hold',
  })

  const stitchedRefPct =
    ((1 + firstTwoRes.breakdown.refReturnPct / 100) * (1 + subRes.breakdown.refReturnPct / 100) - 1) * 100
  const stitchedTaaPct =
    ((1 + firstTwoRes.breakdown.taaReturnPct / 100) * (1 + subRes.breakdown.taaReturnPct / 100) - 1) * 100

  assert.ok(
    Math.abs(stitchedRefPct - analyticalRefPct) < 2e-2,
    `stitched ref ${stitchedRefPct} != ${analyticalRefPct}`
  )
  assert.ok(
    Math.abs(stitchedTaaPct - analyticalTaaPct) < 2e-2,
    `stitched taa ${stitchedTaaPct} != ${analyticalTaaPct}`
  )
})

test('Multi-segment policy switches produce exact Carino linked attribution and transition markers', () => {
  const dates = ['2026-06-29', '2026-06-30', '2026-07-01', '2026-07-02']
  const bmDailyReturns = {}
  for (const key of types.MAJOR_9_KEYS) bmDailyReturns[key] = [0, 0, 0, 0]
  bmDailyReturns['선진국주식'] = [0.02, 0.01, -0.015, 0.025]
  bmDailyReturns['국내주식'] = [0.01, -0.01, 0.03, 0.01]
  bmDailyReturns['시장형채권'] = [0.002, 0.002, 0.003, 0.001]

  const refW = makeWeights({ 선진국주식: 75, 시장형채권: 25 })
  const saaW = makeWeights({ 선진국주식: 50, 국내주식: 20, 시장형채권: 30 })
  const taaH1 = makeWeights({ 선진국주식: 55, 국내주식: 15, 시장형채권: 30 })
  const taaH2 = makeWeights({ 선진국주식: 35, 국내주식: 35, 시장형채권: 30 })

  const mkPoint = (policyType, periodLabel, startDate, endDate, weights9, modelLabel) => ({
    policyType,
    weights9,
    policyId: 1,
    periodLabel,
    startDate,
    endDate,
    parameterSetId: 1,
    modelLabel,
    source: 'explicit',
  })

  const dailyPolicyTimeline = {
    ref: dates.map(() => mkPoint('REF', '2026', '2026-01-01', '2026-12-31', refW, 'REF #1')),
    saa: dates.map(() => mkPoint('SAA', '2026', '2026-01-01', '2026-12-31', saaW, 'SAA #1')),
    taa: dates.map((d) =>
      d < '2026-07-01'
        ? mkPoint('TAA', '2026H1', '2026-01-01', '2026-06-30', taaH1, 'TAA #1')
        : mkPoint('TAA', '2026H2', '2026-07-01', '2026-12-31', taaH2, 'TAA #2')
    ),
  }

  const actualDailyWeights = dates.map((d) => (d < '2026-07-01' ? taaH1 : taaH2))
  const myPfDailyReturns = dates.map((d, idx) => {
    const w = d < '2026-07-01' ? taaH1 : taaH2
    return (
      (w['선진국주식'] / 100) * bmDailyReturns['선진국주식'][idx] +
      (w['국내주식'] / 100) * bmDailyReturns['국내주식'][idx] +
      (w['시장형채권'] / 100) * bmDailyReturns['시장형채권'][idx] +
      0.0005 // +5bp/day selection alpha
    )
  })

  const res = attr.computeFiveStageAttribution({
    dates,
    bmDailyReturns,
    myPfDailyReturns,
    actualDailyWeights,
    refWeights: refW,
    saaWeights: saaW,
    taaWeights: taaH2,
    dailyPolicyTimeline,
    rebalanceMode: 'period_buy_and_hold',
  })

  assert.equal(res.segments.length, 2)
  assert.equal(res.segments[0].taaLabel, '2026H1')
  assert.equal(res.segments[1].taaLabel, '2026H2')
  assert.equal(res.policyTransitions.length, 1)
  assert.equal(res.policyTransitions[0].date, '2026-07-01')
  assert.equal(res.policyTransitions[0].tier, 'TAA')

  const bd = res.breakdown
  const stageSum =
    bd.refReturnPct +
    bd.saaEffectPct +
    bd.taaEffectPct +
    bd.driftEffectPct +
    bd.selectionExecutionEffectPct
  assert.ok(Math.abs(stageSum - bd.myPfReturnPct) < 2e-2, `Stage sum ${stageSum} != MyPF ${bd.myPfReturnPct}`)

  const segSumMyPf = res.segments.reduce((s, seg) => s + seg.linked.myPfReturnPct, 0)
  const segSumTaa = res.segments.reduce((s, seg) => s + seg.linked.taaEffectPct, 0)
  assert.ok(Math.abs(segSumMyPf - bd.myPfReturnPct) < 2e-2)
  assert.ok(Math.abs(segSumTaa - bd.taaEffectPct) < 2e-2)
})
