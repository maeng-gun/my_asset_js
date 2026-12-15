import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildAccountMonthlyProjection,
  computeAfterTaxDividendCashInFromRow,
  computeHouseholdBalanceSheet,
  computeMaturityDebtTracker,
  computeMaturityGlideRatio,
  computeNonPensionKrwBufferFromHoldings,
  expandCashflowSchedules,
} from './alm-projection'
import {
  computeAnnualNetEquitySummary,
  computeLiabilityBalances,
} from './liability-engine'
import {
  AlmCashflowScheduleRow,
  HoldingLike,
  LiabilityRow,
  LiabilityTransactionRow,
  LiabilityWithSummary,
} from './alm-tpa-types'

test('1. 월간 주기 + 말일 클램핑 (윤년 포함)', () => {
  const schedules: AlmCashflowScheduleRow[] = [
    {
      id: 1,
      title: '월말 적립',
      account: '한투',
      flow_type: 'salary_saving',
      cadence: 'monthly',
      amount_krw: 1_000_000,
      growth_rate_pct: 0,
      start_date: '2027-01-31',
      end_date: '2028-03-31',
      is_active: true,
    },
  ]
  const ev = expandCashflowSchedules(schedules, {
    asOfDate: '2026-12-31',
    horizonEndDate: '2028-03-31',
  })
  const dates = ev.map((e) => e.date)
  assert.ok(dates.includes('2027-01-31'))
  assert.ok(dates.includes('2027-02-28'))
  assert.ok(dates.includes('2027-03-31'))
  assert.ok(dates.includes('2027-04-30'))
  assert.ok(dates.includes('2028-02-29'))
})

test('2. 연간 주기 + annual_jan 하위호환 & 윤년 보정', () => {
  const schedules: AlmCashflowScheduleRow[] = [
    {
      id: 2,
      title: '연간 상여',
      account: '한투',
      flow_type: 'other_inflow',
      cadence: 'annual_jan',
      amount_krw: 2_000_000,
      growth_rate_pct: 0,
      start_date: '2027-01-21',
      end_date: '2029-12-31',
      is_active: true,
    },
    {
      id: 3,
      title: '윤년 연간',
      account: '한투',
      flow_type: 'other_inflow',
      cadence: 'annual',
      amount_krw: 1_000_000,
      growth_rate_pct: 0,
      start_date: '2028-02-29',
      end_date: '2029-12-31',
      is_active: true,
    },
  ]
  const ev = expandCashflowSchedules(schedules, {
    asOfDate: '2026-12-31',
    horizonEndDate: '2029-12-31',
  })
  assert.deepEqual(
    ev.filter((e) => e.scheduleId === 2).map((e) => e.date),
    ['2027-01-21', '2028-01-21', '2029-01-21']
  )
  assert.deepEqual(
    ev.filter((e) => e.scheduleId === 3).map((e) => e.date),
    ['2028-02-29', '2029-02-28']
  )
})

test('3. 기준일 필터링 (occDate > asOfDate)', () => {
  const schedules: AlmCashflowScheduleRow[] = [
    {
      id: 4,
      title: '월초',
      account: '한투',
      flow_type: 'salary_saving',
      cadence: 'one_off',
      amount_krw: 100,
      growth_rate_pct: 0,
      start_date: '2026-12-01',
      end_date: '2026-12-01',
      is_active: true,
    },
    {
      id: 5,
      title: '기준일 전날',
      account: '한투',
      flow_type: 'salary_saving',
      cadence: 'one_off',
      amount_krw: 200,
      growth_rate_pct: 0,
      start_date: '2026-12-05',
      end_date: '2026-12-05',
      is_active: true,
    },
    {
      id: 6,
      title: '월급날',
      account: '한투',
      flow_type: 'salary_saving',
      cadence: 'one_off',
      amount_krw: 300,
      growth_rate_pct: 0,
      start_date: '2026-12-21',
      end_date: '2026-12-21',
      is_active: true,
    },
  ]
  const ev = expandCashflowSchedules(schedules, {
    asOfDate: '2026-12-06',
    horizonEndDate: '2026-12-31',
  })
  assert.deepEqual(
    ev.map((e) => e.date),
    ['2026-12-21']
  )
})

test('4. 만 1년 계단식 연복리 (growth_rate_pct)', () => {
  const schedules: AlmCashflowScheduleRow[] = [
    {
      id: 7,
      title: '월급 저축',
      account: '한투',
      flow_type: 'salary_saving',
      cadence: 'monthly',
      amount_krw: 5_000_000,
      growth_rate_pct: 3,
      start_date: '2026-12-21',
      end_date: '2029-01-31',
      is_active: true,
    },
  ]
  const ev = expandCashflowSchedules(schedules, {
    asOfDate: '2026-12-06',
    horizonEndDate: '2029-01-31',
  })
  const byDate = new Map(ev.map((e) => [e.date, e.amountKrw]))
  assert.equal(byDate.get('2026-12-21'), 5_000_000)
  assert.equal(byDate.get('2027-01-21'), 5_000_000)
  assert.equal(byDate.get('2027-11-21'), 5_000_000)
  assert.equal(byDate.get('2027-12-21'), 5_150_000)
  assert.equal(byDate.get('2028-11-21'), 5_150_000)
  assert.equal(byDate.get('2028-12-21'), 5_304_500)
})

test('5. 무기한(end_date=null) & 비활성(is_active=false) 처리', () => {
  const schedules: AlmCashflowScheduleRow[] = [
    {
      id: 8,
      title: '무기한',
      account: '한투',
      flow_type: 'salary_saving',
      cadence: 'monthly',
      amount_krw: 100_000,
      growth_rate_pct: 0,
      start_date: '2026-12-10',
      end_date: null,
      is_active: true,
    },
    {
      id: 9,
      title: '비활성',
      account: '한투',
      flow_type: 'salary_saving',
      cadence: 'monthly',
      amount_krw: 999_999,
      growth_rate_pct: 0,
      start_date: '2026-12-10',
      end_date: null,
      is_active: false,
    },
  ]
  const ev = expandCashflowSchedules(schedules, {
    asOfDate: '2026-12-06',
    horizonEndDate: '2027-02-28',
  })
  assert.equal(ev.length, 3)
  assert.ok(ev.every((e) => e.scheduleId === 8))
})

test('6. 음수 잔액 0원 클램핑 금지 & 미등록 계좌 0원 자동 생성', () => {
  const schedules: AlmCashflowScheduleRow[] = [
    {
      id: 10,
      title: '대형 출금',
      account: '신규계좌',
      flow_type: 'other_outflow',
      cadence: 'one_off',
      amount_krw: -5_000_000,
      growth_rate_pct: 0,
      start_date: '2026-12-20',
      end_date: '2026-12-20',
      is_active: true,
    },
  ]
  const res = buildAccountMonthlyProjection({
    tComm2: [],
    schedules,
    maturityRows: [],
    asOfDate: '2026-12-06',
    acctOrder: ['한투'],
    horizonMonths: 1,
  })
  assert.ok(res.acctOrder.includes('신규계좌'))
  assert.equal(res.totalProjection[0]['신규계좌'], -5_000_000)
  assert.equal(res.cashProjection[0]['신규계좌'], -5_000_000)
})

test('7. 일평균 부채평잔, 총이자비용, 순자산수익률 (음수/0 순자산 시 null)', () => {
  const liab: LiabilityRow[] = [
    {
      id: 1,
      title: '부모님 차입',
      lender: '부모님',
      maturity_date: null,
      note: null,
      annual_rate_pct: 4,
      rate_type: 'fixed',
      interest_cadence: 'annual',
      repay_at_maturity: false,
      non_pension_only: false,
      interest_account: '한투',
    },
  ]
  const txs: LiabilityTransactionRow[] = [
    {
      id: 1,
      liability_id: 1,
      tx_date: '2026-01-01',
      tx_type: 'drawdown',
      amount_krw: 100_000_000,
      note: null,
    },
    {
      id: 2,
      liability_id: 1,
      tx_date: '2026-07-01',
      tx_type: 'drawdown',
      amount_krw: 100_000_000,
      note: null,
    },
    {
      id: 3,
      liability_id: 1,
      tx_date: '2026-12-01',
      tx_type: 'interest',
      amount_krw: 6_000_000,
      note: null,
    },
  ]
  const bal = computeLiabilityBalances(liab, txs)
  assert.equal(bal.totalDebtKrw, 200_000_000)
  assert.equal(bal.totalInterestPaidKrw, 6_000_000)

  const annual = computeAnnualNetEquitySummary(
    [
      { 연도: '2026', 장부금액: 400_000_000, 평잔: 350_000_000, 총손익: 26_000_000 },
      { 연도: '2025', 장부금액: 100_000_000, 평잔: 0, 총손익: 0 },
    ],
    txs,
    '2026-12-31'
  )
  // 2026: 181 days @ 1억 + 184 days @ 2억 = (181 + 368)/365 * 1억 ≈ 150,410,959
  const r2026 = annual.find((r) => r.연도 === '2026')!
  assert.equal(r2026.부채장부금액, 200_000_000)
  assert.equal(r2026.총이자비용, 6_000_000)
  assert.equal(r2026.순이익, 20_000_000)
  assert.ok(Math.abs(r2026.부채평잔 - 150_410_959) <= 1)
  assert.ok(r2026.순자산수익률 !== null && r2026.순자산수익률 > 0)

  const r2025 = annual.find((r) => r.연도 === '2025')!
  assert.equal(r2025.순자산수익률, null)
})

test('8. NW 통일 & LDI 격리 레버리지(L = A_inv/NW) 상환 전후 연속성 검증', () => {
  const liabilities: LiabilityWithSummary[] = [
    {
      id: 1,
      title: '장기차입',
      lender: '부모님',
      maturity_date: null,
      note: null,
      annual_rate_pct: 3.25,
      rate_type: 'floating_deposit',
      interest_cadence: 'annual',
      repay_at_maturity: false,
      non_pension_only: false,
      interest_account: '한투',
      current_principal_krw: 120_000_000,
      total_drawdown_krw: 120_000_000,
      total_repayment_krw: 0,
      total_interest_paid_krw: 0,
      first_drawdown_date: '2024-01-01',
      status: 'active',
    },
    {
      id: 2,
      title: '주담대',
      lender: '회사',
      maturity_date: '2030-01-31',
      note: null,
      annual_rate_pct: 0.6,
      rate_type: 'fixed',
      interest_cadence: 'annual',
      repay_at_maturity: true,
      non_pension_only: true,
      interest_account: '한투',
      current_principal_krw: 70_000_000,
      total_drawdown_krw: 70_000_000,
      total_repayment_krw: 0,
      total_interest_paid_krw: 0,
      first_drawdown_date: '2026-12-01',
      status: 'active',
    },
  ]

  const A = 600_000_000
  const NW = 600_000_000 - (120_000_000 + 70_000_000) // 410,000,000

  // (a) alpha = 0 -> B_target = 0, B_carved = 0 => L = A / NW
  const bsAlpha0 = computeHouseholdBalanceSheet(A, null, liabilities, 4_110_000, 2026, {
    carvedBufferKrw: 0,
    targetBufferKrw: 0,
  })
  assert.equal(bsAlpha0.netFinancialWorthKrw, NW)
  assert.equal(bsAlpha0.netInvestmentCapitalKrw, NW)
  assert.equal(bsAlpha0.leverageRatio, Number((A / NW).toFixed(2)))

  // (b) partial buffer B_cur(20M) < B_target(35M) => B_carved = 20M, L = (A - 20M) / NW
  const bsPartial = computeHouseholdBalanceSheet(A, null, liabilities, 4_110_000, 2026, {
    carvedBufferKrw: 20_000_000,
    targetBufferKrw: 35_000_000,
  })
  assert.equal(bsPartial.pureInvestmentAssetsKrw, 580_000_000)
  assert.equal(bsPartial.leverageRatio, Number((580_000_000 / NW).toFixed(2)))

  // (c) full buffer alpha = 1 (70M) & post-repayment continuity: L_before === L_after
  const bsBeforeRepay = computeHouseholdBalanceSheet(A, null, liabilities, 4_110_000, 2029, {
    carvedBufferKrw: 70_000_000,
    targetBufferKrw: 70_000_000,
  })
  const bsAfterRepay = computeHouseholdBalanceSheet(
    A - 70_000_000,
    null,
    [liabilities[0]],
    4_110_000,
    2030,
    { carvedBufferKrw: 0, targetBufferKrw: 0 }
  )
  assert.equal(bsBeforeRepay.pureInvestmentAssetsKrw, 530_000_000)
  assert.equal(bsAfterRepay.pureInvestmentAssetsKrw, 530_000_000)
  assert.equal(bsBeforeRepay.netFinancialWorthKrw, NW)
  assert.equal(bsAfterRepay.netFinancialWorthKrw, NW)
  assert.equal(bsBeforeRepay.leverageRatio, bsAfterRepay.leverageRatio)
})

test('9. 원화 한정 버퍼 집계 (불리오 USD 현금/외화상품 100% 제외, 소계행 제외)', () => {
  const holdings: HoldingLike[] = [
    { 계좌: '한투', 종목코드: '', 자산군: '', 세부자산군: '', 세부자산군2: '', 통화: '원화', 평가금액: 999_999_999 },
    { 계좌: '한투', 종목코드: 'BOND1', 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '크레딧', 통화: '원화', 평가금액: 7_466_863 },
    { 계좌: '한투', 종목코드: 'FX1', 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '외환', 통화: '달러', 평가금액: 1_107 },
    { 계좌: '금현물', 종목코드: 'KRW_CASH', 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 통화: '원화', 평가금액: 1_500_000 },
    { 계좌: '금현물', 종목코드: 'GOLD', 자산군: '대체자산', 세부자산군: '실물자산', 세부자산군2: '귀금속', 통화: '원화', 평가금액: 57_000_000 },
    { 계좌: '불리오', 종목코드: 'BOOL_USD', 자산군: '현금성', 세부자산군: '금융상품', 세부자산군2: '외화상품', 통화: '달러', 평가금액: 9_194_472 },
    { 계좌: '불리오', 종목코드: 'BOOL_KRW', 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 통화: '원화', 평가금액: 300_000 },
    { 계좌: '한투ISA', 종목코드: 'ISA_BOND', 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '크레딧', 통화: '원화', 평가금액: 5_047_839 },
  ]
  const res = computeNonPensionKrwBufferFromHoldings(holdings, ['한투', '금현물', '불리오'])
  assert.equal(res.totalHtmBondKrw, 7_466_863)
  assert.equal(res.totalCashKrw, 1_800_000)
  assert.equal(res.totalBufferKrw, 9_266_863)
  assert.equal(res.accountBreakdown.find((b) => b.account === '불리오')?.totalBufferKrw, 300_000)
})

test('10. 만기부채 글라이드패스 α(t) linear/convex 경계값 및 복수 부채 합산 검증', () => {
  const linearPol = { ramp_start_months: 36, full_lock_months: 6, curve_type: 'linear' as const }
  const convexPol = { ramp_start_months: 36, full_lock_months: 6, curve_type: 'convex' as const }

  assert.equal(computeMaturityGlideRatio(40, linearPol), 0)
  assert.equal(computeMaturityGlideRatio(36, linearPol), 0)
  assert.equal(computeMaturityGlideRatio(21, linearPol), 0.5)
  assert.equal(computeMaturityGlideRatio(6, linearPol), 1)
  assert.equal(computeMaturityGlideRatio(2, linearPol), 1)

  assert.equal(computeMaturityGlideRatio(36, convexPol), 0)
  assert.equal(computeMaturityGlideRatio(21, convexPol), 0.25)
  assert.equal(computeMaturityGlideRatio(6, convexPol), 1)

  const multiDebts: LiabilityWithSummary[] = [
    {
      id: 1,
      title: '부채A',
      lender: null,
      maturity_date: '2028-09-01', // 21 months from 2026-12-15 -> alpha 0.5
      note: null,
      annual_rate_pct: 1,
      rate_type: 'fixed',
      interest_cadence: 'annual',
      repay_at_maturity: true,
      non_pension_only: true,
      interest_account: '한투',
      current_principal_krw: 60_000_000,
      total_drawdown_krw: 60_000_000,
      total_repayment_krw: 0,
      total_interest_paid_krw: 0,
      first_drawdown_date: null,
      status: 'active',
    },
    {
      id: 2,
      title: '부채B',
      lender: null,
      maturity_date: '2027-06-01', // 6 months from 2026-12-15 -> alpha 1.0
      note: null,
      annual_rate_pct: 1,
      rate_type: 'fixed',
      interest_cadence: 'annual',
      repay_at_maturity: true,
      non_pension_only: true,
      interest_account: '한투',
      current_principal_krw: 40_000_000,
      total_drawdown_krw: 40_000_000,
      total_repayment_krw: 0,
      total_interest_paid_krw: 0,
      first_drawdown_date: null,
      status: 'active',
    },
  ]

  const tracker = computeMaturityDebtTracker(
    [],
    multiDebts,
    [],
    ['한투', '금현물', '불리오'],
    '2026-12-15',
    [],
    linearPol
  )
  assert.equal(tracker.finalMaturityDebtKrw, 100_000_000)
  assert.equal(tracker.targetFloorNowKrw, 70_000_000) // 60M * 0.5 + 40M * 1.0
  assert.equal(tracker.weightedGlideAlphaPct, 70)
})

test('11. TTM 세후 원화 배당·이자 실수령액 행 단위 계산 검증', () => {
  // 순수 배당 (매도액 = 0)
  assert.equal(
    computeAfterTaxDividendCashInFromRow({ 이자배당액: 50_000, 매도액: 0, 현금수입: 42_300 }),
    42_300
  )
  // 매도·배당 혼재 행 (현금수입 - 매도액)
  assert.equal(
    computeAfterTaxDividendCashInFromRow({ 이자배당액: 311, 매도액: 1_030_539, 현금수입: 1_030_600 }),
    61
  )
  // 비배당 행
  assert.equal(
    computeAfterTaxDividendCashInFromRow({ 이자배당액: 0, 매도액: 0, 현금수입: 1_000_000 }),
    0
  )
})
