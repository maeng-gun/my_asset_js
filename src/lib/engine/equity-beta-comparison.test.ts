import assert from 'node:assert/strict'
import test from 'node:test'
import { computeCoreSatelliteXRay } from './attribution-engine'
import {
  MAJOR_9_KEYS,
  createZeroWeights9,
  type AssetStrategyTagRow,
  type HoldingLike,
  type Major9Key,
} from './alm-tpa-types'
import { DEFAULT_ASSET_BUY_ORDER, type AllocationParameterBundle } from './parameter-types'

function makeTestBundle(): AllocationParameterBundle {
  const betaEqMap = Object.fromEntries(MAJOR_9_KEYS.map((k) => [k, 0])) as Record<Major9Key, number>
  betaEqMap.선진국주식 = 1.0
  betaEqMap.국내주식 = 1.0
  betaEqMap.신흥국주식 = 0.9
  betaEqMap.귀금속 = 0.05
  betaEqMap.원자재 = 0.1
  betaEqMap.인컴자산 = 0.5
  betaEqMap.만기보유채권 = 0.0
  betaEqMap.시장형채권 = 0.0
  betaEqMap.현금성자산 = 0.0

  const refWeights = createZeroWeights9()
  refWeights.선진국주식 = 40
  refWeights.국내주식 = 20
  refWeights.만기보유채권 = 40

  const ltcmaAssets = Object.fromEntries(
    MAJOR_9_KEYS.map((k) => [
      k,
      {
        expectedReturnPct: 5,
        volatilityPct: 10,
        minWeightPct: 0,
        maxWeightPct: 100,
        blViewReturnPct: 5,
        viewConfidence: 0.5,
      },
    ])
  ) as AllocationParameterBundle['ltcma']['assets']

  const corrMatrix = MAJOR_9_KEYS.map((_, i) => MAJOR_9_KEYS.map((__, j) => (i === j ? 1 : 0)))

  return {
    betaEqMap,
    refWeights,
    refPolicy: { equityTotalPct: 60 },
    rates: { riskFreeRatePct: 3.0, taxRatePct: 15.4 },
    ltcma: { horizonYears: 10, riskAversion: 2.5, tau: 0.05, shrinkageLambda: 0.5, assets: ltcmaAssets },
    corrMatrix,
    guardrails: {
      saaBetaTolPct: 5,
      taaBetaTolPct: 5,
      teWarnPct: 10,
      satelliteMaxPct: 20,
      singleClusterMaxPct: 25,
      individualStockTotalMaxPct: 15,
      singleStockMaxPct: 10,
    },
    solver: {
      assetBuyOrder: [...DEFAULT_ASSET_BUY_ORDER],
      pensionSafeCodes: [],
      buyPriority: {},
      hubCashReserveRatio: 0,
      minRebalanceUnitKrw: 100_000,
    },
    nonPensionMortgageAccounts: [],
    accountIpsRules: {},
  } as unknown as AllocationParameterBundle
}

test('computeCoreSatelliteXRay calculates actual holdings β_eq, 5-stage, 9-asset comparison, and ACTUAL_BETA_EQ_BAND_BREACH', () => {
  const bundle = makeTestBundle()
  const holdings: HoldingLike[] = [
    { 계좌: '한투', 종목코드: 'QQQ', 상품명: '나스닥100', 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '테마', 평가금액: 40_000_000 },
    { 계좌: '한투', 종목코드: '305050', 상품명: 'ACE 코스피', 자산군: '주식', 세부자산군: '국내', 세부자산군2: '인덱스', 평가금액: 20_000_000 },
    { 계좌: '한투', 종목코드: 'BOND1', 상품명: '국채', 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '안전자산', 평가금액: 40_000_000 },
  ]
  const tags: AssetStrategyTagRow[] = [
    {
      ticker_code: 'QQQ',
      asset_name: '나스닥100',
      strategy_role: 'satellite',
      factor_cluster: 'tech',
      economic_currency: 'USD',
      is_pension_safe_override: false,
      equity_beta_override: 1.35,
    },
    {
      ticker_code: 'BOND1',
      asset_name: '국채',
      strategy_role: 'core',
      factor_cluster: 'rates',
      economic_currency: 'KRW',
      is_pension_safe_override: false,
      equity_beta_override: 0.03,
    },
  ]

  const xray = computeCoreSatelliteXRay({
    holdings,
    strategyTags: tags,
    params: bundle,
    refWeights: bundle.refWeights,
    saaWeights: bundle.refWeights,
    taaWeights: bundle.refWeights,
  })

  assert.equal(xray.betaComparison.refBetaEqPct, 60)
  assert.equal(xray.betaComparison.currentBmBetaEqPct, 60)
  // 40 * 1.35 + 20 * 1.0 + 40 * 0.03 = 54 + 20 + 1.2 = 75.2
  assert.equal(xray.betaComparison.actualHoldingsBetaEqPct, 75.2)
  assert.equal(xray.betaComparison.overrideCoverageCount, 2)
  assert.equal(xray.betaComparison.totalHoldingCount, 3)
  assert.equal(xray.betaComparison.overrideWeightPct, 80)
  assert.equal(xray.betaComparison.significantDiffCount, 1) // QQQ diff 0.35 >= 0.05; BOND1 diff 0.03 < 0.05
  assert.equal(xray.betaComparison.isActualBandBreached, true)
  assert.equal(xray.betaComparison.stages.length, 5)
  assert.equal(xray.betaComparison.assetClasses.length, 9)

  const breach = xray.riskComparison.current.alerts.find((a) => a.code === 'ACTUAL_BETA_EQ_BAND_BREACH')
  assert.ok(breach, 'Expected ACTUAL_BETA_EQ_BAND_BREACH warning alert')
  assert.equal(breach.level, 'warning')
})

test('computeCoreSatelliteXRay emits NO ACTUAL_BETA_EQ_BAND_BREACH when within band', () => {
  const bundle = makeTestBundle()
  const holdings: HoldingLike[] = [
    { 계좌: '한투', 종목코드: 'SPY', 상품명: 'S&P500', 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 평가금액: 40_000_000 },
    { 계좌: '한투', 종목코드: '305050', 상품명: 'ACE 코스피', 자산군: '주식', 세부자산군: '국내', 세부자산군2: '인덱스', 평가금액: 20_000_000 },
    { 계좌: '한투', 종목코드: 'BOND1', 상품명: '국채', 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '안전자산', 평가금액: 40_000_000 },
  ]
  const xray = computeCoreSatelliteXRay({
    holdings,
    strategyTags: [],
    params: bundle,
    refWeights: bundle.refWeights,
    saaWeights: bundle.refWeights,
    taaWeights: bundle.refWeights,
  })
  assert.equal(xray.betaComparison.isActualBandBreached, false)
  assert.equal(xray.betaComparison.actualHoldingsBetaEqPct, 60)
  assert.equal(
    xray.riskComparison.current.alerts.some((a) => a.code === 'ACTUAL_BETA_EQ_BAND_BREACH'),
    false
  )
})

test('computeCoreSatelliteXRay applies LDI carve-out A_inv to β_eq while keeping Core/Satellite on Gross', () => {
  const bundle = makeTestBundle()
  const holdings: HoldingLike[] = [
    {
      계좌: '한투',
      종목코드: 'EQ_US',
      상품명: '미국 S&P500',
      자산군: '주식',
      세부자산군: '선진국',
      세부자산군2: '인덱스',
      통화: '원화',
      평가금액: 60_000_000,
    },
    {
      계좌: '한투',
      종목코드: 'HTM_KR_1',
      상품명: '국고채 만기보유',
      자산군: '채권',
      세부자산군: '만기보유',
      세부자산군2: '안전자산',
      통화: '원화',
      평가금액: 30_000_000,
    },
    {
      계좌: '한투',
      종목코드: 'CASH_KRW',
      상품명: '원화 예수금',
      자산군: '현금성',
      세부자산군: '현금',
      세부자산군2: '원화',
      통화: '원화',
      평가금액: 10_000_000,
    },
  ]

  // Gross total = 100M, carve-out = 30M HTM + 10M cash = 40M -> A_inv = 60M (100% 선진국주식)
  const currentWeightsInv = createZeroWeights9()
  currentWeightsInv.선진국주식 = 100

  const xray = computeCoreSatelliteXRay({
    holdings,
    strategyTags: [
      {
        ticker_code: 'EQ_US',
        strategy_role: 'core',
        factor_cluster: '미국 대형주',
        economic_currency: 'USD',
        is_pension_safe_override: false,
        equity_beta_override: 0.9,
      } as AssetStrategyTagRow,
    ],
    params: bundle,
    refWeights: bundle.refWeights, // β_eq target 60% (±5%p)
    saaWeights: bundle.refWeights,
    taaWeights: bundle.refWeights,
    carveOut: {
      enabled: true,
      carvedBufferKrw: 40_000_000,
      deductedHtmKrw: 30_000_000,
      deductedCashKrw: 10_000_000,
      currentWeightsInv,
      pureInvestmentAssetsKrw: 60_000_000,
      eligibleHtmLots: [
        {
          account: '한투',
          tickerCode: 'HTM_KR_1',
          name: '국고채 만기보유',
          subClass2: '안전자산',
          amountKrw: 30_000_000,
          maturityDate: '2027-06-30',
        },
      ],
      nonPensionMortgageAccounts: ['한투'],
    },
  })

  assert.equal(xray.carveOutApplied, true)
  assert.equal(xray.carvedBufferKrw, 40_000_000)
  assert.equal(xray.pureInvestmentAssetsKrw, 60_000_000)
  // On A_inv basis: BM β_eq = 100%, actual β_eq = 90% (override 0.9 on EQ_US)
  assert.equal(xray.betaComparison.currentBmBetaEqPct, 100)
  assert.equal(xray.betaComparison.actualHoldingsBetaEqPct, 90)
  assert.equal(xray.betaComparison.overrideWeightPct, 100)
  assert.equal(xray.betaComparison.isActualBandBreached, true)
  assert.equal(
    xray.riskComparison.current.alerts.some((a) => a.code === 'ACTUAL_BETA_EQ_BAND_BREACH'),
    true
  )
  // Core/Satellite/Cash remain on Gross (100M) basis
  assert.equal(xray.corePct, 90)
  assert.equal(xray.cashPct, 10)
  assert.equal(xray.totalEvalKrw, 100_000_000)
  // Asset class table uses A_inv weights
  const eqRow = xray.betaComparison.assetClasses.find((a) => a.major9 === '선진국주식')
  assert.equal(eqRow?.weightPct, 100)
  assert.equal(eqRow?.actualWeightedBetaEq, 0.9)
})
