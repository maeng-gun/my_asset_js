'use client'

import { useMemo } from 'react'
import { useInvestmentUiStore } from '@/lib/stores/navigation-state'
import { useQuery } from '@tanstack/react-query'
import { Card, CardBody, CardHeader } from '@/components/ui/card'
import { EChartsWrapper } from '@/components/charts/echarts-wrapper'
import {
  getActiveParameterBundle,
  getAllocationPolicies,
  getAlmCashflowSchedules,
  getAlmConfig,
  getAssetFactorWeights,
  getAssetStrategyTags,
  getBondMaturityMap,
  getLatestPortfolioSummary,
  getParameterSets,
  getRiskFactors,
} from '@/lib/actions/db'
import {
  AccountAllocationLike,
  AlmCashflowScheduleRow,
  AlmConfigRow,
  HoldingLike,
  LiabilityWithSummary,
  MAJOR_9_ASSETS,
  MAJOR_9_KEYS,
  createZeroWeights9,
  normalizeMaturityBufferPolicy,
} from '@/lib/engine/alm-tpa-types'
import {
  computeCarveOutInvestmentAmounts,
  computeMaturityDebtTracker,
} from '@/lib/engine/alm-projection'
import { computeCoreSatelliteXRay } from '@/lib/engine/attribution-engine'
import { AllocationParameterBundle, ParameterSetRow } from '@/lib/engine/parameter-types'
import {
  extractBoundModelOverrides,
  resolveOperationalPoliciesAsOf,
} from '@/lib/engine/policy-resolver'
import { usePeriodBoundBundle } from '@/hooks/usePeriodBoundBundle'
import { LatestPortfolioSummary } from '@/lib/engine/types'
import { formatKRW, formatPercent } from '@/lib/utils'
import { AlertTriangle, Layers, ShieldAlert, ShieldCheck, Sliders } from 'lucide-react'
import { RiskParametersSubTab } from './RiskParametersSubTab'

export function TpaRiskXRayTab() {
  const [investmentUi, setInvestmentUi] = useInvestmentUiStore()
  const subTab = investmentUi.xraySubTab
  const setSubTab = (t: 'xray' | 'params') => setInvestmentUi({ xraySubTab: t })
  const roleFilter = investmentUi.xrayRoleFilter
  const setRoleFilter = (
    r: 'all' | 'core' | 'satellite' | 'cash' | 'untagged' | 'unmapped'
  ) => setInvestmentUi({ xrayRoleFilter: r })
  const selectedFactorCode = investmentUi.xraySelectedFactorCode
  const setSelectedFactorCode = (
    code: string | null | ((prev: string | null) => string | null)
  ) =>
    setInvestmentUi((prev) => ({
      ...prev,
      xraySelectedFactorCode:
        typeof code === 'function' ? code(prev.xraySelectedFactorCode) : code,
    }))

  const { data: summary } = useQuery({
    queryKey: ['latest-portfolio-summary'],
    queryFn: async () => (await getLatestPortfolioSummary()) as LatestPortfolioSummary,
  })

  const { data: policies = [] } = useQuery({
    queryKey: ['allocation-policies'],
    queryFn: async () => await getAllocationPolicies(),
  })

  const { data: almConfig = null } = useQuery({
    queryKey: ['alm-config'],
    queryFn: async () => (await getAlmConfig()) as AlmConfigRow | null,
  })

  const { data: strategyTags = [] } = useQuery({
    queryKey: ['asset-strategy-tags'],
    queryFn: async () => await getAssetStrategyTags(),
  })

  const { data: riskFactors = [] } = useQuery({
    queryKey: ['risk-factors'],
    queryFn: async () => await getRiskFactors(false),
  })

  const { data: assetFactorWeights = [] } = useQuery({
    queryKey: ['asset-factor-weights'],
    queryFn: async () => await getAssetFactorWeights(),
  })

  const { data: activeBundle = null, isLoading: isBundleLoading } = useQuery({
    queryKey: ['active-parameter-bundle'],
    queryFn: async () => (await getActiveParameterBundle()) as AllocationParameterBundle | null,
  })

  const { data: parameterSets = [] } = useQuery({
    queryKey: ['parameter-sets'],
    queryFn: async () => (await getParameterSets()) as ParameterSetRow[],
  })

  const { data: liabilitiesRes } = useQuery({
    queryKey: ['liabilities'],
    queryFn: async () => {
      const res = await fetch('/api/liabilities')
      if (!res.ok) throw new Error('부채 목록 조회 실패')
      return (await res.json()) as { liabilities: LiabilityWithSummary[] }
    },
  })
  const liabilities = useMemo(() => liabilitiesRes?.liabilities ?? [], [liabilitiesRes])

  const { data: cashflowSchedules = [] } = useQuery({
    queryKey: ['alm-cashflow-schedules'],
    queryFn: async () => (await getAlmCashflowSchedules()) as AlmCashflowScheduleRow[],
  })

  const { data: bondMaturityMap = {} } = useQuery({
    queryKey: ['bond-maturity-map'],
    queryFn: async () => await getBondMaturityMap(),
  })

  const todayStr = useMemo(() => new Date().toISOString().slice(0, 10), [])
  const resolvedToday = useMemo(() => {
    if (!activeBundle) return null
    return resolveOperationalPoliciesAsOf(todayStr, {
      policies,
      almConfig,
      refPolicy: activeBundle.refPolicy,
      parameterSets,
    })
  }, [todayStr, policies, almConfig, activeBundle, parameterSets])

  const boundOverrides = useMemo(
    () => extractBoundModelOverrides(resolvedToday),
    [resolvedToday]
  )
  const { bundle: todayBoundBundle } = usePeriodBoundBundle(activeBundle, boundOverrides)
  const effectiveBundle = todayBoundBundle ?? activeBundle

  const xray = useMemo(() => {
    if (!effectiveBundle) return null
    const holdings = ((summary?.t_comm2 || []) as unknown) as HoldingLike[]
    const accountAllo = ((summary?.account_allocation || []) as unknown) as AccountAllocationLike[]
    const resolved = resolveOperationalPoliciesAsOf(todayStr, {
      policies,
      almConfig,
      refPolicy: effectiveBundle.refPolicy,
      parameterSets,
    })

    const bufferPolicy = normalizeMaturityBufferPolicy(almConfig?.maturity_buffer_policy)
    const nonPensionAccounts = effectiveBundle.nonPensionMortgageAccounts ?? []
    const currentAmounts = createZeroWeights9()
    for (const major of MAJOR_9_ASSETS) {
      let amt = 0
      for (const sub of major.subRows) {
        const found = accountAllo.find(
          (r) =>
            r.자산군 === sub.자산군 &&
            r.세부자산군 === sub.세부자산군 &&
            r.세부자산군2 === sub.세부자산군2
        )
        if (found) amt += Number(found.합계) || 0
      }
      currentAmounts[major.key] = amt
    }

    const maturityTracker = computeMaturityDebtTracker(
      accountAllo,
      liabilities,
      cashflowSchedules,
      nonPensionAccounts,
      todayStr,
      holdings,
      bufferPolicy,
      bondMaturityMap
    )
    const carveOutInfo = computeCarveOutInvestmentAmounts(
      currentAmounts,
      {
        totalBufferKrw: maturityTracker.currentBufferKrw,
        totalHtmBondKrw: maturityTracker.totalHtmBondKrw,
        totalCashKrw: maturityTracker.totalCashKrw,
      },
      maturityTracker.targetFloorNowKrw,
      bufferPolicy.carve_out_enabled,
      maturityTracker.hasMaturityDebt
        ? {
            totalMatchedKrw: maturityTracker.matchedTargetBufferKrw,
            htmMatchedKrw: maturityTracker.matchedTargetHtmKrw,
            cashMatchedKrw: maturityTracker.matchedTargetCashKrw,
          }
        : undefined
    )

    return computeCoreSatelliteXRay({
      holdings,
      strategyTags,
      riskFactors,
      assetFactorWeights,
      params: effectiveBundle,
      refWeights: resolved.ref.weights9,
      saaWeights: resolved.saa.weights9,
      taaWeights: resolved.taa.weights9,
      carveOut: {
        enabled: bufferPolicy.carve_out_enabled,
        carvedBufferKrw: carveOutInfo.carvedBufferKrw,
        deductedHtmKrw: carveOutInfo.deductedHtmKrw,
        deductedCashKrw: carveOutInfo.deductedCashKrw,
        currentWeightsInv: carveOutInfo.currentWeightsInv,
        pureInvestmentAssetsKrw: carveOutInfo.pureInvestmentAssetsActualKrw,
        eligibleHtmLots: maturityTracker.eligibleHtmLots,
        nonPensionMortgageAccounts: nonPensionAccounts,
      },
    })
  }, [
    summary,
    todayStr,
    policies,
    almConfig,
    parameterSets,
    strategyTags,
    riskFactors,
    assetFactorWeights,
    effectiveBundle,
    liabilities,
    cashflowSchedules,
    bondMaturityMap,
  ])

  const filteredHoldings = useMemo(() => {
    if (!xray) return []
    if (roleFilter === 'all') return xray.holdings
    if (roleFilter === 'untagged') return xray.holdings.filter((h) => h.isUntagged)
    if (roleFilter === 'unmapped') return xray.holdings.filter((h) => h.isFactorUnmapped)
    return xray.holdings.filter((h) => h.strategyRole === roleFilter)
  }, [xray, roleFilter])

  const donutOption = useMemo(
    () => ({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'item', formatter: '{b}: {c}%' },
      legend: { bottom: '0%', textStyle: { color: '#94a3b8' } },
      series: [
        {
          name: 'Core / Satellite',
          type: 'pie',
          radius: ['45%', '72%'],
          center: ['50%', '44%'],
          label: { color: '#e2e8f0', formatter: '{b}\n{c}%' },
          data: [
            { value: xray?.corePct ?? 0, name: 'Core (핵심)', itemStyle: { color: '#38bdf8' } },
            { value: xray?.satellitePct ?? 0, name: 'Satellite (위성)', itemStyle: { color: '#a855f7' } },
            { value: xray?.cashPct ?? 0, name: 'Cash/RP', itemStyle: { color: '#64748b' } },
          ],
        },
      ],
    }),
    [xray]
  )

  const activeFactorDetail = useMemo(() => {
    if (!xray?.lookThroughFactors?.length) return null
    if (selectedFactorCode) {
      return xray.lookThroughFactors.find((f) => f.factorCode === selectedFactorCode) ?? xray.lookThroughFactors[0]
    }
    return xray.lookThroughFactors.find((f) => f.evalKrw > 0) ?? xray.lookThroughFactors[0]
  }, [xray, selectedFactorCode])

  const pillarDonutOption = useMemo(() => {
    const pillars = (xray?.factorPillars ?? []).filter((p) => p.weightPct > 0)
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'item', formatter: '{b}: {c}%' },
      legend: { bottom: '0%', textStyle: { color: '#94a3b8', fontSize: 10 } },
      series: [
        {
          name: '5대 거시 축',
          type: 'pie',
          radius: ['42%', '68%'],
          center: ['50%', '42%'],
          label: { color: '#e2e8f0', fontSize: 10, formatter: '{b}\n{c}%' },
          data: pillars.map((p) => ({
            value: p.weightPct,
            name: p.pillarLabel,
            itemStyle: { color: p.color },
          })),
        },
      ],
    }
  }, [xray])

  const clusterChartOption = useMemo(() => {
    const ltFactors = (xray?.lookThroughFactors ?? [])
      .filter((f) => f.evalKrw > 0)
      .sort((a, b) => b.weightPct - a.weightPct)
    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        formatter: (params: any) => {
          const p = Array.isArray(params) ? params[0] : params
          const f = ltFactors[p?.dataIndex ?? 0]
          if (!f) return ''
          const capStr = f.capPct !== null ? `${f.capPct.toFixed(1)}%` : '모니터링'
          return `<div style="font-size:12px">
            <b>${f.displayName}</b> (${f.pillarLabel})<br/>
            실질 노출: <b>${f.weightPct.toFixed(2)}%</b> · 상한: ${capStr}<br/>
            평가금액: ${formatKRW(f.evalKrw)}원
          </div>`
        },
      },
      grid: { left: '3%', right: '8%', bottom: '8%', top: '8%', containLabel: true },
      xAxis: {
        type: 'value',
        name: '비중(%)',
        max: (val: { max: number }) => Math.max(28, Math.ceil(val.max + 4)),
        axisLine: { lineStyle: { color: '#334155' } },
        splitLine: { lineStyle: { color: '#1e293b' } },
        axisLabel: { color: '#94a3b8', formatter: '{value}%' },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: ltFactors.map((f) =>
          f.capPct !== null ? `${f.displayName} (≤${f.capPct}%)` : f.displayName
        ),
        axisLine: { lineStyle: { color: '#334155' } },
        axisLabel: { color: '#e2e8f0', fontSize: 10 },
      },
      series: [
        {
          name: 'Look-Through 비중(%)',
          type: 'bar',
          data: ltFactors.map((f) => ({
            value: f.weightPct,
            factorCode: f.factorCode,
            itemStyle: {
              color: f.breachesCap ? '#f43f5e' : f.colorHex || '#38bdf8',
              borderRadius: [0, 4, 4, 0],
            },
          })),
          label: { show: true, position: 'right', color: '#cbd5e1', fontSize: 10, formatter: '{c}%' },
        },
      ],
    }
  }, [xray])

  const rcChartOption = useMemo(() => {
    const categories = MAJOR_9_ASSETS.map((m) => m.shortLabel)
    const curWeights = xray?.currentWeights9
    const curRc = xray?.riskComparison.current.riskContributionsPct
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: {
        data: ['현재 자본비중 (W%)', '현재 리스크기여도 (RC%)'],
        textStyle: { color: '#94a3b8' },
        top: '2%',
        right: '2%',
      },
      grid: { left: '3%', right: '4%', bottom: '10%', top: '18%', containLabel: true },
      xAxis: {
        type: 'category',
        data: categories,
        axisLine: { lineStyle: { color: '#334155' } },
        axisLabel: { color: '#94a3b8', fontSize: 11, interval: 0 },
      },
      yAxis: {
        type: 'value',
        name: '비중(%)',
        axisLine: { lineStyle: { color: '#334155' } },
        splitLine: { lineStyle: { color: '#1e293b' } },
        axisLabel: { color: '#94a3b8', formatter: '{value}%' },
      },
      series: [
        {
          name: '현재 자본비중 (W%)',
          type: 'bar',
          data: MAJOR_9_KEYS.map((k) => Number((curWeights?.[k] || 0).toFixed(2))),
          itemStyle: { color: '#10b981', borderRadius: [3, 3, 0, 0] },
        },
        {
          name: '현재 리스크기여도 (RC%)',
          type: 'bar',
          data: MAJOR_9_KEYS.map((k) => Number((curRc?.[k] || 0).toFixed(2))),
          itemStyle: { color: '#f59e0b', borderRadius: [3, 3, 0, 0] },
        },
      ],
    }
  }, [xray])

  const betaStageChartOption = useMemo(() => {
    const stages = xray?.betaComparison?.stages ?? []
    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        formatter: (params: any) => {
          const p = Array.isArray(params) ? params[0] : params
          const st = stages[p?.dataIndex ?? 0]
          if (!st) return ''
          return `<div style="font-size:12px"><b>${st.label}</b><br/>β_eq: <b>${st.betaEqPct.toFixed(2)}%</b><br/>Ref 대비: ${st.deltaVsRefPctp >= 0 ? '+' : ''}${st.deltaVsRefPctp.toFixed(2)}%p</div>`
        },
      },
      grid: { left: '3%', right: '4%', bottom: '12%', top: '12%', containLabel: true },
      xAxis: {
        type: 'category',
        data: stages.map((s) => s.label),
        axisLine: { lineStyle: { color: '#334155' } },
        axisLabel: { color: '#cbd5e1', fontSize: 10, interval: 0 },
      },
      yAxis: {
        type: 'value',
        name: 'β_eq(%)',
        axisLine: { lineStyle: { color: '#334155' } },
        splitLine: { lineStyle: { color: '#1e293b' } },
        axisLabel: { color: '#94a3b8', formatter: '{value}%' },
      },
      series: [
        {
          name: 'β_eq (%)',
          type: 'bar',
          barMaxWidth: 42,
          data: stages.map((s) => ({
            value: s.betaEqPct,
            itemStyle: {
              color:
                s.stageKey === 'ref'
                  ? '#64748b'
                  : s.stageKey === 'saa'
                  ? '#38bdf8'
                  : s.stageKey === 'taa'
                  ? '#818cf8'
                  : s.stageKey === 'current_bm'
                  ? '#10b981'
                  : xray?.betaComparison?.isActualBandBreached
                  ? '#f59e0b'
                  : '#0ea5e9',
              borderRadius: [4, 4, 0, 0],
            },
          })),
          label: { show: true, position: 'top', color: '#e2e8f0', fontSize: 10, formatter: '{c}%' },
        },
      ],
    }
  }, [xray])

  const betaClassChartOption = useMemo(() => {
    const items = xray?.betaComparison?.assetClasses ?? []
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: {
        data: ['BM β_eq', '실제 가중 β_eq'],
        textStyle: { color: '#94a3b8' },
        top: '2%',
        right: '2%',
      },
      grid: { left: '3%', right: '4%', bottom: '12%', top: '18%', containLabel: true },
      xAxis: {
        type: 'category',
        data: items.map((a) => MAJOR_9_ASSETS.find((m) => m.key === a.major9)?.shortLabel || a.major9),
        axisLine: { lineStyle: { color: '#334155' } },
        axisLabel: { color: '#94a3b8', fontSize: 10, interval: 0 },
      },
      yAxis: {
        type: 'value',
        name: '계수',
        axisLine: { lineStyle: { color: '#334155' } },
        splitLine: { lineStyle: { color: '#1e293b' } },
        axisLabel: { color: '#94a3b8' },
      },
      series: [
        {
          name: 'BM β_eq',
          type: 'bar',
          data: items.map((a) => a.bmBetaEq),
          itemStyle: { color: '#64748b', borderRadius: [3, 3, 0, 0] },
        },
        {
          name: '실제 가중 β_eq',
          type: 'bar',
          data: items.map((a) => ({
            value: a.actualWeightedBetaEq,
            itemStyle: {
              color: a.hasSignificantDiff ? '#38bdf8' : '#10b981',
              borderRadius: [3, 3, 0, 0],
            },
          })),
        },
      ],
    }
  }, [xray])

  if (isBundleLoading) {
    return (
      <Card>
        <CardBody className="p-8 text-center text-sm text-slate-400">
          활성 모델 파라미터 세트를 불러오는 중...
        </CardBody>
      </Card>
    )
  }

  if (!activeBundle || !xray) {
    return (
      <Card className="border-rose-500/40 bg-rose-950/20">
        <CardBody className="p-6 text-xs text-rose-200">
          활성(active) 모델 파라미터 세트가 없습니다. [배분전략 &gt; 1. Ref·공통] 또는 각 탭의 파라미터 하위탭에서 세트를 승인해 주세요.
        </CardBody>
      </Card>
    )
  }

  const g = (effectiveBundle ?? activeBundle)!.guardrails

  return (
    <div className="space-y-6">
      {/* 하위탭 스위처 (Part D) */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-2 bg-slate-900/90 rounded-2xl border border-slate-800 text-xs">
        <div className="flex gap-1.5">
          <button
            onClick={() => setSubTab('xray')}
            className={`px-3.5 py-2 rounded-xl font-semibold transition flex items-center gap-1.5 ${
              subTab === 'xray'
                ? 'bg-emerald-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            X-Ray 진단 & Look-Through
          </button>
          <button
            onClick={() => setSubTab('params')}
            className={`px-3.5 py-2 rounded-xl font-semibold transition flex items-center gap-1.5 ${
              subTab === 'params'
                ? 'bg-sky-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            리스크 파라미터 설정 (가드레일 · 팩터 마스터)
          </button>
        </div>
        {subTab === 'xray' && (
          <button
            onClick={() => setSubTab('params')}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 font-medium flex items-center gap-1"
          >
            <Sliders className="w-3 h-3" /> 가드레일·팩터 Cap 편집
          </button>
        )}
      </div>

      {subTab === 'params' ? (
        <RiskParametersSubTab />
      ) : (
        <>
      {/* 리스크 가드레일 3대 하드캡 KPI */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <Card className={xray.satellitePct > g.satelliteMaxPct ? 'border-rose-500/40' : 'border-emerald-500/30'}>
          <CardBody className="p-4">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
              <span>실질 Satellite 비중 (상한 ≤ {g.satelliteMaxPct}%)</span>
              {xray.satellitePct > g.satelliteMaxPct ? (
                <ShieldAlert className="w-4 h-4 text-rose-400" />
              ) : (
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
              )}
            </div>
            <div
              className={`text-2xl font-bold font-mono ${
                xray.satellitePct > g.satelliteMaxPct ? 'text-rose-400' : 'text-emerald-400'
              }`}
            >
              {xray.satellitePct.toFixed(2)}%
            </div>
            <div className="text-[11px] text-slate-400 mt-1">
              Core {xray.corePct.toFixed(1)}% · Cash {xray.cashPct.toFixed(1)}%
            </div>
          </CardBody>
        </Card>

        <Card className={xray.factorCapBreaches.length > 0 ? 'border-rose-500/40' : ''}>
          <CardBody className="p-4">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
              <span>최다 Look-Through 팩터</span>
              <span
                className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${
                  xray.factorCapBreaches.length > 0
                    ? 'bg-rose-950/70 text-rose-300'
                    : 'bg-emerald-950/60 text-emerald-300'
                }`}
              >
                {xray.factorCapBreaches.length > 0
                  ? `Cap 초과 ${xray.factorCapBreaches.length}건`
                  : '전체 Cap 정상'}
              </span>
            </div>
            <div
              className={`text-2xl font-bold font-mono ${
                xray.factorCapBreaches.length > 0 ? 'text-rose-400' : 'text-sky-400'
              }`}
            >
              {xray.maxFactorPct.toFixed(2)}%
            </div>
            <div className="text-[11px] text-slate-400 mt-1 truncate">
              {xray.maxFactorName}
              {xray.maxFactorCapPct !== null ? ` (상한 ≤ ${xray.maxFactorCapPct}%)` : ''}
            </div>
          </CardBody>
        </Card>

        <Card className={xray.individualStockTotalPct > g.individualStockTotalMaxPct ? 'border-amber-500/40' : ''}>
          <CardBody className="p-4">
            <div className="text-xs text-slate-400 mb-1">
              개별주식 합산 (≤{g.individualStockTotalMaxPct}% · 단일 ≤{g.singleStockMaxPct}%)
            </div>
            <div
              className={`text-2xl font-bold font-mono ${
                xray.individualStockTotalPct > g.individualStockTotalMaxPct ||
                xray.maxSingleStockPct > g.singleStockMaxPct
                  ? 'text-amber-400'
                  : 'text-emerald-400'
              }`}
            >
              {xray.individualStockTotalPct.toFixed(2)}%
            </div>
            <div className="text-[11px] text-slate-400 mt-1 truncate">
              최대종목: {xray.maxSingleStockName || '-'} ({xray.maxSingleStockPct.toFixed(2)}%)
            </div>
          </CardBody>
        </Card>

        <Card className={xray.unmappedFactorCount > 0 || xray.betaComparison.isActualBandBreached ? 'border-amber-500/40' : ''}>
          <CardBody className="p-4">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1 gap-1">
              <span className="flex items-center gap-1.5 min-w-0">
                <span className="truncate">실제 β_eq (상품가중)</span>
                {xray.carveOutApplied && (
                  <span
                    className="shrink-0 text-[9px] px-1.5 py-0.5 rounded bg-sky-950/70 text-sky-300 border border-sky-700/40 font-mono"
                    title={`LDI 버퍼 ${formatKRW(xray.carvedBufferKrw)}원 차감 · A_inv ${formatKRW(xray.pureInvestmentAssetsKrw)}원 기준`}
                  >
                    A_inv
                  </span>
                )}
              </span>
              <span className="text-[10px] font-mono text-sky-300 shrink-0">
                입력 {xray.betaComparison.overrideCoverageCount}/{xray.betaComparison.totalHoldingCount} ({xray.betaComparison.overrideWeightPct.toFixed(0)}%)
              </span>
            </div>
            <div className="text-2xl font-bold font-mono text-slate-100">
              {xray.betaComparison.actualHoldingsBetaEqPct.toFixed(2)}%
              <span className="text-xs text-slate-400 font-normal ml-2">
                (비중×BM {xray.betaComparison.currentBmBetaEqPct.toFixed(2)}%)
              </span>
            </div>
            <div className="text-[11px] text-slate-400 mt-1">
              TE {xray.riskComparison.current.trackingErrorPct.toFixed(2)}% · 미태그 {xray.untaggedCount}건 · 미분해{' '}
              <span className={xray.unmappedFactorCount > 0 ? 'text-amber-300 font-semibold' : ''}>
                {xray.unmappedFactorCount}건
              </span>
            </div>
          </CardBody>
        </Card>
      </div>

      {/* Row 2: 2열 (좌: 리스크 가드레일 경보 | 우: 실질 경제 통화 노출 세로 정렬) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card
          className={`lg:col-span-7 ${
            xray.riskComparison.current.alerts.length > 0 ? 'border-amber-500/30' : 'border-emerald-500/30'
          }`}
        >
          <CardHeader
            title={
              xray.riskComparison.current.alerts.length > 0 ? (
                <span className="text-amber-300 flex items-center gap-1.5 text-sm">
                  <AlertTriangle className="w-4 h-4" /> 리스크 가드레일 경보 ({xray.riskComparison.current.alerts.length}건)
                </span>
              ) : (
                <span className="text-emerald-300 flex items-center gap-1.5 text-sm">
                  <ShieldCheck className="w-4 h-4" /> 리스크 가드레일 정상
                </span>
              )
            }
            subtitle="Satellite 상한 · 15팩터 Cap · BM/실제 상품가중 β_eq 허용밴드 이중 점검"
          />
          <CardBody className="space-y-2">
            {xray.riskComparison.current.alerts.length > 0 ? (
              <div className="space-y-2">
                {xray.riskComparison.current.alerts.map((al) => (
                  <div
                    key={al.code}
                    className={`p-2.5 rounded-xl text-xs border ${
                      al.level === 'critical'
                        ? 'bg-rose-950/40 border-rose-600/40 text-rose-200'
                        : 'bg-amber-950/30 border-amber-600/30 text-amber-200'
                    }`}
                  >
                    <span className="font-mono text-[10px] mr-1.5 opacity-80">[{al.code}]</span>
                    {al.message}
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-emerald-950/25 border border-emerald-700/30 text-xs text-emerald-200">
                현재 모든 하드캡, 개별주식 한도, BM·실제 상품가중 β_eq 허용밴드(±{xray.betaComparison.taaTolerancePct.toFixed(1)}%p)를 충족하고 있습니다.
              </div>
            )}
          </CardBody>
        </Card>

        <Card className="lg:col-span-5">
          <CardHeader title="실질 경제 통화 노출" subtitle="기초자산 실질 통화 기준 (세로 정렬)" />
          <CardBody className="space-y-2.5">
            {xray.currencies.map((c) => (
              <div key={c.currency} className="space-y-1 text-xs">
                <div className="flex items-center justify-between font-mono">
                  <span className="font-sans font-semibold text-slate-200">{c.currency}</span>
                  <span className="text-slate-300">
                    {formatKRW(c.evalKrw)}원 ({c.weightPct.toFixed(2)}%)
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                  <div className="h-full bg-sky-500" style={{ width: `${Math.min(100, c.weightPct)}%` }} />
                </div>
              </div>
            ))}
          </CardBody>
        </Card>
      </div>

      {/* Row 3: 2열 (좌: 5단계 β_eq 비교 | 우: 9대 자산군 BM vs 실제 β_eq) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader
            title={
              <span className="flex items-center gap-2 flex-wrap">
                <span>5단계 주식등가 베타 (β_eq) 비교</span>
                {xray.carveOutApplied && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-950/70 text-sky-300 border border-sky-700/40 font-mono font-normal">
                    LDI Carve-Out A_inv 기준
                  </span>
                )}
              </span>
            }
            subtitle={`Ref 목표 ${xray.betaComparison.refBetaEqPct.toFixed(2)}% ± ${xray.betaComparison.taaTolerancePct.toFixed(1)}%p · 오버라이드 효과 ${
              xray.betaComparison.overrideVsBmGapPctp >= 0 ? '+' : ''
            }${xray.betaComparison.overrideVsBmGapPctp.toFixed(2)}%p${
              xray.carveOutApplied ? ` · 버퍼 ${formatKRW(xray.carvedBufferKrw)}원 차감` : ''
            }`}
          />
          <CardBody className="space-y-3">
            <EChartsWrapper option={betaStageChartOption} height="220px" />
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-1.5 px-2.5">단계</th>
                  <th className="py-1.5 px-2.5 text-right">β_eq(%)</th>
                  <th className="py-1.5 px-2.5 text-right">Ref 대비</th>
                  <th className="py-1.5 px-2.5 text-right">TAA 대비</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono">
                {xray.betaComparison.stages.map((st) => (
                  <tr key={st.stageKey} className="hover:bg-slate-800/30">
                    <td className="py-1.5 px-2.5 font-sans text-slate-200">{st.label}</td>
                    <td className="py-1.5 px-2.5 text-right font-bold text-slate-100">{st.betaEqPct.toFixed(2)}%</td>
                    <td className="py-1.5 px-2.5 text-right text-slate-300">
                      {st.deltaVsRefPctp >= 0 ? '+' : ''}
                      {st.deltaVsRefPctp.toFixed(2)}%p
                    </td>
                    <td className="py-1.5 px-2.5 text-right text-slate-400">
                      {st.deltaVsTaaPctp >= 0 ? '+' : ''}
                      {st.deltaVsTaaPctp.toFixed(2)}%p
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title={
              <span className="flex items-center gap-2 flex-wrap">
                <span>9대 자산군 BM vs 실제 상품가중 β_eq</span>
                {xray.carveOutApplied && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-950/70 text-sky-300 border border-sky-700/40 font-mono font-normal">
                    LDI Carve-Out A_inv 기준
                  </span>
                )}
              </span>
            }
            subtitle={`유의차(|Δ| ≥ 0.05) 강조 표시 · 개별상품 유의차 ${xray.betaComparison.significantDiffCount}건`}
          />
          <CardBody className="space-y-3">
            <EChartsWrapper option={betaClassChartOption} height="220px" />
            <div className="overflow-auto max-h-[210px]">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="sticky top-0 bg-slate-900 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-1.5 px-2">자산군</th>
                    <th className="py-1.5 px-2 text-right">비중</th>
                    <th className="py-1.5 px-2 text-right">BM β</th>
                    <th className="py-1.5 px-2 text-right">실제 β</th>
                    <th className="py-1.5 px-2 text-right">Δ</th>
                    <th className="py-1.5 px-2 text-right">입력</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 font-mono">
                  {xray.betaComparison.assetClasses.map((ac) => (
                    <tr
                      key={ac.major9}
                      className={`hover:bg-slate-800/30 ${ac.hasSignificantDiff ? 'bg-sky-950/20' : ''}`}
                    >
                      <td className="py-1.5 px-2 font-sans text-slate-200">{ac.major9}</td>
                      <td className="py-1.5 px-2 text-right text-slate-400">{ac.weightPct.toFixed(1)}%</td>
                      <td className="py-1.5 px-2 text-right text-slate-400">{ac.bmBetaEq.toFixed(2)}</td>
                      <td
                        className={`py-1.5 px-2 text-right ${
                          ac.hasSignificantDiff ? 'text-sky-300 font-semibold' : 'text-slate-200'
                        }`}
                      >
                        {ac.actualWeightedBetaEq.toFixed(2)}
                      </td>
                      <td
                        className={`py-1.5 px-2 text-right ${
                          ac.hasSignificantDiff ? 'text-sky-300 font-semibold' : 'text-slate-500'
                        }`}
                      >
                        {ac.betaDiff >= 0 ? '+' : ''}
                        {ac.betaDiff.toFixed(2)}
                      </td>
                      <td className="py-1.5 px-2 text-right text-slate-400">
                        {ac.overrideCount}/{ac.holdingCount}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardBody>
        </Card>
      </div>

      {/* 도넛 + 5대 거시 축 + 15개 Look-Through 팩터 & 드릴다운 */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card>
          <CardHeader title="Core / Satellite / Cash 구성" subtitle="원장 무손실 보조 태그 기준 분리" />
          <CardBody>
            <EChartsWrapper option={donutOption} height="280px" />
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="5대 상위 거시 축 (Macro Pillar)" subtitle="15개 세부 팩터 자동 롤업 (합계 100%)" />
          <CardBody>
            <EChartsWrapper option={pillarDonutOption} height="280px" />
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title={
              <span className="flex items-center gap-2 flex-wrap">
                <span>자본비중(W%) vs 리스크기여도(RC%)</span>
                {xray.carveOutApplied && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-950/70 text-sky-300 border border-sky-700/40 font-mono font-normal">
                    A_inv
                  </span>
                )}
              </span>
            }
            subtitle={xray.carveOutApplied ? '공분산 기반 리스크 편중 진단 (LDI Carve-Out A_inv 기준)' : '공분산 기반 리스크 편중 진단'}
          />
          <CardBody>
            <EChartsWrapper option={rcChartOption} height="280px" />
          </CardBody>
        </Card>
      </div>

      {/* 15개 Look-Through 팩터 가로 바 차트 + 클릭 드릴다운 패널 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-7">
          <CardHeader
            title="Look-Through 15개 표준 리스크 팩터 노출"
            subtitle="인덱스·TDF·하이브리드 자산을 100% 분해 합산한 실질 노출 (붉은색=개별 Cap 초과)"
          />
          <CardBody>
            <EChartsWrapper option={clusterChartOption} height="420px" />
          </CardBody>
        </Card>

        <Card className="lg:col-span-5">
          <CardHeader
            title="팩터별 기여 종목 드릴다운"
            subtitle="팩터 선택 시 해당 팩터에 기여하는 모든 보유종목과 비중을 확인합니다"
            action={
              <select
                value={activeFactorDetail?.factorCode ?? ''}
                onChange={(e) => setSelectedFactorCode(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-xs text-slate-200"
              >
                {(xray.lookThroughFactors ?? [])
                  .filter((f) => f.evalKrw > 0)
                  .sort((a, b) => b.weightPct - a.weightPct)
                  .map((f) => (
                    <option key={f.factorCode} value={f.factorCode}>
                      {f.displayName} ({f.weightPct.toFixed(1)}%)
                    </option>
                  ))}
              </select>
            }
          />
          <CardBody className="p-0 overflow-auto max-h-[420px]">
            {activeFactorDetail ? (
              <div>
                <div className="px-4 py-2.5 bg-slate-950/60 border-b border-slate-800 flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-200">
                    {activeFactorDetail.displayName}{' '}
                    <span className="text-slate-400 font-normal">({activeFactorDetail.pillarLabel})</span>
                  </span>
                  <span className="font-mono text-sky-300">
                    합산 {activeFactorDetail.weightPct.toFixed(2)}%
                    {activeFactorDetail.capPct !== null
                      ? ` / 상한 ${activeFactorDetail.capPct.toFixed(1)}%`
                      : ' (모니터링)'}
                  </span>
                </div>
                <table className="w-full text-xs text-left border-collapse">
                  <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                    <tr className="whitespace-nowrap">
                      <th className="py-2 px-3">계좌</th>
                      <th className="py-2 px-3">종목명</th>
                      <th className="py-2 px-3 text-right">팩터비중</th>
                      <th className="py-2 px-3 text-right">기여원화</th>
                      <th className="py-2 px-3 text-right">포트기여</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {activeFactorDetail.contributors.map((c, idx) => (
                      <tr key={`${c.account}_${c.tickerCode}_${idx}`} className="hover:bg-slate-800/30">
                        <td className="py-1.5 px-3 text-slate-400">{c.account}</td>
                        <td className="py-1.5 px-3 text-slate-200 truncate max-w-[140px]" title={c.name}>
                          {c.name}
                        </td>
                        <td className="py-1.5 px-3 text-right font-mono text-slate-300">
                          {c.factorWeightPct.toFixed(0)}%
                        </td>
                        <td className="py-1.5 px-3 text-right font-mono text-slate-300">
                          {formatKRW(c.contribKrw)}
                        </td>
                        <td className="py-1.5 px-3 text-right font-mono text-emerald-400 font-semibold">
                          {c.contribPortPct.toFixed(2)}%p
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-6 text-center text-xs text-slate-500">팩터 데이터가 없습니다.</div>
            )}
          </CardBody>
        </Card>
      </div>

      {/* 종목별 Core/Satellite X-Ray 테이블 */}
      <Card>
        <CardHeader
          title={
            <span className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-purple-400" />
              종목별 Core / Satellite / Factor X-Ray 상세 ({filteredHoldings.length}건)
            </span>
          }
          action={
            <div className="flex flex-wrap gap-1.5 text-xs">
              {(
                [
                  { id: 'all', label: '전체' },
                  { id: 'core', label: 'Core' },
                  { id: 'satellite', label: 'Satellite' },
                  { id: 'cash', label: 'Cash' },
                  { id: 'untagged', label: '미태그' },
                  { id: 'unmapped', label: `팩터 미분해 (${xray.unmappedFactorCount})` },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  onClick={() => setRoleFilter(f.id)}
                  className={`px-3 py-1 rounded-lg font-medium ${
                    roleFilter === f.id
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          }
        />
        <CardBody className="p-0 overflow-auto max-h-[420px]">
          <table className="w-full text-xs text-left border-collapse">
            <thead className="sticky top-0 z-10 bg-slate-900 text-slate-400 border-b border-slate-800">
              <tr className="whitespace-nowrap">
                <th className="py-2.5 px-3">계좌</th>
                <th className="py-2.5 px-3">종목명</th>
                <th className="py-2.5 px-3">역할</th>
                <th className="py-2.5 px-3">9대 자산군</th>
                <th className="py-2.5 px-3">팩터 클러스터</th>
                <th className="py-2.5 px-3">실질통화</th>
                <th className="py-2.5 px-3 text-right">β_eq</th>
                <th className="py-2.5 px-3 text-right">평가금액</th>
                <th className="py-2.5 px-3 text-right">비중</th>
                <th className="py-2.5 px-3 text-right">수익률</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {filteredHoldings.map((h, i) => (
                <tr key={`${h.account}_${h.tickerCode}_${i}`} className="hover:bg-slate-800/40">
                  <td className="py-2 px-3 font-semibold text-slate-300">{h.account}</td>
                  <td className="py-2 px-3 text-slate-100">
                    {h.name}
                    {h.isPensionSafeOverride && (
                      <span className="ml-1.5 text-[9px] px-1.5 py-0.5 rounded bg-emerald-950/60 text-emerald-300 border border-emerald-700/40">
                        연금안전
                      </span>
                    )}
                  </td>
                  <td className="py-2 px-3">
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                        h.strategyRole === 'core'
                          ? 'bg-sky-950/60 text-sky-300'
                          : h.strategyRole === 'satellite'
                          ? 'bg-purple-950/60 text-purple-300'
                          : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      {h.strategyRole}
                    </span>
                  </td>
                  <td className="py-2 px-3 text-slate-300">{h.major9}</td>
                  <td className="py-2 px-3">
                    {h.isFactorUnmapped ? (
                      <span className="px-1.5 py-0.5 rounded bg-amber-950/60 text-amber-300 border border-amber-700/40 text-[10px]">
                        미분해
                      </span>
                    ) : h.factorBreakdown.length > 0 ? (
                      <div className="flex flex-wrap gap-1 max-w-[260px]">
                        {h.factorBreakdown.slice(0, 3).map((fb) => (
                          <span
                            key={fb.factorCode}
                            className="px-1.5 py-0.5 rounded bg-slate-800/90 text-slate-200 border border-slate-700 text-[10px]"
                          >
                            {fb.displayName} {Math.round(fb.weightPct)}%
                          </span>
                        ))}
                        {h.factorBreakdown.length > 3 && (
                          <span
                            className="px-1.5 py-0.5 rounded bg-slate-900 text-slate-400 text-[10px]"
                            title={h.factorBreakdown
                              .map((fb) => `${fb.displayName} ${fb.weightPct}%`)
                              .join(', ')}
                          >
                            +{h.factorBreakdown.length - 3}
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="text-slate-400">{h.factorCluster}</span>
                    )}
                  </td>
                  <td className="py-2 px-3 font-mono text-slate-400">{h.economicCurrency}</td>
                  <td
                    className={`py-2 px-3 text-right font-mono ${
                      h.hasSignificantBetaDiff
                        ? 'text-sky-300 font-semibold'
                        : 'text-slate-400'
                    }`}
                    title={
                      h.hasBetaOverride
                        ? `오버라이드 ${h.effectiveBetaEq.toFixed(2)} (BM ${h.bmBetaEq.toFixed(2)}, Δ ${(
                            h.effectiveBetaEq - h.bmBetaEq >= 0 ? '+' : ''
                          )}${(h.effectiveBetaEq - h.bmBetaEq).toFixed(2)})`
                        : `자산군 BM 기본값 ${h.bmBetaEq.toFixed(2)}`
                    }
                  >
                    {h.effectiveBetaEq.toFixed(2)}
                    {h.hasBetaOverride && !h.hasSignificantBetaDiff && (
                      <span className="ml-0.5 text-slate-500 text-[10px]">•</span>
                    )}
                  </td>
                  <td className="py-2 px-3 text-right font-mono text-slate-200">
                    {formatKRW(h.evalKrw)}
                  </td>
                  <td className="py-2 px-3 text-right font-mono text-sky-300">
                    {h.weightPct.toFixed(2)}%
                  </td>
                  <td
                    className={`py-2 px-3 text-right font-mono font-bold ${
                      h.returnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {formatPercent(h.returnPct)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardBody>
      </Card>
        </>
      )}
    </div>
  )
}
