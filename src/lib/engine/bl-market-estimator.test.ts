import assert from 'node:assert/strict'
import test from 'node:test'
import { MAJOR_9_KEYS, Major9Key, Weights9, computeEquityEqBeta } from './alm-tpa-types'
import {
  AllocationParameterBundle,
  buildRefWeightsFromPolicy,
  getDomainForParam,
} from './parameter-types'
import {
  computeBlackLittermanSAA,
  computeTaaFromScorecard,
  evaluateTpaRiskMetrics,
} from './saa-taa-optimizer'
import {
  buildMonthlyReturnsFromSeries,
  buildRefEquityCompositeReturns,
  computeOlsBeta,
} from './market-estimator'
import { convertSeriesToKrw, nextKstBusinessDay } from './fx-benchmark'

function makeTestBundle(rfPct = 2.65): AllocationParameterBundle {
  const corrMatrix: number[][] = [
    [1.0, 0.72, 0.65, 0.15, 0.4, 0.55, 0.05, 0.12, 0.0],
    [0.72, 1.0, 0.78, 0.2, 0.45, 0.48, 0.04, 0.1, 0.0],
    [0.65, 0.78, 1.0, 0.12, 0.38, 0.45, 0.04, 0.08, 0.0],
    [0.15, 0.2, 0.12, 1.0, 0.45, 0.15, 0.08, 0.18, 0.0],
    [0.4, 0.45, 0.38, 0.45, 1.0, 0.32, 0.05, 0.1, 0.0],
    [0.55, 0.48, 0.45, 0.15, 0.32, 1.0, 0.2, 0.35, 0.0],
    [0.05, 0.04, 0.04, 0.08, 0.05, 0.2, 1.0, 0.55, 0.0],
    [0.12, 0.1, 0.08, 0.18, 0.1, 0.35, 0.55, 1.0, 0.0],
    [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0],
  ]

  const betaEqMap: Record<Major9Key, number> = {
    선진국주식: 1.0,
    신흥국주식: 0.95,
    국내주식: 1.05,
    귀금속: 0.39,
    원자재: 0.46,
    인컴자산: 0.55,
    만기보유채권: 0.05,
    시장형채권: 0.01,
    현금성자산: 0.0,
  }

  const refPolicy = {
    equityTotalPct: 75,
    dmEmSplitRatio: { dm: 0.9, em: 0.1 },
    bondAssetKey: '시장형채권' as Major9Key,
  }

  const refWeights: Weights9 = buildRefWeightsFromPolicy(refPolicy)

  return {
    set: {} as AllocationParameterBundle['set'],
    domainSets: {} as AllocationParameterBundle['domainSets'],
    rawValues: [],
    ltcma: {
      horizonYears: 10,
      riskAversion: 2.45,
      tau: 0.05,
      shrinkageLambda: 0.25,
      assets: {
        선진국주식: { expectedReturnPct: 7.75, volatilityPct: 14.9, blViewReturnPct: 7.9, viewConfidence: 0.7, minWeightPct: 25, maxWeightPct: 60 },
        신흥국주식: { expectedReturnPct: 7.95, volatilityPct: 17.5, blViewReturnPct: 7.4, viewConfidence: 0.55, minWeightPct: 0, maxWeightPct: 12 },
        국내주식: { expectedReturnPct: 7.6, volatilityPct: 18.2, blViewReturnPct: 8.0, viewConfidence: 0.65, minWeightPct: 10, maxWeightPct: 24 },
        귀금속: { expectedReturnPct: 5.4, volatilityPct: 14.5, blViewReturnPct: 5.8, viewConfidence: 0.6, minWeightPct: 3, maxWeightPct: 12 },
        원자재: { expectedReturnPct: 4.9, volatilityPct: 16.5, blViewReturnPct: 4.5, viewConfidence: 0.55, minWeightPct: 0, maxWeightPct: 8 },
        인컴자산: { expectedReturnPct: 5.6, volatilityPct: 11.0, blViewReturnPct: 5.6, viewConfidence: 0.6, minWeightPct: 2, maxWeightPct: 10 },
        만기보유채권: { expectedReturnPct: 3.55, volatilityPct: 2.2, blViewReturnPct: 3.7, viewConfidence: 0.85, minWeightPct: 10, maxWeightPct: 25 },
        시장형채권: { expectedReturnPct: 3.85, volatilityPct: 5.4, blViewReturnPct: 3.9, viewConfidence: 0.7, minWeightPct: 2, maxWeightPct: 20 },
        현금성자산: { expectedReturnPct: rfPct, volatilityPct: 0.8, blViewReturnPct: rfPct, viewConfidence: 0.8, minWeightPct: 2, maxWeightPct: 12 },
      },
    },
    corrMatrix,
    betaEqMap,
    rates: { riskFreeRatePct: rfPct },
    guardrails: {
      saaBetaTolPct: 2.0,
      taaBetaTolPct: 7.5,
      taaMaxAssetTiltPct: 5.0,
      teWarnPct: 4.5,
      rcRatioWarn: 1.6,
      rcMinWeightPct: 5.0,
      satelliteMaxPct: 20.0,
      singleClusterMaxPct: 25.0,
      individualStockTotalMaxPct: 10.0,
      singleStockMaxPct: 5.0,
    },
    corridorRule: { max_abs_pct: 5.0, min_abs_pct: 1.5, relative_ratio: 0.25 },
    refPolicy,
    refWeights,
    taaRules: {
      zScoreWindowYears: 10,
      axisIndicators: { cycle: [], inflationRates: [], valuationFx: [], policyEvent: [] },
      latestAutoScorecard: {
        cycle: null,
        inflationRates: null,
        valuationFx: null,
        policyEvent: null,
        computedAt: null,
        details: [],
      },
    },
    taaSensitivity: {
      axisWeights: [0.3, 0.3, 0.25, 0.15],
      tiltScaleMultiplier: 2.0,
      axisSensitivity: {
        선진국주식: [1.8, -0.6, 1.8, 0.8],
        신흥국주식: [0.8, -0.4, 0.4, 0.3],
        국내주식: [0.9, -0.3, 0.6, 0.5],
        귀금속: [-0.8, -0.8, -0.6, -0.4],
        원자재: [0.6, 1.0, 0.4, 0.2],
        인컴자산: [0.4, -0.4, 0.5, 0.2],
        만기보유채권: [-1.4, 0.4, -1.2, -0.6],
        시장형채권: [-0.9, 1.0, -0.4, -0.3],
        현금성자산: [-1.4, 1.1, -1.1, -0.7],
      },
    },
    accountIpsRules: {},
    pensionAccounts: [],
    nonPensionMortgageAccounts: [],
    solver: {} as AllocationParameterBundle['solver'],
    benchmarks: {} as AllocationParameterBundle['benchmarks'],
    estimationRules: {} as AllocationParameterBundle['estimationRules'],
    provenanceMap: {},
  }
}

test('1. BL 초과수익 일관성: 현금성자산(Q=r_f)의 균형·사후 초과수익 0%, 총수익 = r_f', () => {
  const rf = 2.88
  const bundle = makeTestBundle(rf)
  const res = computeBlackLittermanSAA(bundle)

  assert.equal(res.riskFreeRatePct, rf)
  assert.equal(res.impliedExcessReturnsPct.현금성자산, 0)
  assert.equal(res.posteriorExcessReturnsPct.현금성자산, 0)
  assert.equal(res.impliedReturnsPct.현금성자산, rf)
  assert.equal(res.posteriorReturnsPct.현금성자산, rf)

  for (const k of MAJOR_9_KEYS) {
    const diffImplied = Math.abs(
      res.impliedReturnsPct[k] - (res.impliedExcessReturnsPct[k] + rf)
    )
    const diffPost = Math.abs(
      res.posteriorReturnsPct[k] - (res.posteriorExcessReturnsPct[k] + rf)
    )
    assert.ok(diffImplied <= 0.02, `implied total-excess mismatch for ${k}`)
    assert.ok(diffPost <= 0.02, `posterior total-excess mismatch for ${k}`)
  }
})

test('2. BL 평행이동 불변성: r_f와 모든 뷰 Q를 동일 폭(+1.5%p) 이동해도 최적 비중과 초과수익 동일', () => {
  const b1 = makeTestBundle(2.5)
  const b2 = makeTestBundle(4.0)
  for (const k of MAJOR_9_KEYS) {
    b2.ltcma.assets[k].blViewReturnPct = Number(
      (b1.ltcma.assets[k].blViewReturnPct + 1.5).toFixed(4)
    )
  }

  const r1 = computeBlackLittermanSAA(b1)
  const r2 = computeBlackLittermanSAA(b2)

  for (const k of MAJOR_9_KEYS) {
    assert.equal(r1.impliedExcessReturnsPct[k], r2.impliedExcessReturnsPct[k])
    assert.equal(r1.posteriorExcessReturnsPct[k], r2.posteriorExcessReturnsPct[k])
    assert.equal(r1.roundedWeights9[k], r2.roundedWeights9[k])
  }
})

test('3. buildMonthlyReturnsFromSeries: 5년 월간 그리드 60개 관측치 & 윤년 말일 클램핑 & OLS 베타 정확성', () => {
  // Generate daily synthetic series from 2021-12-01 to 2026-12-15
  const bmPts: Array<{ date: string; px: number }> = []
  const assetPts: Array<{ date: string; px: number }> = []
  let bmPx = 100
  let assetPx = 100
  const startMs = Date.parse('2021-12-01T00:00:00Z')
  const endMs = Date.parse('2026-12-15T00:00:00Z')
  let dayIdx = 0
  for (let t = startMs; t <= endMs; t += 86400_000) {
    const d = new Date(t).toISOString().slice(0, 10)
    // Deterministic oscillatory daily return
    const r = 0.0003 + 0.01 * Math.sin(dayIdx * 0.27)
    bmPx *= 1 + r
    // Asset with beta ~ 1.0 and 1-day KST lag
    const prevR = 0.0003 + 0.01 * Math.sin(Math.max(0, dayIdx - 1) * 0.27)
    assetPx *= 1 + prevR
    bmPts.push({ date: d, px: bmPx })
    assetPts.push({ date: d, px: assetPx })
    dayIdx++
  }

  const { dates, returnsByKey } = buildMonthlyReturnsFromSeries(
    { bm: bmPts, laggedAsset: assetPts },
    '2021-12-15',
    '2026-12-15'
  )

  assert.equal(dates.length, 60)
  assert.equal(dates[dates.length - 1], '2026-12-15')
  const monthlyBeta = computeOlsBeta(returnsByKey.laggedAsset, returnsByKey.bm)
  assert.ok(monthlyBeta >= 0.9 && monthlyBeta <= 1.1, `expected monthly beta near 1.0, got ${monthlyBeta}`)
})

test('4. convertSeriesToKrw: USD 마감(T) → 다음 KST 영업일(T+1) 환율·날짜 정렬 (금→월 포함), JPY는 당일 유지', () => {
  assert.equal(nextKstBusinessDay('2022-11-30'), '2022-12-01') // Wed -> Thu
  assert.equal(nextKstBusinessDay('2022-12-02'), '2022-12-05') // Fri -> Mon

  const fx = [
    { date: '2022-11-30', px: 1325.37 },
    { date: '2022-12-01', px: 1279.8 },
    { date: '2022-12-02', px: 1303.25 },
    { date: '2022-12-05', px: 1299.17 },
  ]
  const usd = [
    { date: '2022-11-30', px: 108.45 }, // Powell speech US close -> Dec 1 KST
    { date: '2022-12-02', px: 108.68 }, // Friday US close -> Dec 5 Mon KST
  ]
  const krwFromUsd = convertSeriesToKrw(usd, fx, 'USD')
  assert.equal(krwFromUsd.length, 2)
  assert.equal(krwFromUsd[0].date, '2022-12-01')
  assert.ok(Math.abs(krwFromUsd[0].px - 108.45 * 1279.8) < 1e-6)
  assert.equal(krwFromUsd[1].date, '2022-12-05')
  assert.ok(Math.abs(krwFromUsd[1].px - 108.68 * 1299.17) < 1e-6)

  const jpy = [{ date: '2022-11-30', px: 1000 }]
  const jpyFx = [{ date: '2022-11-30', px: 9.6 }]
  const krwFromJpy = convertSeriesToKrw(jpy, jpyFx, 'JPY')
  assert.equal(krwFromJpy[0].date, '2022-11-30')
  assert.ok(Math.abs(krwFromJpy[0].px - 9600) < 1e-6)
})

test('5. buildRefEquityCompositeReturns: DM:EM 합성주식 OLS 베타 가중합 == 1.00 항등식', () => {
  const dmRets: number[] = []
  const emRets: number[] = []
  for (let i = 0; i < 60; i++) {
    const common = 0.005 + 0.03 * Math.sin(i * 0.41)
    const dmIdio = 0.015 * Math.cos(i * 0.73)
    const emIdio = 0.025 * Math.sin(i * 1.17)
    dmRets.push(common + dmIdio)
    emRets.push(0.9 * common + emIdio)
  }

  for (const split of [
    { dm: 0.9, em: 0.1 },
    { dm: 0.85, em: 0.15 },
  ]) {
    const { returns: compRets, normDm, normEm } = buildRefEquityCompositeReturns(
      dmRets,
      emRets,
      split
    )
    const betaDm = computeOlsBeta(dmRets, compRets)
    const betaEm = computeOlsBeta(emRets, compRets)
    const weighted = normDm * betaDm + normEm * betaEm
    assert.ok(
      Math.abs(weighted - 1.0) <= 0.015,
      `expected weighted equity beta ~1.00 for ${split.dm}:${split.em}, got ${weighted}`
    )
  }
})

test('6. Ref 실측 β_eq 기준선 통일: 시장형채권 β=0.12여도 Ref 자체는 β_eq 이탈 경보 없음', () => {
  const bundle = makeTestBundle(2.65)
  bundle.betaEqMap.시장형채권 = 0.12
  // Ref = 67.5*1.0 + 7.5*0.95 + 25*0.12 = 77.625 -> 77.63 (2.63%p above nominal 75%)
  const expectedRefBeta = computeEquityEqBeta(bundle.refWeights, bundle.betaEqMap)
  assert.ok(expectedRefBeta > 77.0)

  const metrics = evaluateTpaRiskMetrics(bundle.refWeights, bundle.refWeights, bundle, {
    betaTolerancePct: bundle.guardrails.saaBetaTolPct,
  })
  assert.equal(metrics.equityEqBetaPct, expectedRefBeta)
  assert.equal(
    metrics.alerts.some((a) => a.code === 'BETA_EQ_BAND_BREACH'),
    false
  )
})

test('7. SAA·TAA 기본 β_eq 타깃 중심선: options 미지정 시 Ref 실측 β_eq 기준 사용', () => {
  const bundle = makeTestBundle(2.65)
  bundle.betaEqMap.시장형채권 = 0.12
  const expectedRefBeta = computeEquityEqBeta(bundle.refWeights, bundle.betaEqMap)

  const blRes = computeBlackLittermanSAA(bundle)
  assert.ok(
    Math.abs(blRes.riskMetrics.equityEqBetaPct - expectedRefBeta) <=
      bundle.guardrails.saaBetaTolPct + 0.5,
    `BL SAA beta ${blRes.riskMetrics.equityEqBetaPct} should center near Ref beta ${expectedRefBeta}`
  )

  const taaRes = computeTaaFromScorecard(
    bundle.refWeights,
    { cycle: 1, inflationRates: 0, valuationFx: 1, policyEvent: 0 },
    bundle
  )
  assert.equal(
    taaRes.riskMetrics.alerts.some((a) => a.code === 'BETA_EQ_BAND_BREACH'),
    false
  )
})

test('8. getDomainForParam: 4도메인 정밀 라우팅 검증', () => {
  assert.equal(getDomainForParam('ref_policy', 'dm_em_split_ratio'), 'REF')
  assert.equal(getDomainForParam('rates', 'risk_free_rate_pct'), 'REF')
  assert.equal(getDomainForParam('beta_eq', 'beta_eq'), 'REF')
  assert.equal(getDomainForParam('benchmarks', 'bm_config'), 'REF')
  assert.equal(getDomainForParam('estimation_rules', 'market_estimation_config'), 'REF')

  assert.equal(getDomainForParam('ltcma', 'expected_return_pct'), 'SAA')
  assert.equal(getDomainForParam('covariance', 'corr_matrix'), 'SAA')
  assert.equal(getDomainForParam('guardrails', 'saa_beta_tol_pct'), 'SAA')

  assert.equal(getDomainForParam('taa_rules', 'z_score_window_years'), 'TAA')
  assert.equal(getDomainForParam('taa_sensitivity', 'axis_weights'), 'TAA')
  assert.equal(getDomainForParam('guardrails', 'taa_beta_tol_pct'), 'TAA')

  assert.equal(getDomainForParam('corridor', 'corridor_rule'), 'COMMON')
  assert.equal(getDomainForParam('account_ips', 'account_rule'), 'COMMON')
  assert.equal(getDomainForParam('solver', 'buy_priority'), 'COMMON')
})
