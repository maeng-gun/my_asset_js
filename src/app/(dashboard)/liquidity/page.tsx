'use client'

import { useQuery } from '@tanstack/react-query'
import { useLiquidityUiStore } from '@/lib/stores/navigation-state'
import { useRestoreScrollPosition } from '@/hooks/useRestoreScrollPosition'
import { Tabs, TabItem } from '@/components/ui/tabs'
import {
  getActiveParameterBundle,
  getAlmCashflowSchedules,
  getAlmConfig,
  getLatestPortfolioSummary,
} from '@/lib/actions/db'
import {
  AlmCashflowScheduleRow,
  AlmConfigRow,
  LiabilityWithSummary,
  TtmDividendSummary,
} from '@/lib/engine/alm-tpa-types'
import { AllocationParameterBundle } from '@/lib/engine/parameter-types'
import { LatestPortfolioSummary } from '@/lib/engine/types'
import { CalendarClock, Landmark, TableProperties } from 'lucide-react'
import { AlmOverviewTab } from './_components/AlmOverviewTab'
import { CashflowAndAlmConfigTab } from './_components/CashflowAndAlmConfigTab'
import { AccountProjectionTab } from './_components/AccountProjectionTab'
import { useRegisterAgentPageContext } from '@/hooks/useRegisterAgentPageContext'

const TABS: TabItem[] = [
  { id: 'overview', label: 'ALM 대시보드 & 투사', icon: Landmark },
  { id: 'schedule', label: '현금흐름 & 부채·설정', icon: CalendarClock },
  { id: 'accounts', label: '계좌별 월간 추이표', icon: TableProperties },
]

export default function LiquidityPage() {
  const [liquidityUi, setLiquidityUi] = useLiquidityUiStore()
  const activeTab = liquidityUi.activeTab
  const setActiveTab = (tab: string) => setLiquidityUi({ activeTab: tab })
  const horizonMonths = liquidityUi.horizonMonths
  const setHorizonMonths = (m: 12 | 24 | 36) => setLiquidityUi({ horizonMonths: m })
  useRestoreScrollPosition(`/liquidity::${activeTab}`)

  useRegisterAgentPageContext({
    route: '/liquidity',
    page_title: '유동성 · ALM',
    active_tab: activeTab,
    filters: { horizon_months: horizonMonths },
  })

  const { data: summary } = useQuery({
    queryKey: ['latest-portfolio-summary'],
    queryFn: async () => (await getLatestPortfolioSummary()) as LatestPortfolioSummary,
  })

  const { data: almConfig = null } = useQuery({
    queryKey: ['alm-config'],
    queryFn: async () => (await getAlmConfig()) as AlmConfigRow | null,
  })

  const { data: schedules = [] } = useQuery({
    queryKey: ['alm-cashflow-schedules'],
    queryFn: async () => (await getAlmCashflowSchedules()) as AlmCashflowScheduleRow[],
  })

  const { data: liabilitiesRes } = useQuery({
    queryKey: ['liabilities'],
    queryFn: async () => {
      const res = await fetch('/api/liabilities')
      if (!res.ok) throw new Error('부채 목록 조회 실패')
      return (await res.json()) as { liabilities: LiabilityWithSummary[] }
    },
  })
  const liabilities = liabilitiesRes?.liabilities ?? []

  const { data: activeBundle = null } = useQuery({
    queryKey: ['active-parameter-bundle'],
    queryFn: async () => (await getActiveParameterBundle()) as AllocationParameterBundle | null,
  })

  const { data: analyticsData, isLoading: isAnalyticsLoading } = useQuery({
    queryKey: ['liquidity-analytics', horizonMonths],
    queryFn: async () => {
      const res = await fetch(`/api/portfolio/analytics/liquidity?months=${horizonMonths}`)
      if (!res.ok) throw new Error('유동성 분석 데이터 조회 실패')
      return await res.json()
    },
  })

  const evalTrend = (analyticsData?.evalTrend || analyticsData?.data?.evalTrend || []) as Array<{
    기준일: string
    과거평가액?: number
    예상평가액?: number
    투자가능자산?: number
    현금화가능자산?: number
    인출가능현금?: number
  }>
  const maturityList = (analyticsData?.maturity || analyticsData?.data?.maturity || []) as Array<{
    계좌: string
    종목명: string
    종목코드: string
    평가금액: number
    만기일: string
  }>
  const liquidityData = analyticsData?.liquidityAnalysis || analyticsData?.data?.liquidityAnalysis
  const ttmDividendSummary = (analyticsData?.ttmDividendSummary ||
    analyticsData?.data?.ttmDividendSummary ||
    null) as TtmDividendSummary | null
  const bondMaturityMap = (analyticsData?.bondMaturityMap ||
    analyticsData?.data?.bondMaturityMap ||
    {}) as Record<string, string>

  return (
    <div className="space-y-6">
      <Tabs tabs={TABS} activeTab={activeTab} onChange={setActiveTab} />

      {activeTab === 'overview' && (
        <AlmOverviewTab
          summary={summary}
          almConfig={almConfig}
          liabilities={liabilities}
          schedules={schedules}
          evalTrend={evalTrend}
          nonPensionMortgageAccounts={activeBundle?.nonPensionMortgageAccounts ?? []}
          ttmDividendSummary={ttmDividendSummary}
          bondMaturityMap={bondMaturityMap}
          onGoToScheduleTab={() => setActiveTab('schedule')}
        />
      )}

      {activeTab === 'schedule' && (
        <CashflowAndAlmConfigTab
          almConfig={almConfig}
          liabilities={liabilities}
          schedules={schedules}
          maturityList={maturityList}
          nonPensionMortgageAccounts={activeBundle?.nonPensionMortgageAccounts ?? []}
        />
      )}

      {activeTab === 'accounts' && (
        <AccountProjectionTab
          summary={summary}
          schedules={schedules}
          maturityList={maturityList}
          liquidityData={liquidityData}
          horizonMonths={horizonMonths}
          setHorizonMonths={setHorizonMonths}
          isLoading={isAnalyticsLoading}
        />
      )}
    </div>
  )
}
