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
} from '@/lib/engine/alm-tpa-types'
import {
  DailyPolicyTimeline,
  computeFiveStageAttribution,
  simulateWarmUpDriftedWeights,
} from '@/lib/engine/attribution-engine'
import { DatePricePoint, fetchKrwPriceSeries, stitchKrwSeries } from '@/lib/engine/fx-benchmark'
import {
  getActiveParameterBundle,
  getAlmConfig,
  getParameterSets,
} from '@/lib/actions/db'
import {
  TotalProfitYearRow,
  buildStitchedTotalPortfolioSeries,
  computePeriodMwrSummary,
} from '@/lib/engine/portfolio-return-stitcher'
import {
  getTierResetDateForQuery,
  resolvePolicyForDate,
} from '@/lib/engine/policy-resolver'

interface ReturnRow {
  기준일: string
  자산군: string
  세부자산군: string
  세부자산군2: string
  총손익: number
  평가금액: number
}

function buildAlignedDailyReturns(
  dates: string[],
  etfKeys: Major9Key[],
  bmPriceMaps: Map<Major9Key, DatePricePoint[]>,
  cashDailyRet: number
): Record<Major9Key, number[]> {
  const bmDailyReturns = {} as Record<Major9Key, number[]>
  for (const k of etfKeys) {
    let series = bmPriceMaps.get(k) ?? []
    if (series.length < 2 && k === '시장형채권') {
      series = bmPriceMaps.get('만기보유채권') ?? []
    }

    const alignedPx: number[] = []
    let ptr = 0
    let lastPx = series[0]?.px ?? 0

    for (const d of dates) {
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
  bmDailyReturns.현금성자산 = dates.map((_, idx) => (idx === 0 ? 0 : cashDailyRet))
  return bmDailyReturns
}

export async function GET(req: NextRequest) {
  try {
    const supabase = createAdminClient()
    const { searchParams } = new URL(req.url)

    const todayStr = format(new Date(), 'yyyy-MM-dd')
    const defaultStart = `${todayStr.slice(0, 4)}-01-01`
    const startDate = searchParams.get('startDate') || defaultStart
    const endDate = searchParams.get('endDate') || todayStr

    const fetchMinDate = startDate > '2025-12-31' ? '2025-12-31' : startDate
    const [activeBundle, almConfig, parameterSets, { data: policyRows }, { data: summaryRows }, returnRows] =
      await Promise.all([
        getActiveParameterBundle(),
        getAlmConfig(),
        getParameterSets(),
        supabase
          .from(TABLES.allocation_policies)
          .select('*')
          .order('start_date', { ascending: true }),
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
            '활성화된 모델 파라미터 세트가 없습니다. [배분전략 > 1. Ref·공통] 또는 각 탭 파라미터에서 세트를 승인해 주세요.',
        },
        { status: 422 }
      )
    }

    const bmTickers = Object.fromEntries(
      MAJOR_9_KEYS.map((k) => [k, activeBundle.benchmarks[k].primaryTicker])
    ) as Record<Major9Key, string>

    const policies = (policyRows || []) as AllocationPolicyRow[]
    const resolveCtx = {
      policies,
      almConfig,
      refPolicy: activeBundle.refPolicy,
      parameterSets,
    }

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
      const refPt = resolvePolicyForDate(startDate, 'REF', resolveCtx, 'attribution')
      const saaPt = resolvePolicyForDate(startDate, 'SAA', resolveCtx, 'attribution')
      const taaPt = resolvePolicyForDate(startDate, 'TAA', resolveCtx, 'attribution')
      const empty = computeFiveStageAttribution({
        dates: uniqueDates,
        bmDailyReturns: {} as Record<Major9Key, number[]>,
        myPfDailyReturns: [],
        actualDailyWeights: [],
        refWeights: refPt.weights9,
        saaWeights: saaPt.weights9,
        taaWeights: taaPt.weights9,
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
        policiesUsed: {
          refWeights: refPt.weights9,
          saaWeights: saaPt.weights9,
          taaWeights: taaPt.weights9,
        },
        appliedPoliciesSummary: { ref: [refPt.periodLabel], saa: [saaPt.periodLabel], taa: [taaPt.periodLabel] },
        hasFallbackRange: false,
        bmTickers,
      })
    }

    // Build dynamic daily policy timeline for every trading date
    const dailyPolicyTimeline: DailyPolicyTimeline = {
      ref: uniqueDates.map((d) => resolvePolicyForDate(d, 'REF', resolveCtx, 'attribution')),
      saa: uniqueDates.map((d) => resolvePolicyForDate(d, 'SAA', resolveCtx, 'attribution')),
      taa: uniqueDates.map((d) => resolvePolicyForDate(d, 'TAA', resolveCtx, 'attribution')),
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
    const actualDailyWeights: Weights9[] = stitched.series.map((p, idx) => {
      if (p.isInterpolated) {
        return { ...dailyPolicyTimeline.taa[idx].weights9 }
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
      return { ...dailyPolicyTimeline.saa[idx].weights9 }
    })

    const totalSummary = computePeriodMwrSummary({
      stitchedSeries: stitched.series,
      returnRows: totalOnlyRows,
      totalProfitRows,
      startDate,
      endDate,
      actualStartDate: stitched.actualStartDate,
    })

    // 3. Determine earliest warm-up reset date for mid-period Buy-and-Hold accuracy
    const firstDate = uniqueDates[0]
    const refResetDate = getTierResetDateForQuery(firstDate, dailyPolicyTimeline.ref[0], 'REF')
    const saaResetDate = getTierResetDateForQuery(firstDate, dailyPolicyTimeline.saa[0], 'SAA')
    const taaResetDate = getTierResetDateForQuery(firstDate, dailyPolicyTimeline.taa[0], 'TAA')
    const earliestReset = [firstDate, refResetDate, saaResetDate, taaResetDate].sort()[0]

    const fetchStart = format(subDays(new Date(earliestReset), 10), 'yyyy-MM-dd')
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

    const cashDailyRet = activeBundle.rates.riskFreeRatePct / 100 / 252
    const bmDailyReturns = buildAlignedDailyReturns(uniqueDates, etfKeys, bmPriceMaps, cashDailyRet)

    // Warm-up drift when query startDate falls strictly inside an active policy period
    let warmUpDrift:
      | {
          refInitialWeights: Weights9
          saaInitialWeights: Weights9
          taaInitialWeights: Weights9
        }
      | undefined

    if (earliestReset < firstDate) {
      const backboneDates = Array.from(
        new Set(
          (bmPriceMaps.get('국내주식') ?? bmPriceMaps.get('선진국주식') ?? [])
            .map((p) => p.date)
            .filter((d) => d >= earliestReset && d <= firstDate)
        )
      ).sort()
      if (!backboneDates.includes(firstDate)) {
        backboneDates.push(firstDate)
        backboneDates.sort()
      }
      if (backboneDates.length >= 2) {
        const warmBmRets = buildAlignedDailyReturns(backboneDates, etfKeys, bmPriceMaps, cashDailyRet)
        warmUpDrift = {
          refInitialWeights: simulateWarmUpDriftedWeights(
            dailyPolicyTimeline.ref[0].weights9,
            backboneDates,
            warmBmRets,
            refResetDate,
            firstDate
          ),
          saaInitialWeights: simulateWarmUpDriftedWeights(
            dailyPolicyTimeline.saa[0].weights9,
            backboneDates,
            warmBmRets,
            saaResetDate,
            firstDate
          ),
          taaInitialWeights: simulateWarmUpDriftedWeights(
            dailyPolicyTimeline.taa[0].weights9,
            backboneDates,
            warmBmRets,
            taaResetDate,
            firstDate
          ),
        }
      }
    }

    const result = computeFiveStageAttribution({
      dates: uniqueDates,
      bmDailyReturns,
      myPfDailyReturns,
      actualDailyWeights,
      refWeights: dailyPolicyTimeline.ref[0].weights9,
      saaWeights: dailyPolicyTimeline.saa[0].weights9,
      taaWeights: dailyPolicyTimeline.taa[0].weights9,
      dailyPolicyTimeline,
      warmUpDrift,
      rebalanceMode: 'period_buy_and_hold',
    })

    const uniqLabels = (pts: typeof dailyPolicyTimeline.ref) =>
      Array.from(new Set(pts.map((p) => (p.modelLabel ? `${p.periodLabel} (${p.modelLabel})` : p.periodLabel))))

    const hasFallbackRange = [...dailyPolicyTimeline.saa, ...dailyPolicyTimeline.taa].some(
      (p) => p.source === 'backfill' || p.source === 'saa_neutral' || p.source === 'carry_forward'
    )

    const lastIdx = uniqueDates.length - 1
    return NextResponse.json({
      success: true,
      startDate: uniqueDates[0],
      endDate: uniqueDates[lastIdx],
      tradingDays: uniqueDates.length,
      hasInterpolatedRange: stitched.hasInterpolatedRange,
      interpolatedUntil: stitched.interpolatedUntil,
      actualStartDate: stitched.actualStartDate,
      totalSummary,
      ...result,
      policiesUsed: {
        refWeights: dailyPolicyTimeline.ref[lastIdx].weights9,
        saaWeights: dailyPolicyTimeline.saa[lastIdx].weights9,
        taaWeights: dailyPolicyTimeline.taa[lastIdx].weights9,
      },
      appliedPoliciesSummary: {
        ref: uniqLabels(dailyPolicyTimeline.ref),
        saa: uniqLabels(dailyPolicyTimeline.saa),
        taa: uniqLabels(dailyPolicyTimeline.taa),
      },
      hasFallbackRange,
      bmTickers,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Attribution analytics error'
    console.error('[API /api/portfolio/analytics/attribution] Error:', err)
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}
