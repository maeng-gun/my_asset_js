import YahooFinance from 'yahoo-finance2'
import { format, subDays } from 'date-fns'
import { BmCurrency } from './parameter-types'

const yahooFinance = new YahooFinance()

export interface DatePricePoint {
  date: string
  px: number
}

export interface FetchedSeriesResult {
  ticker: string
  currency: Exclude<BmCurrency, 'AUTO'>
  points: DatePricePoint[]
  yahooCurrency?: string
}

const FX_TICKER_BY_CURRENCY: Record<string, string> = {
  USD: 'KRW=X',
  JPY: 'JPYKRW=X',
  EUR: 'EURKRW=X',
}

export function resolveTickerCurrency(
  ticker: string,
  configured: BmCurrency = 'AUTO',
  yahooMetaCurrency?: string
): Exclude<BmCurrency, 'AUTO'> {
  if (configured !== 'AUTO') return configured
  const upper = ticker.trim().toUpperCase()
  if (upper.endsWith('.KS') || upper.endsWith('.KQ') || upper === 'KRW_CASH' || upper === '^KS200' || upper === '^KS11') {
    return 'KRW'
  }
  if (upper.endsWith('.T')) {
    return (yahooMetaCurrency as Exclude<BmCurrency, 'AUTO'>) || 'JPY'
  }
  const metaUpper = (yahooMetaCurrency || '').trim().toUpperCase()
  if (metaUpper === 'KRW' || metaUpper === 'USD' || metaUpper === 'JPY' || metaUpper === 'EUR') {
    return metaUpper as Exclude<BmCurrency, 'AUTO'>
  }
  return 'USD'
}

export async function fetchRawYahooSeries(
  ticker: string,
  startDate: string,
  endDate: string
): Promise<{ points: DatePricePoint[]; metaCurrency?: string }> {
  if (!ticker || ticker === 'KRW_CASH') {
    return { points: [], metaCurrency: 'KRW' }
  }
  const paddedStart = format(subDays(new Date(startDate), 10), 'yyyy-MM-dd')
  const queryOptions = {
    period1: paddedStart,
    period2: endDate,
    interval: '1d' as const,
  }

  let metaCurrency: string | undefined
  try {
    const chart = (await yahooFinance.chart(ticker, queryOptions)) as {
      meta?: { currency?: string }
      quotes?: Array<{ date?: Date; adjclose?: number | null; close?: number | null }>
    }
    metaCurrency = chart?.meta?.currency
    const pts = (chart?.quotes || [])
      .filter((q) => q.date && Number.isFinite(Number(q.adjclose ?? q.close)) && Number(q.adjclose ?? q.close) > 0)
      .map((q) => ({
        date: format(q.date!, 'yyyy-MM-dd'),
        px: Number(q.adjclose ?? q.close),
      }))
      .sort((a, b) => a.date.localeCompare(b.date))
    if (pts.length > 0) {
      return { points: pts, metaCurrency }
    }
  } catch {
    // Fallback to historical()
  }

  try {
    const rows = (await yahooFinance.historical(ticker, queryOptions)) as Array<{
      date?: Date
      adjClose?: number
      close?: number
    }>
    const pts = (rows || [])
      .filter((r) => r.date && Number.isFinite(Number(r.adjClose ?? r.close)) && Number(r.adjClose ?? r.close) > 0)
      .map((r) => ({
        date: format(r.date!, 'yyyy-MM-dd'),
        px: Number(r.adjClose ?? r.close),
      }))
      .sort((a, b) => a.date.localeCompare(b.date))
    return { points: pts, metaCurrency }
  } catch {
    return { points: [], metaCurrency }
  }
}

/**
 * Convert a local-currency price series to KRW using nearest-prior forward-fill on the FX series.
 */
export function convertSeriesToKrw(
  localPoints: DatePricePoint[],
  fxPoints: DatePricePoint[],
  currency: Exclude<BmCurrency, 'AUTO'>
): DatePricePoint[] {
  if (currency === 'KRW' || localPoints.length === 0) return localPoints
  if (fxPoints.length === 0) {
    throw new Error(`환율(${currency}→KRW) 시계열을 조회할 수 없어 원화 환산에 실패했습니다.`)
  }

  const sortedFx = [...fxPoints].sort((a, b) => a.date.localeCompare(b.date))
  const out: DatePricePoint[] = []
  let fxPtr = 0
  let lastFx = sortedFx[0].px

  for (const pt of localPoints) {
    while (fxPtr < sortedFx.length && sortedFx[fxPtr].date <= pt.date) {
      lastFx = sortedFx[fxPtr].px
      fxPtr++
    }
    if (lastFx > 0 && pt.px > 0) {
      out.push({ date: pt.date, px: pt.px * lastFx })
    }
  }
  return out
}

/**
 * Fetch a ticker's price history and automatically convert to KRW if non-KRW.
 */
export async function fetchKrwPriceSeries(
  ticker: string,
  configuredCurrency: BmCurrency,
  startDate: string,
  endDate: string,
  fxCache: Map<string, DatePricePoint[]>
): Promise<FetchedSeriesResult> {
  if (!ticker || ticker === 'KRW_CASH') {
    return { ticker, currency: 'KRW', points: [] }
  }

  const { points: localPts, metaCurrency } = await fetchRawYahooSeries(ticker, startDate, endDate)
  const resolved = resolveTickerCurrency(ticker, configuredCurrency, metaCurrency)

  if (resolved === 'KRW') {
    return { ticker, currency: 'KRW', points: localPts, yahooCurrency: metaCurrency }
  }

  const fxSymbol = FX_TICKER_BY_CURRENCY[resolved] || 'KRW=X'
  let fxPts = fxCache.get(fxSymbol)
  if (!fxPts) {
    const fetchedFx = await fetchRawYahooSeries(fxSymbol, startDate, endDate)
    fxPts = fetchedFx.points
    // Fallback for JPYKRW=X using KRW=X / JPY=X if direct pair fails
    if (fxPts.length === 0 && resolved === 'JPY') {
      const [usdKrw, usdJpy] = await Promise.all([
        fetchRawYahooSeries('KRW=X', startDate, endDate),
        fetchRawYahooSeries('JPY=X', startDate, endDate),
      ])
      if (usdKrw.points.length > 0 && usdJpy.points.length > 0) {
        const jpyMap = new Map(usdJpy.points.map((p) => [p.date, p.px]))
        let lastJpy = usdJpy.points[0].px
        fxPts = usdKrw.points.map((p) => {
          const j = jpyMap.get(p.date)
          if (j && j > 0) lastJpy = j
          return { date: p.date, px: p.px / lastJpy }
        })
      }
    }
    fxCache.set(fxSymbol, fxPts)
  }

  const krwPts = convertSeriesToKrw(localPts, fxPts, resolved)
  return {
    ticker,
    currency: resolved,
    points: krwPts,
    yahooCurrency: metaCurrency,
  }
}

/**
 * Stitch pre-listing history of a short-history primary series using a KRW proxy series.
 */
export function stitchKrwSeries(
  primaryPts: DatePricePoint[],
  proxyPts: DatePricePoint[],
  targetStartDate: string,
  minCoverageRatio = 0.85
): { points: DatePricePoint[]; stitched: boolean } {
  if (primaryPts.length === 0) {
    return { points: proxyPts, stitched: proxyPts.length > 0 }
  }
  if (proxyPts.length === 0) {
    return { points: primaryPts, stitched: false }
  }

  const firstPrimaryDate = primaryPts[0].date
  const validProxy = proxyPts.filter((p) => p.date >= targetStartDate)
  const coveredProxy = validProxy.filter((p) => p.date >= firstPrimaryDate)
  const coverage = validProxy.length > 0 ? coveredProxy.length / validProxy.length : 1

  if (coverage >= minCoverageRatio) {
    return { points: primaryPts, stitched: false }
  }

  // Find proxy price at or just before firstPrimaryDate to scale proxy seamlessly
  const preProxy = validProxy.filter((p) => p.date < firstPrimaryDate)
  if (preProxy.length === 0) {
    return { points: primaryPts, stitched: false }
  }
  const anchorProxy =
    validProxy.find((p) => p.date >= firstPrimaryDate) ?? preProxy[preProxy.length - 1]
  const scale = anchorProxy.px > 0 ? primaryPts[0].px / anchorProxy.px : 1

  const stitchedPre = preProxy.map((p) => ({ date: p.date, px: p.px * scale }))
  return {
    points: [...stitchedPre, ...primaryPts],
    stitched: true,
  }
}
