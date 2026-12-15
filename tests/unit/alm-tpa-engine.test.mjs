import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  FIXTURE_REF_WEIGHTS_9,
  FIXTURE_SAA_WEIGHTS_9,
  FIXTURE_TAA_WEIGHTS_9,
  createFixtureBundle,
  createFixtureRows,
} from './fixtures/parameter-bundle-fixture.mjs'

const require = createRequire(import.meta.url)

// Compiled via tsc into .tmp-test during verification
const types = require('../../.tmp-test/alm-tpa-types.js')
const ptypes = require('../../.tmp-test/parameter-types.js')
const opt = require('../../.tmp-test/saa-taa-optimizer.js')
const solver = require('../../.tmp-test/location-solver.js')
const almProj = require('../../.tmp-test/alm-projection.js')

const BUNDLE = createFixtureBundle(ptypes.hydrateParameterBundle)

test('MissingActiveParameterSetError & strict hydrateParameterBundle throw when required parameter is missing', () => {
  const err = new ptypes.MissingActiveParameterSetError()
  assert.equal(err.name, 'MissingActiveParameterSetError')
  assert.ok(err.message.includes('active'))

  const incomplete = createFixtureRows().filter(
    (r) => !(r.param_group === 'rates' && r.param_key === 'risk_free_rate_pct')
  )
  assert.throws(
    () =>
      ptypes.hydrateParameterBundle(
        {
          id: 99,
          version_label: 'broken-set',
          as_of_date: '2026-12-01',
          status: 'active',
          trigger_source: 'manual',
          base_set_id: null,
          notes: null,
          refresh_report: null,
          created_by: null,
          created_at: '2026-12-01T00:00:00Z',
          updated_at: '2026-12-01T00:00:00Z',
        },
        incomplete,
        null
      ),
    /rates\.risk_free_rate_pct/
  )
})

test('MAJOR_9_ASSETS covers all 22 leaf rows without duplicates and maps cleanly to 6 columns', () => {
  const leafKeys = new Set()
  for (const major of types.MAJOR_9_ASSETS) {
    for (const sub of major.subRows) {
      const k = `${sub.자산군}|${sub.세부자산군}|${sub.세부자산군2}`
      assert.equal(leafKeys.has(k), false, `Duplicate leaf key: ${k}`)
      leafKeys.add(k)
      assert.equal(
        types.classifyLeafToMajor9(sub.자산군, sub.세부자산군, sub.세부자산군2),
        major.key
      )
    }
  }
  assert.equal(leafKeys.size, 22)

  const allo6 = types.aggregate9ToAllo6(FIXTURE_SAA_WEIGHTS_9)
  assert.equal(allo6.해외주식, 45)
  assert.equal(allo6.국내주식, 19) // 국내 16 + 신흥국 3
  assert.equal(allo6.실물자산, 10) // 귀금속 7 + 원자재 3
  assert.equal(allo6.인컴자산, 5)
  assert.equal(allo6.만기보유채권, 13)
  assert.equal(allo6.시장형채권, 5)
})

test('Proportional corridor band follows min(5.0, max(1.5, 0.25 * w*)) from DB rule', () => {
  const rule = BUNDLE.corridorRule
  assert.equal(opt.computeProportionalCorridor(45, rule), 5.0)
  assert.equal(opt.computeProportionalCorridor(16, rule), 4.0)
  assert.equal(opt.computeProportionalCorridor(13, rule), 3.25)
  assert.equal(opt.computeProportionalCorridor(7, rule), 1.75)
  assert.equal(opt.computeProportionalCorridor(3, rule), 1.5)
  assert.equal(opt.computeProportionalCorridor(0, rule), 1.5)
})

test('evaluateTpaRiskMetrics computes exact equity-equivalent beta and 100% risk contribution sum', () => {
  const saaMetrics = opt.evaluateTpaRiskMetrics(FIXTURE_SAA_WEIGHTS_9, FIXTURE_REF_WEIGHTS_9, BUNDLE)
  assert.equal(saaMetrics.equityEqBetaPct, 74.85)
  const rcSum = Object.values(saaMetrics.riskContributionsPct).reduce((a, b) => a + b, 0)
  assert.ok(Math.abs(rcSum - 100) < 0.2, `RC sum should be ~100%, got ${rcSum}`)
  assert.ok(saaMetrics.trackingErrorPct <= 6.0)

  const taaMetrics = opt.evaluateTpaRiskMetrics(FIXTURE_TAA_WEIGHTS_9, FIXTURE_REF_WEIGHTS_9, BUNDLE)
  assert.equal(taaMetrics.equityEqBetaPct, 71.9)

  const riskyWeights = { ...FIXTURE_SAA_WEIGHTS_9, 선진국주식: 75, 만기보유채권: 0, 현금성자산: 0, 시장형채권: 0 }
  const alertMetrics = opt.evaluateTpaRiskMetrics(riskyWeights, FIXTURE_REF_WEIGHTS_9, BUNDLE, {
    satelliteWeightPct: 32.98,
  })
  assert.ok(alertMetrics.alerts.some((a) => a.code === 'SATELLITE_HARDCAP_BREACH'))
})

test('computeBlackLittermanSAA converges within constraints (sum=100%, debt floor, beta band)', () => {
  const bl = opt.computeBlackLittermanSAA(BUNDLE, {
    minNonPensionDebtFloorPct: 13.83,
    targetBetaEqPct: 75.0,
    betaTolerancePct: 2.0,
  })
  const w = bl.roundedWeights9
  const total = types.sumWeights9(w)
  assert.ok(Math.abs(total - 100) < 0.05, `Total weight must equal 100%, got ${total}`)
  assert.ok(
    w.만기보유채권 + w.현금성자산 >= 13.83 - 0.5,
    `Debt floor must hold, got ${w.만기보유채권 + w.현금성자산}`
  )
  const beta = types.computeEquityEqBeta(w, BUNDLE.betaEqMap)
  assert.ok(beta >= 72.5 && beta <= 77.5, `Beta should be near 75±2%p, got ${beta}`)
})

test('computeTaaFromScorecard respects neutral=SAA and enforces ±5%p and beta±7.5%p guardrails', () => {
  const neutral = opt.computeTaaFromScorecard(
    FIXTURE_SAA_WEIGHTS_9,
    {
      cycle: 0,
      inflationRates: 0,
      valuationFx: 0,
      policyEvent: 0,
    },
    BUNDLE
  )
  for (const k of types.MAJOR_9_KEYS) {
    assert.equal(neutral.weights9[k], FIXTURE_SAA_WEIGHTS_9[k])
  }

  const extreme = opt.computeTaaFromScorecard(
    FIXTURE_SAA_WEIGHTS_9,
    {
      cycle: 2,
      inflationRates: -2,
      valuationFx: 2,
      policyEvent: 2,
    },
    BUNDLE
  )
  assert.ok(Math.abs(types.sumWeights9(extreme.weights9) - 100) < 0.05)
  for (const k of types.MAJOR_9_KEYS) {
    assert.ok(
      Math.abs(extreme.tilts9[k]) <= 5.05,
      `Tilt for ${k} exceeded ±5%p: ${extreme.tilts9[k]}`
    )
  }
  const extBeta = types.computeEquityEqBeta(extreme.weights9, BUNDLE.betaEqMap)
  assert.ok(extBeta >= 67.4 && extBeta <= 82.6, `Extreme TAA beta out of guardrail: ${extBeta}`)
})

test('solveAccountLocation enforces no_sell and all locked Q5 11-account IPS rules from DB params', () => {
  const accountAllocation = [
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 미래DC: 38_572_520, 농협IRP: 9_772_070, 엔투ISA: 11_562_040, 엔투IRP: 4_226_460 },
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '테마', 한투ISA: 46_753_100, 엔투저축연금: 24_749_760, 미래DC: 23_403_240, 농협IRP: 28_716_315, 한투연금저축: 8_501_940, 엔투IRP: 1_676_680 },
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '종목', 불리오: 23_900_711 },
    { 자산군: '주식', 세부자산군: '신흥국', 세부자산군2: '인덱스', 한투ISA: 8_283_000, 농협IRP: 566_306 },
    { 자산군: '주식', 세부자산군: '신흥국', 세부자산군2: '테마', 한투ISA: 5_882_110, 미래DC: 1_242_450 },
    { 자산군: '주식', 세부자산군: '국내', 세부자산군2: '인덱스', 한투: 27_297_675, 한투ISA: 3_885_615, 엔투하영: 6_557_070 },
    { 자산군: '주식', 세부자산군: '국내', 세부자산군2: '테마', 한투: 31_565_125, 한투ISA: 3_825_165, 미래DC: 3_960_643 },
    { 자산군: '주식', 세부자산군: '국내', 세부자산군2: '종목', 한투: 5_305_000, 엔투하영: 5_897_400 },
    { 자산군: '대체자산', 세부자산군: '실물자산', 세부자산군2: '귀금속', 금현물: 57_239_280 },
    { 자산군: '대체자산', 세부자산군: '실물자산', 세부자산군2: '원자재', 미래DC: 11_934_100, 한투ISA: 19_403_740, 엔투ISA: 5_162_600, 한투연금저축: 1_937_220 },
    { 자산군: '대체자산', 세부자산군: '인컴자산', 세부자산군2: '국내', 엔투ISA: 6_536_760, 한투ISA: 5_091_060, 농협IRP: 4_567_680 },
    { 자산군: '대체자산', 세부자산군: '인컴자산', 세부자산군2: '해외', 엔투ISA: 7_767_360, 농협IRP: 5_194_050, 한투ISA: 2_010_600 },
    { 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '안전자산', 엔투하영: 3_300_000 },
    { 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '크레딧', 한투: 7_466_863, 한투ISA: 5_047_839 },
    { 자산군: '채권', 세부자산군: '시장형', 세부자산군2: '국내', 한투ISA: 4_927_010, 엔투ISA: 2_935_240 },
    { 자산군: '현금성', 세부자산군: '금융상품', 세부자산군2: '원화상품', 한투ISA: 9_189_635, 엔투하영: 1_060_500 },
    { 자산군: '현금성', 세부자산군: '금융상품', 세부자산군2: '외화상품', 불리오: 9_194_472 },
    { 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 농협IRP: 3_674_809, 엔투저축연금: 687_040, 엔투ISA: 619_548, 미래DC: 602_263, 한투ISA: 252_797, 한투연금저축: 40_972, 엔투IRP: 40_809 },
    { 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '외환', 한투: 1_107, 불리오: 13 },
  ]

  const noSell = solver.solveAccountLocation({
    accountAllocation,
    targetWeights9: FIXTURE_TAA_WEIGHTS_9,
    params: BUNDLE,
    expectedInflowKrw: 7_000_000,
    mode: 'no_sell',
  })
  assert.equal(noSell.totalSellKrw, 0, 'no_sell mode must have 0 sell amount')
  for (const [acct, deltas] of Object.entries(noSell.accountDeltas9)) {
    for (const m of types.MAJOR_9_KEYS) {
      if (m === '현금성자산') continue
      assert.ok(deltas[m] >= -1, `no_sell had sell in ${acct}/${m}: ${deltas[m]}`)
    }
  }

  const full = solver.solveAccountLocation({
    accountAllocation,
    targetWeights9: FIXTURE_TAA_WEIGHTS_9,
    params: BUNDLE,
    expectedInflowKrw: 0,
    mode: 'tax_min_full',
  })

  for (const m of types.MAJOR_9_KEYS) {
    if (!['국내주식', '만기보유채권', '현금성자산'].includes(m)) {
      assert.ok(full.accountDeltas9['한투'][m] <= 0, `한투 bought disallowed ${m}`)
    }
  }
  for (const acct of Object.keys(full.accountDeltas9)) {
    if (acct !== '금현물') {
      assert.ok(full.accountDeltas9[acct].귀금속 <= 0, `${acct} bought 귀금속`)
    }
  }
  for (const pAcct of BUNDLE.pensionAccounts) {
    assert.ok(full.accountDeltas9[pAcct].국내주식 <= 0, `${pAcct} bought 국내주식`)
    assert.ok(full.accountDeltas9[pAcct].귀금속 <= 0, `${pAcct} bought 귀금속`)
    assert.ok(full.accountDeltas9[pAcct].만기보유채권 <= 0, `${pAcct} bought 만기보유채권`)
    const summary = full.accountSummaries.find((s) => s.account === pAcct)
    assert.ok(summary.netFlowKrw >= -100, `${pAcct} had external withdrawal: ${summary.netFlowKrw}`)
  }
  for (const closedAcct of ['한투ISA', '한투연금저축']) {
    const summary = full.accountSummaries.find((s) => s.account === closedAcct)
    assert.ok(
      Math.abs(summary.netFlowKrw) <= 100,
      `Closed account ${closedAcct} netFlow must be 0, got ${summary.netFlowKrw}`
    )
  }
  const n2IsaSummary = full.accountSummaries.find((s) => s.account === '엔투ISA')
  assert.ok(n2IsaSummary.netFlowKrw <= 20_000_000 + 100)
  assert.ok(full.accountDeltas9['엔투ISA'].만기보유채권 <= 0)

  for (const m of types.MAJOR_9_KEYS) {
    if (m !== '국내주식' && m !== '현금성자산') {
      assert.ok(full.accountDeltas9['엔투하영'][m] <= 0, `엔투하영 bought ${m}`)
    }
  }
})

test('hydrateParameterBundle applies nonPensionAccountsOverride dynamically (categories.ass_account SSOT)', () => {
  const overridden = ptypes.hydrateParameterBundle(
    BUNDLE.set,
    BUNDLE.rawValues,
    null,
    ['한투', '금현물', '불리오']
  )
  assert.deepEqual(overridden.nonPensionMortgageAccounts, ['한투', '금현물', '불리오'])
  assert.equal(overridden.accountIpsRules['금현물'].includeInMaturityDebtBuffer, true)
  assert.equal(overridden.accountIpsRules['한투ISA'].includeInMaturityDebtBuffer, false)
})

test('LDI Carve-Out solver & repayment preview keep pure investment weights invariant (0.0%p drift) and exclude FX from KRW buffer', () => {
  const dynamicBundle = ptypes.hydrateParameterBundle(
    BUNDLE.set,
    BUNDLE.rawValues,
    null,
    ['한투', '금현물', '불리오']
  )
  const accountAllocation = [
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 미래DC: 90_000_000, 엔투ISA: 50_000_000 },
    { 자산군: '주식', 세부자산군: '신흥국', 세부자산군2: '인덱스', 엔투ISA: 10_000_000 },
    { 자산군: '주식', 세부자산군: '국내', 세부자산군2: '인덱스', 한투: 60_000_000 },
    { 자산군: '대체자산', 세부자산군: '실물자산', 세부자산군2: '귀금속', 금현물: 40_000_000 },
    { 자산군: '대체자산', 세부자산군: '실물자산', 세부자산군2: '원자재', 엔투ISA: 15_000_000 },
    { 자산군: '대체자산', 세부자산군: '인컴자산', 세부자산군2: '국내', 엔투ISA: 20_000_000 },
    { 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '크레딧', 한투: 50_000_000 },
    { 자산군: '채권', 세부자산군: '시장형', 세부자산군2: '국내', 농협IRP: 30_000_000 },
    { 자산군: '현금성', 세부자산군: '금융상품', 세부자산군2: '외화상품', 불리오: 20_000_000 },
    { 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 한투: 15_000_000 },
  ]
  const holdings = [
    { 계좌: '한투', 종목코드: 'B1', 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '크레딧', 통화: '원화', 평가금액: 50_000_000 },
    { 계좌: '한투', 종목코드: 'C1', 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 통화: '원화', 평가금액: 15_000_000 },
    { 계좌: '불리오', 종목코드: 'FXCASH', 자산군: '현금성', 세부자산군: '금융상품', 세부자산군2: '외화상품', 통화: '달러', 평가금액: 20_000_000 },
  ]

  const totalAssets = 400_000_000
  const carveOutTarget = 70_000_000
  const res = solver.solveAccountLocation({
    accountAllocation,
    holdings,
    targetWeights9: FIXTURE_SAA_WEIGHTS_9,
    expectedInflowKrw: 0,
    mode: 'tax_min_full',
    mortgageFloorKrw: carveOutTarget,
    carveOutTargetKrw: carveOutTarget,
    nearestMaturityMonths: 24,
    params: dynamicBundle,
  })

  // Before buffer must exclude 불리오 20M USD cash -> 50M + 15M = 65M
  assert.equal(res.nonPensionDebtBufferBeforeKrw, 65_000_000)
  assert.equal(res.carveOutHtmKrw, carveOutTarget)
  assert.equal(res.carveOutCashKrw, 0)

  // Repayment preview with Carve-Out ON must show 0.00%p post-repayment drift
  const preview = almProj.computeCarveOutRepaymentPreview({
    targetWeights9: FIXTURE_SAA_WEIGHTS_9,
    totalAssetsKrw: totalAssets,
    targetBufferKrw: carveOutTarget,
    finalMaturityDebtKrw: carveOutTarget,
    carveOutEnabled: true,
    nearestMaturityMonths: 24,
  })
  for (const row of preview.rows) {
    assert.equal(row.deltaPostRepayPct, 0)
  }
})

test('computeTaaFromScorecard spills minDebtFloor deficit from 만기보유채권 to 현금성자산 when capped by maxTilt', () => {
  const res = opt.computeTaaFromScorecard(
    FIXTURE_SAA_WEIGHTS_9,
    { cycle: 2, inflationRates: -2, valuationFx: 2, policyEvent: 2 },
    BUNDLE,
    { minNonPensionDebtFloorPct: 24.0 }
  )
  const total = types.sumWeights9(res.weights9)
  assert.ok(Math.abs(total - 100) < 0.05, `Expected sum 100%, got ${total}`)
  assert.ok(
    res.weights9.만기보유채권 + res.weights9.현금성자산 >= 23.95,
    `Expected HTM+Cash >= 24%, got ${res.weights9.만기보유채권 + res.weights9.현금성자산}`
  )
})

test('evaluateTpaRiskMetrics emits MATURITY_DEBT_FLOOR_BREACH according to enforcePolicy', () => {
  const warnMetrics = opt.evaluateTpaRiskMetrics(FIXTURE_SAA_WEIGHTS_9, FIXTURE_REF_WEIGHTS_9, BUNDLE, {
    nonPensionDebtFloorPct: 15.0,
    nonPensionBufferPct: 10.0,
    enforcePolicy: 'warn_allow_save',
    carveOutEnabled: true,
  })
  const warnAlert = warnMetrics.alerts.find((a) => a.code === 'MATURITY_DEBT_FLOOR_BREACH')
  assert.ok(warnAlert && warnAlert.level === 'warning')

  const blockMetrics = opt.evaluateTpaRiskMetrics(FIXTURE_SAA_WEIGHTS_9, FIXTURE_REF_WEIGHTS_9, BUNDLE, {
    nonPensionDebtFloorPct: 15.0,
    nonPensionBufferPct: 10.0,
    enforcePolicy: 'hard_block_save',
    carveOutEnabled: true,
  })
  const blockAlert = blockMetrics.alerts.find((a) => a.code === 'MATURITY_DEBT_FLOOR_BREACH')
  assert.ok(blockAlert && blockAlert.level === 'critical')

  const offMetrics = opt.evaluateTpaRiskMetrics(FIXTURE_SAA_WEIGHTS_9, FIXTURE_REF_WEIGHTS_9, BUNDLE, {
    nonPensionDebtFloorPct: 15.0,
    nonPensionBufferPct: 10.0,
    enforcePolicy: 'off',
    carveOutEnabled: true,
  })
  assert.equal(offMetrics.alerts.some((a) => a.code === 'MATURITY_DEBT_FLOOR_BREACH'), false)
})

test('solveAccountLocation filters out post-debt-maturity HTM bond from buffer and adds maturity guidance on BUY hint', () => {
  const dynamicBundle = ptypes.hydrateParameterBundle(
    BUNDLE.set,
    BUNDLE.rawValues,
    null,
    ['한투', '금현물', '불리오']
  )
  const accountAllocation = [
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 미래DC: 90_000_000, 엔투ISA: 50_000_000 },
    { 자산군: '주식', 세부자산군: '국내', 세부자산군2: '인덱스', 한투: 60_000_000 },
    { 자산군: '대체자산', 세부자산군: '실물자산', 세부자산군2: '귀금속', 금현물: 40_000_000 },
    { 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '크레딧', 한투: 7_500_000 },
    { 자산군: '채권', 세부자산군: '시장형', 세부자산군2: '국내', 농협IRP: 30_000_000 },
    { 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 한투: 15_000_000 },
  ]
  const holdings = [
    { 계좌: '한투', 종목코드: 'JRGLOBAL', 종목명: 'JR글로벌3-2', 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '크레딧', 통화: '원화', 평가금액: 7_500_000 },
    { 계좌: '한투', 종목코드: 'C1', 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 통화: '원화', 평가금액: 15_000_000 },
  ]

  const res = solver.solveAccountLocation({
    accountAllocation,
    holdings,
    targetWeights9: FIXTURE_SAA_WEIGHTS_9,
    expectedInflowKrw: 0,
    mode: 'tax_min_full',
    mortgageFloorKrw: 60_000_000,
    carveOutTargetKrw: 60_000_000,
    nearestMaturityMonths: 24,
    nearestMaturityDate: '2030-01-31',
    maxDebtMaturityDate: '2030-01-31',
    bondMaturityMap: { 한투_JRGLOBAL: '2030-12-31' },
    params: dynamicBundle,
  })

  // JRGLOBAL(7.5M, 2030-12-31 > 2030-01-31) is excluded -> Before buffer is cash 15M only
  assert.equal(res.nonPensionDebtBufferBeforeKrw, 15_000_000)
  const htmBuyHint = res.orderHints.find((h) => h.account === '한투' && h.major9 === '만기보유채권' && h.direction === 'BUY')
  assert.ok(htmBuyHint && htmBuyHint.taxNote.includes('2030-01-31'))
})
