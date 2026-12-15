import {
  AccountAllocationLike,
  AlmCashflowScheduleRow,
  AlmConfigRow,
  ExpandedCashflowEvent,
  HoldingLike,
  LiabilityWithSummary,
  MAJOR_9_ASSETS,
  MAJOR_9_KEYS,
  Major9Key,
  MaturityBufferPolicy,
  Weights9,
  createZeroWeights9,
  normalizeMaturityBufferPolicy,
  resolveGlidePathEquityPct,
} from './alm-tpa-types'
import { BalanceSheetRecord } from './types'

export interface HouseholdBalanceSheet {
  totalAssetsKrw: number
  investmentDebtKrw: number
  maturityDebtKrw: number
  nonPensionMaturityDebtKrw: number
  totalDebtKrw: number
  netInvestmentCapitalKrw: number
  netFinancialWorthKrw: number
  carvedBufferKrw: number
  targetBufferKrw: number
  pureInvestmentAssetsKrw: number
  leverageRatio: number
  annualInterestOutflowKrw: number
  annualDividendInterestKrw: number
  icr: number
  currentAge: number
}

export interface MortgageAccountBreakdown {
  account: string
  htmBondKrw: number
  cashKrw: number
  totalBufferKrw: number
}

export interface NonPensionKrwBufferResult {
  totalBufferKrw: number
  totalHtmBondKrw: number
  totalCashKrw: number
  accountBreakdown: MortgageAccountBreakdown[]
}

export interface CarveOutInvestmentResult {
  carvedBufferKrw: number
  pureInvestmentAssetsActualKrw: number
  currentAmountsInv: Weights9
  currentWeightsInv: Weights9
}

export interface CarveOutRepaymentPreviewRow {
  key: Major9Key
  invTargetPct: number
  totalAssetPct: number
  postRepayPct: number
  deltaPostRepayPct: number
}

export interface CarveOutRepaymentPreview {
  rows: CarveOutRepaymentPreviewRow[]
  invTargetTotalKrw: number
  totalAssetsKrw: number
  postRepayTotalKrw: number
}

export interface MaturityDebtItem {
  id: string
  title: string
  principalKrw: number
  maturityDate: string
  nonPensionOnly: boolean
  monthsRemaining: number
  glideAlphaPct: number
  targetBufferNowKrw: number
}

export interface MaturityDebtTrajectoryPoint {
  month: string
  projectedBufferKrw: number
  targetFloorKrw: number
  targetNowTrajectoryKrw: number
  finalFloorKrw: number
}

export interface MaturityDebtTracker {
  hasMaturityDebt: boolean
  debts: MaturityDebtItem[]
  targetFloorKrw: number
  targetFloorNowKrw: number
  finalMaturityDebtKrw: number
  totalMaturityDebtKrw: number
  nearestMaturityDate: string | null
  farthestMaturityDate: string | null
  currentBufferKrw: number
  totalHtmBondKrw: number
  totalCashKrw: number
  shortfallKrw: number
  coveragePct: number
  finalShortfallKrw: number
  finalCoveragePct: number
  weightedGlideAlphaPct: number
  monthsRemaining: number
  requiredMonthlyPaceKrw: number
  policy: MaturityBufferPolicy
  accountBreakdown: MortgageAccountBreakdown[]
  trajectory: MaturityDebtTrajectoryPoint[]
}

export interface AlmProjectionYearPoint {
  year: number
  age: number
  targetEquityPct: number
  inflowKrw: number
  outflowKrw: number
  netCashflowKrw: number
  remainingDebtKrw: number
  pessimisticNetKrw: number
  baseNetKrw: number
  optimisticNetKrw: number
  pessimisticGrossKrw: number
  baseGrossKrw: number
  optimisticGrossKrw: number
  events: string[]
}

function clampDayInMonth(year: number, month1Based: number, day: number): string {
  const maxDay = new Date(year, month1Based, 0).getDate()
  const clamped = Math.min(Math.max(1, day), maxDay)
  return `${year}-${String(month1Based).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`
}

function parseYmd(dateStr: string): [number, number, number] {
  const [y, m, d] = dateStr.slice(0, 10).split('-').map((n) => parseInt(n, 10) || 1)
  return [y, m, d]
}

export interface ExpandCashflowOptions {
  asOfDate: string
  horizonEndDate: string
  includeAsOfDate?: boolean
}

function addMonthsYm(year: number, month1Based: number, deltaMonths: number): [number, number] {
  const total = year * 12 + (month1Based - 1) + deltaMonths
  const y = Math.floor(total / 12)
  const m = (total % 12) + 1
  return [y, m]
}

function getLastDayOfMonthStr(year: number, month1Based: number): string {
  const maxDay = new Date(year, month1Based, 0).getDate()
  return `${year}-${String(month1Based).padStart(2, '0')}-${String(maxDay).padStart(2, '0')}`
}

/**
 * 단일 현금흐름 전개 엔진 (SSOT)
 * - is_active !== true 제외
 * - annual_jan / annual_dec는 annual과 동일하게 start_date의 월/일 기준으로 전개
 * - occDate > asOfDate 조건으로 당월 기경과분 이중 반영 방지 (includeAsOfDate=true 시 >=)
 * - 만 1년 경과 시점마다 계단식 연복리(growth_rate_pct) 적용
 */
export function expandCashflowSchedules(
  schedules: AlmCashflowScheduleRow[],
  options: ExpandCashflowOptions
): ExpandedCashflowEvent[] {
  const asOfKey = options.asOfDate.slice(0, 10)
  const endKey = options.horizonEndDate.slice(0, 10)
  if (!asOfKey || !endKey) return []
  if (options.includeAsOfDate ? asOfKey > endKey : asOfKey >= endKey) return []

  const [endY, endM] = parseYmd(endKey)
  const events: ExpandedCashflowEvent[] = []

  for (const s of schedules) {
    if (s.is_active !== true) continue
    const sStart = (s.start_date || '').slice(0, 10)
    if (!sStart) continue
    const sEnd = s.end_date ? s.end_date.slice(0, 10) : endKey
    const effectiveEnd = sEnd < endKey ? sEnd : endKey
    if (sStart > effectiveEnd) continue

    const [startY, startM, startD] = parseYmd(sStart)
    const [effEndY, effEndM] = parseYmd(effectiveEnd)
    const baseAmt = Number(s.amount_krw) || 0
    if (baseAmt === 0) continue
    const growthPct = Number(s.growth_rate_pct) || 0

    const pushIfValid = (dt: string, elapsedYears: number) => {
      if (dt < sStart || dt > effectiveEnd) return
      if (options.includeAsOfDate ? dt < asOfKey : dt <= asOfKey) return
      const factor =
        elapsedYears > 0 && growthPct !== 0
          ? Math.pow(1 + growthPct / 100, elapsedYears)
          : 1
      events.push({
        scheduleId: s.id ?? 0,
        title: s.title,
        date: dt,
        account: s.account,
        flowType: s.flow_type,
        cadence: s.cadence,
        amountKrw: Math.round(baseAmt * factor),
      })
    }

    if (s.cadence === 'one_off') {
      pushIfValid(sStart, 0)
    } else if (s.cadence === 'monthly') {
      let y = startY
      let m = startM
      while (y < effEndY || (y === effEndY && m <= effEndM)) {
        const occDate = clampDayInMonth(y, m, startD)
        const elapsedYears = Math.max(0, Math.floor(((y - startY) * 12 + (m - startM)) / 12))
        pushIfValid(occDate, elapsedYears)
        m += 1
        if (m > 12) {
          m = 1
          y += 1
        }
      }
    } else {
      // 'annual' | 'annual_jan' | 'annual_dec' (하위 호환: 모두 start_date의 월/일 기준 연간 전개)
      for (let y = startY; y <= effEndY; y++) {
        const occDate = clampDayInMonth(y, startM, startD)
        const elapsedYears = Math.max(0, y - startY)
        pushIfValid(occDate, elapsedYears)
      }
    }
  }

  events.sort((a, b) => a.date.localeCompare(b.date) || a.scheduleId - b.scheduleId)
  return events
}

/**
 * [fromDateStr, toDateStr] 구간 내 일별 현금흐름 이벤트 전개 (대시보드/트렌드 차트 호환 래퍼)
 */
export function expandCashflowSchedulesToEvents(
  schedules: AlmCashflowScheduleRow[],
  fromDateStr: string,
  toDateStr: string
): ExpandedCashflowEvent[] {
  return expandCashflowSchedules(schedules, {
    asOfDate: fromDateStr,
    horizonEndDate: toDateStr,
    includeAsOfDate: true,
  })
}

export interface AccountMonthlyProjectionResult {
  currentStatus: Array<{ 구분: string; [key: string]: string | number; 합계: number }>
  totalProjection: Array<{ 거래월: string; [key: string]: string | number; 합계: number }>
  cashProjection: Array<{ 거래월: string; [key: string]: string | number; 합계: number }>
  acctOrder: string[]
}

/**
 * [계좌별 월간 추이표] 전용 집계 함수 (총자산 + 가용자금/현금성자산)
 * - 기대수익률 0%, occDate > asOfDate 조건
 * - 미등록(잔액 0원) 계좌 자동 포함
 * - 음수 예상잔액을 0으로 클램핑하지 않고 그대로 유지
 */
export function buildAccountMonthlyProjection(params: {
  tComm2: Array<BalanceSheetRecord & { 평가수익률?: number }>
  schedules: AlmCashflowScheduleRow[]
  maturityRows: Array<{ 계좌: string; 평가금액: number; 만기일: string }>
  asOfDate: string
  acctOrder: string[]
  horizonMonths: number
}): AccountMonthlyProjectionResult {
  const { tComm2, schedules, maturityRows, asOfDate, horizonMonths } = params
  const asOfKey = asOfDate.slice(0, 10)
  const [asOfY, asOfM] = parseYmd(asOfKey)
  const [endY, endM] = addMonthsYm(asOfY, asOfM, horizonMonths)
  const horizonEndDate = getLastDayOfMonthStr(endY, endM)

  const totalByAcct = new Map<string, number>()
  const cashByAcct = new Map<string, number>()

  for (const t of tComm2) {
    if (!t.자산군 || t.자산군 === '') {
      totalByAcct.set(t.계좌, Number(t.평가금액) || 0)
    }
    if (t.자산군 === '현금성') {
      cashByAcct.set(t.계좌, (cashByAcct.get(t.계좌) || 0) + (Number(t.평가금액) || 0))
    }
  }

  // 스냅샷에 없는 미등록(잔액 0원) 계좌 보정
  const acctOrder = [...params.acctOrder]
  const acctSet = new Set(acctOrder)
  for (const s of schedules) {
    if (s.is_active && s.account && !acctSet.has(s.account)) {
      acctSet.add(s.account)
      acctOrder.push(s.account)
    }
  }
  for (const acct of totalByAcct.keys()) {
    if (acct && !acctSet.has(acct)) {
      acctSet.add(acct)
      acctOrder.push(acct)
    }
  }

  const currentStatus: Array<{ 구분: string; [key: string]: string | number; 합계: number }> = []
  const totalRow: { 구분: string; [key: string]: string | number; 합계: number } = {
    구분: '총자산',
    합계: 0,
  }
  let sumTotal = 0
  for (const a of acctOrder) {
    const v = totalByAcct.get(a) || 0
    totalRow[a] = v
    sumTotal += v
  }
  totalRow.합계 = sumTotal
  currentStatus.push(totalRow)

  const cashRow: { 구분: string; [key: string]: string | number; 합계: number } = {
    구분: '현금성자산',
    합계: 0,
  }
  let sumCash = 0
  for (const a of acctOrder) {
    const v = cashByAcct.get(a) || 0
    cashRow[a] = v
    sumCash += v
  }
  cashRow.합계 = sumCash
  currentStatus.push(cashRow)

  const expandedEvents = expandCashflowSchedules(schedules, {
    asOfDate: asOfKey,
    horizonEndDate,
    includeAsOfDate: false,
  })

  const monthlyInflowMap = new Map<string, Map<string, number>>()
  for (const ev of expandedEvents) {
    const ym = ev.date.slice(0, 7)
    if (!monthlyInflowMap.has(ym)) monthlyInflowMap.set(ym, new Map())
    const curAcctMap = monthlyInflowMap.get(ym)!
    curAcctMap.set(ev.account, (curAcctMap.get(ev.account) || 0) + ev.amountKrw)
  }

  const monthlyMaturityMap = new Map<string, Map<string, number>>()
  for (const mat of maturityRows) {
    if (!mat.만기일 || mat.만기일.slice(0, 10) <= asOfKey) continue
    const ym = mat.만기일.slice(0, 7)
    if (!monthlyMaturityMap.has(ym)) monthlyMaturityMap.set(ym, new Map())
    const curAcctMap = monthlyMaturityMap.get(ym)!
    curAcctMap.set(mat.계좌, (curAcctMap.get(mat.계좌) || 0) + (Number(mat.평가금액) || 0))
  }

  const futureMonths: string[] = []
  for (let i = 0; i <= horizonMonths; i++) {
    const [y, m] = addMonthsYm(asOfY, asOfM, i)
    futureMonths.push(`${y}-${String(m).padStart(2, '0')}`)
  }

  const totalProjection: Array<{ 거래월: string; [key: string]: string | number; 합계: number }> = []
  const runningTotalMap = new Map<string, number>(totalByAcct)

  for (const ym of futureMonths) {
    const monthFlows = monthlyInflowMap.get(ym)
    if (monthFlows) {
      for (const [acct, flow] of monthFlows.entries()) {
        runningTotalMap.set(acct, (runningTotalMap.get(acct) || 0) + flow)
      }
    }
    const row: { 거래월: string; [key: string]: string | number; 합계: number } = {
      거래월: ym,
      합계: 0,
    }
    let rSum = 0
    for (const a of acctOrder) {
      const v = runningTotalMap.get(a) || 0
      row[a] = v
      rSum += v
    }
    row.합계 = rSum
    totalProjection.push(row)
  }

  const cashProjection: Array<{ 거래월: string; [key: string]: string | number; 합계: number }> = []
  const runningCashMap = new Map<string, number>(cashByAcct)

  for (const ym of futureMonths) {
    const monthFlows = monthlyInflowMap.get(ym)
    const monthMats = monthlyMaturityMap.get(ym)

    if (monthFlows) {
      for (const [acct, flow] of monthFlows.entries()) {
        runningCashMap.set(acct, (runningCashMap.get(acct) || 0) + flow)
      }
    }
    if (monthMats) {
      for (const [acct, matAmt] of monthMats.entries()) {
        runningCashMap.set(acct, (runningCashMap.get(acct) || 0) + matAmt)
      }
    }

    const row: { 거래월: string; [key: string]: string | number; 합계: number } = {
      거래월: ym,
      합계: 0,
    }
    let rSum = 0
    for (const a of acctOrder) {
      const v = runningCashMap.get(a) || 0
      row[a] = v
      rSum += v
    }
    row.합계 = rSum
    cashProjection.push(row)
  }

  return {
    currentStatus,
    totalProjection,
    cashProjection,
    acctOrder,
  }
}

/**
 * assets_daily 단일 행에서 세후 실수령 이자·배당 현금수입(원화)을 추출한다.
 * - 이자배당액 <= 0 이면 0
 * - 매도액 = 0 이면 현금수입 전액, 매도·배당 혼재 행이면 max(0, 현금수입 - 매도액)
 */
export function computeAfterTaxDividendCashInFromRow(row: {
  이자배당액?: number | null
  매도액?: number | null
  현금수입?: number | null
}): number {
  const divGross = Number(row.이자배당액) || 0
  if (divGross <= 0) return 0
  const sellAmt = Number(row.매도액) || 0
  const cashIn = Number(row.현금수입) || 0
  if (sellAmt === 0) return Math.max(0, cashIn)
  return Math.max(0, cashIn - sellAmt)
}

/**
 * 잔여 만기(개월)와 글라이드패스 정책에 따른 만기부채 적립비율 α(t) ∈ [0, 1] 계산
 */
export function computeMaturityGlideRatio(
  monthsRemaining: number,
  policyRaw?: Partial<MaturityBufferPolicy> | null
): number {
  const policy = normalizeMaturityBufferPolicy(policyRaw)
  const m = Math.max(0, Number(monthsRemaining) || 0)
  if (m <= policy.full_lock_months) return 1
  if (m >= policy.ramp_start_months) return 0
  const span = policy.ramp_start_months - policy.full_lock_months
  if (span <= 0) return 1
  const u = (policy.ramp_start_months - m) / span
  const alpha = policy.curve_type === 'convex' ? u * u : u
  return Math.max(0, Math.min(1, Number(alpha.toFixed(6))))
}

/**
 * t_comm2 종목 원장에서 비연금적격계좌의 '원화' 한정 만기보유채권 + 현금성 버퍼 집계
 * (계좌 소계 행 자산군==='' 및 외화 자산은 100% 제외)
 */
export function computeNonPensionKrwBufferFromHoldings(
  holdings: HoldingLike[],
  nonPensionEligibleAccounts: string[]
): NonPensionKrwBufferResult {
  const eligibleSet = new Set(nonPensionEligibleAccounts)
  const htmByAcct = new Map<string, number>()
  const cashByAcct = new Map<string, number>()

  for (const h of holdings) {
    if (!h.자산군 || !eligibleSet.has(h.계좌)) continue
    if (h.통화 !== '원화') continue
    const evalAmt = Number(h.평가금액) || 0
    if (evalAmt <= 0) continue

    if (h.자산군 === '채권' && h.세부자산군 === '만기보유') {
      htmByAcct.set(h.계좌, (htmByAcct.get(h.계좌) || 0) + evalAmt)
    } else if (h.자산군 === '현금성') {
      cashByAcct.set(h.계좌, (cashByAcct.get(h.계좌) || 0) + evalAmt)
    }
  }

  const accountBreakdown: MortgageAccountBreakdown[] = nonPensionEligibleAccounts.map((acct) => {
    const htmBondKrw = Math.round(htmByAcct.get(acct) || 0)
    const cashKrw = Math.round(cashByAcct.get(acct) || 0)
    return {
      account: acct,
      htmBondKrw,
      cashKrw,
      totalBufferKrw: htmBondKrw + cashKrw,
    }
  })

  const totalHtmBondKrw = accountBreakdown.reduce((acc, b) => acc + b.htmBondKrw, 0)
  const totalCashKrw = accountBreakdown.reduce((acc, b) => acc + b.cashKrw, 0)

  return {
    totalBufferKrw: totalHtmBondKrw + totalCashKrw,
    totalHtmBondKrw,
    totalCashKrw,
    accountBreakdown,
  }
}

/**
 * LDI Carve-Out: 총자산 보유액에서 실제 격리 완료된 버퍼 B_carved = min(B_cur, B_target)를
 * 원화 만기보유채권 → 원화 현금성자산 순으로 차감해 순수 투자자산 기준 금액·비중 산출
 */
export function computeCarveOutInvestmentAmounts(
  currentAmounts: Weights9,
  krwBufferBreakdown: { totalHtmBondKrw: number; totalCashKrw: number; totalBufferKrw: number },
  targetBufferKrw: number,
  carveOutEnabled: boolean
): CarveOutInvestmentResult {
  const carvedBufferKrw = carveOutEnabled
    ? Math.min(Math.max(0, Math.round(krwBufferBreakdown.totalBufferKrw)), Math.max(0, Math.round(targetBufferKrw)))
    : 0

  const currentAmountsInv: Weights9 = { ...currentAmounts }

  if (carvedBufferKrw > 0) {
    const maxDeductHtm = Math.min(
      Math.max(0, currentAmountsInv.만기보유채권),
      Math.max(0, krwBufferBreakdown.totalHtmBondKrw)
    )
    const deductHtm = Math.min(carvedBufferKrw, maxDeductHtm)
    currentAmountsInv.만기보유채권 = Math.max(0, currentAmountsInv.만기보유채권 - deductHtm)

    const rem = carvedBufferKrw - deductHtm
    const maxDeductCash = Math.min(
      Math.max(0, currentAmountsInv.현금성자산),
      Math.max(0, krwBufferBreakdown.totalCashKrw)
    )
    const deductCash = Math.min(rem, maxDeductCash)
    currentAmountsInv.현금성자산 = Math.max(0, currentAmountsInv.현금성자산 - deductCash)
  }

  const pureInvestmentAssetsActualKrw = MAJOR_9_KEYS.reduce(
    (acc, k) => acc + Math.max(0, Number(currentAmountsInv[k]) || 0),
    0
  )

  const currentWeightsInv = createZeroWeights9()
  if (pureInvestmentAssetsActualKrw > 0) {
    for (const k of MAJOR_9_KEYS) {
      currentWeightsInv[k] = Number(
        ((Math.max(0, currentAmountsInv[k]) / pureInvestmentAssetsActualKrw) * 100).toFixed(2)
      )
    }
  }

  return {
    carvedBufferKrw,
    pureInvestmentAssetsActualKrw,
    currentAmountsInv,
    currentWeightsInv,
  }
}

/**
 * SAA·TAA 검증 패널용: 순수 투자자산(A_inv) 목표 비중 vs 총자산(A) 합산 비중 vs 만기 상환 직후 예상 비중 산출
 */
export function computeCarveOutRepaymentPreview(params: {
  targetWeights9: Weights9
  totalAssetsKrw: number
  targetBufferKrw: number
  finalMaturityDebtKrw: number
  carveOutEnabled: boolean
  nearestMaturityMonths?: number | null
}): CarveOutRepaymentPreview {
  const totalAssetsKrw = Math.max(0, params.totalAssetsKrw)
  const targetBufferKrw = params.carveOutEnabled ? Math.max(0, params.targetBufferKrw) : 0
  const finalMaturityDebtKrw = Math.max(0, params.finalMaturityDebtKrw)
  const invTargetTotalKrw = Math.max(0, totalAssetsKrw - targetBufferKrw)

  const useHtmBucket = (params.nearestMaturityMonths ?? 24) > 12
  const addHtm = useHtmBucket ? targetBufferKrw : 0
  const addCash = useHtmBucket ? 0 : targetBufferKrw

  const postRepayTotalKrw = params.carveOutEnabled
    ? Math.max(0, totalAssetsKrw - targetBufferKrw)
    : Math.max(0, totalAssetsKrw - finalMaturityDebtKrw)

  // Carve-Out OFF 시 총자산 대비 목표액에서 만기부채(만기채 우선, 부족분 현금)를 상환한 직후 잔여액 시뮬레이션
  const preAmountsNoCarve = createZeroWeights9()
  for (const k of MAJOR_9_KEYS) {
    preAmountsNoCarve[k] = totalAssetsKrw * ((Number(params.targetWeights9[k]) || 0) / 100)
  }
  const postAmountsNoCarve = { ...preAmountsNoCarve }
  if (!params.carveOutEnabled && finalMaturityDebtKrw > 0) {
    let rem = finalMaturityDebtKrw
    const takeHtm = Math.min(rem, Math.max(0, postAmountsNoCarve.만기보유채권))
    postAmountsNoCarve.만기보유채권 -= takeHtm
    rem -= takeHtm
    const takeCash = Math.min(rem, Math.max(0, postAmountsNoCarve.현금성자산))
    postAmountsNoCarve.현금성자산 -= takeCash
    rem -= takeCash
    if (rem > 0) {
      const takeMktBond = Math.min(rem, Math.max(0, postAmountsNoCarve.시장형채권))
      postAmountsNoCarve.시장형채권 -= takeMktBond
    }
  }
  const postSumNoCarve = MAJOR_9_KEYS.reduce((a, k) => a + Math.max(0, postAmountsNoCarve[k]), 0)

  const rows: CarveOutRepaymentPreviewRow[] = MAJOR_9_KEYS.map((k) => {
    const invTargetPct = Number((Number(params.targetWeights9[k]) || 0).toFixed(2))
    const invAmt = invTargetTotalKrw * (invTargetPct / 100)
    const bufferAdd = k === '만기보유채권' ? addHtm : k === '현금성자산' ? addCash : 0
    const totalAmt = params.carveOutEnabled ? invAmt + bufferAdd : preAmountsNoCarve[k]
    const totalAssetPct =
      totalAssetsKrw > 0 ? Number(((totalAmt / totalAssetsKrw) * 100).toFixed(2)) : 0

    const postRepayPct = params.carveOutEnabled
      ? invTargetPct
      : postSumNoCarve > 0
      ? Number(((Math.max(0, postAmountsNoCarve[k]) / postSumNoCarve) * 100).toFixed(2))
      : 0

    const deltaPostRepayPct = Number((postRepayPct - invTargetPct).toFixed(2))

    return {
      key: k,
      invTargetPct,
      totalAssetPct,
      postRepayPct,
      deltaPostRepayPct,
    }
  })

  return {
    rows,
    invTargetTotalKrw,
    totalAssetsKrw,
    postRepayTotalKrw,
  }
}

export function computeHouseholdBalanceSheet(
  totalFinancialAssetsKrw: number,
  almConfig: AlmConfigRow | null,
  liabilities: LiabilityWithSummary[] = [],
  annualDividendInterestKrw = 0,
  asOfYear = new Date().getFullYear(),
  carveOutContext?: { carvedBufferKrw?: number; targetBufferKrw?: number }
): HouseholdBalanceSheet {
  let investmentDebtKrw = 0
  let maturityDebtKrw = 0
  let nonPensionMaturityDebtKrw = 0
  let annualInterestOutflowKrw = 0

  for (const l of liabilities) {
    const principal = Number(l.current_principal_krw) || 0
    if (principal <= 0) continue
    const rate = Number(l.annual_rate_pct) || 0
    if (l.repay_at_maturity) {
      maturityDebtKrw += principal
      if (l.non_pension_only) {
        nonPensionMaturityDebtKrw += principal
      }
    } else {
      investmentDebtKrw += principal
    }
    annualInterestOutflowKrw += Math.round(principal * (rate / 100))
  }

  const totalAssetsKrw = Math.max(0, Math.round(totalFinancialAssetsKrw))
  const totalDebtKrw = investmentDebtKrw + maturityDebtKrw
  const netFinancialWorthKrw = totalAssetsKrw - totalDebtKrw
  // apps-wide single NW basis: NW = A - (D_inv + D_mat)
  const netInvestmentCapitalKrw = netFinancialWorthKrw
  const carvedBufferKrw = Math.max(
    0,
    Math.min(totalAssetsKrw, Math.round(carveOutContext?.carvedBufferKrw ?? 0))
  )
  const targetBufferKrw = Math.max(0, Math.round(carveOutContext?.targetBufferKrw ?? 0))
  const pureInvestmentAssetsKrw = Math.max(0, totalAssetsKrw - carvedBufferKrw)

  const leverageRatio =
    netFinancialWorthKrw > 0
      ? Number((pureInvestmentAssetsKrw / netFinancialWorthKrw).toFixed(2))
      : 0
  const icr =
    annualInterestOutflowKrw > 0
      ? Number((annualDividendInterestKrw / annualInterestOutflowKrw).toFixed(2))
      : 0
  const birthYear = almConfig?.birth_year ?? 1985
  const currentAge = Math.max(20, asOfYear - birthYear)

  return {
    totalAssetsKrw,
    investmentDebtKrw,
    maturityDebtKrw,
    nonPensionMaturityDebtKrw,
    totalDebtKrw,
    netInvestmentCapitalKrw,
    netFinancialWorthKrw,
    carvedBufferKrw,
    targetBufferKrw,
    pureInvestmentAssetsKrw,
    leverageRatio,
    annualInterestOutflowKrw,
    annualDividendInterestKrw,
    icr,
    currentAge,
  }
}

const KRW_ALLOC_CASH_SUBS = new Set(['원화상품', '단기ETF', '원화'])

/**
 * Generalized maturity-debt matching tracker with KRW-only buffer & glide-path ramp-up.
 * Returns hasMaturityDebt=false and targetFloorNowKrw=0 when no liability has repay_at_maturity=true.
 */
export function computeMaturityDebtTracker(
  accountAllocation: AccountAllocationLike[],
  liabilities: LiabilityWithSummary[],
  schedules: AlmCashflowScheduleRow[],
  nonPensionMortgageAccounts: string[],
  asOfDateStr = new Date().toISOString().slice(0, 10),
  holdings?: HoldingLike[],
  policyRaw?: Partial<MaturityBufferPolicy> | null
): MaturityDebtTracker {
  const policy = normalizeMaturityBufferPolicy(policyRaw)
  const maturityLiabilities = liabilities.filter(
    (l) => l.repay_at_maturity && (Number(l.current_principal_krw) || 0) > 0
  )

  let accountBreakdown: MortgageAccountBreakdown[]
  let currentBufferKrw: number
  let totalHtmBondKrw: number
  let totalCashKrw: number

  if (holdings !== undefined) {
    const krwRes = computeNonPensionKrwBufferFromHoldings(holdings, nonPensionMortgageAccounts)
    accountBreakdown = krwRes.accountBreakdown
    currentBufferKrw = krwRes.totalBufferKrw
    totalHtmBondKrw = krwRes.totalHtmBondKrw
    totalCashKrw = krwRes.totalCashKrw
  } else {
    const htmMajor = MAJOR_9_ASSETS.find((m) => m.key === '만기보유채권')!
    const cashMajor = MAJOR_9_ASSETS.find((m) => m.key === '현금성자산')!

    accountBreakdown = nonPensionMortgageAccounts.map((acct) => {
      let htmBondKrw = 0
      let cashKrw = 0
      for (const sub of htmMajor.subRows) {
        const found = accountAllocation.find(
          (r) =>
            r.자산군 === sub.자산군 &&
            r.세부자산군 === sub.세부자산군 &&
            r.세부자산군2 === sub.세부자산군2
        )
        htmBondKrw += Number(found?.[acct] ?? 0) || 0
      }
      for (const sub of cashMajor.subRows) {
        if (!KRW_ALLOC_CASH_SUBS.has(sub.세부자산군2)) continue
        const found = accountAllocation.find(
          (r) =>
            r.자산군 === sub.자산군 &&
            r.세부자산군 === sub.세부자산군 &&
            r.세부자산군2 === sub.세부자산군2
        )
        cashKrw += Number(found?.[acct] ?? 0) || 0
      }
      return {
        account: acct,
        htmBondKrw: Math.round(htmBondKrw),
        cashKrw: Math.round(cashKrw),
        totalBufferKrw: Math.round(htmBondKrw + cashKrw),
      }
    })
    totalHtmBondKrw = accountBreakdown.reduce((acc, b) => acc + b.htmBondKrw, 0)
    totalCashKrw = accountBreakdown.reduce((acc, b) => acc + b.cashKrw, 0)
    currentBufferKrw = totalHtmBondKrw + totalCashKrw
  }

  if (maturityLiabilities.length === 0) {
    return {
      hasMaturityDebt: false,
      debts: [],
      targetFloorKrw: 0,
      targetFloorNowKrw: 0,
      finalMaturityDebtKrw: 0,
      totalMaturityDebtKrw: 0,
      nearestMaturityDate: null,
      farthestMaturityDate: null,
      currentBufferKrw,
      totalHtmBondKrw,
      totalCashKrw,
      shortfallKrw: 0,
      coveragePct: 100,
      finalShortfallKrw: 0,
      finalCoveragePct: 100,
      weightedGlideAlphaPct: 0,
      monthsRemaining: 0,
      requiredMonthlyPaceKrw: 0,
      policy,
      accountBreakdown,
      trajectory: [],
    }
  }

  const [curY, curM] = asOfDateStr.split('-').map((n) => parseInt(n, 10) || 0)

  const debts: MaturityDebtItem[] = maturityLiabilities
    .map((l) => {
      const matDate = (l.maturity_date || `${curY + 3}-12-31`).slice(0, 10)
      const [matY, matM] = matDate.split('-').map((n) => parseInt(n, 10) || 0)
      const monthsRem = Math.max(0, (matY - curY) * 12 + (matM - curM))
      const principalKrw = Math.round(Number(l.current_principal_krw) || 0)
      const nonPensionOnly = Boolean(l.non_pension_only)
      const alpha = nonPensionOnly ? computeMaturityGlideRatio(monthsRem, policy) : 0
      return {
        id: String(l.id),
        title: l.title,
        principalKrw,
        maturityDate: matDate,
        nonPensionOnly,
        monthsRemaining: monthsRem,
        glideAlphaPct: Number((alpha * 100).toFixed(1)),
        targetBufferNowKrw: Math.round(principalKrw * alpha),
      }
    })
    .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))

  const totalMaturityDebtKrw = debts.reduce((acc, d) => acc + d.principalKrw, 0)
  const nonPensionDebts = debts.filter((d) => d.nonPensionOnly)
  const finalMaturityDebtKrw = nonPensionDebts.reduce((acc, d) => acc + d.principalKrw, 0)
  const targetFloorNowKrw = nonPensionDebts.reduce((acc, d) => acc + d.targetBufferNowKrw, 0)
  const weightedGlideAlphaPct =
    finalMaturityDebtKrw > 0
      ? Number(((targetFloorNowKrw / finalMaturityDebtKrw) * 100).toFixed(1))
      : 0

  const shortfallKrw = Math.max(0, targetFloorNowKrw - currentBufferKrw)
  const coveragePct =
    targetFloorNowKrw > 0
      ? Number(((currentBufferKrw / targetFloorNowKrw) * 100).toFixed(1))
      : 100
  const finalShortfallKrw = Math.max(0, finalMaturityDebtKrw - currentBufferKrw)
  const finalCoveragePct =
    finalMaturityDebtKrw > 0
      ? Number(((currentBufferKrw / finalMaturityDebtKrw) * 100).toFixed(1))
      : 100

  const nearestMaturityDate = debts[0]?.maturityDate ?? null
  const farthestMaturityDate = debts[debts.length - 1]?.maturityDate ?? null
  const primaryMonthsRemaining =
    nonPensionDebts[0]?.monthsRemaining ?? debts[0]?.monthsRemaining ?? 1
  const maxMonthsHorizon = Math.min(
    60,
    Math.max(...debts.map((d) => d.monthsRemaining), 12)
  )
  const requiredMonthlyPaceKrw = Math.ceil(shortfallKrw / Math.max(1, primaryMonthsRemaining))

  const nonPensionAccountSet = new Set<string>(nonPensionMortgageAccounts)
  const monthlyNonPensionSaving = schedules
    .filter(
      (s) =>
        s.is_active &&
        nonPensionAccountSet.has(s.account) &&
        s.cadence === 'monthly' &&
        Number(s.amount_krw) > 0
    )
    .reduce((acc, s) => acc + Number(s.amount_krw), 0)

  const trajectory: MaturityDebtTrajectoryPoint[] = []
  let running = currentBufferKrw
  for (let i = 0; i <= maxMonthsHorizon; i++) {
    const dateObj = new Date(curY, curM - 1 + i, 1)
    const ym = `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}`
    const activeAtYm = nonPensionDebts.filter((d) => d.maturityDate.slice(0, 7) >= ym)
    const finalFloorKrw = activeAtYm.reduce((acc, d) => acc + d.principalKrw, 0)
    const targetNowTrajectoryKrw = activeAtYm.reduce((acc, d) => {
      const remAtI = Math.max(0, d.monthsRemaining - i)
      const alphaAtI = computeMaturityGlideRatio(remAtI, policy)
      return acc + Math.round(d.principalKrw * alphaAtI)
    }, 0)
    trajectory.push({
      month: ym,
      projectedBufferKrw: Math.round(running),
      targetFloorKrw: targetNowTrajectoryKrw,
      targetNowTrajectoryKrw,
      finalFloorKrw,
    })
    running = running * (1 + 0.032 / 12) + monthlyNonPensionSaving
  }

  return {
    hasMaturityDebt: true,
    debts,
    targetFloorKrw: targetFloorNowKrw,
    targetFloorNowKrw,
    finalMaturityDebtKrw,
    totalMaturityDebtKrw,
    nearestMaturityDate,
    farthestMaturityDate,
    currentBufferKrw,
    totalHtmBondKrw,
    totalCashKrw,
    shortfallKrw,
    coveragePct,
    finalShortfallKrw,
    finalCoveragePct,
    weightedGlideAlphaPct,
    monthsRemaining: primaryMonthsRemaining,
    requiredMonthlyPaceKrw,
    policy,
    accountBreakdown,
    trajectory,
  }
}

export function findUnmatchedMaturityDebts(
  liabilities: LiabilityWithSummary[],
  schedules: AlmCashflowScheduleRow[]
): LiabilityWithSummary[] {
  return liabilities.filter((l) => {
    if (!l.repay_at_maturity || (Number(l.current_principal_krw) || 0) <= 0) return false
    const matYear = l.maturity_date ? parseInt(l.maturity_date.slice(0, 4), 10) : null
    const hasMatch = schedules.some((s) => {
      if (!s.is_active || s.flow_type !== 'debt_principal' || Number(s.amount_krw) >= 0) {
        return false
      }
      if (s.liability_id != null && s.liability_id === l.id) return true
      if (!matYear) return true
      const sy = parseInt(s.start_date.slice(0, 4), 10)
      const ey = s.end_date ? parseInt(s.end_date.slice(0, 4), 10) : sy
      return matYear >= sy && matYear <= ey
    })
    return !hasMatch
  })
}

export function getGlidePathEquityPct(age: number, almConfig: AlmConfigRow | null): number {
  return resolveGlidePathEquityPct(age, almConfig) ?? 0
}

export function projectAlm30Years(params: {
  currentTotalAssetsKrw: number
  almConfig: AlmConfigRow | null
  liabilities: LiabilityWithSummary[]
  schedules: AlmCashflowScheduleRow[]
  asOfDate?: string
  startYear?: number
  horizonYears?: number
  baseReturnPct?: number
  pessimisticReturnPct?: number
  optimisticReturnPct?: number
}): AlmProjectionYearPoint[] {
  const asOfDate = (params.asOfDate || new Date().toISOString().slice(0, 10)).slice(0, 10)
  const startYear = params.startYear ?? parseInt(asOfDate.slice(0, 4), 10)
  const horizonYears = params.horizonYears ?? 30
  const birthYear = params.almConfig?.birth_year ?? 1985
  const baseR = (params.baseReturnPct ?? 6.5) / 100
  const pessR = (params.pessimisticReturnPct ?? 4.0) / 100
  const optR = (params.optimisticReturnPct ?? 8.5) / 100

  const liabilities = params.liabilities ?? []
  const longTermDebtKrw = liabilities
    .filter((l) => !l.repay_at_maturity && (Number(l.current_principal_krw) || 0) > 0)
    .reduce((acc, l) => acc + (Number(l.current_principal_krw) || 0), 0)

  const unmatchedSet = new Set(
    findUnmatchedMaturityDebts(liabilities, params.schedules).map((d) => d.id)
  )
  const maturityDebts = liabilities
    .filter((l) => l.repay_at_maturity && (Number(l.current_principal_krw) || 0) > 0)
    .map((l) => ({
      id: l.id,
      principalKrw: Number(l.current_principal_krw) || 0,
      matYear: l.maturity_date ? parseInt(l.maturity_date.slice(0, 4), 10) : 9999,
      hasMatchedSchedule: !unmatchedSet.has(l.id),
    }))

  const endHorizonDate = `${startYear + horizonYears}-12-31`
  const allExpanded = expandCashflowSchedules(params.schedules, {
    asOfDate,
    horizonEndDate: endHorizonDate,
    includeAsOfDate: false,
  })
  const eventsByYear = new Map<number, ExpandedCashflowEvent[]>()
  for (const ev of allExpanded) {
    const y = parseInt(ev.date.slice(0, 4), 10)
    if (!eventsByYear.has(y)) eventsByYear.set(y, [])
    eventsByYear.get(y)!.push(ev)
  }

  let grossBase = Math.max(0, params.currentTotalAssetsKrw)
  let grossPess = grossBase
  let grossOpt = grossBase

  const points: AlmProjectionYearPoint[] = []

  for (let offset = 0; offset <= horizonYears; offset++) {
    const year = startYear + offset
    const age = year - birthYear
    const targetEquityPct = getGlidePathEquityPct(age, params.almConfig)

    let inflowKrw = 0
    let outflowKrw = 0
    const eventTitleSet = new Set<string>()

    if (offset > 0) {
      const yearEvents = eventsByYear.get(year) || []
      for (const ev of yearEvents) {
        if (ev.amountKrw >= 0) inflowKrw += ev.amountKrw
        else outflowKrw += Math.abs(ev.amountKrw)
        if (ev.cadence === 'one_off') eventTitleSet.add(ev.title)
      }

      const netCf = inflowKrw - outflowKrw
      const baseEqPct =
        params.almConfig?.glide_path?.[0]?.equity_ref_pct ||
        getGlidePathEquityPct(startYear - birthYear, params.almConfig) ||
        100
      const eqScale = targetEquityPct > 0 && baseEqPct > 0 ? targetEquityPct / baseEqPct : 1
      grossBase = Math.max(0, grossBase * (1 + baseR * (0.5 + 0.5 * eqScale)) + netCf)
      grossPess = Math.max(0, grossPess * (1 + pessR * (0.5 + 0.5 * eqScale)) + netCf)
      grossOpt = Math.max(0, grossOpt * (1 + optR * (0.5 + 0.5 * eqScale)) + netCf)
    }

    const remainingMaturityDebt = maturityDebts.reduce((acc, d) => {
      if (d.hasMatchedSchedule && year >= d.matYear) return acc
      return acc + d.principalKrw
    }, 0)
    const remainingDebtKrw = longTermDebtKrw + remainingMaturityDebt

    points.push({
      year,
      age,
      targetEquityPct,
      inflowKrw: Math.round(inflowKrw),
      outflowKrw: Math.round(outflowKrw),
      netCashflowKrw: Math.round(inflowKrw - outflowKrw),
      remainingDebtKrw: Math.round(remainingDebtKrw),
      pessimisticNetKrw: Math.round(grossPess - remainingDebtKrw),
      baseNetKrw: Math.round(grossBase - remainingDebtKrw),
      optimisticNetKrw: Math.round(grossOpt - remainingDebtKrw),
      pessimisticGrossKrw: Math.round(grossPess),
      baseGrossKrw: Math.round(grossBase),
      optimisticGrossKrw: Math.round(grossOpt),
      events: Array.from(eventTitleSet),
    })
  }

  return points
}
