import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { TABLES } from '@/lib/supabase/tables'
import { format } from 'date-fns'
import { buildAssetPerformanceData } from '@/lib/engine/asset-performance'
import {
  TotalProfitYearRow,
  buildStitchedTotalPortfolioSeries,
  computePeriodMwrSummary,
} from '@/lib/engine/portfolio-return-stitcher'

interface InvestmentReturnRow {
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

    const startDate = searchParams.get('startDate') || ''
    const endDate = searchParams.get('endDate') || ''

    // 1. Load latest_portfolio_summary.total_profit (2024/2025 confirmed annual returns & avg capital)
    const { data: summaryRows } = await supabase
      .from(TABLES.latest_portfolio_summary)
      .select('total_profit')
      .limit(1)
    const totalProfitRows: TotalProfitYearRow[] = Array.isArray(summaryRows?.[0]?.total_profit)
      ? (summaryRows[0].total_profit as TotalProfitYearRow[])
      : []

    // 2. Load return rows (anchor 2025-12-31 included for <합계> stitching)
    const fetchMinDate = startDate && startDate > '2025-12-31' ? '2025-12-31' : startDate
    const returnRows: InvestmentReturnRow[] = []
    const limit = 1000
    let start = 0
    while (true) {
      let query = supabase
        .from(TABLES.return)
        .select('기준일, 자산군, 세부자산군, 세부자산군2, 총손익, 평가금액')
        .or('세부자산군2.is.null,세부자산군2.eq.,세부자산군2.eq.""')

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
      기준일: r.기준일.substring(0, 10),
    }))

    const totalOnlyRows = normalizedAll.filter((r) => r.자산군 === '<합계>')
    const effectiveEnd =
      endDate ||
      (totalOnlyRows.length > 0 ? totalOnlyRows[totalOnlyRows.length - 1].기준일 : format(new Date(), 'yyyy-MM-dd'))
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

    // For individual 5 asset classes, restrict to actual daily measurement start (>= actualStartDate)
    const assetStartBound =
      startDate && startDate > stitchedTotal.actualStartDate
        ? startDate
        : stitchedTotal.actualStartDate
    let base = normalizedAll.filter((r) => r.기준일 >= assetStartBound)
    if (endDate) base = base.filter((r) => r.기준일 <= endDate)

    const uniqueDates = Array.from(new Set(base.map((r) => r.기준일))).sort()

    // BM 데이터를 가져옵니다.
    const activeStartDate = uniqueDates.length > 0 ? uniqueDates[0] : assetStartBound
    const activeEndDate = uniqueDates.length > 0 ? uniqueDates[uniqueDates.length - 1] : effectiveEnd
    const bmData = await buildAssetPerformanceData(['선진국', '국내', '실물자산', '인컴자산', '채권'], activeStartDate, activeEndDate)

    // 헬퍼: 자산군별 MyPF 일별 수익률 산출 및 BM 병합
    const calcMyPfAssetSeries = (bmKey: string, filterFn: (r: InvestmentReturnRow) => boolean) => {
      const filtered = base.filter(filterFn).sort((a, b) => a.기준일.localeCompare(b.기준일))
      const dateMap = new Map<string, { 총손익: number; 평가금액: number }>()
      for (const f of filtered) {
        dateMap.set(f.기준일, {
          총손익: (dateMap.get(f.기준일)?.총손익 || 0) + (f.총손익 || 0),
          평가금액: (dateMap.get(f.기준일)?.평가금액 || 0) + (f.평가금액 || 0),
        })
      }

      let prevProfit = 0
      let prevEval = 0
      let cumReturn = 0
      let maxCum = 0

      const series: Array<{ 기준일: string; MyPF: number; BM: number; DD: number | null; isInterpolated?: boolean }> = []
      
      const bmAssetData = bmData[bmKey]
      const bmDateMap = new Map<string, number>()
      if (bmAssetData) {
        for (let i = 0; i < bmAssetData.dates.length; i++) {
          bmDateMap.set(bmAssetData.dates[i], bmAssetData.benchmarkCumReturns[i])
        }
      }

      for (let i = 0; i < uniqueDates.length; i++) {
        const d = uniqueDates[i]
        const cur = dateMap.get(d) || { 총손익: prevProfit, 평가금액: prevEval }

        if (i === 0) {
          prevProfit = cur.총손익
          prevEval = cur.평가금액
          series.push({ 기준일: d, MyPF: 0, BM: 0, DD: 0 })
          continue
        }

        const prevDate = uniqueDates[i - 1]
        const isNewYear = d.substring(0, 4) !== prevDate.substring(0, 4)
        const dailyProfit = isNewYear ? cur.총손익 : cur.총손익 - prevProfit
        const dailyReturn = prevEval > 0 ? (dailyProfit / prevEval) * 100 : 0
        cumReturn = (1 + cumReturn) * (1 + dailyReturn / 100) - 1
        const cumPercent = Number((cumReturn * 100).toFixed(2))

        if (cumPercent > maxCum) maxCum = cumPercent
        const dd = maxCum > 0 ? Number((((cumPercent - maxCum) / (100 + maxCum)) * 100).toFixed(2)) : cumPercent < 0 ? cumPercent : 0

        const bmCumFloat = bmDateMap.get(d) || (series.length > 0 ? series[series.length - 1].BM / 100 : 0)
        const bmCum = Number((bmCumFloat * 100).toFixed(2))

        series.push({
          기준일: d,
          MyPF: cumPercent,
          BM: bmCum,
          DD: dd,
        })

        prevProfit = cur.총손익
        prevEval = cur.평가금액
      }

      return series
    }

    const stitchedTotalFormatted = stitchedTotal.series.map((p) => ({
      기준일: p.date,
      MyPF: p.cumPct,
      BM: 0,
      DD: p.ddPct,
      isInterpolated: p.isInterpolated,
    }))

    const performance = {
      전체: stitchedTotalFormatted,
      선진국: calcMyPfAssetSeries('선진국', (r) => r.자산군 === '주식' && r.세부자산군 === '선진국' && (!r.세부자산군2 || r.세부자산군2 === '')),
      국내: calcMyPfAssetSeries('국내', (r) => r.자산군 === '주식' && ['국내', '신흥국'].includes(r.세부자산군) && (!r.세부자산군2 || r.세부자산군2 === '')),
      실물자산: calcMyPfAssetSeries('실물자산', (r) => r.자산군 === '대체자산' && r.세부자산군 === '실물자산' && (!r.세부자산군2 || r.세부자산군2 === '')),
      인컴자산: calcMyPfAssetSeries('인컴자산', (r) => r.자산군 === '대체자산' && r.세부자산군 === '인컴자산' && (!r.세부자산군2 || r.세부자산군2 === '')),
      채권: calcMyPfAssetSeries('채권', (r) => r.자산군 === '채권' && (!r.세부자산군 || r.세부자산군 === '') && (!r.세부자산군2 || r.세부자산군2 === '')),
    }

    return NextResponse.json({
      success: true,
      performance,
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
