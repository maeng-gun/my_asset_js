export interface TotalProfitYearRow {
  연도: string
  평잔?: number | null
  총손익?: number | null
  총수익률?: number | null
  장부금액?: number | null
  평가금액?: number | null
}

export interface StitchedReturnInputRow {
  기준일: string
  평가금액: number
  총손익?: number | null
  총수익률?: number | null
}

export interface StitchedSeriesPoint {
  date: string
  cumPct: number
  dailyReturn: number
  wealth: number
  ddPct: number | null
  isInterpolated: boolean
  evalKrw: number | null
}

export interface PeriodMwrSummary {
  periodTwrPct: number
  periodMwrPct: number
  periodTotalProfitKrw: number
  periodWeightedCapitalKrw: number
  behaviorGapPct: number
  hasInterpolatedRange: boolean
  interpolatedUntil: string | null
  actualStartDate: string
  actualOnlyMetrics: {
    startDate: string | null
    tradingDays: number
    volatilityPct: number
    mddPct: number
  }
}

export function detectActualDailyStartDate(returnRows: StitchedReturnInputRow[]): string {
  const yearNonZeroCounts = new Map<string, number>()
  const yearFirstDate = new Map<string, string>()

  const sorted = [...returnRows]
    .map((r) => ({ ...r, 기준일: String(r.기준일).slice(0, 10) }))
    .sort((a, b) => a.기준일.localeCompare(b.기준일))

  for (const r of sorted) {
    const y = r.기준일.slice(0, 4)
    if (!yearFirstDate.has(y)) {
      yearFirstDate.set(y, r.기준일)
    }
    const profit = r.총손익 !== null && r.총손익 !== undefined ? Number(r.총손익) : 0
    if (Number.isFinite(profit) && Math.abs(profit) > 1e-6) {
      yearNonZeroCounts.set(y, (yearNonZeroCounts.get(y) ?? 0) + 1)
    }
  }

  const years = Array.from(yearNonZeroCounts.keys()).sort()
  for (const y of years) {
    if ((yearNonZeroCounts.get(y) ?? 0) >= 2) {
      return `${y}-01-01`
    }
  }

  return '2026-01-01'
}

export function getInterpolatedYearDates(year: number): string[] {
  const dates: string[] = []
  const d = new Date(Date.UTC(year, 0, 1))
  const end = new Date(Date.UTC(year, 11, 31))

  while (d <= end) {
    const day = d.getUTCDay()
    const iso = d.toISOString().slice(0, 10)
    // Include Mon-Fri weekdays, plus Jan 1 (for year start anchor) and Dec 31 (for year end anchor)
    if ((day >= 1 && day <= 5) || iso === `${year}-01-01` || iso === `${year}-12-31`) {
      dates.push(iso)
    }
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return dates
}

export function buildStitchedTotalPortfolioSeries(input: {
  returnRows: StitchedReturnInputRow[]
  totalProfitRows: TotalProfitYearRow[]
  startDate: string
  endDate: string
}): {
  series: StitchedSeriesPoint[]
  actualStartDate: string
  hasInterpolatedRange: boolean
  interpolatedUntil: string | null
} {
  const normalizedReturns = [...input.returnRows]
    .map((r) => ({
      기준일: String(r.기준일).slice(0, 10),
      평가금액: Number(r.평가금액) || 0,
      총손익: r.총손익 !== null && r.총손익 !== undefined ? Number(r.총손익) : null,
      총수익률: r.총수익률 !== null && r.총수익률 !== undefined ? Number(r.총수익률) : null,
    }))
    .sort((a, b) => a.기준일.localeCompare(b.기준일))

  const actualStartDate = detectActualDailyStartDate(normalizedReturns)
  const actualStartYear = Number(actualStartDate.slice(0, 4))

  const tpMap = new Map<number, TotalProfitYearRow>()
  for (const tp of input.totalProfitRows) {
    const y = Number(tp.연도)
    if (Number.isFinite(y)) tpMap.set(y, tp)
  }

  // Determine earliest interpolated year available >= 2024 (or from startDate)
  const minTpYear = Array.from(tpMap.keys())
    .filter((y) => y >= 2024 && y < actualStartYear)
    .sort((a, b) => a - b)[0]

  const timeline: Array<{
    date: string
    dailyReturn: number
    wealth: number
    isInterpolated: boolean
    evalKrw: number | null
  }> = []

  let wealth = 1.0

  // 1. Geometric interpolation for pre-actual years (e.g. 2024, 2025)
  if (minTpYear !== undefined) {
    for (let y = minTpYear; y < actualStartYear; y++) {
      const tp = tpMap.get(y)
      const annualRet = tp && tp.총수익률 !== null && tp.총수익률 !== undefined ? Number(tp.총수익률) / 100 : 0
      const datesY = getInterpolatedYearDates(y)
      if (datesY.length === 0) continue

      const isVeryFirstYear = timeline.length === 0
      const compoundSteps = isVeryFirstYear ? Math.max(1, datesY.length - 1) : datesY.length
      const dailyRate = Math.pow(1 + annualRet, 1 / compoundSteps) - 1

      for (let i = 0; i < datesY.length; i++) {
        const dt = datesY[i]
        if (dt >= actualStartDate) break
        if (isVeryFirstYear && i === 0) {
          timeline.push({
            date: dt,
            dailyReturn: 0,
            wealth,
            isInterpolated: true,
            evalKrw: null,
          })
        } else {
          wealth = wealth * (1 + dailyRate)
          timeline.push({
            date: dt,
            dailyReturn: dailyRate,
            wealth,
            isInterpolated: true,
            evalKrw: tp && i === datesY.length - 1 && tp.평가금액 ? Number(tp.평가금액) : null,
          })
        }
      }
    }
  }

  // 2. Chain actual daily TWR from actualStartDate onwards
  const anchorBeforeActual = [...normalizedReturns]
    .filter((r) => r.기준일 < actualStartDate && r.평가금액 > 0)
    .pop()

  const actualRows = normalizedReturns.filter(
    (r) => r.기준일 >= actualStartDate && (!input.endDate || r.기준일 <= input.endDate)
  )

  let prevEval = anchorBeforeActual?.평가금액 ?? 0
  let prevProfit = 0
  let prevActualDate = anchorBeforeActual?.기준일 ?? ''

  for (let i = 0; i < actualRows.length; i++) {
    const r = actualRows[i]
    const curProfit = r.총손익 ?? prevProfit
    const isNewYear = !prevActualDate || r.기준일.slice(0, 4) !== prevActualDate.slice(0, 4)

    let dailyRet = 0
    if (prevEval > 0) {
      const dailyProfit = isNewYear ? curProfit : curProfit - prevProfit
      dailyRet = dailyProfit / prevEval
    }

    // If there was no interpolated range before actualRows[0], day 0 starts at 0%
    if (timeline.length === 0 && i === 0) {
      dailyRet = 0
    } else {
      wealth = wealth * (1 + dailyRet)
    }

    timeline.push({
      date: r.기준일,
      dailyReturn: dailyRet,
      wealth,
      isInterpolated: false,
      evalKrw: r.평가금액,
    })

    prevProfit = curProfit
    prevEval = r.평가금액
    prevActualDate = r.기준일
  }

  // 3. Slice to [startDate, endDate] and rebase wealth to 0.00% at window start
  const sliced = timeline.filter(
    (p) => (!input.startDate || p.date >= input.startDate) && (!input.endDate || p.date <= input.endDate)
  )

  if (sliced.length === 0) {
    return {
      series: [],
      actualStartDate,
      hasInterpolatedRange: false,
      interpolatedUntil: null,
    }
  }

  const baseWealth = sliced[0].wealth || 1.0
  let actualMaxWealth = 0
  let hasInterpolatedRange = false
  let interpolatedUntil: string | null = null

  const series: StitchedSeriesPoint[] = sliced.map((p, idx) => {
    const rebasedWealth = p.wealth / baseWealth
    const cumPct = idx === 0 ? 0 : Number(((rebasedWealth - 1) * 100).toFixed(2))
    let ddPct: number | null = null

    if (p.isInterpolated) {
      hasInterpolatedRange = true
      interpolatedUntil = p.date
    } else {
      if (actualMaxWealth === 0 || rebasedWealth > actualMaxWealth) {
        actualMaxWealth = rebasedWealth
      }
      ddPct = actualMaxWealth > 0 ? Number((((rebasedWealth / actualMaxWealth) - 1) * 100).toFixed(2)) : 0
    }

    return {
      date: p.date,
      cumPct,
      dailyReturn: idx === 0 ? 0 : p.dailyReturn,
      wealth: rebasedWealth,
      ddPct,
      isInterpolated: p.isInterpolated,
      evalKrw: p.evalKrw,
    }
  })

  return {
    series,
    actualStartDate,
    hasInterpolatedRange,
    interpolatedUntil,
  }
}

export function computePeriodMwrSummary(input: {
  stitchedSeries: StitchedSeriesPoint[]
  returnRows: StitchedReturnInputRow[]
  totalProfitRows: TotalProfitYearRow[]
  startDate: string
  endDate: string
  actualStartDate: string
}): PeriodMwrSummary {
  const { stitchedSeries, totalProfitRows, actualStartDate } = input
  const actualStartYear = Number(actualStartDate.slice(0, 4))

  const effectiveStart = stitchedSeries[0]?.date ?? input.startDate
  const effectiveEnd = stitchedSeries[stitchedSeries.length - 1]?.date ?? input.endDate
  const periodTwrPct = stitchedSeries.length > 0 ? stitchedSeries[stitchedSeries.length - 1].cumPct : 0

  const startYear = Number(effectiveStart.slice(0, 4))
  const endYear = Number(effectiveEnd.slice(0, 4))

  const tpMap = new Map<number, TotalProfitYearRow>()
  for (const tp of totalProfitRows) {
    const y = Number(tp.연도)
    if (Number.isFinite(y)) tpMap.set(y, tp)
  }

  const normalizedReturns = [...input.returnRows]
    .map((r) => ({
      기준일: String(r.기준일).slice(0, 10),
      평가금액: Number(r.평가금액) || 0,
      총손익: r.총손익 !== null && r.총손익 !== undefined ? Number(r.총손익) : null,
    }))
    .sort((a, b) => a.기준일.localeCompare(b.기준일))

  let totalProfitKrw = 0
  let weightedCapitalSum = 0
  let totalDays = 0

  const dayDiff = (a: string, b: string) => {
    const ms = Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)
    return Math.max(1, Math.round(ms / 86400000) + 1)
  }

  for (let y = startYear; y <= endYear; y++) {
    const yStart = `${y}-01-01`
    const yEnd = `${y}-12-31`
    const segStart = effectiveStart > yStart ? effectiveStart : yStart
    const segEnd = effectiveEnd < yEnd ? effectiveEnd : yEnd
    if (segStart > segEnd) continue

    const daysInSeg = dayDiff(segStart, segEnd)
    const daysInFullYear = dayDiff(yStart, yEnd)
    const tp = tpMap.get(y)

    if (y < actualStartYear) {
      if (tp) {
        const annualProfit = Number(tp.총손익 ?? 0)
        const avgCap = Number(tp.평잔 ?? 0)
        const ratio = daysInSeg / daysInFullYear
        totalProfitKrw += annualProfit * ratio
        weightedCapitalSum += avgCap * daysInSeg
        totalDays += daysInSeg
      }
    } else {
      const yearRows = normalizedReturns.filter(
        (r) => r.기준일 >= segStart && r.기준일 <= segEnd
      )
      if (yearRows.length > 0) {
        const lastProfit = yearRows[yearRows.length - 1].총손익 ?? 0
        let baseProfit = 0
        if (segStart > yStart) {
          const prevRow = [...normalizedReturns]
            .filter((r) => r.기준일 >= yStart && r.기준일 < segStart)
            .pop()
          baseProfit = prevRow?.총손익 ?? 0
        }
        totalProfitKrw += lastProfit - baseProfit

        const avgEval =
          yearRows.reduce((acc, r) => acc + r.평가금액, 0) / Math.max(1, yearRows.length)
        const cap =
          segStart === yStart && tp && Number(tp.평잔) > 0 ? Number(tp.평잔) : avgEval
        weightedCapitalSum += cap * daysInSeg
        totalDays += daysInSeg
      }
    }
  }

  const periodWeightedCapitalKrw = totalDays > 0 ? Math.round(weightedCapitalSum / totalDays) : 0
  const periodTotalProfitKrw = Math.round(totalProfitKrw)
  const periodMwrPct =
    periodWeightedCapitalKrw > 0
      ? Number(((periodTotalProfitKrw / periodWeightedCapitalKrw) * 100).toFixed(2))
      : 0
  const behaviorGapPct = Number((periodMwrPct - periodTwrPct).toFixed(2))

  const actualPoints = stitchedSeries.filter((p) => !p.isInterpolated)
  const firstInterpolated = stitchedSeries.find((p) => p.isInterpolated)
  const lastInterpolated = [...stitchedSeries].reverse().find((p) => p.isInterpolated)

  let volatilityPct = 0
  let mddPct = 0
  if (actualPoints.length >= 2) {
    const rets = actualPoints.slice(1).map((p) => p.dailyReturn)
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length
    const variance =
      rets.reduce((acc, r) => acc + Math.pow(r - mean, 2), 0) / Math.max(1, rets.length - 1)
    volatilityPct = Number((Math.sqrt(variance) * Math.sqrt(252) * 100).toFixed(2))
    mddPct = Number(
      Math.min(0, ...actualPoints.map((p) => p.ddPct ?? 0)).toFixed(2)
    )
  }

  return {
    periodTwrPct: Number(periodTwrPct.toFixed(2)),
    periodMwrPct,
    periodTotalProfitKrw,
    periodWeightedCapitalKrw,
    behaviorGapPct,
    hasInterpolatedRange: Boolean(firstInterpolated),
    interpolatedUntil: lastInterpolated?.date ?? null,
    actualStartDate,
    actualOnlyMetrics: {
      startDate: actualPoints[0]?.date ?? null,
      tradingDays: actualPoints.length,
      volatilityPct,
      mddPct,
    },
  }
}
