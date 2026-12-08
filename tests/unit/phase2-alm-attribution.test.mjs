import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  FIXTURE_ALM_CONFIG,
  FIXTURE_REF_WEIGHTS_9,
  FIXTURE_SAA_WEIGHTS_9,
  FIXTURE_TAA_WEIGHTS_9,
  createFixtureBundle,
} from './fixtures/parameter-bundle-fixture.mjs'

const require = createRequire(import.meta.url)

const types = require('../../.tmp-test/alm-tpa-types.js')
const ptypes = require('../../.tmp-test/parameter-types.js')
const alm = require('../../.tmp-test/alm-projection.js')
const attr = require('../../.tmp-test/attribution-engine.js')
const bt = require('../../.tmp-test/backtest.js')

const BUNDLE = createFixtureBundle(ptypes.hydrateParameterBundle)

test('computeHouseholdBalanceSheet computes leverage and ICR accurately from DB almConfig', () => {
  const bs = alm.computeHouseholdBalanceSheet(506_046_857, FIXTURE_ALM_CONFIG, 8_790_000, 2026)
  assert.equal(bs.investmentDebtKrw, 120_000_000)
  assert.equal(bs.maturityDebtKrw, 70_000_000)
  assert.equal(bs.netInvestmentCapitalKrw, 386_046_857)
  assert.equal(bs.leverageRatio, 1.31)
  assert.equal(bs.annualInterestOutflowKrw, 3_900_000 + 420_000)
  assert.ok(bs.icr > 2.0 && bs.icr < 2.1)
  assert.equal(bs.currentAge, 42)
})

test('computeMaturityDebtTracker measures non-pension buffer & shortfall correctly', () => {
  const accountAllocation = [
    { 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '크레딧', 한투: 7_466_863, 한투ISA: 5_047_839 },
    { 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '안전자산', 엔투하영: 3_300_000 }, // excluded (엔투하영)
    { 자산군: '현금성', 세부자산군: '금융상품', 세부자산군2: '원화상품', 한투ISA: 9_189_635 },
    { 자산군: '현금성', 세부자산군: '금융상품', 세부자산군2: '외화상품', 불리오: 9_194_472 },
    { 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 한투ISA: 252_797, 농협IRP: 3_674_809 }, // IRP excluded
  ]

  const tracker = alm.computeMaturityDebtTracker(
    accountAllocation,
    FIXTURE_ALM_CONFIG,
    [],
    BUNDLE.nonPensionMortgageAccounts,
    '2026-11-26'
  )
  const expected = 7_466_863 + 5_047_839 + 9_189_635 + 9_194_472 + 252_797
  assert.equal(tracker.currentBufferKrw, expected)
  assert.equal(tracker.shortfallKrw, 70_000_000 - expected)
  assert.equal(tracker.monthsRemaining, 37)
  assert.ok(tracker.requiredMonthlyPaceKrw > 1_000_000)
})

test('projectAlm30Years handles Bond Tent glide path and 2029 debt payoff', () => {
  const schedules = [
    {
      id: 1,
      title: '한투 월급 순저축',
      account: '한투',
      flow_type: 'salary_saving',
      cadence: 'monthly',
      amount_krw: 3_500_000,
      growth_rate_pct: 3.0,
      start_date: '2026-12-01',
      end_date: '2044-12-31',
      is_active: true,
    },
    {
      id: 2,
      title: '주담대 만기 상환',
      account: '한투',
      flow_type: 'debt_principal',
      cadence: 'one_off',
      amount_krw: -70_000_000,
      growth_rate_pct: 0,
      start_date: '2029-12-31',
      end_date: '2029-12-31',
      is_active: true,
    },
  ]
  const pts = alm.projectAlm30Years({
    currentTotalAssetsKrw: 506_046_857,
    almConfig: FIXTURE_ALM_CONFIG,
    schedules,
    startYear: 2026,
    horizonYears: 30,
  })
  assert.equal(pts.length, 31)
  assert.equal(pts[0].targetEquityPct, 75)
  assert.equal(pts[0].remainingDebtKrw, 190_000_000)
  const pt2029 = pts.find((p) => p.year === 2029)
  assert.equal(pt2029.remainingDebtKrw, 120_000_000)
  assert.ok(pt2029.events.includes('주담대 만기 상환'))
  const pt2046 = pts.find((p) => p.year === 2046)
  assert.equal(pt2046.targetEquityPct, 60)
  assert.ok(pts[30].optimisticNetKrw > pts[30].baseNetKrw)
  assert.ok(pts[30].baseNetKrw > pts[30].pessimisticNetKrw)
})

test('computeFiveStageAttribution satisfies exact additive identity', () => {
  const dates = ['2026-01-02', '2026-01-05', '2026-01-06', '2026-01-07']
  const bmDailyReturns = {}
  for (const k of types.MAJOR_9_KEYS) {
    bmDailyReturns[k] = [0, 0.01, -0.005, 0.008]
  }
  bmDailyReturns.만기보유채권 = [0, 0.001, 0.001, 0.001]
  bmDailyReturns.현금성자산 = [0, 0.0001, 0.0001, 0.0001]

  const actualDailyWeights = dates.map(() => ({
    ...FIXTURE_TAA_WEIGHTS_9,
    선진국주식: FIXTURE_TAA_WEIGHTS_9.선진국주식 + 3,
    만기보유채권: FIXTURE_TAA_WEIGHTS_9.만기보유채권 - 3,
  }))
  const myPfDailyReturns = [0, 0.011, -0.004, 0.009]

  const res = attr.computeFiveStageAttribution({
    dates,
    bmDailyReturns,
    myPfDailyReturns,
    actualDailyWeights,
    refWeights: FIXTURE_REF_WEIGHTS_9,
    saaWeights: FIXTURE_SAA_WEIGHTS_9,
    taaWeights: FIXTURE_TAA_WEIGHTS_9,
  })

  const bd = res.breakdown
  const reconstructed =
    bd.refReturnPct +
    bd.saaEffectPct +
    bd.taaEffectPct +
    bd.driftEffectPct +
    bd.selectionExecutionEffectPct
  assert.ok(
    Math.abs(reconstructed - bd.myPfReturnPct) < 1e-6,
    `Additive identity broken: ${reconstructed} vs ${bd.myPfReturnPct}`
  )
  assert.equal(res.series.length, 4)
})

test('computeCoreSatelliteXRay classifies holdings and detects Satellite > 20% breach', () => {
  const holdings = [
    { 계좌: '미래DC', 종목코드: '360200', 상품명: 'ACE미국S&P500', 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 통화: '원화', 평가금액: 70_000_000, 평가수익률: 15 },
    { 계좌: '한투ISA', 종목코드: '446770', 상품명: 'ACE글로벌반도체TOP4', 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '테마', 통화: '원화', 평가금액: 30_000_000, 평가수익률: 22 },
  ]
  const strategyTags = [
    { ticker_code: '360200', asset_name: 'ACE미국S&P500', strategy_role: 'core', factor_cluster: 'S&P500', economic_currency: 'USD', is_pension_safe_override: false, equity_beta_override: null },
    { ticker_code: '446770', asset_name: 'ACE글로벌반도체TOP4', strategy_role: 'satellite', factor_cluster: 'AI/반도체', economic_currency: 'USD', is_pension_safe_override: false, equity_beta_override: null },
  ]
  const res = attr.computeCoreSatelliteXRay({
    holdings,
    strategyTags,
    params: BUNDLE,
    refWeights: FIXTURE_REF_WEIGHTS_9,
    saaWeights: FIXTURE_SAA_WEIGHTS_9,
    taaWeights: FIXTURE_TAA_WEIGHTS_9,
  })
  assert.equal(res.corePct, 70)
  assert.equal(res.satellitePct, 30)
  assert.equal(res.maxClusterName, 'S&P500')
  assert.equal(res.maxClusterPct, 70)
  assert.ok(res.riskComparison.current.alerts.some((a) => a.code === 'SATELLITE_HARDCAP_BREACH'))
})

test('selectLatestAlloRow picks the latest row instead of oldest', () => {
  const rows = [
    { 행번호: 1, 배분일자: '2025-12-21', 구분: 'SAA', 해외주식: 45.5 },
    { 행번호: 2, 배분일자: '2025-12-21', 구분: 'TAA1', 해외주식: 49.0 },
    { 행번호: 5, 배분일자: '2026-05-11', 구분: 'TAA1', 해외주식: 45.5 },
    { 행번호: 6, 배분일자: '2026-05-11', 구분: 'TAA2', 해외주식: 45.5 },
  ]
  const pickedTaa = bt.selectLatestAlloRow(rows, ['TAA', 'TAA2', 'TAA1'])
  assert.equal(pickedTaa.행번호, 6)
  const pickedTaa1 = bt.selectLatestAlloRow(rows, ['TAA1'])
  assert.equal(pickedTaa1.행번호, 5)
})

const stitcher = require('../../.tmp-test/portfolio-return-stitcher.js')
const almTypes = types

test('Part A: Look-Through MECE 100% validation, pillar rollup, and per-factor cap breach', () => {
  assert.equal(almTypes.validateMeceFactorWeights([{ factor_code: 'ai_semiconductor', weight_pct: 60 }, { factor_code: 'bigtech_platform', weight_pct: 40 }]).valid, true)
  assert.equal(almTypes.validateMeceFactorWeights([{ factor_code: 'ai_semiconductor', weight_pct: 60 }]).valid, false)

  const riskFactors = [
    { factor_code: 'ai_semiconductor', display_name: 'AI·반도체·하드웨어', pillar_code: 'tech_innovation', pillar_label: '혁신·테크 성장', cap_pct: 25, sort_order: 10, color_hex: '#6366f1', description: '', is_active: true },
    { factor_code: 'bigtech_platform', display_name: '빅테크·플랫폼·SW', pillar_code: 'tech_innovation', pillar_label: '혁신·테크 성장', cap_pct: 25, sort_order: 20, color_hex: '#3b82f6', description: '', is_active: true },
    { factor_code: 'rates_duration', display_name: '금리 듀레이션(우량채)', pillar_code: 'rates_credit_cash', pillar_label: '금리·크레딧·유동성', cap_pct: null, sort_order: 130, color_hex: '#64748b', description: '', is_active: true },
    { factor_code: 'cash_liquidity', display_name: '현금·단기유동성', pillar_code: 'rates_credit_cash', pillar_label: '금리·크레딧·유동성', cap_pct: null, sort_order: 150, color_hex: '#94a3b8', description: '', is_active: true },
  ]
  const weights = [
    { ticker_code: '000660', factor_code: 'ai_semiconductor', weight_pct: 100 },
    { ticker_code: '360200', factor_code: 'bigtech_platform', weight_pct: 70 },
    { ticker_code: '360200', factor_code: 'ai_semiconductor', weight_pct: 30 },
    { ticker_code: 'TDF50', factor_code: 'rates_duration', weight_pct: 30 },
    { ticker_code: 'TDF50', factor_code: 'bigtech_platform', weight_pct: 70 },
  ]
  const holdings = [
    { 계좌: '한투', 종목코드: '000660', 상품명: 'SK하이닉스', 자산군: '주식', 세부자산군: '국내', 세부자산군2: '종목', 평가금액: 20_000_000 },
    { 계좌: '미래DC', 종목코드: '360200', 상품명: 'ACE미국S&P500', 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 평가금액: 50_000_000 },
    { 계좌: '미래DC', 종목코드: 'TDF50', 상품명: 'TDF2050', 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 평가금액: 20_000_000 },
    { 계좌: '한투', 종목코드: 'CASH_1', 상품명: '예수금', 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 평가금액: 10_000_000 },
  ]

  const lt = attr.computeLookThroughFactorExposure({ holdings, riskFactors, assetFactorWeights: weights })
  const ai = lt.factors.find((f) => f.factorCode === 'ai_semiconductor')
  const bigtech = lt.factors.find((f) => f.factorCode === 'bigtech_platform')
  assert.equal(ai.weightPct, 35) // 20 + 50*0.3 = 35% > 25% cap
  assert.equal(ai.breachesCap, true)
  assert.equal(bigtech.weightPct, 49) // 50*0.7 + 20*0.7 = 49% > 25% cap
  assert.equal(lt.unmappedFactorCount, 0) // 현금성 fallback to cash_liquidity
  const pillarSum = lt.pillars.reduce((acc, p) => acc + p.weightPct, 0)
  assert.ok(Math.abs(pillarSum - 100) < 0.05)
})

test('Part B: buildStitchedTotalPortfolioSeries stitches 2024 (+8.47%) + 2025 (+15.16%) + 2026 actual TWR and computes MWR', () => {
  const totalProfitRows = [
    { 연도: '2024', 평잔: 169_215_968, 총손익: 14_329_565, 총수익률: 8.47 },
    { 연도: '2025', 평잔: 278_634_646, 총손익: 42_246_026, 총수익률: 15.16 },
    { 연도: '2026', 평잔: 609_163_231, 총손익: -10_000_000, 총수익률: -1.64 },
  ]
  const returnRows = [
    { 기준일: '2025-12-30', 평가금액: 491_000_000, 총손익: 0 },
    { 기준일: '2025-12-31', 평가금액: 500_000_000, 총손익: 42_246_026 },
    { 기준일: '2026-01-01', 평가금액: 500_000_000, 총손익: 0 },
    { 기준일: '2026-01-02', 평가금액: 505_000_000, 총손익: 5_000_000 }, // +1.00%
    { 기준일: '2026-01-05', 평가금액: 494_900_000, 총손익: -5_100_000 }, // -10.1M / 505M = -2.00%
  ]

  const res = stitcher.buildStitchedTotalPortfolioSeries({
    returnRows,
    totalProfitRows,
    startDate: '2024-01-01',
    endDate: '2026-01-05',
  })

  assert.equal(res.actualStartDate, '2026-01-01')
  assert.equal(res.hasInterpolatedRange, true)
  const p2024End = res.series.find((p) => p.date === '2024-12-31')
  const p2025End = res.series.find((p) => p.date === '2025-12-31')
  const p2026Last = res.series[res.series.length - 1]
  assert.equal(p2024End.cumPct, 8.47)
  assert.equal(p2024End.ddPct, null)
  assert.equal(p2025End.cumPct, 24.91) // 1.0847 * 1.1516 - 1 = 0.24914
  assert.equal(p2026Last.isInterpolated, false)
  assert.ok(p2026Last.ddPct < 0)

  const mwr = stitcher.computePeriodMwrSummary({
    stitchedSeries: res.series,
    returnRows,
    totalProfitRows,
    startDate: '2024-01-01',
    endDate: '2026-01-05',
    actualStartDate: res.actualStartDate,
  })
  assert.ok(mwr.periodTotalProfitKrw > 50_000_000)
  assert.equal(mwr.actualOnlyMetrics.tradingDays, 3)
})
