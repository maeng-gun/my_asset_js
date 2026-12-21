import {
  AccountAllocationLike,
  AccountIpsRule,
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

export type ExcludedHtmBondReason = 'after_debt_maturity' | 'missing_maturity_date'

export interface ExcludedHtmBondItem {
  account: string
  tickerCode: string
  name: string
  subClass2: string
  amountKrw: number
  maturityDate: string | null
  reason: ExcludedHtmBondReason
}

export interface EligibleHtmBondLot {
  account: string
  tickerCode: string
  name: string
  subClass2: string
  amountKrw: number
  maturityDate: string
}

export interface MortgageAccountBreakdown {
  account: string
  htmBondKrw: number
  cashKrw: number
  totalBufferKrw: number
  excludedHtmBondKrw?: number
}

export interface NonPensionKrwBufferResult {
  totalBufferKrw: number
  totalHtmBondKrw: number
  totalCashKrw: number
  totalExcludedHtmBondKrw: number
  excludedHtmBonds: ExcludedHtmBondItem[]
  eligibleHtmLots: EligibleHtmBondLot[]
  eligibleHtmByAccountSub: Record<string, number>
  ineligibleHtmByAccountSub: Record<string, number>
  accountBreakdown: MortgageAccountBreakdown[]
}

export interface CarveOutInvestmentResult {
  carvedBufferKrw: number
  deductedHtmKrw: number
  deductedCashKrw: number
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
  matchedNowKrw: number
  shortfallNowKrw: number
  matchedFinalKrw: number
  shortfallFinalKrw: number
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
  matchedTargetBufferKrw: number
  matchedTargetHtmKrw: number
  matchedTargetCashKrw: number
  totalExcludedHtmBondKrw: number
  excludedHtmBonds: ExcludedHtmBondItem[]
  eligibleHtmLots?: EligibleHtmBondLot[]
  eligibleHtmByAccountSub: Record<string, number>
  ineligibleHtmByAccountSub: Record<string, number>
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

const KRW_ALLOC_CASH_SUBS = new Set(['원화상품', '단기ETF', '원화'])

/**
 * 만기부채 원화 버퍼 적격 세부행 판별 (외화상품·현금 외환·fxOnly 계좌 만기채 제외)
 */
export function isKrwBufferEligibleSubRow(
  sub: { 자산군: string; 세부자산군: string; 세부자산군2: string },
  accountRule?: AccountIpsRule
): boolean {
  if (sub.자산군 === '채권' && sub.세부자산군 === '만기보유') {
    return !accountRule?.fxOnly
  }
  if (sub.자산군 === '현금성') {
    return KRW_ALLOC_CASH_SUBS.has(sub.세부자산군2)
  }
  return false
}

function normalizeYmdOrNull(raw: string | null | undefined): string | null {
  const s = typeof raw === 'string' ? raw.trim().slice(0, 10) : ''
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null
}

export function resolveHoldingMaturityDate(
  h: HoldingLike,
  bondMaturityMap?: Record<string, string>
): string | null {
  const composite = h.계좌 && h.종목코드 ? bondMaturityMap?.[`${h.계좌}_${h.종목코드}`] : undefined
  const byCode = h.종목코드 ? bondMaturityMap?.[h.종목코드] : undefined
  return normalizeYmdOrNull(composite ?? byCode ?? h.만기일)
}

/**
 * t_comm2 종목 원장에서 비연금적격계좌의 '원화' 한정 만기보유채권 + 현금성 버퍼 집계
 * - 계좌 소계 행(자산군==='') 및 외화 자산은 100% 제외
 * - enforceMaturityFilter 또는 maxDebtMaturityDate 지정 시:
 *   만기일 미등록(null) 및 부채 만기 초과(matDate > maxDebtMaturityDate) 원화 만기보유채권도 보수적으로 제외
 */
export function computeNonPensionKrwBufferFromHoldings(
  holdings: HoldingLike[],
  nonPensionEligibleAccounts: string[],
  options?: {
    bondMaturityMap?: Record<string, string>
    maxDebtMaturityDate?: string | null
    enforceMaturityFilter?: boolean
  }
): NonPensionKrwBufferResult {
  const eligibleSet = new Set(nonPensionEligibleAccounts)
  const htmByAcct = new Map<string, number>()
  const cashByAcct = new Map<string, number>()
  const excludedByAcct = new Map<string, number>()
  const excludedHtmBonds: ExcludedHtmBondItem[] = []
  const eligibleHtmLots: EligibleHtmBondLot[] = []
  const eligibleHtmByAccountSub: Record<string, number> = {}
  const ineligibleHtmByAccountSub: Record<string, number> = {}

  const maxDebtMat = normalizeYmdOrNull(options?.maxDebtMaturityDate)
  const filterByMaturity = Boolean(options?.enforceMaturityFilter || maxDebtMat)

  for (const h of holdings) {
    if (!h.자산군 || !eligibleSet.has(h.계좌)) continue
    const evalAmt = Number(h.평가금액) || 0
    if (evalAmt <= 0) continue

    if (h.자산군 === '채권' && h.세부자산군 === '만기보유') {
      const subKey = `채권_만기보유_${h.세부자산군2}_${h.계좌}`
      if (h.통화 !== '원화') {
        ineligibleHtmByAccountSub[subKey] =
          (ineligibleHtmByAccountSub[subKey] || 0) + evalAmt
        continue
      }

      const matDate = resolveHoldingMaturityDate(h, options?.bondMaturityMap)
      if (filterByMaturity) {
        if (!matDate) {
          excludedByAcct.set(h.계좌, (excludedByAcct.get(h.계좌) || 0) + evalAmt)
          ineligibleHtmByAccountSub[subKey] =
            (ineligibleHtmByAccountSub[subKey] || 0) + evalAmt
          excludedHtmBonds.push({
            account: h.계좌,
            tickerCode: h.종목코드,
            name: h.상품명 || h.종목명 || h.종목코드,
            subClass2: h.세부자산군2,
            amountKrw: Math.round(evalAmt),
            maturityDate: null,
            reason: 'missing_maturity_date',
          })
          continue
        }
        if (maxDebtMat && matDate > maxDebtMat) {
          excludedByAcct.set(h.계좌, (excludedByAcct.get(h.계좌) || 0) + evalAmt)
          ineligibleHtmByAccountSub[subKey] =
            (ineligibleHtmByAccountSub[subKey] || 0) + evalAmt
          excludedHtmBonds.push({
            account: h.계좌,
            tickerCode: h.종목코드,
            name: h.상품명 || h.종목명 || h.종목코드,
            subClass2: h.세부자산군2,
            amountKrw: Math.round(evalAmt),
            maturityDate: matDate,
            reason: 'after_debt_maturity',
          })
          continue
        }
      }

      htmByAcct.set(h.계좌, (htmByAcct.get(h.계좌) || 0) + evalAmt)
      eligibleHtmByAccountSub[subKey] = (eligibleHtmByAccountSub[subKey] || 0) + evalAmt
      eligibleHtmLots.push({
        account: h.계좌,
        tickerCode: h.종목코드,
        name: h.상품명 || h.종목명 || h.종목코드,
        subClass2: h.세부자산군2,
        amountKrw: Math.round(evalAmt),
        maturityDate: matDate ?? '0000-01-01',
      })
    } else if (h.자산군 === '현금성' && h.통화 === '원화') {
      cashByAcct.set(h.계좌, (cashByAcct.get(h.계좌) || 0) + evalAmt)
    }
  }

  eligibleHtmLots.sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))
  excludedHtmBonds.sort((a, b) => b.amountKrw - a.amountKrw)

  for (const k of Object.keys(eligibleHtmByAccountSub)) {
    eligibleHtmByAccountSub[k] = Math.round(eligibleHtmByAccountSub[k])
  }
  for (const k of Object.keys(ineligibleHtmByAccountSub)) {
    ineligibleHtmByAccountSub[k] = Math.round(ineligibleHtmByAccountSub[k])
  }

  const accountBreakdown: MortgageAccountBreakdown[] = nonPensionEligibleAccounts.map((acct) => {
    const htmBondKrw = Math.round(htmByAcct.get(acct) || 0)
    const cashKrw = Math.round(cashByAcct.get(acct) || 0)
    const excludedHtmBondKrw = Math.round(excludedByAcct.get(acct) || 0)
    return {
      account: acct,
      htmBondKrw,
      cashKrw,
      totalBufferKrw: htmBondKrw + cashKrw,
      excludedHtmBondKrw,
    }
  })

  const totalHtmBondKrw = accountBreakdown.reduce((acc, b) => acc + b.htmBondKrw, 0)
  const totalCashKrw = accountBreakdown.reduce((acc, b) => acc + b.cashKrw, 0)
  const totalExcludedHtmBondKrw = accountBreakdown.reduce(
    (acc, b) => acc + (b.excludedHtmBondKrw || 0),
    0
  )

  return {
    totalBufferKrw: totalHtmBondKrw + totalCashKrw,
    totalHtmBondKrw,
    totalCashKrw,
    totalExcludedHtmBondKrw,
    excludedHtmBonds,
    eligibleHtmLots,
    eligibleHtmByAccountSub,
    ineligibleHtmByAccountSub,
    accountBreakdown,
  }
}

/**
 * 4. 계좌 배정·실행 시뮬레이션용 비연금 원화 버퍼 순증감(Δ) 계산 (SSOT)
 * - 매수(+Δ): 적격 원화 자산 증가로 전액 버퍼 가산
 * - 만기보유채권 매도(-Δ): 계좌·세부자산군 내 부적격(만기초과·미등록) 채권을 먼저 소진하고 초과분만 적격 버퍼에서 차감
 */
export function computeNonPensionBufferDeltaKrw(params: {
  accountAllocation: AccountAllocationLike[]
  matrixOverrides: Record<string, number>
  nonPensionMortgageAccounts: string[]
  accountIpsRules: Record<string, AccountIpsRule>
  eligibleHtmByAccountSub?: Record<string, number>
  ineligibleHtmByAccountSub?: Record<string, number>
}): number {
  const {
    accountAllocation,
    matrixOverrides,
    nonPensionMortgageAccounts,
    accountIpsRules,
    eligibleHtmByAccountSub,
    ineligibleHtmByAccountSub,
  } = params

  let deltaKrw = 0
  for (const major of MAJOR_9_ASSETS) {
    if (major.key !== '만기보유채권' && major.key !== '현금성자산') continue
    for (const sub of major.subRows) {
      const rowKey = `${sub.자산군}_${sub.세부자산군}_${sub.세부자산군2}`
      const found = accountAllocation.find(
        (r) =>
          r.자산군 === sub.자산군 &&
          r.세부자산군 === sub.세부자산군 &&
          r.세부자산군2 === sub.세부자산군2
      )
      for (const acct of nonPensionMortgageAccounts) {
        if (!isKrwBufferEligibleSubRow(sub, accountIpsRules[acct])) continue
        const curVal = Number(found?.[acct] ?? 0) || 0
        const cellKey = `${rowKey}_${acct}`
        const targetVal = matrixOverrides[cellKey] !== undefined ? matrixOverrides[cellKey] : curVal
        const diff = targetVal - curVal
        if (diff === 0) continue

        if (major.key === '현금성자산' || diff > 0) {
          deltaKrw += diff
        } else {
          const sellAmt = -diff
          const inelig = ineligibleHtmByAccountSub?.[cellKey] ?? 0
          const elig =
            eligibleHtmByAccountSub !== undefined
              ? eligibleHtmByAccountSub[cellKey] ?? 0
              : Number.POSITIVE_INFINITY
          const excessSell = Math.max(0, sellAmt - inelig)
          deltaKrw -= Math.min(elig, excessSell)
        }
      }
    }
  }
  return Math.round(deltaKrw)
}

interface WaterfallDebtNeed {
  id: string
  maturityDate: string
  needKrw: number
}

interface WaterfallMatchResult {
  totalMatchedKrw: number
  totalUsedHtmKrw: number
  totalUsedCashKrw: number
  totalShortfallKrw: number
  perDebt: Map<string, { matchedKrw: number; shortfallKrw: number }>
}

/**
 * 만기순 워터폴(시계열 사다리) 매칭:
 * 가까운 부채부터 만기 이내 원화 만기보유채권 우선 배정 → 부족분 현금 배정 → 잔여 풀 이월
 */
function runMaturityWaterfallMatching(
  debts: WaterfallDebtNeed[],
  eligibleHtmLots: EligibleHtmBondLot[],
  totalCashKrw: number
): WaterfallMatchResult {
  const sortedDebts = [...debts].sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))
  const sortedLots = [...eligibleHtmLots].sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))

  let availHtm = 0
  let availCash = Math.max(0, Math.round(totalCashKrw))
  let lotIdx = 0

  let totalMatchedKrw = 0
  let totalUsedHtmKrw = 0
  let totalUsedCashKrw = 0
  let totalShortfallKrw = 0
  const perDebt = new Map<string, { matchedKrw: number; shortfallKrw: number }>()

  for (const d of sortedDebts) {
    const need = Math.max(0, Math.round(d.needKrw))
    while (lotIdx < sortedLots.length && sortedLots[lotIdx].maturityDate <= d.maturityDate) {
      availHtm += Math.max(0, Math.round(sortedLots[lotIdx].amountKrw))
      lotIdx += 1
    }

    const usedHtm = Math.min(need, availHtm)
    availHtm -= usedHtm
    const remNeed = need - usedHtm
    const usedCash = Math.min(remNeed, availCash)
    availCash -= usedCash

    const matchedKrw = usedHtm + usedCash
    const shortfallKrw = need - matchedKrw

    totalMatchedKrw += matchedKrw
    totalUsedHtmKrw += usedHtm
    totalUsedCashKrw += usedCash
    totalShortfallKrw += shortfallKrw
    perDebt.set(d.id, { matchedKrw, shortfallKrw })
  }

  return {
    totalMatchedKrw,
    totalUsedHtmKrw,
    totalUsedCashKrw,
    totalShortfallKrw,
    perDebt,
  }
}

/**
 * LDI Carve-Out: 총자산 보유액에서 실제 격리 완료된 버퍼 B_carved를
 * 원화 만기보유채권 → 원화 현금성자산 순으로 차감해 순수 투자자산 기준 금액·비중 산출
 */
export function computeCarveOutInvestmentAmounts(
  currentAmounts: Weights9,
  krwBufferBreakdown: { totalHtmBondKrw: number; totalCashKrw: number; totalBufferKrw: number },
  targetBufferKrw: number,
  carveOutEnabled: boolean,
  waterfallMatch?: { totalMatchedKrw: number; htmMatchedKrw: number; cashMatchedKrw: number }
): CarveOutInvestmentResult {
  const carvedBufferKrw = carveOutEnabled
    ? waterfallMatch
      ? Math.min(
          Math.max(0, Math.round(krwBufferBreakdown.totalBufferKrw)),
          Math.max(0, Math.round(waterfallMatch.totalMatchedKrw))
        )
      : Math.min(
          Math.max(0, Math.round(krwBufferBreakdown.totalBufferKrw)),
          Math.max(0, Math.round(targetBufferKrw))
        )
    : 0

  const currentAmountsInv: Weights9 = { ...currentAmounts }
  let deductedHtmKrw = 0
  let deductedCashKrw = 0

  if (carvedBufferKrw > 0) {
    const htmCap = waterfallMatch
      ? Math.max(0, Math.round(waterfallMatch.htmMatchedKrw))
      : Math.max(0, krwBufferBreakdown.totalHtmBondKrw)
    const maxDeductHtm = Math.min(Math.max(0, currentAmountsInv.만기보유채권), htmCap)
    deductedHtmKrw = Math.min(carvedBufferKrw, maxDeductHtm)
    currentAmountsInv.만기보유채권 = Math.max(0, currentAmountsInv.만기보유채권 - deductedHtmKrw)

    const rem = carvedBufferKrw - deductedHtmKrw
    const maxDeductCash = Math.min(
      Math.max(0, currentAmountsInv.현금성자산),
      Math.max(0, krwBufferBreakdown.totalCashKrw)
    )
    deductedCashKrw = Math.min(rem, maxDeductCash)
    currentAmountsInv.현금성자산 = Math.max(0, currentAmountsInv.현금성자산 - deductedCashKrw)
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
    deductedHtmKrw,
    deductedCashKrw,
    pureInvestmentAssetsActualKrw,
    currentAmountsInv,
    currentWeightsInv,
  }
}

/**
 * 보유종목별 LDI Carve-Out 차감 후 순수 투자평가액(invEvalKrw) 산출
 * - 만기 오름차순 eligibleHtmLots 우선 차감 (lot 미매칭 잔여는 비연금 원화 만기보유채권에서 순차 차감)
 * - deductedCashKrw는 비연금 원화 현금성자산에서 순차 차감
 */
export function computeCarveOutHoldingInvAmounts(params: {
  holdings: HoldingLike[]
  eligibleHtmLots?: EligibleHtmBondLot[]
  nonPensionMortgageAccounts?: string[]
  deductedHtmKrw: number
  deductedCashKrw: number
}): { invEvalKrw: number[]; pureInvestmentAssetsKrw: number } {
  const {
    holdings,
    eligibleHtmLots = [],
    nonPensionMortgageAccounts = [],
    deductedHtmKrw,
    deductedCashKrw,
  } = params

  const invEvalKrw = holdings.map((h) => Math.max(0, Number(h.평가금액) || 0))
  const nonPensionSet = new Set<string>(nonPensionMortgageAccounts)
  const isNonPensionAcct = (acct: string) =>
    nonPensionSet.size === 0 ? true : nonPensionSet.has(acct)

  // 1. Deduct HTM bond buffer in maturity-ascending lot order
  let remHtm = Math.max(0, Math.round(deductedHtmKrw))
  if (remHtm > 0) {
    const sortedLots = [...eligibleHtmLots].sort((a, b) =>
      a.maturityDate.localeCompare(b.maturityDate)
    )
    for (const lot of sortedLots) {
      if (remHtm <= 0) break
      let lotRem = Math.max(0, Math.round(lot.amountKrw))
      for (let i = 0; i < holdings.length && remHtm > 0 && lotRem > 0; i++) {
        const h = holdings[i]
        if (
          h.계좌 === lot.account &&
          h.종목코드 === lot.tickerCode &&
          h.자산군 === '채권' &&
          h.세부자산군 === '만기보유' &&
          (h.통화 || '원화') === '원화' &&
          invEvalKrw[i] > 0
        ) {
          const take = Math.min(invEvalKrw[i], lotRem, remHtm)
          invEvalKrw[i] -= take
          lotRem -= take
          remHtm -= take
        }
      }
    }
    // Fallback for aggregated/synthetic lots or residual HTM deduction
    if (remHtm > 0) {
      for (let i = 0; i < holdings.length && remHtm > 0; i++) {
        const h = holdings[i]
        if (
          isNonPensionAcct(h.계좌) &&
          h.자산군 === '채권' &&
          h.세부자산군 === '만기보유' &&
          (h.통화 || '원화') === '원화' &&
          invEvalKrw[i] > 0
        ) {
          const take = Math.min(invEvalKrw[i], remHtm)
          invEvalKrw[i] -= take
          remHtm -= take
        }
      }
    }
  }

  // 2. Deduct cash buffer from eligible non-pension KRW cash holdings
  let remCash = Math.max(0, Math.round(deductedCashKrw))
  if (remCash > 0) {
    for (let i = 0; i < holdings.length && remCash > 0; i++) {
      const h = holdings[i]
      if (
        isNonPensionAcct(h.계좌) &&
        h.자산군 === '현금성' &&
        (h.통화 || '원화') === '원화' &&
        invEvalKrw[i] > 0
      ) {
        const take = Math.min(invEvalKrw[i], remCash)
        invEvalKrw[i] -= take
        remCash -= take
      }
    }
    // Fallback if non-pension set mismatch left residual cash deduction
    if (remCash > 0) {
      for (let i = 0; i < holdings.length && remCash > 0; i++) {
        const h = holdings[i]
        if (h.자산군 === '현금성' && (h.통화 || '원화') === '원화' && invEvalKrw[i] > 0) {
          const take = Math.min(invEvalKrw[i], remCash)
          invEvalKrw[i] -= take
          remCash -= take
        }
      }
    }
  }

  const pureInvestmentAssetsKrw = invEvalKrw.reduce((acc, v) => acc + Math.max(0, v), 0)
  return { invEvalKrw, pureInvestmentAssetsKrw }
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

/**
 * Generalized maturity-debt matching tracker with KRW-only buffer, maturity waterfall matching & glide-path ramp-up.
 * Returns hasMaturityDebt=false and targetFloorNowKrw=0 when no liability has repay_at_maturity=true.
 */
export function computeMaturityDebtTracker(
  accountAllocation: AccountAllocationLike[],
  liabilities: LiabilityWithSummary[],
  schedules: AlmCashflowScheduleRow[],
  nonPensionMortgageAccounts: string[],
  asOfDateStr = new Date().toISOString().slice(0, 10),
  holdings?: HoldingLike[],
  policyRaw?: Partial<MaturityBufferPolicy> | null,
  bondMaturityMap?: Record<string, string>
): MaturityDebtTracker {
  const policy = normalizeMaturityBufferPolicy(policyRaw)
  const maturityLiabilities = liabilities.filter(
    (l) => l.repay_at_maturity && (Number(l.current_principal_krw) || 0) > 0
  )

  const [curY, curM] = asOfDateStr.split('-').map((n) => parseInt(n, 10) || 0)

  const baseDebts: MaturityDebtItem[] = maturityLiabilities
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
        matchedNowKrw: 0,
        shortfallNowKrw: 0,
        matchedFinalKrw: 0,
        shortfallFinalKrw: 0,
      }
    })
    .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))

  const nonPensionBaseDebts = baseDebts.filter((d) => d.nonPensionOnly)
  const farthestNonPensionDebtDate =
    nonPensionBaseDebts[nonPensionBaseDebts.length - 1]?.maturityDate ?? null

  let accountBreakdown: MortgageAccountBreakdown[]
  let currentBufferKrw: number
  let totalHtmBondKrw: number
  let totalCashKrw: number
  let totalExcludedHtmBondKrw = 0
  let excludedHtmBonds: ExcludedHtmBondItem[] = []
  let eligibleHtmLots: EligibleHtmBondLot[] = []
  let eligibleHtmByAccountSub: Record<string, number> = {}
  let ineligibleHtmByAccountSub: Record<string, number> = {}

  if (holdings !== undefined) {
    const krwRes = computeNonPensionKrwBufferFromHoldings(holdings, nonPensionMortgageAccounts, {
      bondMaturityMap,
      maxDebtMaturityDate: farthestNonPensionDebtDate,
      enforceMaturityFilter: nonPensionBaseDebts.length > 0,
    })
    accountBreakdown = krwRes.accountBreakdown
    currentBufferKrw = krwRes.totalBufferKrw
    totalHtmBondKrw = krwRes.totalHtmBondKrw
    totalCashKrw = krwRes.totalCashKrw
    totalExcludedHtmBondKrw = krwRes.totalExcludedHtmBondKrw
    excludedHtmBonds = krwRes.excludedHtmBonds
    eligibleHtmLots = krwRes.eligibleHtmLots
    eligibleHtmByAccountSub = krwRes.eligibleHtmByAccountSub
    ineligibleHtmByAccountSub = krwRes.ineligibleHtmByAccountSub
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
        const v = Math.round(Number(found?.[acct] ?? 0) || 0)
        htmBondKrw += v
        if (v > 0) {
          eligibleHtmByAccountSub[`${sub.자산군}_${sub.세부자산군}_${sub.세부자산군2}_${acct}`] = v
        }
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
        excludedHtmBondKrw: 0,
      }
    })
    totalHtmBondKrw = accountBreakdown.reduce((acc, b) => acc + b.htmBondKrw, 0)
    totalCashKrw = accountBreakdown.reduce((acc, b) => acc + b.cashKrw, 0)
    currentBufferKrw = totalHtmBondKrw + totalCashKrw
    if (totalHtmBondKrw > 0) {
      eligibleHtmLots = [
        {
          account: nonPensionMortgageAccounts[0] ?? '한투',
          tickerCode: 'AGG_HTM',
          name: '원화 만기보유채권',
          subClass2: '안전자산',
          amountKrw: totalHtmBondKrw,
          maturityDate: '0000-01-01',
        },
      ]
    }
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
      matchedTargetBufferKrw: 0,
      matchedTargetHtmKrw: 0,
      matchedTargetCashKrw: 0,
      totalExcludedHtmBondKrw,
      excludedHtmBonds,
      eligibleHtmLots,
      eligibleHtmByAccountSub,
      ineligibleHtmByAccountSub,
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

  const wfNow = runMaturityWaterfallMatching(
    nonPensionBaseDebts.map((d) => ({
      id: d.id,
      maturityDate: d.maturityDate,
      needKrw: d.targetBufferNowKrw,
    })),
    eligibleHtmLots,
    totalCashKrw
  )
  const wfFinal = runMaturityWaterfallMatching(
    nonPensionBaseDebts.map((d) => ({
      id: d.id,
      maturityDate: d.maturityDate,
      needKrw: d.principalKrw,
    })),
    eligibleHtmLots,
    totalCashKrw
  )

  const debts: MaturityDebtItem[] = baseDebts.map((d) => {
    if (!d.nonPensionOnly) return d
    const nowRes = wfNow.perDebt.get(d.id)
    const finRes = wfFinal.perDebt.get(d.id)
    return {
      ...d,
      matchedNowKrw: nowRes?.matchedKrw ?? 0,
      shortfallNowKrw: nowRes?.shortfallKrw ?? 0,
      matchedFinalKrw: finRes?.matchedKrw ?? 0,
      shortfallFinalKrw: finRes?.shortfallKrw ?? 0,
    }
  })

  const totalMaturityDebtKrw = debts.reduce((acc, d) => acc + d.principalKrw, 0)
  const nonPensionDebts = debts.filter((d) => d.nonPensionOnly)
  const finalMaturityDebtKrw = nonPensionDebts.reduce((acc, d) => acc + d.principalKrw, 0)
  const targetFloorNowKrw = nonPensionDebts.reduce((acc, d) => acc + d.targetBufferNowKrw, 0)
  const weightedGlideAlphaPct =
    finalMaturityDebtKrw > 0
      ? Number(((targetFloorNowKrw / finalMaturityDebtKrw) * 100).toFixed(1))
      : 0

  const shortfallKrw = wfNow.totalShortfallKrw
  const matchedTargetBufferKrw = wfNow.totalMatchedKrw
  const matchedTargetHtmKrw = wfNow.totalUsedHtmKrw
  const matchedTargetCashKrw = wfNow.totalUsedCashKrw
  const coveragePct =
    targetFloorNowKrw > 0
      ? shortfallKrw === 0
        ? Number(((currentBufferKrw / targetFloorNowKrw) * 100).toFixed(1))
        : Number(((matchedTargetBufferKrw / targetFloorNowKrw) * 100).toFixed(1))
      : 100

  const finalShortfallKrw = wfFinal.totalShortfallKrw
  const finalCoveragePct =
    finalMaturityDebtKrw > 0
      ? finalShortfallKrw === 0
        ? Number(((currentBufferKrw / finalMaturityDebtKrw) * 100).toFixed(1))
        : Number(((wfFinal.totalMatchedKrw / finalMaturityDebtKrw) * 100).toFixed(1))
      : 100

  const nearestMaturityDate = debts[0]?.maturityDate ?? null
  const farthestMaturityDate = debts[debts.length - 1]?.maturityDate ?? null
  const primaryMonthsRemaining =
    nonPensionDebts[0]?.monthsRemaining ?? debts[0]?.monthsRemaining ?? 1
  const maxMonthsHorizon = Math.min(
    60,
    Math.max(...debts.map((d) => d.monthsRemaining), 12)
  )
  const firstShortfallDebt = nonPensionDebts.find((d) => d.shortfallNowKrw > 0)
  const paceMonths = Math.max(1, firstShortfallDebt?.monthsRemaining ?? primaryMonthsRemaining)
  const requiredMonthlyPaceKrw = Math.ceil(shortfallKrw / paceMonths)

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
    matchedTargetBufferKrw,
    matchedTargetHtmKrw,
    matchedTargetCashKrw,
    totalExcludedHtmBondKrw,
    excludedHtmBonds,
    eligibleHtmLots,
    eligibleHtmByAccountSub,
    ineligibleHtmByAccountSub,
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
