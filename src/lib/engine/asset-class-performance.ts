/**
 * Pure 9-asset-class investment performance & Active Ref BM comparison helper.
 * Free of Next.js / server-only imports so it runs directly under Node `--experimental-strip-types`.
 */

export const INVESTMENT_ASSET_CLASSES = [
  '전체',
  '선진국',
  '국내',
  '신흥국',
  '귀금속',
  '원자재',
  '인컴자산',
  '만기보유채권',
  '시장형채권',
] as const

export type InvestmentAssetClassKey = (typeof INVESTMENT_ASSET_CLASSES)[number]
export type NonTotalAssetClassKey = Exclude<InvestmentAssetClassKey, '전체'>

export const DOMESTIC_EM_SPLIT_DATE = '2026-02-11'

export interface InvestmentReturnRowLike {
  기준일: string
  자산군: string
  세부자산군: string
  세부자산군2: string
  총손익: number
  평가금액: number
}

export interface InvestmentAssetClassDef {
  key: InvestmentAssetClassKey
  major9Key:
    | '선진국주식'
    | '국내주식'
    | '신흥국주식'
    | '귀금속'
    | '원자재'
    | '인컴자산'
    | '만기보유채권'
    | '시장형채권'
    | null
  label: string
}

export const INVESTMENT_ASSET_CLASS_DEFS: Record<
  InvestmentAssetClassKey,
  InvestmentAssetClassDef
> = {
  전체: { key: '전체', major9Key: null, label: '전체' },
  선진국: { key: '선진국', major9Key: '선진국주식', label: '선진국' },
  국내: { key: '국내', major9Key: '국내주식', label: '국내' },
  신흥국: { key: '신흥국', major9Key: '신흥국주식', label: '신흥국' },
  귀금속: { key: '귀금속', major9Key: '귀금속', label: '귀금속' },
  원자재: { key: '원자재', major9Key: '원자재', label: '원자재' },
  인컴자산: { key: '인컴자산', major9Key: '인컴자산', label: '인컴자산' },
  만기보유채권: { key: '만기보유채권', major9Key: '만기보유채권', label: '만기보유채권' },
  시장형채권: { key: '시장형채권', major9Key: '시장형채권', label: '시장형채권' },
}

function isBlankSub(v: string | null | undefined): boolean {
  const s = String(v ?? '').trim()
  return s === '' || s === '""'
}

export function matchesAssetClassRow(
  assetKey: NonTotalAssetClassKey,
  r: InvestmentReturnRowLike
): boolean {
  const c0 = String(r.자산군 ?? '').trim()
  const c1 = String(r.세부자산군 ?? '').trim()
  const c2 = String(r.세부자산군2 ?? '').trim()
  const blank2 = isBlankSub(c2)

  switch (assetKey) {
    case '선진국':
      return c0 === '주식' && c1 === '선진국' && blank2
    case '국내':
      return c0 === '주식' && c1 === '국내' && blank2
    case '신흥국':
      return c0 === '주식' && c1 === '신흥국' && blank2
    case '귀금속':
      return (
        (c0 === '대체자산' && c1 === '실물자산' && c2 === '귀금속') ||
        // Defensive fallback for un-backfilled dev environments
        (r.기준일 <= '2026-02-10' && c0 === '대체자산' && c1 === '실물자산' && c2 === '원자재')
      )
    case '원자재':
      if (r.기준일 <= '2026-02-10' && c0 === '대체자산' && c1 === '실물자산' && c2 === '원자재') {
        return false
      }
      return (
        (c0 === '대체자산' && c1 === '실물자산' && c2 === '원자재') ||
        // Defensive fallback for un-backfilled 2026-05-13 dev row
        (r.기준일 === '2026-05-13' && c0 === '대체자산' && c1 === '상품' && c2 === '원자재')
      )
    case '인컴자산':
      return c0 === '대체자산' && c1 === '인컴자산' && blank2
    case '만기보유채권':
      return (
        c0 === '채권' &&
        (c1 === '만기보유' ||
          // Defensive fallback for un-backfilled dev environments
          (r.기준일 <= '2026-02-10' && (c1 === '만기무위험' || c1 === '만기회사채'))) &&
        blank2
      )
    case '시장형채권':
      return (
        c0 === '채권' &&
        (c1 === '시장형' ||
          // Defensive fallback for un-backfilled dev environments
          (r.기준일 <= '2026-02-10' && c1 === '투자등급')) &&
        blank2
      )
  }
}

export interface AssetClassSeriesPoint {
  기준일: string
  MyPF: number
  BM: number
  DD: number | null
}

export interface AssetClassPerfSummaryMeta {
  effectiveStartDate: string | null
  effectiveEndDate: string | null
  isTruncatedToFirstHolding: boolean
  myPfCumPct: number
  bmCumPct: number
  alphaPct: number
  mddPct: number
  splitAdjustmentApplied: boolean
}

export interface ComputeAssetClassPerfInput {
  assetKey: NonTotalAssetClassKey
  rows: InvestmentReturnRowLike[]
  uniqueDates: string[]
  bmPriceMap: Map<string, number>
  requestedStartDate: string
  splitDate?: string
}

/**
 * Look up the last known BM price on or before `date` using sorted dates.
 */
function buildBmPriceLookup(bmPriceMap: Map<string, number>): (d: string) => number | null {
  const sortedDates = Array.from(bmPriceMap.keys()).sort()
  if (sortedDates.length === 0) return () => null
  return (d: string) => {
    const exact = bmPriceMap.get(d)
    if (exact !== undefined && Number.isFinite(exact) && exact > 0) return exact
    let lo = 0
    let hi = sortedDates.length - 1
    let best = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (sortedDates[mid] <= d) {
        best = mid
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    if (best < 0) return null
    const px = bmPriceMap.get(sortedDates[best])
    return px !== undefined && Number.isFinite(px) && px > 0 ? px : null
  }
}

export function computeAssetClassPerformanceSeries(
  input: ComputeAssetClassPerfInput
): { series: AssetClassSeriesPoint[]; meta: AssetClassPerfSummaryMeta } {
  const splitDate = input.splitDate ?? DOMESTIC_EM_SPLIT_DATE
  const dateMap = new Map<string, { 총손익: number; 평가금액: number }>()
  let emSplitDayPnl = 0
  let hasEmSplitRow = false

  for (const raw of input.rows) {
    const d = String(raw.기준일).slice(0, 10)
    const row = d === raw.기준일 ? raw : { ...raw, 기준일: d }

    if (
      input.assetKey === '국내' &&
      d === splitDate &&
      matchesAssetClassRow('신흥국', row)
    ) {
      emSplitDayPnl += Number(row.총손익) || 0
      hasEmSplitRow = true
    }

    if (!matchesAssetClassRow(input.assetKey, row)) continue
    const prev = dateMap.get(d) ?? { 총손익: 0, 평가금액: 0 }
    dateMap.set(d, {
      총손익: prev.총손익 + (Number(row.총손익) || 0),
      평가금액: prev.평가금액 + (Number(row.평가금액) || 0),
    })
  }

  const dates = [...input.uniqueDates].sort()
  // Find first date within the window where 평가금액 > 0
  let firstHeldIdx = -1
  for (let i = 0; i < dates.length; i++) {
    const entry = dateMap.get(dates[i])
    if (entry && entry.평가금액 > 0) {
      firstHeldIdx = i
      break
    }
  }

  if (firstHeldIdx < 0) {
    return {
      series: [],
      meta: {
        effectiveStartDate: null,
        effectiveEndDate: null,
        isTruncatedToFirstHolding: false,
        myPfCumPct: 0,
        bmCumPct: 0,
        alphaPct: 0,
        mddPct: 0,
        splitAdjustmentApplied: false,
      },
    }
  }

  const activeDates = dates.slice(firstHeldIdx)
  const effectiveStartDate = activeDates[0]
  const effectiveEndDate = activeDates[activeDates.length - 1]
  const isTruncatedToFirstHolding =
    Boolean(input.requestedStartDate) && effectiveStartDate > input.requestedStartDate

  const lookupBmPx = buildBmPriceLookup(input.bmPriceMap)
  const baseBmPx = lookupBmPx(effectiveStartDate)

  let prevProfit = 0
  let prevEval = 0
  let cumReturn = 0
  let maxCum = 0
  let mddPct = 0
  let splitAdjustmentApplied = false
  const series: AssetClassSeriesPoint[] = []

  for (let i = 0; i < activeDates.length; i++) {
    const d = activeDates[i]
    const cur = dateMap.get(d) ?? { 총손익: prevProfit, 평가금액: prevEval }

    if (i === 0) {
      prevProfit = cur.총손익
      prevEval = cur.평가금액
      series.push({ 기준일: d, MyPF: 0, BM: 0, DD: 0 })
      continue
    }

    const prevDate = activeDates[i - 1]
    const isNewYear = d.slice(0, 4) !== prevDate.slice(0, 4)
    const isDomesticSplitTransition =
      input.assetKey === '국내' &&
      hasEmSplitRow &&
      prevDate < splitDate &&
      d === splitDate

    let dailyProfit: number
    if (isDomesticSplitTransition) {
      dailyProfit = cur.총손익 + emSplitDayPnl - prevProfit
      splitAdjustmentApplied = true
    } else if (isNewYear) {
      dailyProfit = cur.총손익
    } else {
      dailyProfit = cur.총손익 - prevProfit
    }

    const dailyReturn = prevEval > 0 ? dailyProfit / prevEval : 0
    cumReturn = (1 + cumReturn) * (1 + dailyReturn) - 1
    const cumPercent = Number((cumReturn * 100).toFixed(2))

    if (cumPercent > maxCum) maxCum = cumPercent
    const dd =
      maxCum > 0
        ? Number((((cumPercent - maxCum) / (100 + maxCum)) * 100).toFixed(2))
        : cumPercent < 0
        ? cumPercent
        : 0
    if (dd < mddPct) mddPct = dd

    let bmCum = series[series.length - 1].BM
    if (baseBmPx && baseBmPx > 0) {
      const curBmPx = lookupBmPx(d)
      if (curBmPx !== null && curBmPx > 0) {
        bmCum = Number((((curBmPx / baseBmPx) - 1) * 100).toFixed(2))
      }
    }

    series.push({
      기준일: d,
      MyPF: cumPercent,
      BM: bmCum,
      DD: dd,
    })

    prevProfit = cur.총손익
    prevEval = cur.평가금액
  }

  const last = series[series.length - 1]
  const myPfCumPct = last?.MyPF ?? 0
  const bmCumPct = last?.BM ?? 0
  const alphaPct = Number((myPfCumPct - bmCumPct).toFixed(2))

  return {
    series,
    meta: {
      effectiveStartDate,
      effectiveEndDate,
      isTruncatedToFirstHolding,
      myPfCumPct,
      bmCumPct,
      alphaPct,
      mddPct: Number(mddPct.toFixed(2)),
      splitAdjustmentApplied,
    },
  }
}
