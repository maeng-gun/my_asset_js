'use client'

import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useInvestmentUiStore } from '@/lib/stores/navigation-state'
import { useRestoreScrollPosition } from '@/hooks/useRestoreScrollPosition'
import { Card, CardHeader, CardBody } from '@/components/ui/card'
import { Tabs, TabItem } from '@/components/ui/tabs'
import { EChartsWrapper } from '@/components/charts/echarts-wrapper'
import { formatPercent } from '@/lib/utils'
import { subMonths, subYears, format } from 'date-fns'
import { getAllTickers } from '@/lib/actions/db'
import {
  TrendingUp,
  Search,
  Calendar,
  Layers,
  GitBranch,
  Shield,
} from 'lucide-react'
import { FiveStageAttributionTab } from './_components/FiveStageAttributionTab'
import { TpaRiskXRayTab } from './_components/TpaRiskXRayTab'
import { useRegisterAgentPageContext } from '@/hooks/useRegisterAgentPageContext'

const TABS: TabItem[] = [
  { id: 'attribution', label: '자산배분 성과귀속', icon: GitBranch },
  { id: 'xray', label: '리스크 X-Ray', icon: Shield },
  { id: 'performance', label: '자산군별 투자성과', icon: TrendingUp },
  { id: 'search', label: '종목 탐색', icon: Search },
]

const VALID_TAB_IDS = new Set(TABS.map((t) => t.id))

const ASSET_CLASSES = [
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
type AssetClassType = (typeof ASSET_CLASSES)[number]

function subscribeLocationSearch(listener: () => void) {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener('popstate', listener)
  return () => window.removeEventListener('popstate', listener)
}

function getTabFromSearchSnapshot(): string | null {
  if (typeof window === 'undefined') return null
  const tabParam = new URLSearchParams(window.location.search).get('tab')
  return tabParam && VALID_TAB_IDS.has(tabParam) ? tabParam : null
}

function getTabFromSearchServerSnapshot(): string | null {
  return null
}

export default function InvestmentStrategyPage() {
  const [investmentUi, setInvestmentUi] = useInvestmentUiStore()
  const activeTab = investmentUi.activeTab

  const setActiveTab = (tabId: string) => {
    setInvestmentUi({ activeTab: tabId })
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href)
      url.searchParams.set('tab', tabId)
      window.history.replaceState(null, '', url.toString())
    }
  }

  // Deep-link precedence: honor explicit ?tab= param once on mount
  useEffect(() => {
    if (typeof window === 'undefined') return
    const tabParam = new URLSearchParams(window.location.search).get('tab')
    if (tabParam && VALID_TAB_IDS.has(tabParam)) {
      setInvestmentUi({ activeTab: tabParam })
    }
  }, [setInvestmentUi])

  useRestoreScrollPosition(`/strategy/investment::${activeTab}`)

  const selectedAsset = investmentUi.selectedAsset as AssetClassType
  const setSelectedAsset = (a: AssetClassType) => setInvestmentUi({ selectedAsset: a })
  const startDate = investmentUi.perfStartDate
  const setStartDate = (d: string) => setInvestmentUi({ perfStartDate: d })
  const endDate = investmentUi.perfEndDate
  const setEndDate = (d: string) => setInvestmentUi({ perfEndDate: d })

  const setQuickDate = (type: string) => {
    const end = new Date()
    setEndDate(format(end, 'yyyy-MM-dd'))
    if (type === '전체(2024~)') {
      setStartDate('2024-01-01')
    } else if (type === 'YTD') {
      setStartDate(format(new Date(end.getFullYear(), 0, 1), 'yyyy-MM-dd'))
    } else if (type === '1m') {
      setStartDate(format(subMonths(end, 1), 'yyyy-MM-dd'))
    } else if (type === '3m') {
      setStartDate(format(subMonths(end, 3), 'yyyy-MM-dd'))
    } else if (type === '6m') {
      setStartDate(format(subMonths(end, 6), 'yyyy-MM-dd'))
    } else if (type === '1Y') {
      setStartDate(format(subYears(end, 1), 'yyyy-MM-dd'))
    } else if (type === '2Y') {
      setStartDate(format(subYears(end, 2), 'yyyy-MM-dd'))
    } else if (type === '3Y') {
      setStartDate(format(subYears(end, 3), 'yyyy-MM-dd'))
    } else if (type === '5Y') {
      setStartDate(format(subYears(end, 5), 'yyyy-MM-dd'))
    } else if (type === '10Y') {
      setStartDate(format(subYears(end, 10), 'yyyy-MM-dd'))
    }
  }

  // 종목 탐색 상태
  const searchTicker = investmentUi.searchTicker
  const setSearchTicker = (v: string) => setInvestmentUi({ searchTicker: v })
  const searchBm = investmentUi.searchBm
  const setSearchBm = (v: string) => setInvestmentUi({ searchBm: v })
  const activeSearchTicker = investmentUi.activeSearchTicker
  const setActiveSearchTicker = (v: string) => setInvestmentUi({ activeSearchTicker: v })
  const searchStartDate = investmentUi.searchStartDate
  const setSearchStartDate = (v: string) => setInvestmentUi({ searchStartDate: v })
  const searchEndDate = investmentUi.searchEndDate
  const setSearchEndDate = (v: string) => setInvestmentUi({ searchEndDate: v })
  const activeSearchStartDate = investmentUi.activeSearchStartDate
  const setActiveSearchStartDate = (v: string) => setInvestmentUi({ activeSearchStartDate: v })
  const activeSearchEndDate = investmentUi.activeSearchEndDate
  const setActiveSearchEndDate = (v: string) => setInvestmentUi({ activeSearchEndDate: v })

  useRegisterAgentPageContext({
    route: '/strategy/investment',
    page_title: '성과·리스크',
    active_tab: activeTab,
    filters: {
      asset_class: selectedAsset,
      start_date: startDate,
      end_date: endDate,
      search_ticker: activeSearchTicker || null,
      benchmark: searchBm,
    },
  })

  // 전체 종목 목록 로드
  const { data: tickersData } = useQuery({
    queryKey: ['all-tickers'],
    queryFn: async () => {
      const data = await getAllTickers()
      return data as { 티커: string; 종목명: string }[]
    },
  })

  const getDisplayName = (ticker: string) => {
    if (!ticker) return '종목을 선택해주세요'
    const cleanTicker = ticker.replace(/\.KS$/, '')
    const found = tickersData?.find((t) => t.티커 === ticker)
    return found ? `${found.종목명}(${cleanTicker})` : cleanTicker
  }
  const activeTickerDisplay = getDisplayName(activeSearchTicker)
  const bmDisplay = searchBm === '226490.KS' ? 'KODEX 코스피(226490)' : searchBm === '360750.KS' ? 'TIGER 미국S&P500(360750)' : getDisplayName(searchBm)

  // 1. 5대 자산군 투자성과 API 쿼리
  const { data: perfData, isLoading: isPerfLoading } = useQuery({
    queryKey: ['investment-analytics', startDate, endDate],
    queryFn: async () => {
      const res = await fetch(
        `/api/portfolio/analytics/investment?startDate=${startDate}&endDate=${endDate}`
      )
      if (!res.ok) throw new Error('투자성과 분석 데이터 로드 실패')
      const json = await res.json()
      return json
    },
  })

  // 2. 종목 탐색 정밀 분석 API 쿼리 (외부 API 연동)
  const { data: tickerData, isLoading: isTickerLoading, refetch: refetchTicker } = useQuery({
    queryKey: ['ticker-analysis', activeSearchTicker, searchBm, activeSearchStartDate, activeSearchEndDate],
    queryFn: async () => {
      const res = await fetch(
        `/api/ticker?ticker=${activeSearchTicker}&benchmark=${searchBm}&startDate=${activeSearchStartDate}&endDate=${activeSearchEndDate}`
      )
      if (!res.ok) throw new Error('종목 분석 데이터 로드 실패')
      const json = await res.json()
      return json?.data
    },
    enabled: !!activeSearchTicker,
  })

  const currentSeries = (perfData?.performance?.[selectedAsset] || []) as Array<{
    기준일: string
    MyPF: number
    BM: number
    DD: number | null
    isInterpolated?: boolean
  }>

  const totalSummary = perfData?.totalSummary as
    | {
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
    | undefined

  const selectedBmMeta = (perfData?.benchmarkMeta?.[selectedAsset] || null) as
    | {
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
    | null

  const hasTotalInterp =
    selectedAsset === '전체' && currentSeries.some((d) => d.isInterpolated)
  const firstActualIdx = currentSeries.findIndex((d) => !d.isInterpolated)
  const lastInterpDate = hasTotalInterp
    ? [...currentSeries].reverse().find((d) => d.isInterpolated)?.기준일
    : undefined

  // 1. 자산군 누적수익률 ECharts 옵션
  const perfChartOption = {
    backgroundColor: 'transparent',
    tooltip: { trigger: 'axis' },
    legend: {
      data:
        selectedAsset === '전체'
          ? hasTotalInterp
            ? ['MyPF 보간(연간확정)', 'MyPF 실측(2026~)']
            : ['MyPF 누적수익률']
          : ['MyPF 누적수익률', 'BM 누적수익률'],
      textStyle: { color: '#94a3b8' },
      right: '2%',
      top: '5%',
    },
    grid: { left: '3%', right: '4%', bottom: '12%', top: '18%', containLabel: true },
    xAxis: {
      type: 'category',
      data: currentSeries.map((d) => d.기준일),
      axisLine: { lineStyle: { color: '#334155' } },
      axisLabel: { color: '#94a3b8', fontSize: 10 },
    },
    yAxis: [
    {
      position: "left",
      type: 'value',
      name: '수익률(%)',
      nameTextStyle: { color: '#94a3b8' },
      axisLine: { lineStyle: { color: '#334155' } },
      splitLine: { lineStyle: { color: '#1e293b' } },
      axisLabel: { color: '#94a3b8' },
    },
    {
      position: "right",
      type: 'value',
      name: '수익률(%)',
      nameTextStyle: { color: '#94a3b8' },
      axisLine: { lineStyle: { color: '#334155' } },
      splitLine: { lineStyle: { color: '#1e293b' } },
      axisLabel: { color: '#94a3b8' },
    }
  ],
    series:
      selectedAsset === '전체' && hasTotalInterp
        ? [
            {
              name: 'MyPF 보간(연간확정)',
              type: 'line',
              data: currentSeries.map((d, idx) =>
                d.isInterpolated || idx === firstActualIdx ? d.MyPF : null
              ),
              smooth: false,
              symbol: 'none',
              color: '#34d399',
              lineStyle: { width: 2, type: 'dashed' },
              markArea: lastInterpDate
                ? {
                    silent: true,
                    itemStyle: { color: 'rgba(148, 163, 184, 0.08)' },
                    label: {
                      show: true,
                      position: 'insideTopLeft',
                      color: '#94a3b8',
                      fontSize: 10,
                      formatter: '2024~2025 연간확정 기하보간',
                    },
                    data: [[{ xAxis: currentSeries[0]?.기준일 }, { xAxis: lastInterpDate }]],
                  }
                : undefined,
            },
            {
              name: 'MyPF 실측(2026~)',
              type: 'line',
              data: currentSeries.map((d) => (!d.isInterpolated ? d.MyPF : null)),
              smooth: true,
              symbol: 'none',
              color: '#10b981',
              lineStyle: { width: 2.5 },
            },
          ]
        : [
            {
              name: 'MyPF 누적수익률',
              type: 'line',
              data: currentSeries.map((d) => d.MyPF),
              smooth: true,
              symbol: 'none',
              color: '#10b981',
              lineStyle: { width: 2.5 },
            },
            ...(selectedAsset === '전체'
              ? []
              : [
                  {
                    name: 'BM 누적수익률',
                    type: 'line',
                    data: currentSeries.map((d) => d.BM),
                    smooth: true,
                    symbol: 'none',
                    color: '#94a3b8',
                    lineStyle: { width: 2, type: 'dashed' },
                  },
                ]),
          ],
  }

  // 2. Drawdown (낙폭) ECharts 옵션
  const ddChartOption = {
    backgroundColor: 'transparent',
    tooltip: { trigger: 'axis' },
    legend: {
      data: ['Drawdown (DD)'],
      textStyle: { color: '#94a3b8' },
      right: '2%',
      top: '5%',
    },
    grid: { left: '3%', right: '4%', bottom: '12%', top: '20%', containLabel: true },
    xAxis: {
      type: 'category',
      data: currentSeries.map((d) => d.기준일),
      axisLine: { lineStyle: { color: '#334155' } },
      axisLabel: { color: '#94a3b8', fontSize: 10 },
    },
    yAxis: [
    {
      position: "left",
      type: 'value',
      name: '낙폭(%)',
      nameTextStyle: { color: '#94a3b8' },
      axisLine: { lineStyle: { color: '#334155' } },
      splitLine: { lineStyle: { color: '#1e293b' } },
      axisLabel: { color: '#94a3b8' },
    },
    {
      position: "right",
      type: 'value',
      name: '낙폭(%)',
      nameTextStyle: { color: '#94a3b8' },
      axisLine: { lineStyle: { color: '#334155' } },
      splitLine: { lineStyle: { color: '#1e293b' } },
      axisLabel: { color: '#94a3b8' },
    }
  ],
    series: [
      {
        name: 'Drawdown (DD)',
        type: 'line',
        data: currentSeries.map((d) => d.DD),
        smooth: true,
        symbol: 'none',
        lineStyle: { color: '#f43f5e', width: 1.5 },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: 'rgba(244, 63, 94, 0.4)' },
              { offset: 1, color: 'rgba(244, 63, 94, 0.05)' },
            ],
          },
        },
      },
    ],
  }

  // 3. 종목 탐색 누적수익률 ECharts 옵션
  const tickerDates = tickerData?.dates || []
  const tickerCumList = tickerData?.tickerCumReturns || []
  const bmCumList = tickerData?.benchmarkCumReturns || []

  const tickerCumChartOption = {
    backgroundColor: 'transparent',
    tooltip: { trigger: 'axis' },
    legend: {
      data: [`${activeTickerDisplay} 누적수익률`, `${bmDisplay} 벤치마크`],
      textStyle: { color: '#94a3b8' },
      right: '2%',
      top: '5%',
    },
    grid: { left: '3%', right: '4%', bottom: '12%', top: '18%', containLabel: true },
    xAxis: {
      type: 'category',
      data: tickerDates,
      axisLine: { lineStyle: { color: '#334155' } },
      axisLabel: { color: '#94a3b8', fontSize: 10 },
    },
    yAxis: [
    {
      position: "left",
      type: 'value',
      name: '수익률(%)',
      nameTextStyle: { color: '#94a3b8' },
      axisLine: { lineStyle: { color: '#334155' } },
      splitLine: { lineStyle: { color: '#1e293b' } },
      axisLabel: { color: '#94a3b8' },
    },
    {
      position: "right",
      type: 'value',
      name: '수익률(%)',
      nameTextStyle: { color: '#94a3b8' },
      axisLine: { lineStyle: { color: '#334155' } },
      splitLine: { lineStyle: { color: '#1e293b' } },
      axisLabel: { color: '#94a3b8' },
    }
  ],
    series: [
      {
        name: `${activeTickerDisplay} 누적수익률`,
        type: 'line',
        data: tickerCumList.map((val: number) => Number((val * 100).toFixed(2))),
        smooth: true,
        symbol: 'none',
        color: '#38bdf8',
        lineStyle: { width: 2.5 },
      },
      {
        name: `${bmDisplay} 벤치마크`,
        type: 'line',
        data: bmCumList.map((val: number) => Number((val * 100).toFixed(2))),
        smooth: true,
        symbol: 'none',
        color: '#94a3b8',
        lineStyle: { width: 2, type: 'dashed' },
      },
    ],
  }

  const tickerDDChartOption = {
    backgroundColor: 'transparent',
    tooltip: { trigger: 'axis' },
    legend: {
      data: ['Drawdown (DD)'],
      textStyle: { color: '#94a3b8' },
      right: '2%',
      top: '5%',
    },
    grid: { left: '3%', right: '4%', bottom: '12%', top: '20%', containLabel: true },
    xAxis: {
      type: 'category',
      data: tickerDates,
      axisLine: { lineStyle: { color: '#334155' } },
      axisLabel: { color: '#94a3b8', fontSize: 10 },
    },
    yAxis: [
    {
      position: "left",
      type: 'value',
      name: '낙폭(%)',
      nameTextStyle: { color: '#94a3b8' },
      axisLine: { lineStyle: { color: '#334155' } },
      splitLine: { lineStyle: { color: '#1e293b' } },
      axisLabel: { color: '#94a3b8' },
    },
    {
      position: "right",
      type: 'value',
      name: '낙폭(%)',
      nameTextStyle: { color: '#94a3b8' },
      axisLine: { lineStyle: { color: '#334155' } },
      splitLine: { lineStyle: { color: '#1e293b' } },
      axisLabel: { color: '#94a3b8' },
    }
  ],
    series: [
      {
        name: 'Drawdown (DD)',
        type: 'line',
        // calculate MDD array inline for chart
        data: (() => {
          let peak = 1
          return tickerCumList.map((cumRet: number) => {
            const wealth = 1 + cumRet
            if (wealth > peak) peak = wealth
            return peak > 1 ? Number((((wealth - peak) / peak) * 100).toFixed(2)) : (cumRet < 0 ? Number((cumRet * 100).toFixed(2)) : 0)
          })
        })(),
        smooth: true,
        symbol: 'none',
        lineStyle: { color: '#f43f5e', width: 1.5 },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: 'rgba(244, 63, 94, 0.4)' },
              { offset: 1, color: 'rgba(244, 63, 94, 0.05)' },
            ],
          },
        },
      },
    ],
  }

  // 4. 연도별 수익률 막대 차트
  const yearlyRetList = tickerData?.yearlyRet || []
  const yearlyChartOption = {
    backgroundColor: 'transparent',
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: {
      data: [`${activeTickerDisplay}`, `${bmDisplay}`],
      textStyle: { color: '#94a3b8' },
      right: '2%',
      top: '5%',
    },
    grid: { left: '3%', right: '4%', bottom: '12%', top: '18%', containLabel: true },
    xAxis: {
      type: 'category',
      data: yearlyRetList.map((d: any) => d.year),
      axisLine: { lineStyle: { color: '#334155' } },
      axisLabel: { color: '#94a3b8' },
    },
    yAxis: {
      type: 'value',
      name: '수익률(%)',
      nameTextStyle: { color: '#94a3b8' },
      axisLine: { lineStyle: { color: '#334155' } },
      splitLine: { lineStyle: { color: '#1e293b' } },
      axisLabel: { color: '#94a3b8' },
    },
    series: [
      {
        name: `${activeTickerDisplay}`,
        type: 'bar',
        data: yearlyRetList.map((d: any) => d.ticker),
        itemStyle: { color: '#38bdf8' },
      },
      {
        name: `${bmDisplay}`,
        type: 'bar',
        data: yearlyRetList.map((d: any) => d.bm),
        itemStyle: { color: '#94a3b8' },
      },
    ],
  }

  // 5. 월별 수익률 히트맵 차트
  const monthlyRetList = tickerData?.monthlyRet || []
  const years = Array.from(new Set(monthlyRetList.map((d: any) => d.year)))
  const months = ['1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월']
  
  const heatmapData = monthlyRetList.map((d: any) => [
    months.indexOf(`${d.month}월`),
    years.indexOf(d.year),
    d.ret
  ])

  const heatmapChartOption = {
    backgroundColor: 'transparent',
    tooltip: { position: 'top', formatter: (p: any) => `${years[p.data[1]]}년 ${months[p.data[0]]}: ${p.data[2].toFixed(2)}%` },
    grid: { left: '3%', right: '4%', bottom: '12%', top: '5%', containLabel: true },
    xAxis: {
      type: 'category',
      data: months,
      splitArea: { show: true },
      axisLine: { lineStyle: { color: '#334155' } },
      axisLabel: { color: '#94a3b8' },
    },
    yAxis: {
      type: 'category',
      data: years,
      splitArea: { show: true },
      axisLine: { lineStyle: { color: '#334155' } },
      axisLabel: { color: '#94a3b8' },
    },
    visualMap: {
      min: -15,
      max: 15,
      calculable: true,
      orient: 'horizontal',
      left: 'center',
      bottom: '0%',
      inRange: { color: ['#f43f5e', '#1e293b', '#10b981'] },
      textStyle: { color: '#94a3b8' }
    },
    series: [{
      name: '월별 수익률',
      type: 'heatmap',
      data: heatmapData,
      label: { show: true, formatter: (p: any) => p.data[2].toFixed(1), color: '#ffffff', fontSize: 10 },
      itemStyle: { borderColor: '#0f172a', borderWidth: 2 }
    }]
  }

  // 6. 롤링 변동성
  const rollingVolList = tickerData?.rollingVol || []
  const rollingVolOption = {
    backgroundColor: 'transparent',
    tooltip: { trigger: 'axis' },
    grid: { left: '3%', right: '4%', bottom: '12%', top: '18%', containLabel: true },
    xAxis: {
      type: 'category',
      data: rollingVolList.map((d: any) => d.date),
      axisLine: { lineStyle: { color: '#334155' } },
      axisLabel: { color: '#94a3b8', fontSize: 10 },
    },
    yAxis: {
      type: 'value',
      name: '연환산 변동성(%)',
      nameTextStyle: { color: '#94a3b8' },
      axisLine: { lineStyle: { color: '#334155' } },
      splitLine: { lineStyle: { color: '#1e293b' } },
      axisLabel: { color: '#94a3b8' },
    },
    series: [{
      name: '롤링 변동성(3Y)',
      type: 'line',
      data: rollingVolList.map((d: any) => d.vol),
      smooth: true,
      symbol: 'none',
      color: '#f59e0b',
      lineStyle: { width: 1.5 }
    }]
  }

  // 7. 롤링 샤프지수
  const rollingSharpeList = tickerData?.rollingSharpe || []
  const rollingSharpeOption = {
    backgroundColor: 'transparent',
    tooltip: { trigger: 'axis' },
    grid: { left: '3%', right: '4%', bottom: '12%', top: '18%', containLabel: true },
    xAxis: {
      type: 'category',
      data: rollingSharpeList.map((d: any) => d.date),
      axisLine: { lineStyle: { color: '#334155' } },
      axisLabel: { color: '#94a3b8', fontSize: 10 },
    },
    yAxis: {
      type: 'value',
      name: '샤프지수',
      nameTextStyle: { color: '#94a3b8' },
      axisLine: { lineStyle: { color: '#334155' } },
      splitLine: { lineStyle: { color: '#1e293b' } },
      axisLabel: { color: '#94a3b8' },
    },
    series: [{
      name: '롤링 샤프지수(3Y)',
      type: 'line',
      data: rollingSharpeList.map((d: any) => d.sharpe),
      smooth: true,
      symbol: 'none',
      color: '#8b5cf6',
      lineStyle: { width: 1.5 }
    }]
  }

  return (
    <div className="space-y-6">
      <Tabs tabs={TABS} activeTab={activeTab} onChange={setActiveTab} />

      {/* 탭 1: 투자성과 */}
      {activeTab === 'performance' && (
        <div className="space-y-6">
          {/* 기간 필터 및 자산군 선택 버튼 */}
          <div className="flex flex-wrap items-center justify-between gap-4 p-4 bg-slate-900/90 rounded-2xl border border-slate-800 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-slate-400 font-medium mr-1 flex items-center gap-1">
                <Layers className="w-3.5 h-3.5" /> 자산군:
              </span>
              {ASSET_CLASSES.map((ac) => (
                <button
                  key={ac}
                  onClick={() => setSelectedAsset(ac)}
                  className={`px-3 py-1.5 rounded-xl font-medium transition ${
                    selectedAsset === ac
                      ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-950/40'
                      : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {ac}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <div className="flex gap-1.5 mr-2">
                {['전체(2024~)', 'YTD', '1m', '3m', '6m', '1Y', '2Y'].map((t) => (
                  <button
                    key={t}
                    onClick={() => setQuickDate(t)}
                    className={`px-2 py-1 text-xs font-medium rounded transition ${
                      t === '전체(2024~)' && startDate === '2024-01-01'
                        ? 'bg-emerald-600/80 text-white'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-slate-100'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
              <Calendar className="w-3.5 h-3.5 text-slate-400" />
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                onClick={(e) => 'showPicker' in HTMLInputElement.prototype && (e.target as HTMLInputElement).showPicker()}
                className="px-3 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-slate-200 focus:outline-none focus:border-emerald-500"
              />
              <span className="text-slate-500">~</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                onClick={(e) => 'showPicker' in HTMLInputElement.prototype && (e.target as HTMLInputElement).showPicker()}
                className="px-3 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-slate-200 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {/* 전체(MyPF) 선택 시 TWR vs 평잔 가중 MWR 요약 카드 4종 */}
          {selectedAsset === '전체' && totalSummary && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <Card>
                <CardBody className="p-4">
                  <div className="text-[11px] text-slate-400">기간 누적 TWR (시간가중)</div>
                  <div
                    className={`text-xl font-bold font-mono mt-1 ${
                      totalSummary.periodTwrPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {totalSummary.periodTwrPct >= 0 ? '+' : ''}
                    {totalSummary.periodTwrPct.toFixed(2)}%
                  </div>
                  <div className="text-[10px] text-slate-500 mt-1">
                    {totalSummary.hasInterpolatedRange
                      ? '2024~2025 연간확정 보간 + 2026~ 실측 체인연결'
                      : '일별 실측 TWR 기하 누적'}
                  </div>
                </CardBody>
              </Card>
              <Card>
                <CardBody className="p-4">
                  <div className="text-[11px] text-slate-400">평잔 가중 MWR · 누적 총손익</div>
                  <div
                    className={`text-xl font-bold font-mono mt-1 ${
                      totalSummary.periodMwrPct >= 0 ? 'text-sky-400' : 'text-rose-400'
                    }`}
                  >
                    {totalSummary.periodMwrPct >= 0 ? '+' : ''}
                    {totalSummary.periodMwrPct.toFixed(2)}%
                  </div>
                  <div className="text-[10px] text-slate-400 mt-1 font-mono">
                    손익 {totalSummary.periodTotalProfitKrw >= 0 ? '+' : ''}
                    {Math.round(totalSummary.periodTotalProfitKrw / 10000).toLocaleString()}만원 · 평잔{' '}
                    {Math.round(totalSummary.periodWeightedCapitalKrw / 10000).toLocaleString()}만원
                  </div>
                </CardBody>
              </Card>
              <Card>
                <CardBody className="p-4">
                  <div className="text-[11px] text-slate-400">자금규모 효과 (MWR − TWR)</div>
                  <div
                    className={`text-xl font-bold font-mono mt-1 ${
                      totalSummary.behaviorGapPct >= 0 ? 'text-amber-300' : 'text-rose-400'
                    }`}
                  >
                    {totalSummary.behaviorGapPct >= 0 ? '+' : ''}
                    {totalSummary.behaviorGapPct.toFixed(2)}%p
                  </div>
                  <div className="text-[10px] text-slate-500 mt-1">
                    증액 시점·자본규모 가중치에 따른 실제 체감 성과 차이
                  </div>
                </CardBody>
              </Card>
              <Card>
                <CardBody className="p-4">
                  <div className="text-[11px] text-slate-400">
                    실측 구간 리스크 ({totalSummary.actualOnlyMetrics.startDate || '2026-01-01'}~)
                  </div>
                  <div className="text-xl font-bold font-mono text-rose-400 mt-1">
                    MDD {totalSummary.actualOnlyMetrics.mddPct.toFixed(2)}%
                  </div>
                  <div className="text-[10px] text-slate-400 mt-1 font-mono">
                    연환산 변동성 {totalSummary.actualOnlyMetrics.volatilityPct.toFixed(2)}% ·{' '}
                    {totalSummary.actualOnlyMetrics.tradingDays}일
                  </div>
                </CardBody>
              </Card>
            </div>
          )}

          {/* 비전체 8개 자산군 선택 시 요약 칩 */}
          {selectedAsset !== '전체' && selectedBmMeta && (
            <div className="flex flex-wrap items-center gap-2.5 text-xs">
              <div className="px-3 py-1.5 rounded-xl bg-slate-900/90 border border-slate-800 flex items-center gap-2">
                <span className="text-slate-400">MyPF 누적</span>
                <span
                  className={`font-mono font-bold ${
                    selectedBmMeta.myPfCumPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {selectedBmMeta.myPfCumPct >= 0 ? '+' : ''}
                  {selectedBmMeta.myPfCumPct.toFixed(2)}%
                </span>
              </div>
              <div className="px-3 py-1.5 rounded-xl bg-slate-900/90 border border-slate-800 flex items-center gap-2">
                <span className="text-slate-400">BM 누적</span>
                <span className="font-mono font-bold text-slate-200">
                  {selectedBmMeta.bmCumPct !== null
                    ? `${selectedBmMeta.bmCumPct >= 0 ? '+' : ''}${selectedBmMeta.bmCumPct.toFixed(2)}%`
                    : '-'}
                </span>
              </div>
              <div className="px-3 py-1.5 rounded-xl bg-slate-900/90 border border-slate-800 flex items-center gap-2">
                <span className="text-slate-400">초과성과(Alpha)</span>
                <span
                  className={`font-mono font-bold ${
                    (selectedBmMeta.alphaPct ?? 0) >= 0 ? 'text-sky-400' : 'text-rose-400'
                  }`}
                >
                  {selectedBmMeta.alphaPct !== null
                    ? `${selectedBmMeta.alphaPct >= 0 ? '+' : ''}${selectedBmMeta.alphaPct.toFixed(2)}%p`
                    : '-'}
                </span>
              </div>
              <div className="px-3 py-1.5 rounded-xl bg-slate-900/90 border border-slate-800 flex items-center gap-2">
                <span className="text-slate-400">실측 MDD</span>
                <span className="font-mono font-bold text-rose-400">
                  {selectedBmMeta.mddPct.toFixed(2)}%
                </span>
              </div>
              {selectedBmMeta.splitAdjustmentApplied && (
                <span className="px-2.5 py-1 rounded-full bg-sky-500/10 border border-sky-500/30 text-sky-300 text-[11px]">
                  2026-02-11 국내·신흥국 분리일 동일 바스켓 보정 적용
                </span>
              )}
            </div>
          )}

          {/* 누적 수익률 차트 */}
          <Card>
            <CardHeader
              title={(() => {
                if (selectedAsset === '전체') return '전체 포트폴리오 (MyPF 누적 성과)'
                if (selectedBmMeta?.ticker) {
                  return `${selectedAsset} (BM: ${selectedBmMeta.displayName || selectedBmMeta.ticker}, ${selectedBmMeta.ticker}${
                    selectedBmMeta.isFxConverted ? ' 원화환산' : ''
                  } · ${selectedBmMeta.refModelLabel})`
                }
                return `${selectedAsset} (Active Ref BM 대비 누적수익률)`
              })()}
              subtitle={
                selectedAsset === '전체'
                  ? hasTotalInterp
                    ? '2024~2025 연간확정 수익률 기하보간(점선) + 2026-01-01~ 일별 실측 TWR(실선) 연속 추이'
                    : '내 전체 포트폴리오의 일별 손익 기반 기하 누적수익률 성과 추이'
                  : selectedBmMeta?.effectiveStartDate
                  ? `Active Ref 파라미터 모델 BM 연동 · 비교 구간 ${selectedBmMeta.effectiveStartDate} ~ ${endDate}`
                  : '2026-01-01 실측 구간 이후 해당 자산군 수익률과 Active Ref 벤치마크 지수의 누적 성과 비교'
              }
              action={
                selectedAsset !== '전체' && selectedBmMeta?.isTruncatedToFirstHolding && selectedBmMeta.effectiveStartDate ? (
                  <span className="px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-200 text-[11px] font-medium">
                    최초 보유일({selectedBmMeta.effectiveStartDate}) 기준 BM 동시 비교
                  </span>
                ) : undefined
              }
            />
            <CardBody>
              {selectedAsset !== '전체' && currentSeries.length === 0 ? (
                <div className="h-[360px] flex items-center justify-center text-xs text-slate-500">
                  {isPerfLoading
                    ? '성과 데이터를 불러오는 중...'
                    : '선택한 기간 내 해당 자산군의 보유 이력(평가금액 > 0)이 없습니다.'}
                </div>
              ) : (
                <EChartsWrapper option={perfChartOption} height="360px" />
              )}
            </CardBody>
          </Card>

          {/* Drawdown (낙폭) 차트 */}
          <Card>
            <CardHeader
              title={`${selectedAsset} 자산군 고점 대비 낙폭 (Drawdown)`}
              subtitle={
                hasTotalInterp
                  ? '2024~2025 보간 구간은 제외하고 2026-01-01 이후 일별 실측 구간 기준으로만 산출합니다'
                  : '과거 최고점 대비 최대 하락폭 및 변동성 리스크 추이'
              }
            />
            <CardBody>
              <EChartsWrapper option={ddChartOption} height="260px" />
            </CardBody>
          </Card>
        </div>
      )}

      {/* 탭 2: 5단 성과귀속 */}
      {activeTab === 'attribution' && <FiveStageAttributionTab />}

      {/* 탭 3: TPA 리스크 & Core/Satellite X-Ray */}
      {activeTab === 'xray' && <TpaRiskXRayTab />}

      {/* 탭 4: 종목탐색 */}
      {activeTab === 'search' && (
        <div className="space-y-6">
          {/* 종목 및 BM 검색 바 */}
          <div className="flex flex-col gap-4 p-4 bg-slate-900/90 rounded-2xl border border-slate-800 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <Search className="w-4 h-4 text-emerald-400" />
                <span className="text-slate-300 font-medium">분석 종목:</span>
                <input
                  type="text"
                  list="tickers-list"
                  value={searchTicker}
                  onChange={(e) => setSearchTicker(e.target.value)}
                  placeholder="예: 360200.KS, 삼성전자"
                  className="px-3 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-emerald-500 min-w-[200px]"
                />
                <datalist id="tickers-list">
                  {tickersData?.map((t) => (
                    <option key={t.티커} value={`${t.종목명} (${t.티커.replace(/\.KS$/, '')})`} />
                  ))}
                </datalist>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-slate-400 font-medium">비교 벤치마크:</span>
                <div className="flex gap-3 items-center">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="searchBm"
                      value="226490.KS"
                      checked={searchBm === '226490.KS'}
                      onChange={(e) => setSearchBm(e.target.value)}
                      className="accent-emerald-500"
                    />
                    <span className="text-slate-300">코스피</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="searchBm"
                      value="360750.KS"
                      checked={searchBm === '360750.KS'}
                      onChange={(e) => setSearchBm(e.target.value)}
                      className="accent-emerald-500"
                    />
                    <span className="text-slate-300">S&P500</span>
                  </label>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 justify-between border-t border-slate-800/50 pt-4">
              <div className="flex items-center gap-2">
                <span className="text-slate-400 font-medium flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5" /> 시뮬레이션 기간:
                </span>
                <div className="flex gap-1.5 mr-2">
                  {['YTD', '3Y', '5Y', '10Y'].map((t) => (
                    <button
                      key={t}
                      onClick={() => {
                        const end = new Date();
                        setSearchEndDate(format(end, 'yyyy-MM-dd'));
                        if (t === 'YTD') setSearchStartDate(format(new Date(end.getFullYear(), 0, 1), 'yyyy-MM-dd'));
                        else if (t === '3Y') setSearchStartDate(format(new Date(end.getFullYear() - 3, 0, 1), 'yyyy-MM-dd'));
                        else if (t === '5Y') setSearchStartDate(format(new Date(end.getFullYear() - 5, 0, 1), 'yyyy-MM-dd'));
                        else if (t === '10Y') setSearchStartDate(format(new Date(end.getFullYear() - 10, 0, 1), 'yyyy-MM-dd'));
                      }}
                      className="px-2 py-1 text-xs font-medium rounded bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-slate-100 transition"
                    >
                      {t}
                    </button>
                  ))}
                </div>
                <input
                  type="date"
                  value={searchStartDate}
                  onChange={(e) => setSearchStartDate(e.target.value)}
                  className="px-3 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-slate-200 focus:outline-none focus:border-emerald-500"
                />
                <span className="text-slate-500">~</span>
                <input
                  type="date"
                  value={searchEndDate}
                  onChange={(e) => setSearchEndDate(e.target.value)}
                  className="px-3 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-slate-200 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <button
                onClick={() => {
                  const match = searchTicker.match(/\(([^)]+)\)$/);
                  let parsedTicker = match ? match[1] : searchTicker.trim();
                  if (/^\d{6}$/.test(parsedTicker)) {
                    parsedTicker += '.KS';
                  }
                  setActiveSearchTicker(parsedTicker);
                  setActiveSearchStartDate(searchStartDate);
                  setActiveSearchEndDate(searchEndDate);
                }}
                className="px-6 py-1.5 bg-emerald-600 hover:bg-emerald-500 rounded-xl text-white font-semibold shadow-lg shadow-emerald-950/40 transition active:scale-95"
              >
                정밀 분석 실행
              </button>
            </div>
          </div>

          {/* 11개 핵심 금융 통계 지표 카드 & 테이블 */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-6">
            <Card className="md:col-span-4">
              <CardHeader title="핵심 성과 요약" subtitle="최근 5~10년 시뮬레이션 지표" />
              <CardBody className="p-0 overflow-auto max-h-[calc(100vh-350px)]">
                <table className="w-full text-xs text-left border-collapse">
                  <thead className="sticky top-0 z-10">
                    <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 font-medium">
                      <th className="py-2.5 px-3">지표</th>
                      <th className="py-2.5 px-3 text-right text-emerald-400">{activeTickerDisplay}</th>
                      <th className="py-2.5 px-3 text-right text-slate-400">{bmDisplay}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 font-mono">
                    {[
                      { label: '연환산수익률 (CAGR)', key: 'cagr', format: true },
                      { label: '연환산변동성', key: 'volatility', format: true },
                      { label: 'Sharpe Ratio', key: 'sharpe', format: false },
                      { label: 'Max Drawdown (MDD)', key: 'mdd', format: true },
                      { label: 'Beta (시장민감도)', key: 'beta', format: false },
                      { label: 'Alpha (초과수익)', key: 'alpha', format: true },
                      { label: 'Correlation (상관성)', key: 'correlation', format: false },
                    ].map((s, i) => (
                      <tr key={i} className="hover:bg-slate-800/40 transition">
                        <td className="py-2 px-3 font-sans text-slate-300 font-medium">{s.label}</td>
                        <td className="py-2 px-3 text-right font-bold text-slate-100">
                          {tickerData?.stats?.target
                            ? (s.format ? formatPercent(tickerData.stats.target[s.key as keyof typeof tickerData.stats.target]) : (tickerData.stats.target[s.key as keyof typeof tickerData.stats.target] as number)?.toFixed(2))
                            : '-'}
                        </td>
                        <td className="py-2 px-3 text-right text-slate-400">
                          {tickerData?.stats?.benchmark
                            ? (s.format ? formatPercent(tickerData.stats.benchmark[s.key as keyof typeof tickerData.stats.benchmark]) : (tickerData.stats.benchmark[s.key as keyof typeof tickerData.stats.benchmark] as number)?.toFixed(2))
                            : '-'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardBody>
            </Card>

            <div className="md:col-span-8 space-y-6">
              <Card>
                <CardHeader
                  title={`${activeTickerDisplay} vs ${bmDisplay} 누적수익률 비교`}
                  subtitle="장기 시계열 성과 추세 비교"
                />
                <CardBody>
                  <EChartsWrapper option={tickerCumChartOption} height="300px" />
                </CardBody>
              </Card>

              <Card>
                <CardHeader
                  title={`${activeTickerDisplay} 고점 대비 낙폭 (Drawdown)`}
                  subtitle="MDD 및 리스크 관리 분석"
                />
                <CardBody>
                  <EChartsWrapper option={tickerDDChartOption} height="220px" />
                </CardBody>
              </Card>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <Card>
                  <CardHeader
                    title="연도별 수익률 비교"
                    subtitle="최근 연도별 성과(Calendar Year)"
                  />
                  <CardBody>
                    <EChartsWrapper option={yearlyChartOption} height="300px" />
                  </CardBody>
                </Card>

                <Card>
                  <CardHeader
                    title="월별 수익률 히트맵"
                    subtitle="계절성 및 월간 수익률 분포"
                  />
                  <CardBody>
                    <EChartsWrapper option={heatmapChartOption} height="300px" />
                  </CardBody>
                </Card>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <Card>
                  <CardHeader
                    title="롤링 변동성 (3Y)"
                    subtitle="시간 흐름에 따른 리스크 변동"
                  />
                  <CardBody>
                    <EChartsWrapper option={rollingVolOption} height="220px" />
                  </CardBody>
                </Card>

                <Card>
                  <CardHeader
                    title="롤링 샤프지수 (3Y)"
                    subtitle="위험 대비 수익률 추세"
                  />
                  <CardBody>
                    <EChartsWrapper option={rollingSharpeOption} height="220px" />
                  </CardBody>
                </Card>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
