import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { TABLES } from '@/lib/supabase/tables'
import { format, subDays } from 'date-fns'
import { getActiveParameterBundle } from '@/lib/actions/db'
import { DatePricePoint, fetchKrwPriceSeries, stitchKrwSeries } from '@/lib/engine/fx-benchmark'
import {
  INVESTMENT_ASSET_CLASSES,
  INVESTMENT_ASSET_CLASS_DEFS,
  InvestmentAssetClassKey,
  NonTotalAssetClassKey,
  computeAssetClassPerformanceSeries,
} from '@/lib/engine/asset-class-performance'
import {
  TotalProfitYearRow,
  buildStitchedTotalPortfolioSeries,
  computePeriodMwrSummary,
} from '@/lib/engine/portfolio-return-stitcher'
import { formatModelCode } from '@/lib/engine/parameter-types'

interface InvestmentReturnRow {
  기준일: string
  자산군: string
  세부자산군: string
  세부자산군2: string
  총손익: number
  평가금액: number
}

const KNOWN_BM_LABELS: Record<string, string> = {
  '251350.KS': 'KODEX 선진국MSCI World',
  URTH: 'iShares MSCI World',
  '305050.KS': 'ACE 코스피',
  '^KS200': 'KOSPI 200',
  EEM: 'iShares MSCI Emerging Markets',
  '411060.KS': 'ACE KRX금현물',
  GLD: 'SPDR Gold Shares',
  DBC: 'Invesco DB Commodity',
  VNQ: 'Vanguard Real Estate',
  '114460.KS': 'KODEX 국고채3년',
  '356540.KS': 'ACE 국고채10년',
}

export interface BenchmarkMetaItem {
  major9Key: string | null
  ticker: string | null
  displayName: string | null
  proxyTicker: string | null
  isFxConverted: boolean
  refModelLabel: string
  effectiveStartDate: string | null
  isTruncatedToFirstHolding: boolean
  myPfCumPct: number
  bmCumPct: number | null
  alphaPct: number | null
  mddPct: number
  splitAdjustmentApplied?: boolean
}

export async function GET(req: NextRequest) {
  try {
    const supabase = createAdminClient()
    const { searchParams } = new URL(req.url)

    const startDate = searchParams.get('startDate') || ''
    const endDate = searchParams.get('endDate') || ''

    // 1. Load Active Parameter Bundle (Zero Silent Fallback)
    const activeBundle = await getActiveParameterBundle()
    if (!activeBundle) {
      return NextResponse.json(
        {
          success: false,
          error: 'NO_ACTIVE_PARAMETER_SET',
          message:
            '활성화된 모델 파라미터 세트가 없습니다. [배분전략 > 1. Ref·공통]에서 파라미터 세트를 승인해 주세요.',
        },
        { status: 422 }
      )
    }

    const refSet = activeBundle.domainSets?.REF ?? activeBundle.set
    const refModelLabel = refSet ? `${formatModelCode(refSet)}` : 'REF'

    // 2. Load latest_portfolio_summary.total_profit + tickers name map
    const [{ data: summaryRows }, { data: tickerRows }] = await Promise.all([
      supabase.from(TABLES.latest_portfolio_summary).select('total_profit').limit(1),
      supabase.from('tickers').select('티커, 종목명'),
    ])
    const totalProfitRows: TotalProfitYearRow[] = Array.isArray(summaryRows?.[0]?.total_profit)
      ? (summaryRows[0].total_profit as TotalProfitYearRow[])
      : []
    const tickerNameMap = new Map<string, string>()
    for (const t of (tickerRows || []) as Array<{ 티커?: string; 종목명?: string }>) {
      if (t.티커 && t.종목명) tickerNameMap.set(t.티커, t.종목명)
    }

    // 3. Load ALL return rows (including Level-3 leaves like 귀금속/원자재)
    const fetchMinDate = startDate && startDate > '2025-12-31' ? '2025-12-31' : startDate
    const returnRows: InvestmentReturnRow[] = []
    const limit = 1000
    let start = 0
    while (true) {
      let query = supabase
        .from(TABLES.return)
        .select('기준일, 자산군, 세부자산군, 세부자산군2, 총손익, 평가금액')

      if (fetchMinDate) {
        query = query.gte('기준일', fetchMinDate)
      }
      if (endDate) {
        query = query.lte('기준일', endDate)
      }
      query = query.order('기준일', { ascending: true })

      const { data, error } = (await query.range(start, start + limit - 1)) as unknown as {
        data: InvestmentReturnRow[] | null
        error: Error | null
      }
      if (error) throw error
      if (!data || data.length === 0) break
      returnRows.push(...data)
      if (data.length < limit) break
      start += limit
    }

    const normalizedAll = returnRows.map((r) => ({
      ...r,
      기준일: String(r.기준일).slice(0, 10),
    }))

    const totalOnlyRows = normalizedAll.filter((r) => r.자산군 === '<합계>')
    const effectiveEnd =
      endDate ||
      (totalOnlyRows.length > 0
        ? totalOnlyRows[totalOnlyRows.length - 1].기준일
        : format(new Date(), 'yyyy-MM-dd'))
    const effectiveStart = startDate || '2024-01-01'

    const stitchedTotal = buildStitchedTotalPortfolioSeries({
      returnRows: totalOnlyRows,
      totalProfitRows,
      startDate: effectiveStart,
      endDate: effectiveEnd,
    })

    const totalSummary = computePeriodMwrSummary({
      stitchedSeries: stitchedTotal.series,
      returnRows: totalOnlyRows,
      totalProfitRows,
      startDate: effectiveStart,
      endDate: effectiveEnd,
      actualStartDate: stitchedTotal.actualStartDate,
    })

    // Restrict individual 8 asset classes to actual daily measurement start (>= actualStartDate)
    const assetStartBound =
      startDate && startDate > stitchedTotal.actualStartDate
        ? startDate
        : stitchedTotal.actualStartDate
    let base = normalizedAll.filter((r) => r.기준일 >= assetStartBound)
    if (endDate) base = base.filter((r) => r.기준일 <= endDate)

    const uniqueDates = Array.from(new Set(base.map((r) => r.기준일))).sort()
    const activeStartDate = uniqueDates.length > 0 ? uniqueDates[0] : assetStartBound
    const activeEndDate = uniqueDates.length > 0 ? uniqueDates[uniqueDates.length - 1] : effectiveEnd
    const bmFetchStart = format(subDays(new Date(activeStartDate), 14), 'yyyy-MM-dd')

    // 4. Dynamically fetch KRW-converted & proxy-stitched Active Ref BMs for 8 non-total classes
    const nonTotalKeys = INVESTMENT_ASSET_CLASSES.filter(
      (k): k is NonTotalAssetClassKey => k !== '전체'
    )
    const fxCache = new Map<string, DatePricePoint[]>()
    const bmPriceMaps = new Map<NonTotalAssetClassKey, Map<string, number>>()
    const bmCurrencyFlags = new Map<NonTotalAssetClassKey, boolean>()

    await Promise.all(
      nonTotalKeys.map(async (assetKey) => {
        const major9Key = INVESTMENT_ASSET_CLASS_DEFS[assetKey].major9Key
        if (!major9Key) return
        const bmCfg = activeBundle.benchmarks[major9Key]
        if (!bmCfg?.primaryTicker) return

        try {
          const [primaryRes, proxyRes] = await Promise.all([
            fetchKrwPriceSeries(
              bmCfg.primaryTicker,
              bmCfg.primaryCurrency,
              bmFetchStart,
              activeEndDate,
              fxCache
            ),
            bmCfg.proxyTicker && bmCfg.proxyTicker !== bmCfg.primaryTicker
              ? fetchKrwPriceSeries(
                  bmCfg.proxyTicker,
                  bmCfg.proxyCurrency,
                  bmFetchStart,
                  activeEndDate,
                  fxCache
                )
              : Promise.resolve({
                  ticker: '',
                  currency: 'KRW' as const,
                  points: [] as DatePricePoint[],
                }),
          ])
          const { points } = stitchKrwSeries(
            primaryRes.points,
            proxyRes.points,
            bmFetchStart,
            activeBundle.estimationRules.minPrimaryCoverageRatio
          )
          const pxMap = new Map<string, number>()
          for (const p of points) {
            if (Number.isFinite(p.px) && p.px > 0) pxMap.set(p.date, p.px)
          }
          bmPriceMaps.set(assetKey, pxMap)
          bmCurrencyFlags.set(assetKey, primaryRes.currency !== 'KRW')
        } catch (err) {
          console.warn(`[investment/route] Failed to fetch BM ${bmCfg.primaryTicker} for ${assetKey}:`, err)
        }
      })
    )

    const stitchedTotalFormatted = stitchedTotal.series.map((p) => ({
      기준일: p.date,
      MyPF: p.cumPct,
      BM: 0,
      DD: p.ddPct,
      isInterpolated: p.isInterpolated,
    }))

    const performance: Record<
      InvestmentAssetClassKey,
      Array<{ 기준일: string; MyPF: number; BM: number; DD: number | null; isInterpolated?: boolean }>
    > = {
      전체: stitchedTotalFormatted,
      선진국: [],
      국내: [],
      신흥국: [],
      귀금속: [],
      원자재: [],
      인컴자산: [],
      만기보유채권: [],
      시장형채권: [],
    }

    const benchmarkMeta: Record<InvestmentAssetClassKey, BenchmarkMetaItem> = {
      전체: {
        major9Key: null,
        ticker: null,
        displayName: null,
        proxyTicker: null,
        isFxConverted: false,
        refModelLabel,
        effectiveStartDate: stitchedTotal.series[0]?.date ?? null,
        isTruncatedToFirstHolding: false,
        myPfCumPct: totalSummary.periodTwrPct,
        bmCumPct: null,
        alphaPct: null,
        mddPct: totalSummary.actualOnlyMetrics.mddPct,
      },
      선진국: {} as BenchmarkMetaItem,
      국내: {} as BenchmarkMetaItem,
      신흥국: {} as BenchmarkMetaItem,
      귀금속: {} as BenchmarkMetaItem,
      원자재: {} as BenchmarkMetaItem,
      인컴자산: {} as BenchmarkMetaItem,
      만기보유채권: {} as BenchmarkMetaItem,
      시장형채권: {} as BenchmarkMetaItem,
    }

    for (const assetKey of nonTotalKeys) {
      const def = INVESTMENT_ASSET_CLASS_DEFS[assetKey]
      const major9Key = def.major9Key!
      const bmCfg = activeBundle.benchmarks[major9Key]
      const primaryTicker = bmCfg?.primaryTicker ?? null
      const displayName = primaryTicker
        ? tickerNameMap.get(primaryTicker) || KNOWN_BM_LABELS[primaryTicker] || primaryTicker
        : null

      const { series, meta } = computeAssetClassPerformanceSeries({
        assetKey,
        rows: base,
        uniqueDates,
        bmPriceMap: bmPriceMaps.get(assetKey) ?? new Map(),
        requestedStartDate: assetStartBound,
      })

      performance[assetKey] = series
      benchmarkMeta[assetKey] = {
        major9Key,
        ticker: primaryTicker,
        displayName,
        proxyTicker: bmCfg?.proxyTicker ?? null,
        isFxConverted: bmCurrencyFlags.get(assetKey) ?? false,
        refModelLabel,
        effectiveStartDate: meta.effectiveStartDate,
        isTruncatedToFirstHolding: meta.isTruncatedToFirstHolding,
        myPfCumPct: meta.myPfCumPct,
        bmCumPct: meta.bmCumPct,
        alphaPct: meta.alphaPct,
        mddPct: meta.mddPct,
        splitAdjustmentApplied: meta.splitAdjustmentApplied,
      }
    }

    return NextResponse.json({
      success: true,
      performance,
      benchmarkMeta,
      refModelLabel,
      totalSummary,
      hasInterpolatedRange: stitchedTotal.hasInterpolatedRange,
      interpolatedUntil: stitchedTotal.interpolatedUntil,
      actualStartDate: stitchedTotal.actualStartDate,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Investment analytics error'
    console.error('[API /api/portfolio/analytics/investment] Error:', err)
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}
