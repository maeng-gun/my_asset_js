import { NextRequest, NextResponse } from 'next/server'
import { format, subDays } from 'date-fns'
import { createAdminClient } from '@/lib/supabase/admin'
import { TABLES } from '@/lib/supabase/tables'
import {
  AllocationPolicyRow,
  MAJOR_9_KEYS,
  Major9Key,
  Weights9,
  classifyLeafToMajor9,
  createZeroWeights9,
  normalizeWeights9,
} from '@/lib/engine/alm-tpa-types'
import { computeFiveStageAttribution } from '@/lib/engine/attribution-engine'
import { DatePricePoint, fetchKrwPriceSeries, stitchKrwSeries } from '@/lib/engine/fx-benchmark'
import { getActiveParameterBundle } from '@/lib/actions/db'
import {
  TotalProfitYearRow,
  buildStitchedTotalPortfolioSeries,
  computePeriodMwrSummary,
} from '@/lib/engine/portfolio-return-stitcher'

interface ReturnRow {
  기준일: string
  자산군: string
  세부자산군: string
  세부자산군2: string
  총손익: number
  평가금액: number
}

export async function GET(req: NextRequest) {
  try {
    const supabase = createAdminClient()
    const { searchParams } = new URL(req.url)

    const todayStr = format(new Date(), 'yyyy-MM-dd')
    const defaultStart = `${todayStr.slice(0, 4)}-01-01`
    const startDate = searchParams.get('startDate') || defaultStart
    const endDate = searchParams.get('endDate') || todayStr

    // 1. Fetch active parameter bundle, current policies, total_profit & return rows
    const fetchMinDate = startDate > '2025-12-31' ? '2025-12-31' : startDate
    const [activeBundle, { data: policyRows }, { data: summaryRows }, returnRows] = await Promise.all([
      getActiveParameterBundle(),
      supabase
        .from(TABLES.allocation_policies)
        .select('*')
        .eq('is_current', true),
      supabase
        .from(TABLES.latest_portfolio_summary)
        .select('total_profit')
        .limit(1),
      (async () => {
        const all: ReturnRow[] = []
        const limit = 1000
        let start = 0
        while (true) {
          const { data, error } = (await supabase
            .from(TABLES.return)
            .select('기준일, 자산군, 세부자산군, 세부자산군2, 총손익, 평가금액')
            .gte('기준일', fetchMinDate)
            .lte('기준일', endDate)
            .order('기준일', { ascending: true })
            .range(start, start + limit - 1)) as unknown as {
            data: ReturnRow[] | null
            error: Error | null
          }
          if (error) throw error
          if (!data || data.length === 0) break
          all.push(...data)
          if (data.length < limit) break
          start += limit
        }
        return all
      })(),
    ])
    const totalProfitRows: TotalProfitYearRow[] = Array.isArray(summaryRows?.[0]?.total_profit)
      ? (summaryRows[0].total_profit as TotalProfitYearRow[])
      : []

    if (!activeBundle) {
      return NextResponse.json(
        {
          success: false,
          error: 'NO_ACTIVE_PARAMETER_SET',
          message:
            '활성화된 모델 파라미터 세트가 없습니다. [배분전략 > 0. 모델 파라미터 관리]에서 세트를 승인해 주세요.',
        },
        { status: 422 }
      )
    }

    const bmTickers = Object.fromEntries(
      MAJOR_9_KEYS.map((k) => [k, activeBundle.benchmarks[k].primaryTicker])
    ) as Record<Major9Key, string>

    const policies = (policyRows || []) as AllocationPolicyRow[]
    const refWeights = policies.find((p) => p.policy_type === 'REF')?.weights_9
      ? normalizeWeights9(policies.find((p) => p.policy_type === 'REF')!.weights_9)
      : activeBundle.refWeights
    const saaWeights = policies.find((p) => p.policy_type === 'SAA')?.weights_9
      ? normalizeWeights9(policies.find((p) => p.policy_type === 'SAA')!.weights_9)
      : refWeights
    const taaWeights = policies.find((p) => p.policy_type === 'TAA')?.weights_9
      ? normalizeWeights9(policies.find((p) => p.policy_type === 'TAA')!.weights_9)
      : saaWeights

    const normalized = returnRows.map((r) => ({
      ...r,
      기준일: String(r.기준일).slice(0, 10),
    }))

    // 2. Build stitched MyPF daily returns (2024+ geometric interpolation + 2026+ actual)
    const totalOnlyRows = normalized.filter((r) => r.자산군 === '<합계>')
    const stitched = buildStitchedTotalPortfolioSeries({
      returnRows: totalOnlyRows,
      totalProfitRows,
      startDate,
      endDate,
    })

    const uniqueDates = stitched.series.map((p) => p.date)

    if (uniqueDates.length < 2) {
      const empty = computeFiveStageAttribution({
        dates: uniqueDates,
        bmDailyReturns: {} as Record<Major9Key, number[]>,
        myPfDailyReturns: [],
        actualDailyWeights: [],
        refWeights,
        saaWeights,
        taaWeights,
      })
      return NextResponse.json({
        success: true,
        startDate,
        endDate,
        tradingDays: uniqueDates.length,
        hasInterpolatedRange: stitched.hasInterpolatedRange,
        interpolatedUntil: stitched.interpolatedUntil,
        actualStartDate: stitched.actualStartDate,
        ...empty,
        policiesUsed: { refWeights, saaWeights, taaWeights },
        bmTickers,
      })
    }

    const leafAmountsByDate = new Map<string, Weights9>()
    for (const r of normalized) {
      if (r.자산군 !== '<합계>' && r.세부자산군2 && r.세부자산군2 !== '') {
        let w = leafAmountsByDate.get(r.기준일)
        if (!w) {
          w = createZeroWeights9()
          leafAmountsByDate.set(r.기준일, w)
        }
        const m9 = classifyLeafToMajor9(r.자산군, r.세부자산군, r.세부자산군2)
        w[m9] += Math.max(0, Number(r.평가금액) || 0)
      }
    }

    const myPfDailyReturns = stitched.series.map((p) => p.dailyReturn)
    const actualDailyWeights: Weights9[] = stitched.series.map((p) => {
      if (p.isInterpolated) {
        return { ...taaWeights }
      }
      const rawLeaf = leafAmountsByDate.get(p.date)
      const leafSum = rawLeaf
        ? MAJOR_9_KEYS.reduce((acc, k) => acc + (rawLeaf[k] || 0), 0)
        : 0
      if (rawLeaf && leafSum > 0) {
        const wPct = createZeroWeights9()
        for (const k of MAJOR_9_KEYS) {
          wPct[k] = Number(((rawLeaf[k] / leafSum) * 100).toFixed(2))
        }
        return wPct
      }
      return { ...saaWeights }
    })

    const totalSummary = computePeriodMwrSummary({
      stitchedSeries: stitched.series,
      returnRows: totalOnlyRows,
      totalProfitRows,
      startDate,
      endDate,
      actualStartDate: stitched.actualStartDate,
    })

    // 3. Fetch KRW-converted benchmark prices for 8 ETFs over [startDate - 10d, endDate]
    const fetchStart = format(subDays(new Date(uniqueDates[0]), 10), 'yyyy-MM-dd')
    const etfKeys = MAJOR_9_KEYS.filter((k) => k !== '현금성자산')
    const fxCache = new Map<string, DatePricePoint[]>()
    const bmPriceMaps = new Map<Major9Key, DatePricePoint[]>()

    await Promise.all(
      etfKeys.map(async (k) => {
        const bmCfg = activeBundle.benchmarks[k]
        const [primaryRes, proxyRes] = await Promise.all([
          fetchKrwPriceSeries(bmCfg.primaryTicker, bmCfg.primaryCurrency, fetchStart, endDate, fxCache),
          bmCfg.proxyTicker && bmCfg.proxyTicker !== bmCfg.primaryTicker
            ? fetchKrwPriceSeries(bmCfg.proxyTicker, bmCfg.proxyCurrency, fetchStart, endDate, fxCache)
            : Promise.resolve({ ticker: '', currency: 'KRW' as const, points: [] as DatePricePoint[] }),
        ])
        const { points } = stitchKrwSeries(
          primaryRes.points,
          proxyRes.points,
          fetchStart,
          activeBundle.estimationRules.minPrimaryCoverageRatio
        )
        bmPriceMaps.set(k, points)
      })
    )

    const bmDailyReturns = {} as Record<Major9Key, number[]>
    for (const k of etfKeys) {
      let series = bmPriceMaps.get(k) ?? []
      if (series.length < 2 && k === '시장형채권') {
        series = bmPriceMaps.get('만기보유채권') ?? []
      }

      const alignedPx: number[] = []
      let ptr = 0
      let lastPx = series[0]?.px ?? 0

      for (const d of uniqueDates) {
        while (ptr < series.length && series[ptr].date <= d) {
          lastPx = series[ptr].px
          ptr++
        }
        alignedPx.push(lastPx)
      }

      const rets: number[] = [0]
      for (let i = 1; i < alignedPx.length; i++) {
        const p0 = alignedPx[i - 1]
        const p1 = alignedPx[i]
        rets.push(p0 > 0 && p1 > 0 ? (p1 - p0) / p0 : 0)
      }
      bmDailyReturns[k] = rets
    }
    const cashDailyRet = activeBundle.rates.riskFreeRatePct / 100 / 252
    bmDailyReturns.현금성자산 = uniqueDates.map((_, idx) => (idx === 0 ? 0 : cashDailyRet))

    const result = computeFiveStageAttribution({
      dates: uniqueDates,
      bmDailyReturns,
      myPfDailyReturns,
      actualDailyWeights,
      refWeights,
      saaWeights,
      taaWeights,
    })

    return NextResponse.json({
      success: true,
      startDate: uniqueDates[0],
      endDate: uniqueDates[uniqueDates.length - 1],
      tradingDays: uniqueDates.length,
      hasInterpolatedRange: stitched.hasInterpolatedRange,
      interpolatedUntil: stitched.interpolatedUntil,
      actualStartDate: stitched.actualStartDate,
      totalSummary,
      ...result,
      policiesUsed: { refWeights, saaWeights, taaWeights },
      bmTickers,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Attribution analytics error'
    console.error('[API /api/portfolio/analytics/attribution] Error:', err)
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}
