import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { TABLES } from '@/lib/supabase/tables'
import { fetchAll } from '@/lib/supabase/utils'
import { addDays, addYears, format, subYears } from 'date-fns'
import {
  calcEvalTrendData,
  calcMaturityAnalysis,
} from '@/lib/engine/analytics'
import {
  buildAccountMonthlyProjection,
  expandCashflowSchedules,
} from '@/lib/engine/alm-projection'
import { getTtmNonPensionKrwDividendCashIn } from '@/lib/actions/db'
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
    const next30Days = format(addDays(today, 30), 'yyyy-MM-dd')

    // 1. 필요한 DB 데이터 조회 (alm_cashflow_schedules 단일 SSOT 사용)
    const [
      { data: returnRows },
      { data: scheduleRows, error: schedErr },
      { data: summaryRow },
      { data: assetsMaster },
      { data: assAccountRows },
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
      supabase.from(TABLES.categories).select('value').eq('key', 'ass_account'),
    ])

    if (schedErr) {
      throw new Error(`[liquidity API:schedules] ${schedErr.message}`)
    }

    const schedules = (scheduleRows || []) as AlmCashflowScheduleRow[]
    const tComm2 = (summaryRow?.t_comm2 || []) as unknown as Parameters<typeof calcEvalTrendData>[2]
    const asOfDateStr = (summaryRow?.기준일 ? String(summaryRow.기준일).slice(0, 10) : todayStr)
    const asOfDateObj = new Date(`${asOfDateStr}T00:00:00`)

    const assAccounts = ((assAccountRows || []) as Array<{ value: string }>)
      .map((r) => String(r.value || '').trim())
      .filter(Boolean)
    const ttmDividendSummary = await getTtmNonPensionKrwDividendCashIn(
      asOfDateStr,
      assAccounts.length > 0 ? assAccounts : ['한투', '금현물', '불리오']
    )

    // 2. 만기도래 분석 데이터 계산 & 종목 마스터 만기일 맵 생성
    const maturity = calcMaturityAnalysis(tComm2, [], assetsMaster || [], [], asOfDateStr)
    const bondMaturityMap: Record<string, string> = {}
    for (const a of ((assetsMaster || []) as unknown) as Array<{
      계좌?: string | null
      종목코드?: string | null
      만기일?: string | null
    }>) {
      const code = String(a.종목코드 || '').trim()
      const acct = String(a.계좌 || '').trim()
      const ymd = typeof a.만기일 === 'string' ? a.만기일.trim().slice(0, 10) : ''
      if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) continue
      if (acct) bondMaturityMap[`${acct}_${code}`] = ymd
      if (!bondMaturityMap[code]) bondMaturityMap[code] = ymd
    }

    const returnList = ((returnRows || []) as unknown) as Array<{
      기준일: string
      자산군: string
      평가금액: number
    }>

    // 3. 통합 현금흐름 스케줄 일별 이벤트 전개 (occDate > asOfDateStr)
    const events1Y = expandCashflowSchedules(schedules, {
      asOfDate: asOfDateStr,
      horizonEndDate: oneYearLater,
      includeAsOfDate: false,
    })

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
      asOfDateObj,
      maturity
    )

    // 5. 계좌별 총자산 및 가용자금 월간 시계열 투사 데이터 계산
    const liquidityAnalysis = buildAccountMonthlyProjection({
      tComm2,
      schedules,
      maturityRows: maturity,
      asOfDate: asOfDateStr,
      acctOrder: [...ALLOCATION_ACCOUNTS],
      horizonMonths,
    })

    // 6. 향후 30일 자금 일정 (대시보드 등 재사용)
    const upcomingCashflows = events1Y.filter((e) => e.date > asOfDateStr && e.date <= next30Days)

    return NextResponse.json({
      success: true,
      horizonMonths,
      evalTrend,
      maturity,
      liquidityAnalysis,
      upcomingCashflows,
      ttmDividendSummary,
      bondMaturityMap,
      data: {
        horizonMonths,
        evalTrend,
        maturity,
        liquidityAnalysis,
        upcomingCashflows,
        ttmDividendSummary,
        bondMaturityMap,
      },
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Liquidity analytics error'
    console.error('[API /api/portfolio/analytics/liquidity] Error:', err)
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}
