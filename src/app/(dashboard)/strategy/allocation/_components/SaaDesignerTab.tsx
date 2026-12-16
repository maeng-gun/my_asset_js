'use client'

import { useState, useMemo } from 'react'
import { Card, CardHeader, CardBody } from '@/components/ui/card'
import { EChartsWrapper } from '@/components/charts/echarts-wrapper'
import {
  AllocationPolicyRow,
  AlmConfigRow,
  CorridorRule,
  FactorCapBreach,
  LtcmaModelInputs,
  MAJOR_9_ASSETS,
  MAJOR_9_KEYS,
  Major9Key,
  MaturityBufferEnforcePolicy,
  Weights9,
  buildPeriodPreset,
  computeEquityEqBeta,
  formatPolicyPeriodLabel,
  sumWeights9,
} from '@/lib/engine/alm-tpa-types'
import {
  AllocationParameterBundle,
  ParameterSetRow,
  formatModelCode,
} from '@/lib/engine/parameter-types'
import {
  computeBlackLittermanSAA,
  computeProportionalCorridor,
  evaluateTpaRiskMetrics,
} from '@/lib/engine/saa-taa-optimizer'
import { formatPercent } from '@/lib/utils'
import type { ExcludedHtmBondItem } from '@/lib/engine/alm-projection'
import { toast } from 'sonner'
import { LdiCarveOutVerificationPanel } from './LdiCarveOutVerificationPanel'
import {
  AlertTriangle,
  Calendar,
  ChevronDown,
  ChevronUp,
  Cpu,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react'

export interface PeriodFormState {
  id: number | null
  startDate: string
  endDate: string
  periodLabel: string
  parameterSetId: number | null
  rationale: string
}

export interface CarveOutSummaryInfo {
  grossTotalEval: number
  currentBufferKrw: number
  targetBufferKrw: number
  carvedBufferKrw: number
  finalMaturityDebtKrw: number
  glideAlphaPct: number
  nearestMaturityMonths: number | null
  carveOutEnabled: boolean
  enforcePolicy: MaturityBufferEnforcePolicy
  nonPensionDebtFloorPct: number
  nonPensionBufferPct: number
  excludedHtmBonds?: ExcludedHtmBondItem[]
  totalExcludedHtmBondKrw?: number
}

interface SaaDesignerTabProps {
  currentTotalEval: number
  currentAmounts: Record<Major9Key, number>
  currentWeights: Weights9
  carveOutSummary?: CarveOutSummaryInfo
  refWeights: Weights9
  refSourceLabel: string
  saaWeights: Weights9
  setSaaWeights: (next: Weights9 | ((prev: Weights9) => Weights9)) => void
  ltcmaInputs: LtcmaModelInputs
  setLtcmaInputs: (next: LtcmaModelInputs) => void
  corridorRule: CorridorRule
  minNonPensionDebtFloorPct: number
  satelliteMetrics: {
    satelliteWeightPct: number
    maxSingleClusterPct: number
    factorCapBreaches?: FactorCapBreach[]
    totalIndividualStockPct: number
    maxSingleStockPct: number
  }
  allocationPolicies: AllocationPolicyRow[]
  parameterSets: ParameterSetRow[]
  almConfig: AlmConfigRow | null
  saaForm: PeriodFormState
  setSaaForm: (next: PeriodFormState | ((prev: PeriodFormState) => PeriodFormState)) => void
  onSelectPolicyForEdit: (pol: AllocationPolicyRow) => void
  onNewSaaPeriod: (presetYear?: number) => void
  onSaveSaaPolicy: () => Promise<void>
  onSaveRefOverride: (form: PeriodFormState) => Promise<void>
  onDeletePolicy: (id: number) => Promise<void>
  alloRows: Array<Record<string, unknown>>
  unitMode: 'won' | 'man'
  isSaving: boolean
  activeParams: AllocationParameterBundle
  onGoToParameters?: () => void
}

export function SaaDesignerTab({
  currentTotalEval,
  currentAmounts,
  currentWeights,
  carveOutSummary,
  refWeights,
  refSourceLabel,
  saaWeights,
  setSaaWeights,
  ltcmaInputs,
  setLtcmaInputs,
  corridorRule,
  minNonPensionDebtFloorPct,
  satelliteMetrics,
  allocationPolicies,
  parameterSets,
  saaForm,
  setSaaForm,
  onSelectPolicyForEdit,
  onNewSaaPeriod,
  onSaveSaaPolicy,
  onSaveRefOverride,
  onDeletePolicy,
  alloRows,
  unitMode,
  isSaving,
  activeParams,
  onGoToParameters,
}: SaaDesignerTabProps) {
  const [showLtcmaEditor, setShowLtcmaEditor] = useState(false)
  const [showRefSnapshotForm, setShowRefSnapshotForm] = useState(false)
  const [refSnapStart, setRefSnapStart] = useState(`${new Date().getFullYear()}-01-01`)
  const [refSnapEnd, setRefSnapEnd] = useState(`${new Date().getFullYear()}-12-31`)
  const [refSnapLabel, setRefSnapLabel] = useState(`${new Date().getFullYear()} Ref`)
  const [refSnapSetId, setRefSnapSetId] = useState<number | null>(
    activeParams.domainSets?.REF?.id ?? null
  )
  const [refSnapRationale, setRefSnapRationale] = useState('')
  const [blResult, setBlResult] = useState(() =>
    computeBlackLittermanSAA(activeParams, {
      ltcmaOverride: ltcmaInputs,
      refWeightsOverride: refWeights,
      minNonPensionDebtFloorPct,
    })
  )

  const saaPolicies = useMemo(
    () =>
      allocationPolicies
        .filter((p) => p.policy_type === 'SAA')
        .sort((a, b) => (b.start_date || '').localeCompare(a.start_date || '')),
    [allocationPolicies]
  )
  const saaModelSets = useMemo(
    () => parameterSets.filter((s) => (s.domain || 'COMMON') === 'SAA'),
    [parameterSets]
  )
  const refModelSets = useMemo(
    () => parameterSets.filter((s) => (s.domain || 'COMMON') === 'REF'),
    [parameterSets]
  )
  const modelMap = useMemo(() => {
    const m = new Map<number, ParameterSetRow>()
    for (const s of parameterSets) m.set(s.id, s)
    return m
  }, [parameterSets])
  const todayStr = new Date().toISOString().slice(0, 10)
  const thisYear = new Date().getFullYear()

  const fmtMoney = (val: number) => {
    if (unitMode === 'man') return Math.round(val / 10_000).toLocaleString('ko-KR')
    return Math.round(val).toLocaleString('ko-KR')
  }

  const fmtDelta = (val: number) => {
    const sign = val > 0 ? '+' : ''
    return `${sign}${fmtMoney(val)}`
  }

  const saaSum = useMemo(() => Number(sumWeights9(saaWeights).toFixed(2)), [saaWeights])
  const refBetaEqPct = useMemo(
    () => computeEquityEqBeta(refWeights, activeParams.betaEqMap),
    [refWeights, activeParams.betaEqMap]
  )

  const refRisk = useMemo(
    () =>
      evaluateTpaRiskMetrics(refWeights, refWeights, activeParams, {
        ltcmaOverride: ltcmaInputs,
      }),
    [refWeights, activeParams, ltcmaInputs]
  )

  const saaRisk = useMemo(
    () =>
      evaluateTpaRiskMetrics(saaWeights, refWeights, activeParams, {
        ltcmaOverride: ltcmaInputs,
        targetBetaEqPct: refBetaEqPct,
        betaTolerancePct: activeParams.guardrails.saaBetaTolPct,
        teWarnPct: activeParams.guardrails.teWarnPct,
        rcRatioWarn: activeParams.guardrails.rcRatioWarn,
        nonPensionDebtFloorPct: carveOutSummary?.nonPensionDebtFloorPct,
        nonPensionBufferPct: carveOutSummary?.nonPensionBufferPct,
        enforcePolicy: carveOutSummary?.enforcePolicy,
        carveOutEnabled: carveOutSummary?.carveOutEnabled,
        ...satelliteMetrics,
      }),
    [saaWeights, refWeights, refBetaEqPct, activeParams, ltcmaInputs, satelliteMetrics, carveOutSummary]
  )

  const handleRunBlackLitterman = () => {
    const res = computeBlackLittermanSAA(activeParams, {
      ltcmaOverride: ltcmaInputs,
      refWeightsOverride: refWeights,
      targetBetaEqPct: refBetaEqPct,
      minNonPensionDebtFloorPct,
    })
    setBlResult(res)
    toast.success(
      `블랙-리터만 SAA 최적화 완료 (E[R] ${res.riskMetrics.expectedReturnPct}%, Vol ${res.riskMetrics.volatilityPct}%, β_eq ${res.riskMetrics.equityEqBetaPct}%)`
    )
  }

  const handleApplyBlToSaa = () => {
    setSaaWeights({ ...blResult.roundedWeights9 })
    toast.success('BL 최적화 비중(0.5%p 라운딩)을 SAA 편집표에 반영했습니다.')
  }

  const rcChartOption = useMemo(() => {
    const categories = MAJOR_9_ASSETS.map((a) => a.shortLabel)
    const capData = MAJOR_9_KEYS.map((k) => Number((saaWeights[k] || 0).toFixed(2)))
    const rcData = MAJOR_9_KEYS.map((k) => Number((saaRisk.riskContributionsPct[k] || 0).toFixed(2)))

    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: {
        data: ['자본 비중 (W%)', '리스크 기여도 (RC%)'],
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
        name: '비중 (%)',
        nameTextStyle: { color: '#94a3b8' },
        axisLine: { lineStyle: { color: '#334155' } },
        splitLine: { lineStyle: { color: '#1e293b' } },
        axisLabel: { color: '#94a3b8', formatter: '{value}%' },
      },
      series: [
        {
          name: '자본 비중 (W%)',
          type: 'bar',
          data: capData,
          itemStyle: { color: '#38bdf8', borderRadius: [3, 3, 0, 0] },
        },
        {
          name: '리스크 기여도 (RC%)',
          type: 'bar',
          data: rcData,
          itemStyle: { color: '#f59e0b', borderRadius: [3, 3, 0, 0] },
        },
      ],
    }
  }, [saaWeights, saaRisk])

  return (
    <div className="space-y-6">
      {/* 1층 Ref 기준 포트폴리오 & 리스크 가드레일 경보판 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="border-sky-500/20">
          <CardHeader
            title={`1층 Ref 기준 포트폴리오 (${refSourceLabel})`}
            subtitle={`글라이드패스 자동 파생 + 선진/신흥(${activeParams.refPolicy.dmEmSplitRatio.dm}:${activeParams.refPolicy.dmEmSplitRatio.em}) · ${activeParams.refPolicy.bondAssetKey}`}
            action={
              <button
                type="button"
                onClick={() => setShowRefSnapshotForm((v) => !v)}
                className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 cursor-pointer"
              >
                {showRefSnapshotForm ? '스냅샷 닫기' : '기간 Ref 스냅샷 저장'}
              </button>
            }
          />
          <CardBody className="space-y-3">
            {showRefSnapshotForm && (
              <div className="p-3 rounded-xl bg-slate-950/80 border border-sky-700/40 space-y-2.5 text-xs">
                <div className="text-[11px] text-sky-300 font-semibold">
                  특정 기간 Ref 비중 고정 스냅샷 (글라이드패스 자동 산출 대신 DM:EM 분할·채권키 변경 고정 시 사용)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <input
                    type="date"
                    value={refSnapStart}
                    onChange={(e) => {
                      const s = e.target.value
                      setRefSnapStart(s)
                      setRefSnapLabel(`${formatPolicyPeriodLabel(s, refSnapEnd)} Ref`)
                    }}
                    className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-slate-100 [color-scheme:dark]"
                  />
                  <input
                    type="date"
                    value={refSnapEnd}
                    onChange={(e) => {
                      const end = e.target.value
                      setRefSnapEnd(end)
                      setRefSnapLabel(`${formatPolicyPeriodLabel(refSnapStart, end)} Ref`)
                    }}
                    className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-slate-100 [color-scheme:dark]"
                  />
                  <input
                    type="text"
                    value={refSnapLabel}
                    onChange={(e) => setRefSnapLabel(e.target.value)}
                    placeholder="예: 2027 Ref"
                    className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-slate-100 font-mono"
                  />
                  <select
                    value={refSnapSetId ?? ''}
                    onChange={(e) => setRefSnapSetId(Number(e.target.value) || null)}
                    className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-slate-100"
                  >
                    {refModelSets.map((s) => (
                      <option key={s.id} value={s.id}>
                        {formatModelCode(s)} ({s.status})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={refSnapRationale}
                    onChange={(e) => setRefSnapRationale(e.target.value)}
                    placeholder="변경 사유 (예: DM:EM 85:15 조정 반영)"
                    className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-slate-200"
                  />
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() =>
                      onSaveRefOverride({
                        id: null,
                        startDate: refSnapStart,
                        endDate: refSnapEnd,
                        periodLabel: refSnapLabel,
                        parameterSetId: refSnapSetId,
                        rationale: refSnapRationale,
                      })
                    }
                    className="px-3 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-semibold cursor-pointer disabled:opacity-50"
                  >
                    Ref 스냅샷 저장
                  </button>
                </div>
              </div>
            )}
            <div className="grid grid-cols-4 gap-2 text-center font-mono">
              <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
                <div className="text-[10px] text-slate-400 font-sans">기대수익률</div>
                <div className="text-sm font-bold text-slate-100">{refRisk.expectedReturnPct}%</div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
                <div className="text-[10px] text-slate-400 font-sans">예상 변동성</div>
                <div className="text-sm font-bold text-slate-100">{refRisk.volatilityPct}%</div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
                <div className="text-[10px] text-slate-400 font-sans">주식등가 β_eq</div>
                <div className="text-sm font-bold text-sky-400">{refRisk.equityEqBetaPct}%</div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
                <div className="text-[10px] text-slate-400 font-sans">구성 (선/신/채)</div>
                <div className="text-xs font-bold text-slate-300">
                  {refWeights.선진국주식}/{refWeights.신흥국주식}/
                  {refWeights[activeParams.refPolicy.bondAssetKey]}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-4 gap-2 text-center font-mono">
              <div className="p-2.5 rounded-xl bg-sky-950/20 border border-sky-700/30">
                <div className="text-[10px] text-sky-300 font-sans">SAA 기대수익</div>
                <div className="text-sm font-bold text-sky-300">{saaRisk.expectedReturnPct}%</div>
              </div>
              <div className="p-2.5 rounded-xl bg-sky-950/20 border border-sky-700/30">
                <div className="text-[10px] text-sky-300 font-sans">SAA 변동성</div>
                <div className="text-sm font-bold text-sky-300">{saaRisk.volatilityPct}%</div>
              </div>
              <div className="p-2.5 rounded-xl bg-sky-950/20 border border-sky-700/30">
                <div className="text-[10px] text-sky-300 font-sans">
                  추적오차 TE(≤{activeParams.guardrails.teWarnPct}%)
                </div>
                <div
                  className={`text-sm font-bold ${
                    saaRisk.trackingErrorPct > activeParams.guardrails.teWarnPct
                      ? 'text-rose-400'
                      : 'text-emerald-400'
                  }`}
                >
                  {saaRisk.trackingErrorPct}%
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-sky-950/20 border border-sky-700/30">
                <div className="text-[10px] text-sky-300 font-sans">Sharpe 추정</div>
                <div className="text-sm font-bold text-slate-100">{saaRisk.sharpeEstimate}</div>
              </div>
            </div>
          </CardBody>
        </Card>

        <Card className="border-amber-500/20">
          <CardHeader
            title="리스크 가드레일 경보판"
            subtitle={`주식등가 β_eq(${refBetaEqPct.toFixed(2)}±${activeParams.guardrails.saaBetaTolPct}%p) · 위성/클러스터 하드캡 · 공분산 TE/RC 편중 점검`}
          />
          <CardBody className="space-y-2 max-h-[195px] overflow-auto">
            {saaRisk.alerts.length === 0 ? (
              <div className="flex items-center gap-2 p-3 rounded-xl bg-emerald-950/30 border border-emerald-600/30 text-xs text-emerald-300">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>
                  SAA 목표안이 레퍼런스 β_eq 밴드, 추적오차(TE ≤ {activeParams.guardrails.teWarnPct}%), 리스크 편중(RC/W ≤ {activeParams.guardrails.rcRatioWarn}x) 및 모든 하드캡 기준을 충족합니다.
                </span>
              </div>
            ) : (
              saaRisk.alerts.map((al) => (
                <div
                  key={al.code}
                  className={`flex items-start gap-2 p-2.5 rounded-xl text-xs border ${
                    al.level === 'critical'
                      ? 'bg-rose-950/40 border-rose-600/40 text-rose-200'
                      : 'bg-amber-950/40 border-amber-600/40 text-amber-200'
                  }`}
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{al.message}</span>
                </div>
              ))
            )}
          </CardBody>
        </Card>
      </div>

      {/* 세후 LTCMA & 블랙-리터만 최적화 컨트롤 */}
      <Card>
        <CardHeader
          title="2층-A 세후 LTCMA & 제약조건부 블랙-리터만(BL) SAA 최적화"
          subtitle={
            minNonPensionDebtFloorPct > 0
              ? `역최적화 균형수익률(Π) + LTCMA 뷰(Q) 베이즈 결합 · 비연금 부채하한(${minNonPensionDebtFloorPct}%) & β_eq ${refBetaEqPct.toFixed(2)}±${activeParams.guardrails.saaBetaTolPct}%p 제약`
              : `역최적화 균형수익률(Π) + LTCMA 뷰(Q) 베이즈 결합 · β_eq ${refBetaEqPct.toFixed(2)}±${activeParams.guardrails.saaBetaTolPct}%p 제약`
          }
          action={
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setShowLtcmaEditor((v) => !v)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 transition"
              >
                {showLtcmaEditor ? (
                  <>
                    <ChevronUp className="w-3.5 h-3.5" /> LTCMA 파라미터 접기
                  </>
                ) : (
                  <>
                    <ChevronDown className="w-3.5 h-3.5" /> LTCMA 파라미터 편집
                  </>
                )}
              </button>
              <button
                onClick={handleRunBlackLitterman}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white transition"
              >
                <Cpu className="w-3.5 h-3.5" /> 블랙-리터만 SAA 최적화 실행
              </button>
              <button
                onClick={handleApplyBlToSaa}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition"
              >
                <Sparkles className="w-3.5 h-3.5" /> BL 원값 → SAA 적용
              </button>
            </div>
          }
        />

        {showLtcmaEditor && (
          <CardBody className="border-b border-slate-800 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-slate-300">
                  <span>위험회피계수(λ):</span>
                  <input
                    type="number"
                    step={0.05}
                    value={ltcmaInputs.riskAversion}
                    onChange={(e) =>
                      setLtcmaInputs({
                        ...ltcmaInputs,
                        riskAversion: parseFloat(e.target.value) || activeParams.ltcma.riskAversion,
                      })
                    }
                    className="w-16 bg-slate-950 border border-slate-700 rounded px-2 py-1 font-mono text-sky-300"
                  />
                </label>
                <label className="flex items-center gap-1.5 text-slate-300">
                  <span>불확실성(τ):</span>
                  <input
                    type="number"
                    step={0.01}
                    value={ltcmaInputs.tau}
                    onChange={(e) =>
                      setLtcmaInputs({
                        ...ltcmaInputs,
                        tau: parseFloat(e.target.value) || activeParams.ltcma.tau,
                      })
                    }
                    className="w-16 bg-slate-950 border border-slate-700 rounded px-2 py-1 font-mono text-sky-300"
                  />
                </label>
                <label className="flex items-center gap-1.5 text-slate-300">
                  <span>공분산 축소(Shrinkage):</span>
                  <input
                    type="number"
                    step={0.05}
                    min={0}
                    max={1}
                    value={ltcmaInputs.shrinkageLambda}
                    onChange={(e) =>
                      setLtcmaInputs({
                        ...ltcmaInputs,
                        shrinkageLambda:
                          parseFloat(e.target.value) || activeParams.ltcma.shrinkageLambda,
                      })
                    }
                    className="w-16 bg-slate-950 border border-slate-700 rounded px-2 py-1 font-mono text-sky-300"
                  />
                </label>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    setLtcmaInputs(activeParams.ltcma)
                    toast.success('현재 Active 파라미터 세트의 세후 LTCMA로 복원했습니다.')
                  }}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" /> 현재 active 파라미터 복원
                </button>
                {onGoToParameters && (
                  <button
                    onClick={onGoToParameters}
                    className="px-2.5 py-1 rounded-lg bg-sky-900/50 hover:bg-sky-800/60 border border-sky-700/40 text-sky-300 cursor-pointer"
                  >
                    0. 파라미터 관리에서 영구 수정
                  </button>
                )}
              </div>
            </div>

            <div className="overflow-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="bg-slate-900 text-slate-400 border-b border-slate-800">
                    <th className="py-2 px-3">자산군</th>
                    <th className="py-2 px-2 text-right">세후 기대수익(%)</th>
                    <th className="py-2 px-2 text-right">연 변동성(%)</th>
                    <th className="py-2 px-2 text-right">BL 뷰 수익(%)</th>
                    <th className="py-2 px-2 text-right">뷰 신뢰도</th>
                    <th className="py-2 px-2 text-right">하한(%)</th>
                    <th className="py-2 px-2 text-right">상한(%)</th>
                    <th
                      className="py-2 px-2 text-right text-sky-400"
                      title={`세후 총기대수익 = 무위험 r_f(${blResult.riskFreeRatePct.toFixed(2)}%) + 균형 초과수익(Π_e = λΣw_ref)`}
                    >
                      균형 Π(총%)
                    </th>
                    <th
                      className="py-2 px-2 text-right text-emerald-400"
                      title={`세후 총기대수익 = 무위험 r_f(${blResult.riskFreeRatePct.toFixed(2)}%) + 베이즈 사후 초과수익(μ_BL_e)`}
                    >
                      사후 μ_BL(총%)
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 font-mono">
                  {MAJOR_9_KEYS.map((k) => {
                    const row = ltcmaInputs.assets[k]
                    const updateField = (field: keyof typeof row, val: number) => {
                      setLtcmaInputs({
                        ...ltcmaInputs,
                        assets: {
                          ...ltcmaInputs.assets,
                          [k]: { ...row, [field]: val },
                        },
                      })
                    }
                    return (
                      <tr key={k}>
                        <td className="py-1.5 px-3 font-sans text-slate-200 font-medium">{k}</td>
                        <td className="py-1.5 px-2 text-right">
                          <input
                            type="number"
                            step={0.1}
                            value={row.expectedReturnPct}
                            onChange={(e) =>
                              updateField('expectedReturnPct', parseFloat(e.target.value) || 0)
                            }
                            className="w-16 bg-slate-950 border border-slate-800 rounded px-1.5 py-0.5 text-right"
                          />
                        </td>
                        <td className="py-1.5 px-2 text-right">
                          <input
                            type="number"
                            step={0.1}
                            value={row.volatilityPct}
                            onChange={(e) =>
                              updateField('volatilityPct', parseFloat(e.target.value) || 0)
                            }
                            className="w-16 bg-slate-950 border border-slate-800 rounded px-1.5 py-0.5 text-right"
                          />
                        </td>
                        <td className="py-1.5 px-2 text-right">
                          <input
                            type="number"
                            step={0.1}
                            value={row.blViewReturnPct}
                            onChange={(e) =>
                              updateField('blViewReturnPct', parseFloat(e.target.value) || 0)
                            }
                            className="w-16 bg-slate-950 border border-slate-800 rounded px-1.5 py-0.5 text-right text-sky-300"
                          />
                        </td>
                        <td className="py-1.5 px-2 text-right">
                          <input
                            type="number"
                            step={0.05}
                            min={0.1}
                            max={0.95}
                            value={row.viewConfidence}
                            onChange={(e) =>
                              updateField('viewConfidence', parseFloat(e.target.value) || 0.5)
                            }
                            className="w-14 bg-slate-950 border border-slate-800 rounded px-1.5 py-0.5 text-right"
                          />
                        </td>
                        <td className="py-1.5 px-2 text-right">
                          <input
                            type="number"
                            step={1}
                            value={row.minWeightPct}
                            onChange={(e) =>
                              updateField('minWeightPct', parseFloat(e.target.value) || 0)
                            }
                            className="w-14 bg-slate-950 border border-slate-800 rounded px-1.5 py-0.5 text-right"
                          />
                        </td>
                        <td className="py-1.5 px-2 text-right">
                          <input
                            type="number"
                            step={1}
                            value={row.maxWeightPct}
                            onChange={(e) =>
                              updateField('maxWeightPct', parseFloat(e.target.value) || 100)
                            }
                            className="w-14 bg-slate-950 border border-slate-800 rounded px-1.5 py-0.5 text-right"
                          />
                        </td>
                        <td
                          className="py-1.5 px-2 text-right text-sky-400"
                          title={`균형 총수익 ${blResult.impliedReturnsPct[k]?.toFixed(2)}% = r_f(${blResult.riskFreeRatePct.toFixed(2)}%) + 초과수익 ${blResult.impliedExcessReturnsPct[k]?.toFixed(2)}%`}
                        >
                          <div>{blResult.impliedReturnsPct[k]?.toFixed(2)}%</div>
                          <div className="text-[10px] text-slate-500">
                            초과 {(blResult.impliedExcessReturnsPct[k] ?? 0) >= 0 ? '+' : ''}
                            {blResult.impliedExcessReturnsPct[k]?.toFixed(2)}%
                          </div>
                        </td>
                        <td
                          className="py-1.5 px-2 text-right text-emerald-400 font-bold"
                          title={`사후 총수익 ${blResult.posteriorReturnsPct[k]?.toFixed(2)}% = r_f(${blResult.riskFreeRatePct.toFixed(2)}%) + 초과수익 ${blResult.posteriorExcessReturnsPct[k]?.toFixed(2)}%`}
                        >
                          <div>{blResult.posteriorReturnsPct[k]?.toFixed(2)}%</div>
                          <div className="text-[10px] font-normal text-slate-400">
                            초과 {(blResult.posteriorExcessReturnsPct[k] ?? 0) >= 0 ? '+' : ''}
                            {blResult.posteriorExcessReturnsPct[k]?.toFixed(2)}%
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </CardBody>
        )}

        {/* SAA 기간 귀속 & 모델 바인딩 바 + 9대 자산군 SAA 편집 테이블 */}
        <CardBody className="p-0 overflow-auto">
          <div className="p-4 bg-slate-950/70 border-b border-slate-800 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Calendar className="w-4 h-4 text-sky-400" />
                <span className="font-semibold text-slate-200">SAA 적용 기간 & 모델 귀속:</span>
                <select
                  value={saaForm.id ?? 'new'}
                  onChange={(e) => {
                    const val = e.target.value
                    if (val === 'new') {
                      onNewSaaPeriod(thisYear + 1)
                    } else {
                      const found = saaPolicies.find((p) => String(p.id) === val)
                      if (found) onSelectPolicyForEdit(found)
                    }
                  }}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-slate-100 font-medium"
                >
                  {saaPolicies.map((p) => (
                    <option key={p.id} value={p.id}>
                      [{p.period_label}] {p.start_date} ~ {p.end_date}
                    </option>
                  ))}
                  <option value="new">+ 신규 SAA 기간 작성</option>
                </select>
                <button
                  type="button"
                  onClick={() => onNewSaaPeriod(thisYear + 1)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> 신규 연도
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {[thisYear, thisYear + 1, thisYear + 2].map((yr) => (
                  <button
                    key={yr}
                    type="button"
                    onClick={() => {
                      const preset = buildPeriodPreset('annual', yr)
                      setSaaForm((prev) => ({
                        ...prev,
                        startDate: preset.startDate,
                        endDate: preset.endDate,
                        periodLabel: preset.periodLabel,
                      }))
                    }}
                    className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-mono cursor-pointer"
                  >
                    {yr} 연간
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 items-end">
              <div>
                <label className="text-[11px] text-slate-400 block mb-1">시작일</label>
                <input
                  type="date"
                  value={saaForm.startDate}
                  onChange={(e) => {
                    const s = e.target.value
                    setSaaForm((prev) => ({
                      ...prev,
                      startDate: s,
                      periodLabel: formatPolicyPeriodLabel(s, prev.endDate),
                    }))
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-slate-100 [color-scheme:dark]"
                />
              </div>
              <div>
                <label className="text-[11px] text-slate-400 block mb-1">종료일</label>
                <input
                  type="date"
                  value={saaForm.endDate}
                  onChange={(e) => {
                    const end = e.target.value
                    setSaaForm((prev) => ({
                      ...prev,
                      endDate: end,
                      periodLabel: formatPolicyPeriodLabel(prev.startDate, end),
                    }))
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-slate-100 [color-scheme:dark]"
                />
              </div>
              <div>
                <label className="text-[11px] text-slate-400 block mb-1">기간 레이블</label>
                <input
                  type="text"
                  value={saaForm.periodLabel}
                  onChange={(e) => setSaaForm((prev) => ({ ...prev, periodLabel: e.target.value }))}
                  placeholder="예: 2027"
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 font-mono text-sky-300"
                />
              </div>
              <div>
                <label className="text-[11px] text-slate-400 block mb-1">귀속 SAA 모델</label>
                <select
                  value={saaForm.parameterSetId ?? ''}
                  onChange={(e) =>
                    setSaaForm((prev) => ({
                      ...prev,
                      parameterSetId: Number(e.target.value) || null,
                    }))
                  }
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-slate-100"
                >
                  {saaModelSets.map((s) => (
                    <option key={s.id} value={s.id}>
                      {formatModelCode(s)} ({s.status})
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-span-2">
                <label className="text-[11px] text-slate-400 block mb-1">정책 근거 메모</label>
                <input
                  type="text"
                  value={saaForm.rationale}
                  onChange={(e) => setSaaForm((prev) => ({ ...prev, rationale: e.target.value }))}
                  placeholder="예: 2027년 LTCMA 기반 BL 최적화"
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-slate-200"
                />
              </div>
            </div>
          </div>

          <div className="px-4 py-2.5 bg-slate-900/70 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-400">
              비례 리밸런싱 밴드 공식:{' '}
              <code className="text-sky-300 font-mono">min(±5.0%p, max(±1.5%p, 0.25 × w*))</code>
            </span>
            <div className="flex items-center gap-2">
              <span
                className={`font-mono font-bold px-2.5 py-0.5 rounded-full border ${
                  Math.abs(saaSum - 100) < 0.05
                    ? 'bg-emerald-950/50 text-emerald-300 border-emerald-600/40'
                    : 'bg-rose-950/50 text-rose-300 border-rose-600/40'
                }`}
              >
                SAA 비중 합계: {saaSum.toFixed(2)}%
              </span>
              {saaForm.id !== null && (
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => {
                    if (saaForm.id && confirm(`[${saaForm.periodLabel}] SAA 기간 정책을 삭제할까요?`)) {
                      onDeletePolicy(saaForm.id)
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-950/50 hover:bg-rose-900/60 text-rose-300 border border-rose-700/40 font-semibold disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> 삭제
                </button>
              )}
              <button
                onClick={onSaveSaaPolicy}
                disabled={isSaving || Math.abs(saaSum - 100) > 0.05}
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-50 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                {saaForm.id ? `[${saaForm.periodLabel}] SAA 수정 저장` : `[${saaForm.periodLabel}] SAA 신규 저장`}
              </button>
            </div>
          </div>

          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 font-medium whitespace-nowrap">
                <th className="py-3 px-4">9대 전략자산군</th>
                <th className="py-3 px-3 text-right">현재 금액</th>
                <th className="py-3 px-3 text-right">현재 비중</th>
                <th className="py-3 px-2 text-right">β_eq</th>
                <th className="py-3 px-3 text-right text-purple-300">BL 수리원값</th>
                <th className="py-3 px-3 text-center bg-sky-950/20 text-sky-300">SAA 목표(%)</th>
                <th className="py-3 px-3 text-right">비례밴드</th>
                <th className="py-3 px-3 text-right">SAA 목표액</th>
                <th className="py-3 px-3 text-right">필요 매매액</th>
                <th className="py-3 px-3 text-right">RC% (RC/W)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono whitespace-nowrap">
              {MAJOR_9_ASSETS.map((asset) => {
                const curAmt = currentAmounts[asset.key] || 0
                const curPct = currentWeights[asset.key] || 0
                const blRaw = blResult.rawOptimalWeights9[asset.key] || 0
                const saaPct = saaWeights[asset.key] || 0
                const band = computeProportionalCorridor(saaPct, corridorRule)
                const targetAmt = currentTotalEval * (saaPct / 100)
                const tradeAmt = targetAmt - curAmt
                const rc = saaRisk.riskContributionsPct[asset.key] || 0
                const rcRatio = saaRisk.rcToWeightRatio[asset.key] || 0

                return (
                  <tr key={asset.key} className="hover:bg-slate-800/40 transition">
                    <td className="py-2.5 px-4 font-sans font-semibold text-slate-200">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: asset.color }}
                        />
                        <span>{asset.label}</span>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-300">{fmtMoney(curAmt)}</td>
                    <td className="py-2.5 px-3 text-right text-slate-400">
                      {formatPercent(curPct, false)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-400">
                      {(activeParams.betaEqMap[asset.key] ?? 0).toFixed(2)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-purple-300">{blRaw.toFixed(2)}%</td>
                    <td className="py-2 px-3 bg-sky-950/10">
                      <div className="flex items-center justify-center gap-1 font-sans">
                        <button
                          onClick={() =>
                            setSaaWeights((prev) => ({
                              ...prev,
                              [asset.key]: Math.max(0, Number(((prev[asset.key] || 0) - 0.5).toFixed(2))),
                            }))
                          }
                          className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center"
                        >
                          -
                        </button>
                        <input
                          type="number"
                          step={0.5}
                          min={0}
                          max={100}
                          value={saaPct}
                          onChange={(e) => {
                            const v = Math.max(0, Math.min(100, parseFloat(e.target.value) || 0))
                            setSaaWeights((prev) => ({ ...prev, [asset.key]: v }))
                          }}
                          className="w-16 bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-center text-xs font-mono text-sky-300 font-bold"
                        />
                        <button
                          onClick={() =>
                            setSaaWeights((prev) => ({
                              ...prev,
                              [asset.key]: Math.min(100, Number(((prev[asset.key] || 0) + 0.5).toFixed(2))),
                            }))
                          }
                          className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center"
                        >
                          +
                        </button>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-400">±{band.toFixed(2)}%p</td>
                    <td className="py-2.5 px-3 text-right text-slate-200">{fmtMoney(targetAmt)}</td>
                    <td
                      className={`py-2.5 px-3 text-right font-bold ${
                        tradeAmt > 0
                          ? 'text-emerald-400'
                          : tradeAmt < 0
                          ? 'text-rose-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {fmtDelta(tradeAmt)}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <span
                        className={
                          rcRatio > activeParams.guardrails.rcRatioWarn
                            ? 'text-amber-400 font-bold'
                            : 'text-slate-300'
                        }
                      >
                        {rc.toFixed(1)}%
                      </span>
                      <span className="text-[10px] text-slate-500 ml-1">({rcRatio.toFixed(2)}x)</span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </CardBody>
      </Card>

      {/* 자본비중 vs 리스크기여도 차트 & 정책 이력 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader
            title="SAA 자본비중(W%) vs 리스크기여도(RC%)"
            subtitle={`리스크 기여 편중(RC/W > ${activeParams.guardrails.rcRatioWarn}x) 여부 시각화`}
          />
          <CardBody>
            <EChartsWrapper option={rcChartOption} height="320px" />
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="기간별 정책 타임라인 (allocation_policies)"
            subtitle="행 클릭 시 해당 기간의 SAA/TAA/Ref 편집기로 불러옵니다 (비중첩 기간 제약 적용)"
          />
          <CardBody className="p-0 overflow-auto max-h-[340px]">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="sticky top-0 bg-slate-900 text-slate-400 border-b border-slate-800 whitespace-nowrap">
                <tr>
                  <th className="py-2 px-3">적용기간</th>
                  <th className="py-2 px-2">구분</th>
                  <th className="py-2 px-2">모델</th>
                  <th className="py-2 px-2 text-right">β_eq</th>
                  <th className="py-2 px-3">근거 요약</th>
                  <th className="py-2 px-2 text-center">상태</th>
                  <th className="py-2 px-2 text-center">삭제</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {allocationPolicies.map((pol, idx) => {
                  const sDate = (pol.start_date || pol.effective_date || '').slice(0, 10)
                  const eDate = (pol.end_date || pol.effective_date || '').slice(0, 10)
                  const isActiveNow = sDate <= todayStr && todayStr <= eDate
                  const isFuture = sDate > todayStr
                  const boundSet = pol.parameter_set_id ? modelMap.get(pol.parameter_set_id) : undefined
                  return (
                    <tr
                      key={pol.id ?? idx}
                      onClick={() => onSelectPolicyForEdit(pol)}
                      className="hover:bg-slate-800/40 cursor-pointer"
                    >
                      <td className="py-2 px-3 whitespace-nowrap">
                        <div className="font-mono font-semibold text-slate-200">
                          {pol.period_label || sDate}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500">
                          {sDate} ~ {eDate}
                        </div>
                      </td>
                      <td className="py-2 px-2 font-semibold text-sky-400">{pol.policy_type}</td>
                      <td className="py-2 px-2 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                        {boundSet ? formatModelCode(boundSet) : pol.parameter_set_id ? `#${pol.parameter_set_id}` : '-'}
                      </td>
                      <td className="py-2 px-2 text-right font-mono text-slate-300">
                        {pol.equity_eq_beta_pct ? `${Number(pol.equity_eq_beta_pct).toFixed(2)}%` : '-'}
                      </td>
                      <td className="py-2 px-3 text-slate-400 max-w-[200px] truncate" title={pol.rationale || ''}>
                        {pol.rationale || '-'}
                      </td>
                      <td className="py-2 px-2 text-center whitespace-nowrap">
                        {isActiveNow ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                            적용중
                          </span>
                        ) : isFuture ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] bg-sky-500/20 text-sky-300 border border-sky-500/30">
                            예정
                          </span>
                        ) : (
                          <span className="text-[10px] text-slate-500">종료</span>
                        )}
                      </td>
                      <td className="py-2 px-2 text-center" onClick={(e) => e.stopPropagation()}>
                        {pol.id && (
                          <button
                            type="button"
                            onClick={() => {
                              if (
                                pol.id &&
                                confirm(`[${pol.period_label || sDate}] ${pol.policy_type} 정책을 삭제하시겠습니까?`)
                              ) {
                                onDeletePolicy(pol.id)
                              }
                            }}
                            className="p-1 rounded hover:bg-slate-700 text-rose-400 cursor-pointer"
                            title="삭제"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
                {allocationPolicies.length === 0 &&
                  alloRows.map((r, i) => (
                    <tr key={i}>
                      <td className="py-2 px-3 font-mono text-slate-300">{String(r.배분일자 || '')}</td>
                      <td className="py-2 px-2 text-emerald-400">{String(r.구분 || '')}</td>
                      <td className="py-2 px-2">-</td>
                      <td className="py-2 px-2 text-right">-</td>
                      <td className="py-2 px-3 text-slate-400">레거시 allo_table 행</td>
                      <td className="py-2 px-2 text-center">-</td>
                      <td className="py-2 px-2 text-center">-</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </CardBody>
        </Card>
      </div>

      {carveOutSummary && (
        <LdiCarveOutVerificationPanel
          title="SAA 기준"
          targetWeights9={saaWeights}
          totalAssetsKrw={carveOutSummary.grossTotalEval}
          currentBufferKrw={carveOutSummary.currentBufferKrw}
          targetBufferKrw={carveOutSummary.targetBufferKrw}
          finalMaturityDebtKrw={carveOutSummary.finalMaturityDebtKrw}
          glideAlphaPct={carveOutSummary.glideAlphaPct}
          carveOutEnabled={carveOutSummary.carveOutEnabled}
          nearestMaturityMonths={carveOutSummary.nearestMaturityMonths}
          excludedHtmBonds={carveOutSummary.excludedHtmBonds}
          unitMode={unitMode}
        />
      )}
    </div>
  )
}
