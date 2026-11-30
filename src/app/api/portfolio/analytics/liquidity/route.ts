import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { TABLES } from '@/lib/supabase/tables'
import { fetchAll } from '@/lib/supabase/utils'
import { addDays, addMonths, addYears, format, subYears } from 'date-fns'
import {
  calcEvalTrendData,
  calcMaturityAnalysis,
  calcLiquidityAnalysis,
} from '@/lib/engine/analytics'
import { expandCashflowSchedulesToEvents } from '@/lib/engine/alm-projection'
import { AlmCashflowScheduleRow } from '@/lib/engine/alm-tpa-types'
import { ALLOCATION_ACCOUNTS } from '@/lib/engine/types'

export async function GET(req: NextRequest) {
  try {
    const supabase = createAdminClient()
    const { searchParams } = new URL(req.url)
    const rawMonths = Number(searchParams.get('months') || 12)
    const horizonMonths = [12, 24, 36].includes(rawMonths) ? rawMonths : 12

    const today = new Date()
    const todayStr = format(today, 'yyyy-MM-dd')
    const oneYearAgo = format(subYears(today, 1), 'yyyy-MM-dd')
    const oneYearLater = format(addYears(today, 1), 'yyyy-MM-dd')
    const horizonEnd = format(addMonths(today, horizonMonths + 1), 'yyyy-MM-dd')
    const next30Days = format(addDays(today, 30), 'yyyy-MM-dd')

    // 1. 필요한 DB 데이터 조회 (alm_cashflow_schedules 단일 SSOT 사용)
    const [
      { data: returnRows },
      { data: scheduleRows, error: schedErr },
      { data: summaryRow },
      { data: assetsMaster },
    ] = await Promise.all([
      supabase
        .from(TABLES.return)
        .select('기준일, 자산군, 평가금액')
        .eq('자산군', '<합계>')
        .gte('기준일', oneYearAgo)
        .order('기준일', { ascending: true }),
      supabase
        .from(TABLES.alm_cashflow_schedules)
        .select('*')
        .order('id', { ascending: true }),
      supabase.from(TABLES.latest_portfolio_summary).select('*').eq('id', 'latest').single(),
      fetchAll(supabase, TABLES.assets),
    ])

    if (schedErr) {
      throw new Error(`[liquidity API:schedules] ${schedErr.message}`)
    }

    const schedules = (scheduleRows || []) as AlmCashflowScheduleRow[]
    const tComm2 = (summaryRow?.t_comm2 || []) as unknown as Parameters<typeof calcEvalTrendData>[2]

    // 2. 만기도래 분석 데이터 계산
    const maturity = calcMaturityAnalysis(tComm2, [], assetsMaster || [], [], todayStr)

    const returnList = ((returnRows || []) as unknown) as Array<{
      기준일: string
      자산군: string
      평가금액: number
    }>

    // 3. 통합 현금흐름 스케줄 일별 이벤트 전개
    const events1Y = expandCashflowSchedulesToEvents(schedules, todayStr, oneYearLater)
    const eventsHorizon =
      horizonMonths === 12
        ? events1Y
        : expandCashflowSchedulesToEvents(schedules, todayStr, horizonEnd)

    const toFlowRows = (evts: typeof events1Y) =>
      evts.map((e) => ({
        거래일자: e.date,
        계좌: e.account,
        자금유출입: e.amountKrw,
        제목: e.title,
      }))

    // 4. 5개 추세선 차트 데이터 계산 (향후 1년 순수 현금흐름 + 만기 반영)
    const evalTrend = calcEvalTrendData(
      returnList,
      toFlowRows(events1Y),
      tComm2,
      today,
      maturity
    )

    // 5. 계좌별 총자산 및 가용자금 월간 시계열 투사 데이터 계산
    const liquidityAnalysis = calcLiquidityAnalysis(
      tComm2,
      toFlowRows(eventsHorizon),
      maturity,
      today,
      [...ALLOCATION_ACCOUNTS],
      horizonMonths
    )

    // 6. 향후 30일 자금 일정 (대시보드 등 재사용)
    const upcomingCashflows = events1Y.filter((e) => e.date >= todayStr && e.date <= next30Days)

    return NextResponse.json({
      success: true,
      horizonMonths,
      evalTrend,
      maturity,
      liquidityAnalysis,
      upcomingCashflows,
      data: {
        horizonMonths,
        evalTrend,
        maturity,
        liquidityAnalysis,
        upcomingCashflows,
      },
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Liquidity analytics error'
    console.error('[API /api/portfolio/analytics/liquidity] Error:', err)
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}
