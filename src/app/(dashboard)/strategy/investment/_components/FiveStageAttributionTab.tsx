'use client'

import { useMemo } from 'react'
import { useInvestmentUiStore } from '@/lib/stores/navigation-state'
import { useQuery } from '@tanstack/react-query'
import { Card, CardBody, CardHeader } from '@/components/ui/card'
import { EChartsWrapper } from '@/components/charts/echarts-wrapper'
import { format, subMonths, subYears } from 'date-fns'
import {
  AttributionRebalanceMode,
  FiveStageBreakdown,
  FiveStageSeriesPoint,
  PolicyAttributionSegment,
  PolicyTransitionMarker,
} from '@/lib/engine/attribution-engine'
import { Calendar, GitBranch, Layers } from 'lucide-react'

interface AttributionApiResponse {
  success: boolean
  startDate: string
  endDate: string
  tradingDays: number
  hasInterpolatedRange?: boolean
  interpolatedUntil?: string | null
  actualStartDate?: string
  hasFallbackRange?: boolean
  rebalanceMode?: AttributionRebalanceMode
  totalSummary?: {
    periodTwrPct: number
    periodMwrPct: number
    periodTotalProfitKrw: number
    periodWeightedCapitalKrw: number
    behaviorGapPct: number
  }
  appliedPoliciesSummary?: {
    ref: string[]
    saa: string[]
    taa: string[]
  }
  breakdown: FiveStageBreakdown
  series: FiveStageSeriesPoint[]
  segments?: PolicyAttributionSegment[]
  policyTransitions?: PolicyTransitionMarker[]
}

interface BacktestStrategyRow {
  전략명: string
  연환산수익률: number
  연환산변동성: number
  Sharpe: number
  MDD: number
}

interface AllocationBacktestResponse {
  success: boolean
  strategies: BacktestStrategyRow[]
}

export function FiveStageAttributionTab() {
  const [investmentUi, setInvestmentUi] = useInvestmentUiStore()
  const startDate = investmentUi.attrStartDate
  const setStartDate = (d: string) => setInvestmentUi({ attrStartDate: d })
  const endDate = investmentUi.attrEndDate
  const setEndDate = (d: string) => setInvestmentUi({ attrEndDate: d })
  const segmentViewMode = investmentUi.segmentViewMode
  const setSegmentViewMode = (m: 'linked' | 'standalone') =>
    setInvestmentUi({ segmentViewMode: m })

  const setQuickRange = (key: string) => {
    const end = new Date()
    setEndDate(format(end, 'yyyy-MM-dd'))
    if (key === 'YTD') setStartDate(format(new Date(end.getFullYear(), 0, 1), 'yyyy-MM-dd'))
    else if (key === '1m') setStartDate(format(subMonths(end, 1), 'yyyy-MM-dd'))
    else if (key === '3m') setStartDate(format(subMonths(end, 3), 'yyyy-MM-dd'))
    else if (key === '6m') setStartDate(format(subMonths(end, 6), 'yyyy-MM-dd'))
    else if (key === '1Y') setStartDate(format(subYears(end, 1), 'yyyy-MM-dd'))
    else if (key === '전체') setStartDate('2024-01-01')
  }

  const { data: attrData, isLoading: isAttrLoading } = useQuery({
    queryKey: ['investment-attribution', startDate, endDate],
    queryFn: async () => {
      const res = await fetch(
        `/api/portfolio/analytics/attribution?startDate=${startDate}&endDate=${endDate}`
      )
      if (!res.ok) throw new Error('5단 성과귀속 데이터 로드 실패')
      return (await res.json()) as AttributionApiResponse
    },
  })

  const { data: backtestData } = useQuery({
    queryKey: ['allocation-backtest-9'],
    queryFn: async () => {
      const res = await fetch('/api/portfolio/analytics/allocation')
      if (!res.ok) throw new Error('백테스트 로드 실패')
      return (await res.json()) as AllocationBacktestResponse
    },
  })

  const bd = attrData?.breakdown

  const waterfallOption = useMemo(() => {
    if (!bd) return {}
    const steps = [
      { name: '1단 Ref(글라이드패스)', val: bd.refReturnPct, isTotal: true },
      { name: '2단 SAA(BL최적화)', val: bd.saaEffectPct, isTotal: false },
      { name: '3단 TAA(틸트)', val: bd.taaEffectPct, isTotal: false },
      { name: '4단 비중드리프트', val: bd.driftEffectPct, isTotal: false },
      { name: '5단 종목실행 알파', val: bd.selectionExecutionEffectPct, isTotal: false },
      { name: '실제 MyPF', val: bd.myPfReturnPct, isTotal: true },
    ]

    type WaterfallItem = {
      name: string
      isTotal: boolean
      yStart: number
      yEnd: number
      delta: number
      // [xIdx, yStart, yEnd, delta]
      value: [number, number, number, number]
    }

    const totalItems: WaterfallItem[] = []
    const posItems: WaterfallItem[] = []
    const negItems: WaterfallItem[] = []

    let running = 0
    steps.forEach((st, idx) => {
      const val = Number(st.val.toFixed(2))
      if (st.isTotal) {
        totalItems.push({
          name: st.name,
          isTotal: true,
          yStart: 0,
          yEnd: val,
          delta: val,
          value: [idx, 0, val, val],
        })
        running = val
      } else {
        const nextRunning = Number((running + val).toFixed(2))
        const item: WaterfallItem = {
          name: st.name,
          isTotal: false,
          yStart: Number(running.toFixed(2)),
          yEnd: nextRunning,
          delta: val,
          value: [idx, Number(running.toFixed(2)), nextRunning, val],
        }
        if (val >= 0) posItems.push(item)
        else negItems.push(item)
        running = nextRunning
      }
    })

    const makeRenderItem =
      (fillColor: string, labelColor: string, isTotalSeries: boolean) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (params: any, api: any) => {
        const xIdx = api.value(0)
        const yStart = api.value(1)
        const yEnd = api.value(2)
        const delta = api.value(3)

        const startPt = api.coord([xIdx, yStart])
        const endPt = api.coord([xIdx, yEnd])
        const bandWidth = api.size([1, 0])[0]
        const barWidth = Math.min(44, Math.max(16, bandWidth * 0.52))

        const rectY = Math.min(startPt[1], endPt[1])
        const rectH = Math.max(2, Math.abs(endPt[1] - startPt[1]))
        const isUpward = yEnd >= yStart

        const sign = delta > 0 ? '+' : ''
        const labelText = isTotalSeries ? `${delta.toFixed(2)}%` : `${sign}${delta.toFixed(2)}%p`
        const labelY = isUpward ? rectY - 8 : rectY + rectH + 14

        return {
          type: 'group',
          children: [
            {
              type: 'rect',
              shape: {
                x: startPt[0] - barWidth / 2,
                y: rectY,
                width: barWidth,
                height: rectH,
                r: [3, 3, 3, 3],
              },
              style: {
                fill: fillColor,
              },
            },
            {
              type: 'text',
              style: {
                text: labelText,
                x: startPt[0],
                y: labelY,
                textAlign: 'center',
                textVerticalAlign: 'middle',
                fill: labelColor,
                fontSize: 11,
                fontWeight: 'bold',
                fontFamily: 'monospace',
              },
            },
          ],
        }
      }

    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        formatter: (params: any) => {
          const arr = Array.isArray(params) ? params : [params]
          const first = arr.find((p) => p?.data && Array.isArray(p.data.value))
          if (!first) return ''
          const d = first.data as WaterfallItem
          const sign = d.delta > 0 ? '+' : ''
          const unit = d.isTotal ? '%' : '%p'
          return `<div style="font-size:12px;line-height:1.6">
            <div style="font-weight:700;margin-bottom:2px">${d.name}</div>
            <div>${d.isTotal ? '누적 수익률' : '기여도'}: <b>${sign}${d.delta.toFixed(2)}${unit}</b></div>
            <div style="color:#94a3b8">구간: ${d.yStart.toFixed(2)}% → ${d.yEnd.toFixed(2)}%</div>
          </div>`
        },
      },
      legend: {
        data: ['누적 기준선', '플러스 기여(+)', '마이너스 기여(-)'],
        textStyle: { color: '#94a3b8' },
        top: '2%',
        right: '2%',
      },
      grid: { left: '3%', right: '4%', bottom: '12%', top: '20%', containLabel: true },
      xAxis: {
        type: 'category',
        data: steps.map((s) => s.name),
        axisLine: { lineStyle: { color: '#334155' } },
        axisLabel: { color: '#94a3b8', fontSize: 11, interval: 0 },
      },
      yAxis: {
        type: 'value',
        name: '수익률 기여(%p)',
        nameTextStyle: { color: '#94a3b8' },
        axisLine: { lineStyle: { color: '#334155' } },
        splitLine: { lineStyle: { color: '#1e293b' } },
        axisLabel: { color: '#94a3b8', formatter: '{value}%' },
      },
      series: [
        {
          name: '누적 기준선',
          type: 'custom',
          encode: { x: 0, y: [1, 2] },
          itemStyle: { color: '#38bdf8' },
          renderItem: makeRenderItem('#38bdf8', '#e2e8f0', true),
          data: totalItems,
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { color: '#64748b', width: 1.5, type: 'solid' },
            label: { show: false },
            data: [{ yAxis: 0 }],
          },
        },
        {
          name: '플러스 기여(+)',
          type: 'custom',
          encode: { x: 0, y: [1, 2] },
          itemStyle: { color: '#10b981' },
          renderItem: makeRenderItem('#10b981', '#34d399', false),
          data: posItems,
        },
        {
          name: '마이너스 기여(-)',
          type: 'custom',
          encode: { x: 0, y: [1, 2] },
          itemStyle: { color: '#f43f5e' },
          renderItem: makeRenderItem('#f43f5e', '#fb7185', false),
          data: negItems,
        },
      ],
    }
  }, [bd])

  const lineOption = useMemo(() => {
    const s = attrData?.series || []
    const transitions = attrData?.policyTransitions || []
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: {
        data: ['1단 Ref(글라이드패스)', '2층 SAA', '3층 TAA', '실제비중×BM', '실제 MyPF'],
        textStyle: { color: '#94a3b8' },
        top: '2%',
        right: '2%',
      },
      grid: { left: '3%', right: '4%', bottom: '12%', top: '18%', containLabel: true },
      xAxis: {
        type: 'category',
        data: s.map((p) => p.date),
        axisLine: { lineStyle: { color: '#334155' } },
        axisLabel: { color: '#94a3b8', fontSize: 10 },
      },
      yAxis: {
        type: 'value',
        name: '누적 수익률(%)',
        nameTextStyle: { color: '#94a3b8' },
        axisLine: { lineStyle: { color: '#334155' } },
        splitLine: { lineStyle: { color: '#1e293b' } },
        axisLabel: { color: '#94a3b8', formatter: '{value}%' },
      },
      series: [
        {
          name: '1단 Ref(글라이드패스)',
          type: 'line',
          symbol: 'none',
          smooth: true,
          data: s.map((p) => p.refCumPct),
          lineStyle: { color: '#64748b', width: 2, type: 'dashed' },
          itemStyle: { color: '#64748b' },
          markLine:
            transitions.length > 0
              ? {
                  silent: true,
                  symbol: ['none', 'none'],
                  lineStyle: { color: '#38bdf8', width: 1, type: 'dashed', opacity: 0.65 },
                  label: {
                    show: true,
                    position: 'insideEndTop',
                    color: '#7dd3fc',
                    fontSize: 10,
                    formatter: (p: { data?: { name?: string } }) => p?.data?.name || '',
                  },
                  data: transitions.map((tr) => ({
                    xAxis: tr.date,
                    name: tr.label,
                  })),
                }
              : undefined,
        },
        {
          name: '2층 SAA',
          type: 'line',
          symbol: 'none',
          smooth: true,
          data: s.map((p) => p.saaCumPct),
          lineStyle: { color: '#3b82f6', width: 2 },
          itemStyle: { color: '#3b82f6' },
        },
        {
          name: '3층 TAA',
          type: 'line',
          symbol: 'none',
          smooth: true,
          data: s.map((p) => p.taaCumPct),
          lineStyle: { color: '#38bdf8', width: 2 },
          itemStyle: { color: '#38bdf8' },
        },
        {
          name: '실제비중×BM',
          type: 'line',
          symbol: 'none',
          smooth: true,
          data: s.map((p) => p.actWbmCumPct),
          lineStyle: { color: '#f59e0b', width: 2, type: 'dotted' },
          itemStyle: { color: '#f59e0b' },
        },
        {
          name: '실제 MyPF',
          type: 'line',
          symbol: 'none',
          smooth: true,
          data: s.map((p) => p.myPfCumPct),
          lineStyle: { color: '#10b981', width: 3 },
          itemStyle: { color: '#10b981' },
          markArea:
            attrData?.hasInterpolatedRange && attrData?.interpolatedUntil && s.length > 0
              ? {
                  silent: true,
                  itemStyle: { color: 'rgba(148, 163, 184, 0.08)' },
                  label: {
                    show: true,
                    position: 'insideTopLeft',
                    color: '#94a3b8',
                    fontSize: 10,
                    formatter: '2024~2025 MyPF 연간확정 기하보간',
                  },
                  data: [[{ xAxis: s[0].date }, { xAxis: attrData.interpolatedUntil }]],
                }
              : undefined,
        },
      ],
    }
  }, [attrData])

  const fmtPct = (v: number | undefined, isDiff = false) => {
    if (v === undefined || isNaN(v)) return '-'
    const sign = v > 0 ? '+' : ''
    return `${sign}${v.toFixed(2)}${isDiff ? '%p' : '%'}`
  }

  return (
    <div className="space-y-6">
      {/* 기간 선택 바 */}
      <div className="flex flex-wrap items-center justify-between gap-4 p-4 bg-slate-900/90 rounded-2xl border border-slate-800 text-xs">
        <div className="flex items-center gap-2 text-slate-300 font-semibold">
          <GitBranch className="w-4 h-4 text-sky-400" />
          <span>5단 성과귀속 (Ref → SAA → TAA → 실제비중×BM → MyPF)</span>
          {attrData?.tradingDays ? (
            <span className="font-mono text-[11px] text-slate-400">
              ({attrData.startDate} ~ {attrData.endDate} · {attrData.tradingDays}영업일)
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1.5 mr-2">
            {['1m', '3m', '6m', 'YTD', '1Y', '전체(2024~)'].map((k) => {
              const keyVal = k === '전체(2024~)' ? '전체' : k
              const isSelected = k === '전체(2024~)' && startDate === '2024-01-01'
              return (
                <button
                  key={k}
                  onClick={() => setQuickRange(keyVal)}
                  className={`px-2.5 py-1 rounded-lg font-medium transition ${
                    isSelected
                      ? 'bg-emerald-600/80 text-white'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                  }`}
                >
                  {k}
                </button>
              )
            })}
          </div>
          <Calendar className="w-3.5 h-3.5 text-slate-400" />
          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="px-2.5 py-1 bg-slate-950 border border-slate-800 rounded-lg text-slate-200 [color-scheme:dark]"
          />
          <span className="text-slate-500">~</span>
          <input
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="px-2.5 py-1 bg-slate-950 border border-slate-800 rounded-lg text-slate-200 [color-scheme:dark]"
          />
        </div>
      </div>

      {/* 적용 정책 타임라인 리본 + 상시 노출 TWR vs MWR 자금규모 효과 요약 스트립 */}
      {(attrData?.appliedPoliciesSummary || attrData?.totalSummary) && (
        <div className="space-y-3">
          {attrData?.appliedPoliciesSummary && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-slate-900/80 border border-slate-800 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-slate-400 font-semibold">구간 적용 정책 (Buy-and-Hold 표류):</span>
                <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 font-mono">
                  Ref: {attrData.appliedPoliciesSummary.ref.join(' → ')}
                </span>
                <span className="px-2 py-0.5 rounded bg-sky-950/60 border border-sky-700/40 text-sky-300 font-mono">
                  SAA: {attrData.appliedPoliciesSummary.saa.join(' → ')}
                </span>
                <span className="px-2 py-0.5 rounded bg-emerald-950/60 border border-emerald-700/40 text-emerald-300 font-mono">
                  TAA: {attrData.appliedPoliciesSummary.taa.join(' → ')}
                </span>
              </div>
              {attrData.hasFallbackRange && (
                <span className="text-[11px] text-amber-300">
                  ※ 미등록·과거 구간은 역추정 또는 SAA 중립(틸트 0%p)으로 동적 매칭됨
                </span>
              )}
            </div>
          )}

          {attrData?.totalSummary && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
                <div className="text-[11px] text-slate-400">기간 누적 TWR (시간가중)</div>
                <div
                  className={`text-base font-bold font-mono mt-0.5 ${
                    attrData.totalSummary.periodTwrPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {fmtPct(attrData.totalSummary.periodTwrPct)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
                <div className="text-[11px] text-slate-400">평잔 가중 MWR (금액가중)</div>
                <div
                  className={`text-base font-bold font-mono mt-0.5 ${
                    attrData.totalSummary.periodMwrPct >= 0 ? 'text-sky-400' : 'text-rose-400'
                  }`}
                >
                  {fmtPct(attrData.totalSummary.periodMwrPct)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
                <div className="text-[11px] text-slate-400">자금규모 효과 (MWR − TWR)</div>
                <div
                  className={`text-base font-bold font-mono mt-0.5 ${
                    attrData.totalSummary.behaviorGapPct >= 0 ? 'text-amber-300' : 'text-rose-400'
                  }`}
                >
                  {fmtPct(attrData.totalSummary.behaviorGapPct, true)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
                <div className="text-[11px] text-slate-400">누적 총손익 · 평잔 자본</div>
                <div className="text-sm font-bold font-mono text-slate-100 mt-1">
                  {attrData.totalSummary.periodTotalProfitKrw >= 0 ? '+' : ''}
                  {Math.round(attrData.totalSummary.periodTotalProfitKrw / 10_000).toLocaleString()}만 /{' '}
                  {Math.round(attrData.totalSummary.periodWeightedCapitalKrw / 10_000).toLocaleString()}만
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 2024~2025 보간 구간 안내 배지 */}
      {attrData?.hasInterpolatedRange && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-950/30 border border-amber-700/40 text-xs text-amber-200">
          <div>
            <span className="font-semibold text-amber-300">[보간 구간 안내]</span>{' '}
            2024~2025 MyPF는 연도별 종합손익 기하 보간 구간이며, 일별 실제비중 기반 Drift·Selection 정밀 귀속은{' '}
            <span className="font-mono font-semibold">{attrData.actualStartDate || '2026-01-01'}</span> 실측 구간부터 유효합니다.
          </div>
        </div>
      )}

      {/* 6개 성과귀속 KPI 카드 */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
        {[
          { label: '1단 Ref(글라이드패스)', val: fmtPct(bd?.refReturnPct), color: 'text-slate-200' },
          {
            label: '2단 SAA(BL최적화)',
            val: fmtPct(bd?.saaEffectPct, true),
            color: (bd?.saaEffectPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400',
          },
          {
            label: '3단 TAA(틸트)',
            val: fmtPct(bd?.taaEffectPct, true),
            color: (bd?.taaEffectPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400',
          },
          {
            label: '4단 비중드리프트',
            val: fmtPct(bd?.driftEffectPct, true),
            color: (bd?.driftEffectPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400',
          },
          {
            label: '5단 종목실행 알파',
            val: fmtPct(bd?.selectionExecutionEffectPct, true),
            color:
              (bd?.selectionExecutionEffectPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400',
          },
          {
            label: '실제 MyPF 누적',
            val: fmtPct(bd?.myPfReturnPct),
            color: (bd?.myPfReturnPct ?? 0) >= 0 ? 'text-sky-400' : 'text-rose-400',
          },
        ].map((item) => (
          <Card key={item.label}>
            <CardBody className="p-4">
              <div className="text-[11px] text-slate-400 mb-1">{item.label}</div>
              <div className={`text-lg font-bold font-mono ${item.color}`}>
                {isAttrLoading ? '...' : item.val}
              </div>
            </CardBody>
          </Card>
        ))}
      </div>

      {/* 워터폴 + 5곡선 비교 차트 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader
            title="5단 성과귀속 워터폴 (Brinson-TPA Decomposition)"
            subtitle="1층 Ref 기준선 대비 각 의사결정 계층의 초과수익 기여도"
          />
          <CardBody>
            <EChartsWrapper option={waterfallOption} height="340px" />
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="5단계 누적 수익률 궤적 비교"
            subtitle="Ref · SAA · TAA(구간 Buy-and-Hold 표류) · 실제비중×BM · 실제 MyPF 일별 기하 누적추이"
          />
          <CardBody>
            <EChartsWrapper option={lineOption} height="340px" />
          </CardBody>
        </Card>
      </div>

      {/* 정책 구간별 5단 성과분해 (Carino 다기간 링크) */}
      {(attrData?.segments?.length ?? 0) > 0 && (
        <Card>
          <CardHeader
            title="정책 구간별 5단 성과분해 (연기금 Buy-and-Hold · Carino 다기간 링크)"
            subtitle={
              segmentViewMode === 'linked'
                ? 'Carino 로그 스무딩 링크 적용: 각 구간 기여도의 합이 상단 워터폴 전체 수치와 정확히 일치합니다.'
                : '각 정책 구간의 시작일 대비 종료일 단독 수익률(%) 및 구간 내부 기여도(%p)를 표시합니다.'
            }
            action={
              <div className="flex items-center bg-slate-950 p-1 rounded-xl border border-slate-800 text-xs">
                <button
                  type="button"
                  onClick={() => setSegmentViewMode('linked')}
                  className={`px-2.5 py-1 rounded-lg font-semibold transition cursor-pointer ${
                    segmentViewMode === 'linked'
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  전체기여도 (Carino 합산일치)
                </button>
                <button
                  type="button"
                  onClick={() => setSegmentViewMode('standalone')}
                  className={`px-2.5 py-1 rounded-lg font-semibold transition cursor-pointer ${
                    segmentViewMode === 'standalone'
                      ? 'bg-sky-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  구간 단독수익률(%)
                </button>
              </div>
            }
          />
          <CardBody className="p-0 overflow-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 whitespace-nowrap">
                  <th className="py-2.5 px-3">구간 (기간)</th>
                  <th className="py-2.5 px-3">적용 Ref / SAA / TAA (모델)</th>
                  <th className="py-2.5 px-2 text-right">영업일</th>
                  <th className="py-2.5 px-2 text-right">1단 Ref</th>
                  <th className="py-2.5 px-2 text-right">2단 SAA</th>
                  <th className="py-2.5 px-2 text-right">3단 TAA</th>
                  <th className="py-2.5 px-2 text-right">4단 드리프트</th>
                  <th className="py-2.5 px-2 text-right">5단 종목실행</th>
                  <th className="py-2.5 px-3 text-right">MyPF</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono whitespace-nowrap">
                {(attrData?.segments || []).map((seg) => {
                  const vals = segmentViewMode === 'linked' ? seg.linked : seg.standalone
                  const unitDiff = segmentViewMode === 'linked'
                  return (
                    <tr key={seg.segmentIndex} className="hover:bg-slate-800/40">
                      <td className="py-2 px-3">
                        <span className="text-slate-400 mr-1.5">#{seg.segmentIndex}</span>
                        <span className="text-slate-200">
                          {seg.startDate} ~ {seg.endDate}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-sans">
                        <div className="flex flex-wrap items-center gap-1 text-[11px]">
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200">
                            {seg.refLabel}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-sky-950/60 text-sky-300">
                            SAA:{seg.saaLabel}
                            {seg.saaModelLabel ? ` (${seg.saaModelLabel})` : ''}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-emerald-950/60 text-emerald-300">
                            TAA:{seg.taaLabel}
                            {seg.taaModelLabel ? ` (${seg.taaModelLabel})` : ''}
                          </span>
                        </div>
                      </td>
                      <td className="py-2 px-2 text-right text-slate-400">{seg.tradingDays}일</td>
                      <td className="py-2 px-2 text-right text-slate-200">
                        {fmtPct(vals.refReturnPct, unitDiff)}
                      </td>
                      <td
                        className={`py-2 px-2 text-right ${
                          vals.saaEffectPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {fmtPct(vals.saaEffectPct, true)}
                      </td>
                      <td
                        className={`py-2 px-2 text-right ${
                          vals.taaEffectPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {fmtPct(vals.taaEffectPct, true)}
                      </td>
                      <td
                        className={`py-2 px-2 text-right ${
                          vals.driftEffectPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {fmtPct(vals.driftEffectPct, true)}
                      </td>
                      <td
                        className={`py-2 px-2 text-right ${
                          vals.selectionExecutionEffectPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {fmtPct(vals.selectionExecutionEffectPct, true)}
                      </td>
                      <td className="py-2 px-3 text-right font-bold text-sky-300">
                        {fmtPct(vals.myPfReturnPct, unitDiff)}
                      </td>
                    </tr>
                  )
                })}
                {segmentViewMode === 'linked' && bd && (
                  <tr className="bg-slate-950/80 font-bold border-t-2 border-slate-700">
                    <td className="py-2.5 px-3 font-sans text-slate-200" colSpan={2}>
                      전체 기간 합계 (워터폴 항등 검증)
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-400">
                      {attrData?.tradingDays ?? '-'}일
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-100">{fmtPct(bd.refReturnPct)}</td>
                    <td
                      className={`py-2.5 px-2 text-right ${
                        bd.saaEffectPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {fmtPct(bd.saaEffectPct, true)}
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right ${
                        bd.taaEffectPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {fmtPct(bd.taaEffectPct, true)}
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right ${
                        bd.driftEffectPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {fmtPct(bd.driftEffectPct, true)}
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right ${
                        bd.selectionExecutionEffectPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {fmtPct(bd.selectionExecutionEffectPct, true)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-sky-300">{fmtPct(bd.myPfReturnPct)}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </CardBody>
        </Card>
      )}

      {/* 5년 전략 백테스트 비교 테이블 (9대 자산군 기반) */}
      <Card>
        <CardHeader
          title={
            <span className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-emerald-400" />
              9대 자산군 5년 전략 백테스트 비교 (1층 Ref vs 2층 SAA vs 3층 TAA)
            </span>
          }
          subtitle="기간 귀속 현행 정책(또는 최신 allo_table) 기준 최근 5년 과거 성과 시뮬레이션"
        />
        <CardBody className="p-0 overflow-auto">
          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="bg-slate-900 text-slate-400 border-b border-slate-800">
                <th className="py-3 px-4">전략 모델</th>
                <th className="py-3 px-4 text-right">연환산 수익률 (CAGR)</th>
                <th className="py-3 px-4 text-right">연환산 변동성</th>
                <th className="py-3 px-4 text-right">Sharpe Ratio</th>
                <th className="py-3 px-4 text-right">최대 낙폭 (MDD)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono">
              {(backtestData?.strategies || []).map((st, idx) => (
                <tr key={idx} className="hover:bg-slate-800/40">
                  <td className="py-3 px-4 font-sans font-semibold text-slate-100">{st.전략명}</td>
                  <td className="py-3 px-4 text-right text-emerald-400 font-bold">
                    {st.연환산수익률.toFixed(2)}%
                  </td>
                  <td className="py-3 px-4 text-right text-slate-300">{st.연환산변동성.toFixed(2)}%</td>
                  <td className="py-3 px-4 text-right text-sky-400 font-bold">{st.Sharpe.toFixed(2)}</td>
                  <td className="py-3 px-4 text-right text-rose-400">{st.MDD.toFixed(2)}%</td>
                </tr>
              ))}
              {(!backtestData || backtestData.strategies.length === 0) && (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-slate-500 font-sans">
                    백테스트 데이터를 불러오는 중입니다...
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </CardBody>
      </Card>
    </div>
  )
}
