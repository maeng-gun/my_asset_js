import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildAccountMonthlyProjection,
  expandCashflowSchedules,
} from './alm-projection'
import {
  computeAnnualNetEquitySummary,
  computeLiabilityBalances,
} from './liability-engine'
import { AlmCashflowScheduleRow, LiabilityRow, LiabilityTransactionRow } from './alm-tpa-types'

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
