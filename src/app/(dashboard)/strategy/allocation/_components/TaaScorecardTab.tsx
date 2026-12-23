'use client'

import { useMemo } from 'react'
import { Card, CardHeader, CardBody } from '@/components/ui/card'
import { EChartsWrapper } from '@/components/charts/echarts-wrapper'
import {
  AllocationPolicyRow,
  CorridorRule,
  LtcmaModelInputs,
  MAJOR_9_ASSETS,
  MAJOR_9_KEYS,
  Major9Key,
  TaaScorecard4Axis,
  Weights9,
  buildPeriodPreset,
  computeEquityEqBeta,
  formatPolicyPeriodLabel,
  sumNonCashWeights8,
  sumWeights9,
  updateWeightWithCashResidual,
  withResidualCashWeight9,
} from '@/lib/engine/alm-tpa-types'
import {
  AllocationParameterBundle,
  ParameterSetRow,
  formatModelCode,
} from '@/lib/engine/parameter-types'
import {
  computeTaaFromScorecard,
  evaluateCorridors,
  evaluateTpaRiskMetrics,
} from '@/lib/engine/saa-taa-optimizer'
import { formatPercent } from '@/lib/utils'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Calculator,
  Calendar,
  Copy,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-react'
import type { CarveOutSummaryInfo, PeriodFormState } from './SaaDesignerTab'
import { LdiCarveOutVerificationPanel } from './LdiCarveOutVerificationPanel'

interface TaaScorecardTabProps {
  currentTotalEval: number
  currentAmounts: Record<Major9Key, number>
  currentWeights: Weights9
  carveOutSummary?: CarveOutSummaryInfo
  refWeights: Weights9
  matchedRefLabel?: string
  saaWeights: Weights9
  matchedSaaLabel: string
  taaWeights: Weights9
  setTaaWeights: (next: Weights9 | ((prev: Weights9) => Weights9)) => void
  scorecard: TaaScorecard4Axis
  setScorecard: (next: TaaScorecard4Axis | ((prev: TaaScorecard4Axis) => TaaScorecard4Axis)) => void
  corridorRule: CorridorRule
  ltcmaInputs: LtcmaModelInputs
  minNonPensionDebtFloorPct: number
  allocationPolicies: AllocationPolicyRow[]
  parameterSets: ParameterSetRow[]
  taaForm: PeriodFormState
  setTaaForm: (next: PeriodFormState | ((prev: PeriodFormState) => PeriodFormState)) => void
  onSelectPolicyForEdit: (pol: AllocationPolicyRow) => void
  onNewTaaQuarter: (year?: number, quarter?: number) => void
  onSaveTaaPolicy: () => Promise<void>
  onDeletePolicy: (id: number) => Promise<void>
  unitMode: 'won' | 'man'
  onResetFromDb: () => void
  isSaving: boolean
  activeParams: AllocationParameterBundle
  isFetchingBoundParams?: boolean
}

const AXIS_DEFS: Array<{
  key: 'cycle' | 'inflationRates' | 'valuationFx' | 'policyEvent'
  label: string
  hint: string
}> = [
  { key: 'cycle', label: '① 경기 사이클 (선행지수)', hint: '-2 침체 ~ +2 확장' },
  { key: 'inflationRates', label: '② 물가·금리 (TIPS·BEI·CPI)', hint: '-2 디플레/인하 ~ +2 고물가/인상' },
  { key: 'valuationFx', label: '③ 밸류에이션·환율', hint: '-2 고평가/방어 ~ +2 저평가/공격' },
  { key: 'policyEvent', label: '④ 정책·선거·수급 뷰 (수기)', hint: '-2 긴축/규제 ~ +2 부양/완화' },
]

export function TaaScorecardTab({
  currentTotalEval,
  currentAmounts,
  currentWeights,
  carveOutSummary,
  refWeights,
  matchedRefLabel,
  saaWeights,
  matchedSaaLabel,
  taaWeights,
  setTaaWeights,
  scorecard,
  setScorecard,
  corridorRule,
  ltcmaInputs,
  minNonPensionDebtFloorPct,
  allocationPolicies,
  parameterSets,
  taaForm,
  setTaaForm,
  onSelectPolicyForEdit,
  onNewTaaQuarter,
  onSaveTaaPolicy,
  onDeletePolicy,
  unitMode,
  onResetFromDb,
  isSaving,
  activeParams,
  isFetchingBoundParams = false,
}: TaaScorecardTabProps) {
  const taaPolicies = useMemo(
    () =>
      allocationPolicies
        .filter((p) => p.policy_type === 'TAA')
        .sort((a, b) => (b.start_date || '').localeCompare(a.start_date || '')),
    [allocationPolicies]
  )
  const taaModelSets = useMemo(
    () => parameterSets.filter((s) => (s.domain || 'COMMON') === 'TAA'),
    [parameterSets]
  )
  const nextYear = new Date().getFullYear() + 1

  const fmtMoney = (val: number, withUnit = false) => {
    if (unitMode === 'man') {
      return Math.round(val / 10_000).toLocaleString('ko-KR') + (withUnit ? ' 만원' : '')
    }
    return Math.round(val).toLocaleString('ko-KR') + (withUnit ? ' 원' : '')
  }

  const fmtDelta = (val: number, withUnit = false) => {
    const sign = val > 0 ? '+' : ''
    return `${sign}${fmtMoney(val, withUnit)}`
  }

  const effectiveTaaWeights = useMemo(() => withResidualCashWeight9(taaWeights), [taaWeights])
  const taaNonCashSum = useMemo(() => sumNonCashWeights8(effectiveTaaWeights), [effectiveTaaWeights])
  const taaCashPct = effectiveTaaWeights.현금성자산
  const isTaaCashNegative = taaCashPct < -1e-6
  const taaSum = useMemo(() => Number(sumWeights9(effectiveTaaWeights).toFixed(2)), [effectiveTaaWeights])
  const canSaveTaa = !isSaving && Math.abs(taaSum - 100) <= 0.05 && !isTaaCashNegative
  const taaBeta = useMemo(
    () => computeEquityEqBeta(effectiveTaaWeights, activeParams.betaEqMap),
    [effectiveTaaWeights, activeParams.betaEqMap]
  )
  const refBetaEqPct = useMemo(
    () => computeEquityEqBeta(refWeights, activeParams.betaEqMap),
    [refWeights, activeParams.betaEqMap]
  )
  const taaRisk = useMemo(
    () =>
      evaluateTpaRiskMetrics(effectiveTaaWeights, refWeights, activeParams, {
        ltcmaOverride: ltcmaInputs,
        targetBetaEqPct: refBetaEqPct,
        betaTolerancePct: activeParams.guardrails.taaBetaTolPct,
        nonPensionDebtFloorPct: carveOutSummary?.nonPensionDebtFloorPct,
        nonPensionBufferPct: carveOutSummary?.nonPensionBufferPct,
        enforcePolicy: carveOutSummary?.enforcePolicy,
        carveOutEnabled: carveOutSummary?.carveOutEnabled,
      }),
    [effectiveTaaWeights, refWeights, refBetaEqPct, activeParams, ltcmaInputs, carveOutSummary]
  )

  const corridors = useMemo(
    () => evaluateCorridors(currentWeights, effectiveTaaWeights, corridorRule),
    [currentWeights, effectiveTaaWeights, corridorRule]
  )

  const handleComputeFromScorecard = (useManual = false) => {
    const sc: TaaScorecard4Axis = useManual
      ? scorecard
      : { ...scorecard, manualTilts: undefined }
    const res = computeTaaFromScorecard(saaWeights, sc, activeParams, {
      minNonPensionDebtFloorPct,
      refWeightsOverride: refWeights,
      targetBetaEqPct: refBetaEqPct,
    })
    setTaaWeights(withResidualCashWeight9(res.weights9))
    toast.success(
      `4축 스코어카드 기반 TAA 산출 완료 (β_eq ${res.riskMetrics.equityEqBetaPct}%, E[R] ${res.riskMetrics.expectedReturnPct}%)`
    )
  }

  const handleLoadAutoProposedScorecard = () => {
    const auto = activeParams.taaRules.latestAutoScorecard
    const nextCycle = auto.cycle ?? scorecard.cycle
    const nextInf = auto.inflationRates ?? scorecard.inflationRates
    const nextVal = auto.valuationFx ?? scorecard.valuationFx
    const nextPol = auto.policyEvent ?? scorecard.policyEvent
    const autoMap: Record<'cycle' | 'inflationRates' | 'valuationFx' | 'policyEvent', number> = {
      cycle: nextCycle,
      inflationRates: nextInf,
      valuationFx: nextVal,
      policyEvent: nextPol,
    }
    setScorecard({
      regimeLabel: auto.computedAt
        ? `${auto.computedAt.slice(0, 10)} 10Y Z-Score 자동 산출 (${activeParams.set.version_label})`
        : scorecard.regimeLabel,
      cycle: nextCycle,
      inflationRates: nextInf,
      valuationFx: nextVal,
      policyEvent: nextPol,
      autoProposedScores: autoMap,
      manualTilts: undefined,
      notes: '외부 매크로(FRED·ECOS·Yahoo) 10Y Z-Score 자동 산출 제안 반영',
    })
    toast.success('외부 데이터 자동 산출(10Y Z-Score) 스코어카드 제안값을 불러왔습니다.')
  }

  // Charts
  const compareChartOption = useMemo(() => {
    const categories = MAJOR_9_ASSETS.map((m) => m.shortLabel)
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: {
        data: ['현재 비중', '1층 Ref', '2층 SAA', '3층 TAA'],
        textStyle: { color: '#94a3b8' },
        right: '2%',
        top: '2%',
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
        nameTextStyle: { color: '#94a3b8' },
        axisLine: { lineStyle: { color: '#334155' } },
        splitLine: { lineStyle: { color: '#1e293b' } },
        axisLabel: { color: '#94a3b8', formatter: '{value}%' },
      },
      series: [
        {
          name: '현재 비중',
          type: 'bar',
          data: MAJOR_9_KEYS.map((k) => Number((currentWeights[k] || 0).toFixed(2))),
          itemStyle: { color: '#10b981', borderRadius: [3, 3, 0, 0] },
        },
        {
          name: '1층 Ref',
          type: 'bar',
          data: MAJOR_9_KEYS.map((k) => Number((refWeights[k] || 0).toFixed(2))),
          itemStyle: { color: '#64748b', borderRadius: [3, 3, 0, 0] },
        },
        {
          name: '2층 SAA',
          type: 'bar',
          data: MAJOR_9_KEYS.map((k) => Number((saaWeights[k] || 0).toFixed(2))),
          itemStyle: { color: '#3b82f6', borderRadius: [3, 3, 0, 0] },
        },
        {
          name: '3층 TAA',
          type: 'bar',
          data: MAJOR_9_KEYS.map((k) => Number((effectiveTaaWeights[k] || 0).toFixed(2))),
          itemStyle: { color: '#38bdf8', borderRadius: [3, 3, 0, 0] },
        },
      ],
    }
  }, [currentWeights, refWeights, saaWeights, effectiveTaaWeights])

  const tradeChartOption = useMemo(() => {
    const categories = MAJOR_9_ASSETS.map((m) => m.shortLabel)
    const saaTrades = MAJOR_9_KEYS.map((k) =>
      Math.round((currentTotalEval * ((saaWeights[k] || 0) / 100) - (currentAmounts[k] || 0)) / 10_000)
    )
    const taaTrades = MAJOR_9_KEYS.map((k) =>
      Math.round((currentTotalEval * ((effectiveTaaWeights[k] || 0) / 100) - (currentAmounts[k] || 0)) / 10_000)
    )

    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: {
        data: ['SAA 필요 매매액', 'TAA 필요 매매액'],
        textStyle: { color: '#94a3b8' },
        right: '2%',
        top: '2%',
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
        name: '금액 (만원)',
        nameTextStyle: { color: '#94a3b8' },
        axisLine: { lineStyle: { color: '#334155' } },
        splitLine: { lineStyle: { color: '#1e293b' } },
        axisLabel: { color: '#94a3b8' },
      },
      series: [
        {
          name: 'SAA 필요 매매액',
          type: 'bar',
          data: saaTrades,
          itemStyle: { color: '#3b82f6', borderRadius: [3, 3, 0, 0] },
        },
        {
          name: 'TAA 필요 매매액',
          type: 'bar',
          data: taaTrades,
          itemStyle: { color: '#06b6d4', borderRadius: [3, 3, 0, 0] },
        },
      ],
    }
  }, [currentTotalEval, currentAmounts, saaWeights, effectiveTaaWeights])

  const taaBetaTolPct = activeParams.guardrails.taaBetaTolPct
  const betaLow = Number((refBetaEqPct - taaBetaTolPct).toFixed(1))
  const betaHigh = Number((refBetaEqPct + taaBetaTolPct).toFixed(1))

  return (
    <div className="space-y-6">
      {/* TAA 적용 기간 & 파라미터 모델 귀속 컨트롤 바 */}
      <Card className="border-sky-500/20 bg-slate-900/90">
        <CardBody className="p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Calendar className="w-4 h-4 text-emerald-400" />
              <span className="font-semibold text-slate-200">TAA 적용 기간 & 모델 귀속:</span>
              <select
                value={taaForm.id ?? 'new'}
                onChange={(e) => {
                  const val = e.target.value
                  if (val === 'new') {
                    onNewTaaQuarter(nextYear, 1)
                  } else {
                    const found = taaPolicies.find((p) => String(p.id) === val)
                    if (found) onSelectPolicyForEdit(found)
                  }
                }}
                className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1 text-slate-100 font-medium"
              >
                {taaPolicies.map((p) => (
                  <option key={p.id} value={p.id}>
                    [{p.period_label}] {p.start_date} ~ {p.end_date}
                  </option>
                ))}
                <option value="new">+ 신규 분기 TAA 작성</option>
              </select>
              <button
                type="button"
                onClick={() => onNewTaaQuarter(nextYear, 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 cursor-pointer"
              >
                <Plus className="w-3 h-3" /> 신규 분기
              </button>
              {matchedRefLabel && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-950/60 border border-emerald-700/40 text-emerald-300 font-mono">
                  대조 기준 Ref: {matchedRefLabel}
                </span>
              )}
              <span className="px-2 py-0.5 rounded-full bg-sky-950/60 border border-sky-700/40 text-sky-300 font-mono">
                대조 기준 SAA: {matchedSaaLabel}
              </span>
              {isFetchingBoundParams && (
                <span className="px-2 py-0.5 rounded bg-slate-800 text-sky-300 border border-sky-700/40 text-[11px]">
                  귀속 모델 로드 중...
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { label: `${nextYear - 1}Q4`, kind: 'quarterly' as const, y: nextYear - 1, sub: 4 },
                { label: `${nextYear}Q1`, kind: 'quarterly' as const, y: nextYear, sub: 1 },
                { label: `${nextYear}Q2`, kind: 'quarterly' as const, y: nextYear, sub: 2 },
                { label: `${nextYear}Q3`, kind: 'quarterly' as const, y: nextYear, sub: 3 },
                { label: `${nextYear}Q4`, kind: 'quarterly' as const, y: nextYear, sub: 4 },
              ].map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => {
                    const preset = buildPeriodPreset(p.kind, p.y, p.sub)
                    setTaaForm((prev) => ({
                      ...prev,
                      startDate: preset.startDate,
                      endDate: preset.endDate,
                      periodLabel: preset.periodLabel,
                    }))
                  }}
                  className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-mono cursor-pointer"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 items-end">
            <div>
              <label className="text-[11px] text-slate-400 block mb-1">시작일</label>
              <input
                type="date"
                value={taaForm.startDate}
                onChange={(e) => {
                  const s = e.target.value
                  setTaaForm((prev) => ({
                    ...prev,
                    startDate: s,
                    periodLabel: formatPolicyPeriodLabel(s, prev.endDate),
                  }))
                }}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-slate-100 [color-scheme:dark]"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-400 block mb-1">종료일</label>
              <input
                type="date"
                value={taaForm.endDate}
                onChange={(e) => {
                  const end = e.target.value
                  setTaaForm((prev) => ({
                    ...prev,
                    endDate: end,
                    periodLabel: formatPolicyPeriodLabel(prev.startDate, end),
                  }))
                }}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-slate-100 [color-scheme:dark]"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-400 block mb-1">기간 레이블</label>
              <input
                type="text"
                value={taaForm.periodLabel}
                onChange={(e) => setTaaForm((prev) => ({ ...prev, periodLabel: e.target.value }))}
                placeholder="예: 2027Q1"
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 font-mono text-emerald-300"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-400 block mb-1">귀속 TAA 모델</label>
              <select
                value={taaForm.parameterSetId ?? ''}
                onChange={(e) =>
                  setTaaForm((prev) => ({
                    ...prev,
                    parameterSetId: Number(e.target.value) || null,
                  }))
                }
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-slate-100"
              >
                {taaModelSets.map((s) => (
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
                value={taaForm.rationale}
                onChange={(e) => setTaaForm((prev) => ({ ...prev, rationale: e.target.value }))}
                placeholder="예: 27Q1 매크로 스코어카드 기반 전술 틸트"
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1 text-slate-200"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/70">
            <span className="text-[11px] text-slate-400">
              ※ TWR 기반 정책 비중(%) 설계 전용입니다. 이번 리밸런싱 시 입출금 반영은{' '}
              <strong className="text-emerald-300">[4. 계좌 배정·실행]</strong> 탭에서 실행하세요. (TAA 예상 E[R] {taaRisk.expectedReturnPct}% / Vol {taaRisk.volatilityPct}%)
            </span>
            <div className="flex items-center gap-2">
              {taaForm.id !== null && (
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => {
                    if (taaForm.id && confirm(`[${taaForm.periodLabel}] TAA 기간 정책을 삭제할까요?`)) {
                      onDeletePolicy(taaForm.id)
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-950/50 hover:bg-rose-900/60 text-rose-300 border border-rose-700/40 font-semibold disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> 삭제
                </button>
              )}
              <button
                onClick={onSaveTaaPolicy}
                disabled={!canSaveTaa}
                className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-50 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                {taaForm.id ? `[${taaForm.periodLabel}] TAA 수정 저장` : `[${taaForm.periodLabel}] TAA 신규 저장`}
              </button>
            </div>
          </div>
        </CardBody>
      </Card>

      {/* 4축 TAA 스코어카드 */}
      <Card className="border-sky-500/20">
        <CardHeader
          title="3층 4축 매크로 TAA 스코어카드"
          subtitle={`개별 자산군 SAA ±${activeParams.guardrails.taaMaxAssetTiltPct}%p · 총 주식등가 위험 ${refBetaEqPct.toFixed(2)}±${activeParams.guardrails.taaBetaTolPct}%p 한도 내 자동 틸트 산출`}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={handleLoadAutoProposedScorecard}
                className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-sky-700/80 hover:bg-sky-600 text-white cursor-pointer"
              >
                자동 산출 제안값 불러오기
              </button>
              <button
                onClick={onResetFromDb}
                className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                현재 DB 정책 복원
              </button>
              <button
                onClick={() => {
                  setScorecard({
                    regimeLabel: '중립 (Neutral = SAA)',
                    cycle: 0,
                    inflationRates: 0,
                    valuationFx: 0,
                    policyEvent: 0,
                    manualTilts: undefined,
                  })
                  setTaaWeights(withResidualCashWeight9({ ...saaWeights }))
                  toast.success('스코어카드를 중립(0)으로 초기화했습니다.')
                }}
                className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-300"
              >
                중립 초기화
              </button>
              <button
                onClick={() => handleComputeFromScorecard(false)}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white"
              >
                <Calculator className="w-3.5 h-3.5" /> 스코어카드 → TAA 자동 계산
              </button>
            </div>
          }
        />
        <CardBody className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            {AXIS_DEFS.map((axis) => {
              const val = scorecard[axis.key] ?? 0
              return (
                <div
                  key={axis.key}
                  className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-2"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-200">{axis.label}</span>
                    <span
                      className={`font-mono font-bold ${
                        val > 0 ? 'text-emerald-400' : val < 0 ? 'text-rose-400' : 'text-slate-400'
                      }`}
                    >
                      {val > 0 ? `+${val.toFixed(1)}` : val.toFixed(1)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-2}
                    max={2}
                    step={0.5}
                    value={val}
                    onChange={(e) =>
                      setScorecard((prev) => ({
                        ...prev,
                        [axis.key]: parseFloat(e.target.value),
                        manualTilts: undefined,
                      }))
                    }
                    className="w-full accent-emerald-500 cursor-pointer"
                  />
                  <div className="flex items-center justify-between text-[10px] text-slate-500">
                    <span>{axis.hint}</span>
                  </div>
                </div>
              )
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 text-xs bg-slate-950/50 p-3 rounded-xl border border-slate-800">
            <div className="flex items-center gap-2">
              <span className="text-slate-400">레짐 메모:</span>
              <input
                type="text"
                value={scorecard.regimeLabel || ''}
                onChange={(e) => setScorecard((prev) => ({ ...prev, regimeLabel: e.target.value }))}
                className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-slate-200 w-64 sm:w-80"
              />
            </div>
            <div className="flex items-center gap-3 font-mono">
              <span
                className={`px-2.5 py-1 rounded-lg border ${
                  Math.abs(taaBeta - refBetaEqPct) <= taaBetaTolPct
                    ? 'bg-emerald-950/40 text-emerald-300 border-emerald-700/40'
                    : 'bg-rose-950/40 text-rose-300 border-rose-700/40'
                }`}
              >
                β_eq: {taaBeta.toFixed(2)}% (허용 {betaLow}%~{betaHigh}%)
              </span>
              <span
                className={`px-2.5 py-1 rounded-lg border ${
                  !isTaaCashNegative
                    ? 'bg-emerald-950/40 text-emerald-300 border-emerald-700/40'
                    : 'bg-rose-950/40 text-rose-300 border-rose-700/40'
                }`}
              >
                {!isTaaCashNegative
                  ? `합계: ${taaSum.toFixed(2)}% (현금성 잔여 ${taaCashPct.toFixed(2)}%)`
                  : `8대 초과: ${taaNonCashSum.toFixed(2)}% (현금성 ${taaCashPct.toFixed(2)}% · 저장 불가)`}
              </span>
            </div>
          </div>
        </CardBody>
      </Card>

      {/* 9대 자산군 통합 목표 비교 및 확정 테이블 */}
      <Card>
        <CardHeader
          title="9대 자산군 현재 · SAA · TAA 확정표 & 비례밴드 이탈 판정"
          subtitle="비례밴드 min(±5%p, max(±1.5%p, 0.25×목표비중)) 기준으로 리밸런싱 시급도를 자동 판정합니다"
          action={
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => {
                  setTaaWeights(withResidualCashWeight9({ ...saaWeights }))
                  toast.success('SAA 비중을 TAA에 그대로 복사했습니다.')
                }}
                className="flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-300"
              >
                <Copy className="w-3.5 h-3.5" /> SAA 복사
              </button>
              <button
                onClick={onResetFromDb}
                className="flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-300"
              >
                <RotateCcw className="w-3.5 h-3.5" /> DB 복원
              </button>
              <button
                onClick={onSaveTaaPolicy}
                disabled={!canSaveTaa}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg shadow-emerald-950/40 disabled:opacity-50 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" /> [{taaForm.periodLabel}] TAA 정책 저장
              </button>
            </div>
          }
        />
        <CardBody className="p-0 overflow-auto">
          <table className="w-full text-xs text-left border-collapse">
            <thead className="sticky top-0 z-10">
              <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 whitespace-nowrap">
                <th className="py-3 px-4">9대 전략자산군</th>
                <th className="py-3 px-3 text-right">현재 금액</th>
                <th className="py-3 px-3 text-right">현재 비중</th>
                <th className="py-3 px-3 text-right text-sky-300">SAA 목표</th>
                <th className="py-3 px-3 text-center bg-emerald-950/20 text-emerald-300">
                  TAA 목표(%)
                </th>
                <th className="py-3 px-3 text-right">TAA 틸트</th>
                <th className="py-3 px-3 text-right">비례밴드</th>
                <th className="py-3 px-3 text-right">괴리 (%p)</th>
                <th className="py-3 px-3 text-center">밴드 판정</th>
                <th className="py-3 px-3 text-right">TAA 목표액</th>
                <th className="py-3 px-4 text-right bg-emerald-950/20 text-emerald-300 font-bold">
                  TAA 필요 매매액
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono whitespace-nowrap">
              {MAJOR_9_ASSETS.map((asset, idx) => {
                const curAmt = currentAmounts[asset.key] || 0
                const curPct = currentWeights[asset.key] || 0
                const saaPct = saaWeights[asset.key] || 0
                const taaPct = effectiveTaaWeights[asset.key] || 0
                const tilt = taaPct - saaPct
                const corr = corridors[idx]
                const targetAmt = currentTotalEval * (taaPct / 100)
                const tradeAmt = targetAmt - curAmt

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
                    <td className="py-2.5 px-3 text-right text-sky-400">{saaPct.toFixed(2)}%</td>
                    <td className="py-2 px-3 bg-emerald-950/10">
                      {asset.key === '현금성자산' ? (
                        <div className="flex flex-col items-center justify-center leading-tight">
                          <span
                            className={`font-mono text-xs font-bold ${
                              isTaaCashNegative ? 'text-rose-400' : 'text-amber-300'
                            }`}
                          >
                            {taaPct.toFixed(2)}%
                          </span>
                          <span
                            className={`text-[10px] font-sans ${
                              isTaaCashNegative ? 'text-rose-400 font-semibold' : 'text-slate-400'
                            }`}
                            title="100%에서 나머지 8대 자산 비중 합계를 차감한 자동 잔여 비중"
                          >
                            {isTaaCashNegative ? '잔여 부족 (8대 초과)' : '잔여 자동 (100%-8대)'}
                          </span>
                        </div>
                      ) : (
                        <div className="flex items-center justify-center gap-1 font-sans">
                          <button
                            type="button"
                            onClick={() =>
                              setTaaWeights((prev) =>
                                updateWeightWithCashResidual(prev, asset.key, (prev[asset.key] || 0) - 0.5)
                              )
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
                            value={taaPct}
                            onChange={(e) => {
                              const parsed = parseFloat(e.target.value)
                              const v = Number.isFinite(parsed) ? parsed : 0
                              setTaaWeights((prev) => updateWeightWithCashResidual(prev, asset.key, v))
                            }}
                            className="w-16 bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-center text-xs font-mono text-emerald-300 font-bold"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setTaaWeights((prev) =>
                                updateWeightWithCashResidual(prev, asset.key, (prev[asset.key] || 0) + 0.5)
                              )
                            }
                            className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center"
                          >
                            +
                          </button>
                        </div>
                      )}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right ${
                        Math.abs(tilt) > activeParams.guardrails.taaMaxAssetTiltPct + 0.01
                          ? 'text-rose-400 font-bold'
                          : tilt > 0
                          ? 'text-emerald-400'
                          : tilt < 0
                          ? 'text-amber-300'
                          : 'text-slate-500'
                      }`}
                    >
                      {tilt > 0 ? '+' : ''}
                      {tilt.toFixed(2)}%p
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-400">
                      ±{corr.bandPct.toFixed(2)}%p
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right ${
                        corr.diffPct > 0
                          ? 'text-amber-300'
                          : corr.diffPct < 0
                          ? 'text-sky-300'
                          : 'text-slate-400'
                      }`}
                    >
                      {corr.diffPct > 0 ? '+' : ''}
                      {corr.diffPct.toFixed(2)}%p
                    </td>
                    <td className="py-2.5 px-3 text-center font-sans">
                      {corr.status === 'OK' ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                          정상
                        </span>
                      ) : corr.status === 'WARNING' ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] bg-amber-500/20 text-amber-300 border border-amber-500/30">
                          경계 이탈
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full text-[10px] bg-rose-500/20 text-rose-300 border border-rose-500/30 font-semibold">
                          심각 이탈
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-300">{fmtMoney(targetAmt)}</td>
                    <td
                      className={`py-2.5 px-4 text-right font-bold text-sm bg-emerald-950/20 ${
                        tradeAmt > 0
                          ? 'text-emerald-400'
                          : tradeAmt < 0
                          ? 'text-rose-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {fmtDelta(tradeAmt)}
                      <span className="text-[10px] ml-1 font-normal font-sans">
                        {tradeAmt > 0 ? '(매수)' : tradeAmt < 0 ? '(매도)' : '-'}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </CardBody>
      </Card>

      {/* 리스크 가드레일 경보 */}
      {taaRisk.alerts.length > 0 && (
        <div className="space-y-2">
          {taaRisk.alerts.map((al) => (
            <div
              key={al.code}
              className={`flex items-start gap-2 p-3 rounded-xl text-xs border ${
                al.level === 'critical'
                  ? 'bg-rose-950/40 border-rose-600/40 text-rose-200'
                  : 'bg-amber-950/40 border-amber-600/40 text-amber-200'
              }`}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{al.message}</span>
            </div>
          ))}
        </div>
      )}

      {/* 비교 차트 2종 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader
            title="9대 자산군 비중 비교"
            subtitle="현재 비중 vs 1층 Ref vs 2층 SAA vs 3층 TAA"
          />
          <CardBody>
            <EChartsWrapper option={compareChartOption} height="350px" />
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="9대 자산군 필요 매매금액"
            subtitle="(+) 추가 매수 필요 / (-) 비중 축소 및 매도 금액"
          />
          <CardBody>
            <EChartsWrapper option={tradeChartOption} height="350px" />
          </CardBody>
        </Card>
      </div>

      {carveOutSummary && (
        <LdiCarveOutVerificationPanel
          title="TAA 기준"
          targetWeights9={effectiveTaaWeights}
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
