import {
  AccountAllocationLike,
  AlmCashflowScheduleRow,
  AlmConfigRow,
  AlmLiability,
  ExpandedCashflowEvent,
  MAJOR_9_ASSETS,
  NON_PENSION_MORTGAGE_ACCOUNTS,
} from './alm-tpa-types'

export interface HouseholdBalanceSheet {
  totalAssetsKrw: number
  investmentDebtKrw: number
  maturityDebtKrw: number
  nonPensionMaturityDebtKrw: number
  totalDebtKrw: number
  netInvestmentCapitalKrw: number
  netFinancialWorthKrw: number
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

export interface MaturityDebtItem {
  id: string
  title: string
  principalKrw: number
  maturityDate: string
  nonPensionOnly: boolean
  monthsRemaining: number
}

export interface MaturityDebtTrajectoryPoint {
  month: string
  projectedBufferKrw: number
  targetFloorKrw: number
}

export interface MaturityDebtTracker {
  hasMaturityDebt: boolean
  debts: MaturityDebtItem[]
  targetFloorKrw: number
  totalMaturityDebtKrw: number
  nearestMaturityDate: string | null
  farthestMaturityDate: string | null
  currentBufferKrw: number
  shortfallKrw: number
  coveragePct: number
  monthsRemaining: number
  requiredMonthlyPaceKrw: number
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

const DEFAULT_ALM_LIABILITIES: AlmLiability[] = [
  {
    id: 'parents_loan',
    title: '부모님 차입 투자자금',
    principal_krw: 120_000_000,
    annual_rate_pct: 3.25,
    rate_type: 'floating_deposit',
    start_date: '2024-01-01',
    maturity_date: null,
    repay_at_maturity: false,
    non_pension_only: false,
  },
]

function clampDayInMonth(year: number, month1Based: number, day: number): string {
  const maxDay = new Date(year, month1Based, 0).getDate()
  const clamped = Math.min(Math.max(1, day), maxDay)
  return `${year}-${String(month1Based).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`
}

function parseYmd(dateStr: string): [number, number, number] {
  const [y, m, d] = dateStr.slice(0, 10).split('-').map((n) => parseInt(n, 10) || 1)
  return [y, m, d]
}

/**
 * Expand active alm_cashflow_schedules into dated cashflow events within [fromDateStr, toDateStr].
 * Used consistently across 1Y trend, monthly projections, and dashboard 30-day schedule.
 */
export function expandCashflowSchedulesToEvents(
  schedules: AlmCashflowScheduleRow[],
  fromDateStr: string,
  toDateStr: string
): ExpandedCashflowEvent[] {
  const fromKey = fromDateStr.slice(0, 10)
  const toKey = toDateStr.slice(0, 10)
  if (fromKey > toKey) return []

  const [fromY, fromM] = parseYmd(fromKey)
  const [toY, toM] = parseYmd(toKey)
  const events: ExpandedCashflowEvent[] = []

  for (const s of schedules) {
    if (!s.is_active) continue
    const sStart = (s.start_date || '').slice(0, 10)
    if (!sStart) continue
    const sEnd = s.end_date ? s.end_date.slice(0, 10) : '9999-12-31'

    const winStart = sStart > fromKey ? sStart : fromKey
    const winEnd = sEnd < toKey ? sEnd : toKey
    if (winStart > winEnd) continue

    const [startY, startM, startD] = parseYmd(sStart)
    const baseAmt = Number(s.amount_krw) || 0
    if (baseAmt === 0) continue
    const growthPct = Number(s.growth_rate_pct) || 0

    const pushIfInWindow = (dt: string, year: number) => {
      if (dt < winStart || dt > winEnd) return
      const yearsActive = Math.max(0, year - startY)
      const factor = yearsActive > 0 && growthPct !== 0 ? Math.pow(1 + growthPct / 100, yearsActive) : 1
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
      pushIfInWindow(sStart, startY)
    } else if (s.cadence === 'monthly') {
      let y = fromY
      let m = fromM
      while (y < toY || (y === toY && m <= toM)) {
        pushIfInWindow(clampDayInMonth(y, m, startD), y)
        m += 1
        if (m > 12) {
          m = 1
          y += 1
        }
      }
    } else {
      const targetMonth =
        s.cadence === 'annual_jan' ? 1 : s.cadence === 'annual_dec' ? 12 : startM
      for (let y = fromY; y <= toY; y++) {
        pushIfInWindow(clampDayInMonth(y, targetMonth, startD), y)
      }
    }
  }

  events.sort((a, b) => a.date.localeCompare(b.date) || a.scheduleId - b.scheduleId)
  return events
}

export function computeHouseholdBalanceSheet(
  totalFinancialAssetsKrw: number,
  almConfig: AlmConfigRow | null,
  annualDividendInterestKrw = 8_790_000,
  asOfYear = new Date().getFullYear()
): HouseholdBalanceSheet {
  const liabilities = almConfig ? almConfig.liabilities : DEFAULT_ALM_LIABILITIES

  let investmentDebtKrw = 0
  let maturityDebtKrw = 0
  let nonPensionMaturityDebtKrw = 0
  let annualInterestOutflowKrw = 0

  for (const l of liabilities) {
    const principal = Number(l.principal_krw) || 0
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
  const netInvestmentCapitalKrw = totalAssetsKrw - investmentDebtKrw
  const netFinancialWorthKrw = totalAssetsKrw - totalDebtKrw
  const leverageRatio =
    netInvestmentCapitalKrw > 0
      ? Number((totalAssetsKrw / netInvestmentCapitalKrw).toFixed(2))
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
    leverageRatio,
    annualInterestOutflowKrw,
    annualDividendInterestKrw,
    icr,
    currentAge,
  }
}

/**
 * Generalized maturity-debt matching tracker.
 * Returns hasMaturityDebt=false and targetFloorKrw=0 when no liability has repay_at_maturity=true.
 */
export function computeMaturityDebtTracker(
  accountAllocation: AccountAllocationLike[],
  almConfig: AlmConfigRow | null,
  schedules: AlmCashflowScheduleRow[],
  asOfDateStr = new Date().toISOString().slice(0, 10)
): MaturityDebtTracker {
  const liabilities = almConfig ? almConfig.liabilities : DEFAULT_ALM_LIABILITIES
  const maturityLiabilities = liabilities.filter(
    (l) => l.repay_at_maturity && (Number(l.principal_krw) || 0) > 0
  )

  const htmMajor = MAJOR_9_ASSETS.find((m) => m.key === '만기보유채권')!
  const cashMajor = MAJOR_9_ASSETS.find((m) => m.key === '현금성자산')!

  const accountBreakdown: MortgageAccountBreakdown[] = NON_PENSION_MORTGAGE_ACCOUNTS.map(
    (acct) => {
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
    }
  )

  const currentBufferKrw = accountBreakdown.reduce((acc, b) => acc + b.totalBufferKrw, 0)

  if (maturityLiabilities.length === 0) {
    return {
      hasMaturityDebt: false,
      debts: [],
      targetFloorKrw: 0,
      totalMaturityDebtKrw: 0,
      nearestMaturityDate: null,
      farthestMaturityDate: null,
      currentBufferKrw,
      shortfallKrw: 0,
      coveragePct: 100,
      monthsRemaining: 0,
      requiredMonthlyPaceKrw: 0,
      accountBreakdown,
      trajectory: [],
    }
  }

  const [curY, curM] = asOfDateStr.split('-').map((n) => parseInt(n, 10) || 0)

  const debts: MaturityDebtItem[] = maturityLiabilities
    .map((l) => {
      const matDate = (l.maturity_date || `${curY + 3}-12-31`).slice(0, 10)
      const [matY, matM] = matDate.split('-').map((n) => parseInt(n, 10) || 0)
      const monthsRem = Math.max(1, (matY - curY) * 12 + (matM - curM))
      return {
        id: l.id,
        title: l.title,
        principalKrw: Math.round(Number(l.principal_krw) || 0),
        maturityDate: matDate,
        nonPensionOnly: Boolean(l.non_pension_only),
        monthsRemaining: monthsRem,
      }
    })
    .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))

  const totalMaturityDebtKrw = debts.reduce((acc, d) => acc + d.principalKrw, 0)
  const nonPensionDebts = debts.filter((d) => d.nonPensionOnly)
  const targetFloorKrw = nonPensionDebts.reduce((acc, d) => acc + d.principalKrw, 0)
  const shortfallKrw = Math.max(0, targetFloorKrw - currentBufferKrw)
  const coveragePct =
    targetFloorKrw > 0 ? Number(((currentBufferKrw / targetFloorKrw) * 100).toFixed(1)) : 100

  const nearestMaturityDate = debts[0]?.maturityDate ?? null
  const farthestMaturityDate = debts[debts.length - 1]?.maturityDate ?? null
  const primaryMonthsRemaining =
    nonPensionDebts[0]?.monthsRemaining ?? debts[0]?.monthsRemaining ?? 1
  const maxMonthsHorizon = Math.min(
    60,
    Math.max(...debts.map((d) => d.monthsRemaining), 12)
  )
  const requiredMonthlyPaceKrw = Math.ceil(shortfallKrw / Math.max(1, primaryMonthsRemaining))

  const nonPensionAccountSet = new Set<string>(NON_PENSION_MORTGAGE_ACCOUNTS)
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
    const remainingFloorAtYm = nonPensionDebts
      .filter((d) => d.maturityDate.slice(0, 7) >= ym)
      .reduce((acc, d) => acc + d.principalKrw, 0)
    trajectory.push({
      month: ym,
      projectedBufferKrw: Math.round(running),
      targetFloorKrw: remainingFloorAtYm,
    })
    running = running * (1 + 0.032 / 12) + monthlyNonPensionSaving
  }

  return {
    hasMaturityDebt: true,
    debts,
    targetFloorKrw,
    totalMaturityDebtKrw,
    nearestMaturityDate,
    farthestMaturityDate,
    currentBufferKrw,
    shortfallKrw,
    coveragePct,
    monthsRemaining: primaryMonthsRemaining,
    requiredMonthlyPaceKrw,
    accountBreakdown,
    trajectory,
  }
}

export function findUnmatchedMaturityDebts(
  almConfig: AlmConfigRow | null,
  schedules: AlmCashflowScheduleRow[]
): AlmLiability[] {
  const liabilities = almConfig ? almConfig.liabilities : DEFAULT_ALM_LIABILITIES
  return liabilities.filter((l) => {
    if (!l.repay_at_maturity || (Number(l.principal_krw) || 0) <= 0) return false
    const matYear = l.maturity_date ? parseInt(l.maturity_date.slice(0, 4), 10) : null
    const hasMatch = schedules.some((s) => {
      if (!s.is_active || s.flow_type !== 'debt_principal' || Number(s.amount_krw) >= 0) {
        return false
      }
      if (!matYear) return true
      const sy = parseInt(s.start_date.slice(0, 4), 10)
      const ey = s.end_date ? parseInt(s.end_date.slice(0, 4), 10) : sy
      return matYear >= sy && matYear <= ey
    })
    return !hasMatch
  })
}

export function getGlidePathEquityPct(age: number, almConfig: AlmConfigRow | null): number {
  const stages = almConfig?.glide_path ?? []
  for (const st of stages) {
    if (age >= st.age_start && age <= st.age_end) {
      if (st.annual_step_pct && st.annual_step_pct < 0) {
        const yearsIn = age - st.age_start + 1
        return Math.max(st.equity_ref_pct, Number((75 + yearsIn * st.annual_step_pct).toFixed(1)))
      }
      return st.equity_ref_pct
    }
  }
  if (age < 55) return 75.0
  if (age <= 62) return Math.max(60.0, 75.0 - (age - 54) * 2.0)
  return 57.5
}

export function projectAlm30Years(params: {
  currentTotalAssetsKrw: number
  almConfig: AlmConfigRow | null
  schedules: AlmCashflowScheduleRow[]
  startYear?: number
  horizonYears?: number
  baseReturnPct?: number
  pessimisticReturnPct?: number
  optimisticReturnPct?: number
}): AlmProjectionYearPoint[] {
  const startYear = params.startYear ?? new Date().getFullYear()
  const horizonYears = params.horizonYears ?? 30
  const birthYear = params.almConfig?.birth_year ?? 1985
  const baseR = (params.baseReturnPct ?? 6.5) / 100
  const pessR = (params.pessimisticReturnPct ?? 4.0) / 100
  const optR = (params.optimisticReturnPct ?? 8.5) / 100

  const liabilities = params.almConfig ? params.almConfig.liabilities : DEFAULT_ALM_LIABILITIES
  const longTermDebtKrw = liabilities
    .filter((l) => !l.repay_at_maturity)
    .reduce((acc, l) => acc + (Number(l.principal_krw) || 0), 0)

  const unmatchedSet = new Set(
    findUnmatchedMaturityDebts(params.almConfig, params.schedules).map((d) => d.id)
  )
  const maturityDebts = liabilities
    .filter((l) => l.repay_at_maturity && (Number(l.principal_krw) || 0) > 0)
    .map((l) => ({
      id: l.id,
      principalKrw: Number(l.principal_krw) || 0,
      matYear: l.maturity_date ? parseInt(l.maturity_date.slice(0, 4), 10) : 9999,
      hasMatchedSchedule: !unmatchedSet.has(l.id),
    }))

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
    const events: string[] = []

    if (offset > 0) {
      for (const s of params.schedules) {
        if (!s.is_active) continue
        const sStartY = parseInt(s.start_date.slice(0, 4), 10)
        const sStartM = parseInt(s.start_date.slice(5, 7), 10) || 1
        const sEndY = s.end_date ? parseInt(s.end_date.slice(0, 4), 10) : 9999
        const sEndM = s.end_date ? parseInt(s.end_date.slice(5, 7), 10) || 12 : 12
        if (year < sStartY || year > sEndY) continue

        if (s.cadence === 'one_off') {
          if (year !== sStartY) continue
          const amt = Number(s.amount_krw) || 0
          if (amt >= 0) inflowKrw += amt
          else outflowKrw += Math.abs(amt)
          events.push(s.title)
        } else {
          const yearsActive = Math.max(0, year - sStartY)
          const growthFactor = Math.pow(1 + (Number(s.growth_rate_pct) || 0) / 100, yearsActive)
          let annualMultiplier = 1
          if (s.cadence === 'monthly') {
            if (year === sStartY && year === sEndY) annualMultiplier = Math.max(1, sEndM - sStartM + 1)
            else if (year === sStartY) annualMultiplier = 13 - sStartM
            else if (year === sEndY) annualMultiplier = sEndM
            else annualMultiplier = 12
          }
          const amt = (Number(s.amount_krw) || 0) * annualMultiplier * growthFactor
          if (amt >= 0) inflowKrw += amt
          else outflowKrw += Math.abs(amt)
        }
      }

      const netCf = inflowKrw - outflowKrw
      const eqScale = targetEquityPct / 75.0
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
      events,
    })
  }

  return points
}
