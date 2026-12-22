'use client'

import { useMemo } from 'react'
import { useLiquidityUiStore } from '@/lib/stores/navigation-state'
import { Card, CardBody, CardHeader } from '@/components/ui/card'
import { EChartsWrapper } from '@/components/charts/echarts-wrapper'
import {
  AccountAllocationLike,
  AlmCashflowScheduleRow,
  AlmConfigRow,
  HoldingLike,
  LiabilityWithSummary,
  TtmDividendSummary,
} from '@/lib/engine/alm-tpa-types'
import {
  computeHouseholdBalanceSheet,
  computeMaturityDebtTracker,
  findUnmatchedMaturityDebts,
  projectAlm30Years,
} from '@/lib/engine/alm-projection'
import { LatestPortfolioSummary } from '@/lib/engine/types'
import { formatKRW } from '@/lib/utils'
import { AlertTriangle, RotateCcw } from 'lucide-react'

interface AlmOverviewTabProps {
  summary: LatestPortfolioSummary | undefined
  almConfig: AlmConfigRow | null
  liabilities: LiabilityWithSummary[]
  schedules: AlmCashflowScheduleRow[]
  evalTrend: Array<{
    기준일: string
    과거평가액?: number
    예상평가액?: number
    투자가능자산?: number
    현금화가능자산?: number
    인출가능현금?: number
  }>
  nonPensionMortgageAccounts: string[]
  ttmDividendSummary?: TtmDividendSummary | null
  bondMaturityMap?: Record<string, string>
  onGoToScheduleTab: () => void
}

export function AlmOverviewTab({
  summary,
  almConfig,
  liabilities,
  schedules,
  evalTrend,
  nonPensionMortgageAccounts,
  ttmDividendSummary = null,
  bondMaturityMap,
  onGoToScheduleTab,
}: AlmOverviewTabProps) {
  const [liquidityUi, setLiquidityUi] = useLiquidityUiStore()
  const projectionMode = liquidityUi.projectionMode
  const setProjectionMode = (m: 'net' | 'gross') => setLiquidityUi({ projectionMode: m })
  const pessRatePct = liquidityUi.pessRatePct
  const setPessRatePct = (v: number) => setLiquidityUi({ pessRatePct: v })
  const baseRatePct = liquidityUi.baseRatePct
  const setBaseRatePct = (v: number) => setLiquidityUi({ baseRatePct: v })
  const optRatePct = liquidityUi.optRatePct
  const setOptRatePct = (v: number) => setLiquidityUi({ optRatePct: v })

  const accountAllo = useMemo(
    () => ((summary?.account_allocation || []) as unknown) as AccountAllocationLike[],
    [summary]
  )
  const holdings = useMemo(
    () => ((summary?.t_comm2 || []) as unknown) as HoldingLike[],
    [summary]
  )

  const currentTotalAssetsKrw = useMemo(() => {
    const totalRow = accountAllo.find((r) => r.자산군 === '<합계>')
    return Number(totalRow?.합계) || 0
  }, [accountAllo])

  const currentYear = new Date().getFullYear()
  const asOfDate = summary?.기준일 || new Date().toISOString().slice(0, 10)

  const maturityTracker = useMemo(
    () =>
      computeMaturityDebtTracker(
        accountAllo,
        liabilities,
        schedules,
        nonPensionMortgageAccounts,
        asOfDate,
        holdings,
        almConfig?.maturity_buffer_policy,
        bondMaturityMap
      ),
    [accountAllo, liabilities, schedules, nonPensionMortgageAccounts, asOfDate, holdings, almConfig?.maturity_buffer_policy, bondMaturityMap]
  )

  const carvedBufferKrw = maturityTracker.policy.carve_out_enabled
    ? maturityTracker.matchedTargetBufferKrw
    : 0

  const balanceSheet = useMemo(
    () =>
      computeHouseholdBalanceSheet(
        currentTotalAssetsKrw,
        almConfig,
        liabilities,
        ttmDividendSummary?.amountKrw ?? 0,
        currentYear,
        {
          carvedBufferKrw,
          targetBufferKrw: maturityTracker.targetFloorNowKrw,
        }
      ),
    [
      currentTotalAssetsKrw,
      almConfig,
      liabilities,
      ttmDividendSummary,
      currentYear,
      carvedBufferKrw,
      maturityTracker.targetFloorNowKrw,
    ]
  )

  const unmatchedMaturityDebts = useMemo(
    () => findUnmatchedMaturityDebts(liabilities, schedules),
    [liabilities, schedules]
  )

  const projection30Y = useMemo(
    () =>
      projectAlm30Years({
        currentTotalAssetsKrw,
        almConfig,
        liabilities,
        schedules,
        asOfDate,
        startYear: currentYear,
        horizonYears: 30,
        pessimisticReturnPct: pessRatePct,
        baseReturnPct: baseRatePct,
        optimisticReturnPct: optRatePct,
      }),
    [currentTotalAssetsKrw, almConfig, liabilities, schedules, asOfDate, currentYear, pessRatePct, baseRatePct, optRatePct]
  )

  // 1Y Pure Cashflow Trend Chart
  const trendChartOption = useMemo(
    () => ({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: {
        data: ['과거평가액', '예상평가액(점선)', '투자가능자산', '현금화가능자산', '인출가능현금'],
        textStyle: { color: '#94a3b8' },
        right: '2%',
        top: '4%',
      },
      grid: { left: '3%', right: '4%', bottom: '12%', top: '20%', containLabel: true },
      xAxis: {
        type: 'category',
        data: evalTrend.map((r) => r.기준일),
        axisLine: { lineStyle: { color: '#334155' } },
        axisLabel: { color: '#94a3b8', fontSize: 10 },
      },
      yAxis: [
        {
          position: 'left',
          type: 'value',
          name: '금액(만원)',
          nameTextStyle: { color: '#94a3b8' },
          axisLine: { lineStyle: { color: '#334155' } },
          splitLine: { lineStyle: { color: '#1e293b' } },
          axisLabel: { color: '#94a3b8' },
        },
        {
          position: 'right',
          type: 'value',
          name: '금액(만원)',
          nameTextStyle: { color: '#94a3b8' },
          axisLine: { lineStyle: { color: '#334155' } },
          splitLine: { show: false },
          axisLabel: { color: '#94a3b8' },
        },
      ],
      series: [
        {
          name: '과거평가액',
          type: 'line',
          data: evalTrend.map((r) => r.과거평가액 ?? null),
          smooth: true,
          symbol: 'none',
          itemStyle: { color: '#38bdf8' },
          lineStyle: { color: '#38bdf8', width: 2.5 },
        },
        {
          name: '예상평가액(점선)',
          type: 'line',
          data: evalTrend.map((r) => r.예상평가액 ?? null),
          smooth: true,
          symbol: 'none',
          itemStyle: { color: '#60a5fa' },
          lineStyle: { color: '#60a5fa', width: 2, type: 'dashed' },
        },
        {
          name: '투자가능자산',
          type: 'line',
          data: evalTrend.map((r) => r.투자가능자산 ?? null),
          smooth: true,
          symbol: 'none',
          itemStyle: { color: '#10b981' },
          lineStyle: { color: '#10b981', width: 2 },
        },
        {
          name: '현금화가능자산',
          type: 'line',
          data: evalTrend.map((r) => r.현금화가능자산 ?? null),
          smooth: true,
          symbol: 'none',
          itemStyle: { color: '#f59e0b' },
          lineStyle: { color: '#f59e0b', width: 2 },
        },
        {
          name: '인출가능현금',
          type: 'line',
          data: evalTrend.map((r) => r.인출가능현금 ?? null),
          smooth: true,
          symbol: 'none',
          itemStyle: { color: '#f43f5e' },
          lineStyle: { color: '#f43f5e', width: 2 },
        },
      ],
    }),
    [evalTrend]
  )

  const shortTermSnapshot = useMemo(() => {
    const futureRows = evalTrend.filter((r) => r.예상평가액 !== undefined)
    if (futureRows.length === 0) return null
    const first = futureRows[0]
    const last = futureRows[futureRows.length - 1]
    return {
      evalStart: first.예상평가액 || 0,
      evalEnd: last.예상평가액 || 0,
      investEnd: last.투자가능자산 || 0,
      withdrawableEnd: last.인출가능현금 || 0,
    }
  }, [evalTrend])

  // Maturity Debt Tracker Chart (only used when maturityTracker.hasMaturityDebt)
  const maturityChartOption = useMemo(
    () => ({
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: {
        data: ['비연금 원화 버퍼 예상경로', '글라이드패스 목표 궤적(B_target)', '최종 만기부채 원금(F_debt)'],
        textStyle: { color: '#94a3b8', fontSize: 10 },
        top: '2%',
        right: '2%',
      },
      grid: { left: '3%', right: '4%', bottom: '12%', top: '20%', containLabel: true },
      xAxis: {
        type: 'category',
        data: maturityTracker.trajectory.map((t) => t.month),
        axisLine: { lineStyle: { color: '#334155' } },
        axisLabel: { color: '#94a3b8', fontSize: 10 },
      },
      yAxis: {
        type: 'value',
        name: '금액(만원)',
        nameTextStyle: { color: '#94a3b8' },
        axisLine: { lineStyle: { color: '#334155' } },
        splitLine: { lineStyle: { color: '#1e293b' } },
        axisLabel: { color: '#94a3b8' },
      },
      series: [
        {
          name: '비연금 원화 버퍼 예상경로',
          type: 'line',
          smooth: true,
          symbol: 'none',
          data: maturityTracker.trajectory.map((t) => Math.round(t.projectedBufferKrw / 10_000)),
          itemStyle: { color: '#10b981' },
          lineStyle: { color: '#10b981', width: 2.5 },
        },
        {
          name: '글라이드패스 목표 궤적(B_target)',
          type: 'line',
          smooth: false,
          symbol: 'none',
          data: maturityTracker.trajectory.map((t) => Math.round(t.targetNowTrajectoryKrw / 10_000)),
          itemStyle: { color: '#38bdf8' },
          lineStyle: { color: '#38bdf8', width: 2 },
        },
        {
          name: '최종 만기부채 원금(F_debt)',
          type: 'line',
          step: 'end',
          symbol: 'none',
          data: maturityTracker.trajectory.map((t) => Math.round(t.finalFloorKrw / 10_000)),
          itemStyle: { color: '#f59e0b' },
          lineStyle: { color: '#f59e0b', width: 1.5, type: 'dashed' },
        },
      ],
    }),
    [maturityTracker]
  )

  // 30Y Fan Chart
  const fanChartOption = useMemo(() => {
    const modeLabel = projectionMode === 'net' ? '순자산' : '총자산'
    const getVal = (p: (typeof projection30Y)[number], kind: 'pess' | 'base' | 'opt') => {
      if (projectionMode === 'net') {
        const raw =
          kind === 'pess' ? p.pessimisticNetKrw : kind === 'base' ? p.baseNetKrw : p.optimisticNetKrw
        return Number((raw / 100_000_000).toFixed(2))
      }
      const raw =
        kind === 'pess' ? p.pessimisticGrossKrw : kind === 'base' ? p.baseGrossKrw : p.optimisticGrossKrw
      return Number((raw / 100_000_000).toFixed(2))
    }

    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: {
        data: [
          `보수적 ${modeLabel}(${pessRatePct}%)`,
          `기본 ${modeLabel}(${baseRatePct}%)`,
          `낙관적 ${modeLabel}(${optRatePct}%)`,
          '글라이드패스 주식(%)',
        ],
        textStyle: { color: '#94a3b8' },
        top: '2%',
        right: '2%',
      },
      grid: { left: '3%', right: '5%', bottom: '12%', top: '18%', containLabel: true },
      xAxis: {
        type: 'category',
        data: projection30Y.map((p) => `${p.year}(${p.age}세)`),
        axisLine: { lineStyle: { color: '#334155' } },
        axisLabel: { color: '#94a3b8', fontSize: 10 },
      },
      yAxis: [
        {
          type: 'value',
          name: `${modeLabel} (억원)`,
          nameTextStyle: { color: '#94a3b8' },
          axisLine: { lineStyle: { color: '#334155' } },
          splitLine: { lineStyle: { color: '#1e293b' } },
          axisLabel: { color: '#94a3b8' },
        },
        {
          type: 'value',
          name: '목표 주식비중(%)',
          min: 40,
          max: 90,
          nameTextStyle: { color: '#38bdf8' },
          axisLine: { lineStyle: { color: '#334155' } },
          splitLine: { show: false },
          axisLabel: { color: '#38bdf8', formatter: '{value}%' },
        },
      ],
      series: [
        {
          name: `보수적 ${modeLabel}(${pessRatePct}%)`,
          type: 'line',
          smooth: true,
          symbol: 'none',
          data: projection30Y.map((p) => getVal(p, 'pess')),
          itemStyle: { color: '#94a3b8' },
          lineStyle: { color: '#94a3b8', width: 1.5, type: 'dashed' },
        },
        {
          name: `기본 ${modeLabel}(${baseRatePct}%)`,
          type: 'line',
          smooth: true,
          symbol: 'none',
          data: projection30Y.map((p) => getVal(p, 'base')),
          itemStyle: { color: '#10b981' },
          lineStyle: { color: '#10b981', width: 3 },
        },
        {
          name: `낙관적 ${modeLabel}(${optRatePct}%)`,
          type: 'line',
          smooth: true,
          symbol: 'none',
          data: projection30Y.map((p) => getVal(p, 'opt')),
          itemStyle: { color: '#34d399' },
          lineStyle: { color: '#34d399', width: 1.5, type: 'dotted' },
        },
        {
          name: '글라이드패스 주식(%)',
          type: 'line',
          yAxisIndex: 1,
          smooth: false,
          symbol: 'none',
          data: projection30Y.map((p) => p.targetEquityPct),
          itemStyle: { color: '#38bdf8' },
          lineStyle: { color: '#38bdf8', width: 2 },
        },
      ],
    }
  }, [projection30Y, projectionMode, pessRatePct, baseRatePct, optRatePct])

  return (
    <div className="space-y-6">
      {/* 1. 가계 경제적 대차대조표 KPI */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
        <Card>
          <CardBody className="p-4">
            <div className="text-xs text-slate-400 mb-1">총 금융자산 (A)</div>
            <div className="text-xl font-bold font-mono text-slate-100">
              {formatKRW(balanceSheet.totalAssetsKrw)}원
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              만 {balanceSheet.currentAge}세 (축적기 ~{almConfig?.accumulation_end_age ?? 60}세)
            </div>
          </CardBody>
        </Card>
        <Card>
          <CardBody className="p-4">
            <div className="text-xs text-slate-400 mb-1">총 차입 부채 (D)</div>
            <div className="text-xl font-bold font-mono text-rose-400">
              {formatKRW(balanceSheet.totalDebtKrw)}원
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              장기차입 {Math.round(balanceSheet.investmentDebtKrw / 10_000).toLocaleString()}만
              {balanceSheet.maturityDebtKrw > 0 &&
                ` + 만기상환 ${Math.round(balanceSheet.maturityDebtKrw / 10_000).toLocaleString()}만`}
            </div>
          </CardBody>
        </Card>
        <Card>
          <CardBody className="p-4">
            <div className="text-xs text-slate-400 mb-1">순투자자본 (NW = A - D)</div>
            <div className="text-xl font-bold font-mono text-emerald-400">
              {formatKRW(balanceSheet.netFinancialWorthKrw)}원
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              순수 투자자산(A_inv = A - B_carved):{' '}
              {Math.round(balanceSheet.pureInvestmentAssetsKrw / 10_000).toLocaleString()}만
            </div>
          </CardBody>
        </Card>
        <Card>
          <CardBody className="p-4">
            <div className="text-xs text-slate-400 mb-1">레버리지 배수 (L = A_inv / NW)</div>
            <div className="text-xl font-bold font-mono text-sky-400">
              {balanceSheet.leverageRatio.toFixed(2)}x
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              감내 MDD {almConfig?.max_tolerable_mdd_pct ?? -28}% · 체감{' '}
              {(
                balanceSheet.leverageRatio * (almConfig?.max_tolerable_mdd_pct ?? -28)
              ).toFixed(1)}
              %
            </div>
          </CardBody>
        </Card>
        <Card>
          <CardBody className="p-4">
            <div className="text-xs text-slate-400 mb-1">이자보상배율 (ICR)</div>
            <div className="text-xl font-bold font-mono text-amber-300">
              {balanceSheet.icr.toFixed(2)}x
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              TTM 원화 세후 배당·이자{' '}
              {Math.round(balanceSheet.annualDividendInterestKrw / 10_000).toLocaleString()}만 /
              연이자 {Math.round(balanceSheet.annualInterestOutflowKrw / 10_000).toLocaleString()}만
            </div>
          </CardBody>
        </Card>
      </div>

      {/* 2. 조건부 일반화 만기상환 부채 매칭 트래커 (만기상환 부채가 1건 이상일 때만 표시) */}
      {maturityTracker.hasMaturityDebt && (
        <Card className="border-amber-500/20">
          <CardHeader
            title={`만기상환 부채 매칭 트래커 (${maturityTracker.debts.length}건)`}
            subtitle={`비연금적격계좌(${nonPensionMortgageAccounts.join('·') || '미지정'}) 원화 만기보유채권+현금성 버퍼 vs 글라이드패스 목표 (F_debt/A = ${
              currentTotalAssetsKrw > 0
                ? ((maturityTracker.finalMaturityDebtKrw / currentTotalAssetsKrw) * 100).toFixed(1)
                : '0.0'
            }%)`}
          />
          <CardBody className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {maturityTracker.debts.map((d) => (
                <div
                  key={d.id}
                  className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-slate-950/70 border border-slate-800 text-xs"
                >
                  <div>
                    <div className="font-semibold text-slate-100 flex items-center gap-2">
                      {d.title}
                      {d.nonPensionOnly && (
                        <span className="px-1.5 py-0.5 text-[10px] rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                          글라이드패스 α={d.glideAlphaPct}%
                        </span>
                      )}
                      {d.nonPensionOnly && d.shortfallNowKrw > 0 && (
                        <span className="px-1.5 py-0.5 text-[10px] rounded bg-rose-500/15 text-rose-300 border border-rose-500/30">
                          워터폴 부족 {Math.round(d.shortfallNowKrw / 10_000).toLocaleString()}만
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      만기일 {d.maturityDate} ({d.monthsRemaining}개월 남음)
                      {d.nonPensionOnly &&
                        ` · 현시점 목표 ${Math.round(d.targetBufferNowKrw / 10_000).toLocaleString()}만`}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-mono font-bold text-rose-300">
                      {formatKRW(d.principalKrw)}원
                    </div>
                    {d.nonPensionOnly && (
                      <div className="text-[10px] font-mono text-sky-300">
                        목표 {formatKRW(d.targetBufferNowKrw)}원
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {maturityTracker.finalMaturityDebtKrw > 0 && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
                <div className="lg:col-span-5 space-y-3">
                  <div className="flex items-center justify-between text-xs gap-2">
                    <span className="text-slate-400">
                      당시점 목표 B_target {formatKRW(maturityTracker.targetFloorNowKrw)}원{' '}
                      <span className="text-slate-500">
                        (최종 F_debt {Math.round(maturityTracker.finalMaturityDebtKrw / 10_000).toLocaleString()}만)
                      </span>
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full font-semibold shrink-0 ${
                        maturityTracker.shortfallKrw === 0
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-amber-500/20 text-amber-300'
                      }`}
                    >
                      목표 충족률 {maturityTracker.coveragePct}%
                    </span>
                  </div>

                  <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full ${
                        maturityTracker.shortfallKrw === 0 ? 'bg-emerald-500' : 'bg-amber-500'
                      }`}
                      style={{ width: `${Math.min(100, maturityTracker.coveragePct)}%` }}
                    />
                  </div>

                  <div className="grid grid-cols-4 gap-2 text-center text-xs font-mono">
                    <div className="p-2 rounded-xl bg-slate-950/70 border border-slate-800">
                      <div className="text-[10px] text-slate-500 font-sans">현재 원화 버퍼</div>
                      <div className="font-bold text-slate-100">
                        {Math.round(maturityTracker.currentBufferKrw / 10_000).toLocaleString()}만
                      </div>
                    </div>
                    <div className="p-2 rounded-xl bg-slate-950/70 border border-slate-800">
                      <div className="text-[10px] text-slate-500 font-sans">당시점 목표</div>
                      <div className="font-bold text-sky-300">
                        {Math.round(maturityTracker.targetFloorNowKrw / 10_000).toLocaleString()}만
                      </div>
                    </div>
                    <div className="p-2 rounded-xl bg-slate-950/70 border border-slate-800">
                      <div className="text-[10px] text-slate-500 font-sans">부족분</div>
                      <div className="font-bold text-amber-300">
                        {Math.round(maturityTracker.shortfallKrw / 10_000).toLocaleString()}만
                      </div>
                    </div>
                    <div className="p-2 rounded-xl bg-slate-950/70 border border-slate-800">
                      <div className="text-[10px] text-slate-500 font-sans">월 필요적립</div>
                      <div className="font-bold text-emerald-300">
                        {Math.round(
                          maturityTracker.requiredMonthlyPaceKrw / 10_000
                        ).toLocaleString()}
                        만
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1 text-xs">
                    {maturityTracker.accountBreakdown.map((b) => (
                      <div
                        key={b.account}
                        className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-slate-950/50 border border-slate-800/80 font-mono gap-2"
                      >
                        <span className="font-sans font-semibold text-slate-200 flex items-center gap-1.5">
                          {b.account}
                          {(b.excludedHtmBondKrw ?? 0) > 0 && (
                            <span className="px-1.5 py-0.5 text-[10px] rounded bg-slate-800 text-slate-400 border border-slate-700 font-normal">
                              제외 {Math.round((b.excludedHtmBondKrw ?? 0) / 10_000).toLocaleString()}만
                            </span>
                          )}
                        </span>
                        <span className="text-slate-400 text-right">
                          원화 만기채 {Math.round(b.htmBondKrw / 10_000).toLocaleString()}만 + 원화 현금{' '}
                          {Math.round(b.cashKrw / 10_000).toLocaleString()}만
                        </span>
                        <span className="text-emerald-400 font-bold shrink-0">
                          {Math.round(b.totalBufferKrw / 10_000).toLocaleString()}만
                        </span>
                      </div>
                    ))}
                  </div>

                  {maturityTracker.excludedHtmBonds.length > 0 && (
                    <div
                      className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                        maturityTracker.excludedHtmBonds.some(
                          (b) => b.reason === 'missing_maturity_date'
                        )
                          ? 'bg-amber-950/25 border-amber-500/30'
                          : 'bg-slate-950/60 border-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                          {maturityTracker.excludedHtmBonds.some(
                            (b) => b.reason === 'missing_maturity_date'
                          ) && <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
                          버퍼 제외 비연금 원화 만기보유채권 ({maturityTracker.excludedHtmBonds.length}건 ·{' '}
                          {Math.round(maturityTracker.totalExcludedHtmBondKrw / 10_000).toLocaleString()}만)
                        </span>
                        <span className="text-[10px] text-slate-400">
                          순수 투자자산(A_inv)에 유지
                        </span>
                      </div>
                      {maturityTracker.excludedHtmBonds.some(
                        (b) => b.reason === 'missing_maturity_date'
                      ) && (
                        <div className="text-[11px] text-amber-300">
                          만기일 미등록 채권은 보수적으로 버퍼에서 제외됩니다. 운용기록 &gt; 종목 설정에서 만기일을 입력해 주세요.
                        </div>
                      )}
                      <div className="space-y-1">
                        {maturityTracker.excludedHtmBonds.map((eb, idx) => (
                          <div
                            key={`${eb.account}-${eb.tickerCode}-${idx}`}
                            className="flex items-center justify-between text-[11px] font-mono text-slate-300 bg-slate-900/60 px-2.5 py-1 rounded border border-slate-800/70 gap-2"
                          >
                            <span className="font-sans truncate">
                              {eb.account} · {eb.name}
                            </span>
                            <span className="flex items-center gap-2 shrink-0">
                              <span className="text-slate-200 font-semibold">
                                {Math.round(eb.amountKrw / 10_000).toLocaleString()}만
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-sans ${
                                  eb.reason === 'missing_maturity_date'
                                    ? 'bg-amber-500/20 text-amber-300'
                                    : 'bg-slate-800 text-slate-400'
                                }`}
                              >
                                {eb.reason === 'missing_maturity_date'
                                  ? '만기일 미등록'
                                  : `만기 ${eb.maturityDate} (초과)`}
                              </span>
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="lg:col-span-7">
                  <EChartsWrapper option={maturityChartOption} height="240px" />
                </div>
              </div>
            )}
          </CardBody>
        </Card>
      )}

      {/* 3. 단기 1년: 평가금액 및 가용자금 추이 (투자성과 제외 · 순수 자금흐름) */}
      <Card className="border-sky-500/20">
        <CardHeader
          title="향후 1년 평가금액 및 가용자금 추이 (순수 현금흐름 기준)"
          subtitle="투자성과 예측 제외 · 통합 현금흐름 스케줄과 만기도래 채권/ELS만 반영한 1년간 총자산 및 유동성 변화 예상"
          action={
            shortTermSnapshot && (
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-300">
                  1년 후 순수 예상평가액:{' '}
                  <strong className="text-sky-400">
                    {shortTermSnapshot.evalEnd.toLocaleString()}만
                  </strong>{' '}
                  <span className="text-emerald-400">
                    ({shortTermSnapshot.evalEnd - shortTermSnapshot.evalStart >= 0 ? '+' : ''}
                    {(shortTermSnapshot.evalEnd - shortTermSnapshot.evalStart).toLocaleString()}만)
                  </span>
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-300">
                  1년 후 투자가능:{' '}
                  <strong className="text-emerald-400">
                    {shortTermSnapshot.investEnd.toLocaleString()}만
                  </strong>
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-300">
                  1년 후 인출가능:{' '}
                  <strong className="text-rose-400">
                    {shortTermSnapshot.withdrawableEnd.toLocaleString()}만
                  </strong>
                </span>
              </div>
            )
          }
        />
        <CardBody>
          <EChartsWrapper option={trendChartOption} height="340px" />
        </CardBody>
      </Card>

      {/* 4. 장기 30년: 시나리오별 투자성과 + 현금흐름 장기 투사 */}
      <Card className="border-emerald-500/20">
        <CardHeader
          title="30년 가계 자산·순자산 투사 & 생애주기 글라이드패스"
          subtitle="시나리오별 기대수익률(글라이드패스 위험조정)과 통합 현금흐름 스케줄을 함께 반영한 장기 예측"
          action={
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <div className="flex items-center bg-slate-950 p-1 rounded-xl border border-slate-800">
                <button
                  onClick={() => setProjectionMode('net')}
                  className={`px-2.5 py-1 rounded-lg font-medium transition ${
                    projectionMode === 'net'
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  순자산 (자산-부채)
                </button>
                <button
                  onClick={() => setProjectionMode('gross')}
                  className={`px-2.5 py-1 rounded-lg font-medium transition ${
                    projectionMode === 'gross'
                      ? 'bg-sky-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  총자산 (금융자산)
                </button>
              </div>
            </div>
          }
        />
        <CardBody className="space-y-4">
          {/* 시나리오 수익률 컨트롤 */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-slate-950/70 border border-slate-800 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-1.5 text-slate-400">
                보수적 연수익률(%)
                <input
                  type="number"
                  step={0.5}
                  value={pessRatePct}
                  onChange={(e) => setPessRatePct(parseFloat(e.target.value) || 0)}
                  className="w-16 px-2 py-1 bg-slate-900 border border-slate-700 rounded font-mono text-slate-200 text-right"
                />
              </label>
              <label className="flex items-center gap-1.5 text-slate-400">
                기본 연수익률(%)
                <input
                  type="number"
                  step={0.5}
                  value={baseRatePct}
                  onChange={(e) => setBaseRatePct(parseFloat(e.target.value) || 0)}
                  className="w-16 px-2 py-1 bg-slate-900 border border-slate-700 rounded font-mono text-emerald-300 text-right"
                />
              </label>
              <label className="flex items-center gap-1.5 text-slate-400">
                낙관적 연수익률(%)
                <input
                  type="number"
                  step={0.5}
                  value={optRatePct}
                  onChange={(e) => setOptRatePct(parseFloat(e.target.value) || 0)}
                  className="w-16 px-2 py-1 bg-slate-900 border border-slate-700 rounded font-mono text-teal-300 text-right"
                />
              </label>
            </div>
            <button
              onClick={() => {
                setPessRatePct(4.0)
                setBaseRatePct(6.5)
                setOptRatePct(8.5)
              }}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition"
            >
              <RotateCcw className="w-3 h-3" />
              기본 시나리오 복원
            </button>
          </div>

          {/* 만기상환 스케줄 미매칭 경고 */}
          {unmatchedMaturityDebts.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-amber-950/30 border border-amber-500/30 text-xs text-amber-200">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span>
                  만기상환 부채({unmatchedMaturityDebts.map((d) => d.title).join(', ')})에 대응하는
                  원금 상환 스케줄이 현금흐름에 없어, 투사 시 부채 차감이 보류되었습니다.
                </span>
              </div>
              <button
                onClick={onGoToScheduleTab}
                className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 font-semibold transition"
              >
                현금흐름·설정에서 반영 →
              </button>
            </div>
          )}

          <EChartsWrapper option={fanChartOption} height="340px" />

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs font-mono text-center">
            {[5, 14, 30].map((yrOffset) => {
              const pt = projection30Y[yrOffset]
              if (!pt) return null
              const baseVal = projectionMode === 'net' ? pt.baseNetKrw : pt.baseGrossKrw
              const pessVal =
                projectionMode === 'net' ? pt.pessimisticNetKrw : pt.pessimisticGrossKrw
              const optVal =
                projectionMode === 'net' ? pt.optimisticNetKrw : pt.optimisticGrossKrw
              const modeLabel = projectionMode === 'net' ? '순자산' : '총자산'
              return (
                <div
                  key={yrOffset}
                  className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800"
                >
                  <div className="text-[11px] text-slate-400 font-sans">
                    {pt.year}년 (만 {pt.age}세) · 주식 {pt.targetEquityPct}%
                  </div>
                  <div className="text-sm font-bold text-emerald-400 mt-0.5">
                    기본 {modeLabel} {(baseVal / 100_000_000).toFixed(1)}억 원
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {(pessVal / 100_000_000).toFixed(1)}억 ~ {(optVal / 100_000_000).toFixed(1)}억
                  </div>
                </div>
              )
            })}
          </div>
        </CardBody>
      </Card>
    </div>
  )
}
