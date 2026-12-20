'use client'

import { useMemo } from 'react'
import { Card, CardBody, CardHeader } from '@/components/ui/card'
import {
  AllocationPolicyRow,
  AlmConfigRow,
  MAJOR_9_ASSETS,
  Weights9,
  buildPeriodPreset,
  computeEquityEqBeta,
  formatPolicyPeriodLabel,
} from '@/lib/engine/alm-tpa-types'
import {
  AllocationParameterBundle,
  ParameterSetRow,
  buildRefWeightsFromPolicy,
  deriveGlidePathEquityPct,
  formatModelCode,
} from '@/lib/engine/parameter-types'
import type { PeriodFormState } from './SaaDesignerTab'
import {
  Calendar,
  Cpu,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react'

interface RefPortfolioTabProps {
  allocationPolicies: AllocationPolicyRow[]
  parameterSets: ParameterSetRow[]
  almConfig: AlmConfigRow | null
  refForm: PeriodFormState
  setRefForm: (next: PeriodFormState | ((prev: PeriodFormState) => PeriodFormState)) => void
  appliedEquityPct: number
  setAppliedEquityPct: (next: number) => void
  activeParams: AllocationParameterBundle
  onSelectPolicyForEdit: (pol: AllocationPolicyRow) => void
  onNewRefPeriod: (presetYear?: number) => void
  onSaveRefPolicy: () => Promise<void>
  onDeletePolicy: (id: number) => Promise<void>
  onChangeRefModel?: (paramSetId: number | null) => void
  onGoToParameters?: () => void
  isSaving: boolean
  isFetchingBoundParams?: boolean
}

export function RefPortfolioTab({
  allocationPolicies,
  parameterSets,
  almConfig,
  refForm,
  setRefForm,
  appliedEquityPct,
  setAppliedEquityPct,
  activeParams,
  onSelectPolicyForEdit,
  onNewRefPeriod,
  onSaveRefPolicy,
  onDeletePolicy,
  onChangeRefModel,
  onGoToParameters,
  isSaving,
  isFetchingBoundParams = false,
}: RefPortfolioTabProps) {
  const refPolicies = useMemo(
    () =>
      allocationPolicies
        .filter((p) => p.policy_type === 'REF')
        .sort((a, b) => (b.start_date || '').localeCompare(a.start_date || '')),
    [allocationPolicies]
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
  const targetYear =
    parseInt((refForm.startDate || '').slice(0, 4), 10) || thisYear
  const presetYears = [thisYear - 1, thisYear, thisYear + 1, thisYear + 2]

  const glidePathEquityPct = useMemo(
    () => deriveGlidePathEquityPct(almConfig, targetYear),
    [almConfig, targetYear]
  )

  const derivedWeights: Weights9 = useMemo(
    () =>
      buildRefWeightsFromPolicy({
        ...activeParams.refPolicy,
        equityTotalPct: appliedEquityPct,
      }),
    [activeParams.refPolicy, appliedEquityPct]
  )

  const refBetaEqPct = useMemo(
    () => computeEquityEqBeta(derivedWeights, activeParams.betaEqMap),
    [derivedWeights, activeParams.betaEqMap]
  )

  const dmPct = derivedWeights.선진국주식 || 0
  const emPct = derivedWeights.신흥국주식 || 0
  const eqTotalPct = Number((dmPct + emPct).toFixed(2))
  const bondAssetKey = activeParams.refPolicy.bondAssetKey
  const bondPct = Number((derivedWeights[bondAssetKey] || 0).toFixed(2))

  // Weighted equity sleeve beta (beta_eq contribution from DM+EM / equity weight)
  const eqSleeveWeightedBeta = useMemo(() => {
    if (eqTotalPct <= 0) return 0
    const dmBeta = activeParams.betaEqMap.선진국주식 ?? 1
    const emBeta = activeParams.betaEqMap.신흥국주식 ?? 1
    return (dmPct * dmBeta + emPct * emBeta) / eqTotalPct
  }, [dmPct, emPct, eqTotalPct, activeParams.betaEqMap])

  const hasGlideMismatch =
    glidePathEquityPct !== null &&
    Math.abs(appliedEquityPct - glidePathEquityPct) > 0.05

  const boundModel =
    refForm.parameterSetId !== null
      ? modelMap.get(refForm.parameterSetId)
      : activeParams.domainSets?.REF

  const selectedRefRow =
    refForm.id !== null
      ? refPolicies.find((p) => p.id === refForm.id) ?? null
      : null

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="1층 Ref 기준 포트폴리오 (연간 기간 귀속 & 모델 바인딩)"
          subtitle="연간 Ref 기간을 지정하고 귀속 REF 모델(DM:EM 분할 · 기준 채권 · 주식등가 β_eq)과 ALM 글라이드패스를 결합해 기준선을 확정합니다."
          action={
            <div className="flex flex-wrap items-center gap-2">
              {onGoToParameters && (
                <button
                  type="button"
                  onClick={onGoToParameters}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-sky-400" />
                  Ref 파라미터 하위탭에서 규칙·β_eq 수정
                </button>
              )}
              {refForm.id && (
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => {
                    if (
                      refForm.id &&
                      confirm(
                        `[${refForm.periodLabel}] Ref 기간 정책을 삭제하시겠습니까?`
                      )
                    ) {
                      onDeletePolicy(refForm.id)
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-rose-950/60 hover:bg-rose-900/70 text-rose-300 border border-rose-700/40 cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" /> 삭제
                </button>
              )}
              <button
                type="button"
                disabled={isSaving}
                onClick={onSaveRefPolicy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {isSaving
                  ? '저장 중...'
                  : refForm.id
                  ? `[${refForm.periodLabel}] Ref 수정 저장`
                  : `[${refForm.periodLabel}] Ref 신규 저장`}
              </button>
            </div>
          }
        />

        <CardBody className="space-y-5">
          {/* 상단 컨트롤 바: Ref 적용 기간 & 모델 귀속 */}
          <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Calendar className="w-4 h-4 text-emerald-400" />
                <span className="font-semibold text-slate-200">
                  Ref 적용 기간 &amp; 모델 귀속:
                </span>
                <select
                  value={refForm.id ?? 'new'}
                  onChange={(e) => {
                    const val = e.target.value
                    if (val === 'new') {
                      onNewRefPeriod(targetYear)
                    } else {
                      const found = refPolicies.find((p) => String(p.id) === val)
                      if (found) onSelectPolicyForEdit(found)
                    }
                  }}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-slate-100 font-medium"
                >
                  {refPolicies.map((p) => (
                    <option key={p.id} value={p.id}>
                      [{p.period_label}] {p.start_date} ~ {p.end_date}
                    </option>
                  ))}
                  <option value="new">+ 신규 연도 Ref 작성</option>
                </select>
                <button
                  type="button"
                  onClick={() => onNewRefPeriod(thisYear)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> 신규 연도
                </button>
                {isFetchingBoundParams && (
                  <span className="px-2 py-0.5 rounded bg-slate-800 text-sky-300 border border-sky-700/40 text-[11px]">
                    귀속 모델 로드 중...
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {presetYears.map((yr) => (
                  <button
                    key={yr}
                    type="button"
                    onClick={() => {
                      const preset = buildPeriodPreset('annual', yr)
                      setRefForm((prev) => ({
                        ...prev,
                        startDate: preset.startDate,
                        endDate: preset.endDate,
                        periodLabel: preset.periodLabel,
                      }))
                    }}
                    className={`px-2 py-1 rounded-lg font-mono cursor-pointer ${
                      targetYear === yr
                        ? 'bg-emerald-900/50 text-emerald-300 border border-emerald-700/60'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                    }`}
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
                  value={refForm.startDate}
                  onChange={(e) => {
                    const s = e.target.value
                    setRefForm((prev) => ({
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
                  value={refForm.endDate}
                  onChange={(e) => {
                    const end = e.target.value
                    setRefForm((prev) => ({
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
                  value={refForm.periodLabel}
                  onChange={(e) =>
                    setRefForm((prev) => ({ ...prev, periodLabel: e.target.value }))
                  }
                  placeholder="예: 2026"
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 font-mono text-emerald-300"
                />
              </div>
              <div>
                <label className="text-[11px] text-slate-400 block mb-1">귀속 REF 모델</label>
                <select
                  value={refForm.parameterSetId ?? ''}
                  onChange={(e) => {
                    const nextId = Number(e.target.value) || null
                    if (onChangeRefModel) {
                      onChangeRefModel(nextId)
                    } else {
                      setRefForm((prev) => ({ ...prev, parameterSetId: nextId }))
                    }
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-slate-100"
                >
                  {refModelSets.map((s) => (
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
                  value={refForm.rationale}
                  onChange={(e) =>
                    setRefForm((prev) => ({ ...prev, rationale: e.target.value }))
                  }
                  placeholder="예: 2026년 만40세 글라이드패스(70:30) · DM:EM 85:15 확정"
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-slate-200"
                />
              </div>
            </div>
          </div>

          {/* ALM 글라이드패스 연계 & 주식총비중(%) 패널 */}
          <div className="p-4 rounded-xl bg-slate-950/60 border border-slate-800 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 text-xs">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-slate-200">
                  {targetYear}년 ALM 글라이드패스 대조
                </span>
                <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 font-mono text-[11px]">
                  귀속 모델: {boundModel ? formatModelCode(boundModel) : '-'} · DM:EM{' '}
                  {activeParams.refPolicy.dmEmSplitRatio.dm}:
                  {activeParams.refPolicy.dmEmSplitRatio.em} · 기준채권 {bondAssetKey}
                </span>
                {glidePathEquityPct !== null ? (
                  <span className="px-2 py-0.5 rounded-full bg-sky-950/60 text-sky-300 border border-sky-700/40 font-mono text-[11px]">
                    {targetYear}년(만{' '}
                    {almConfig?.birth_year
                      ? targetYear - almConfig.birth_year
                      : '?'}
                    세) 글라이드패스 권장 주식비중: {glidePathEquityPct}%
                  </span>
                ) : (
                  <span className="text-[11px] text-slate-500">
                    ALM 글라이드패스 미설정
                  </span>
                )}
              </div>

              {hasGlideMismatch && glidePathEquityPct !== null ? (
                <div className="flex flex-wrap items-center gap-2 text-amber-300">
                  <span>
                    현재 적용 주식총비중({appliedEquityPct}%)이 {targetYear}년 글라이드패스(
                    {glidePathEquityPct}%)와 다릅니다.
                  </span>
                  <button
                    type="button"
                    onClick={() => setAppliedEquityPct(glidePathEquityPct)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-600/20 hover:bg-amber-600/30 text-amber-200 border border-amber-500/40 font-semibold cursor-pointer"
                  >
                    <Sparkles className="w-3 h-3" />
                    해당 연도 글라이드패스({glidePathEquityPct}%) 적용
                  </button>
                </div>
              ) : (
                <div className="text-slate-400">
                  모델 기본 주식총비중({activeParams.refPolicy.equityTotalPct}%)과
                  글라이드패스 비중을 비교해 미세조정 후 연간 Ref 정책으로 저장하세요.
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <div className="flex items-center gap-1.5 bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5">
                <span className="text-slate-400">총 주식 비중(%)</span>
                <button
                  type="button"
                  onClick={() =>
                    setAppliedEquityPct(
                      Math.max(0, Number((appliedEquityPct - 0.5).toFixed(2)))
                    )
                  }
                  className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center cursor-pointer"
                >
                  -
                </button>
                <input
                  type="number"
                  step={0.5}
                  min={0}
                  max={100}
                  value={appliedEquityPct}
                  onChange={(e) => {
                    const v = Math.max(
                      0,
                      Math.min(100, parseFloat(e.target.value) || 0)
                    )
                    setAppliedEquityPct(Number(v.toFixed(2)))
                  }}
                  className="w-16 bg-slate-950 border border-slate-800 rounded px-1.5 py-0.5 text-center font-mono text-emerald-300 font-bold"
                />
                <button
                  type="button"
                  onClick={() =>
                    setAppliedEquityPct(
                      Math.min(100, Number((appliedEquityPct + 0.5).toFixed(2)))
                    )
                  }
                  className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center justify-center cursor-pointer"
                >
                  +
                </button>
              </div>
              <button
                type="button"
                onClick={() =>
                  setAppliedEquityPct(activeParams.refPolicy.equityTotalPct)
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                title="귀속 REF 모델 기본 주식총비중으로 되돌리기"
              >
                <RotateCcw className="w-3 h-3" /> 모델 기본({activeParams.refPolicy.equityTotalPct}%)
              </button>
            </div>
          </div>

          {/* KPI 4종 + 정합성 배지 */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 font-mono">
            <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
              <div className="text-[11px] font-sans text-slate-400">
                총 주식 비중 (선진+신흥)
              </div>
              <div className="text-lg font-bold text-emerald-400 mt-0.5">
                {eqTotalPct.toFixed(2)}%
              </div>
              <div className="text-[11px] text-slate-500">
                선진 {dmPct.toFixed(2)}% · 신흥 {emPct.toFixed(2)}%
              </div>
            </div>
            <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
              <div className="text-[11px] font-sans text-slate-400">
                기준 채권 비중 ({bondAssetKey})
              </div>
              <div className="text-lg font-bold text-sky-400 mt-0.5">
                {bondPct.toFixed(2)}%
              </div>
              <div className="text-[11px] text-slate-500">
                전체 합계 {(eqTotalPct + bondPct).toFixed(2)}%
              </div>
            </div>
            <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
              <div className="text-[11px] font-sans text-slate-400">
                주식등가 β_eq (귀속 REF 모델 기준)
              </div>
              <div className="text-lg font-bold text-slate-100 mt-0.5">
                {refBetaEqPct.toFixed(2)}%
              </div>
              <div className="text-[11px] text-slate-500">
                주식 슬리브 가중 β {eqSleeveWeightedBeta.toFixed(3)}x
              </div>
            </div>
            <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
              <div className="text-[11px] font-sans text-slate-400">
                무위험 금리 r_f (귀속 REF 모델)
              </div>
              <div className="text-lg font-bold text-amber-300 mt-0.5">
                {activeParams.rates.riskFreeRatePct.toFixed(2)}%
              </div>
              <div className="text-[11px] text-slate-500">
                {selectedRefRow
                  ? `저장됨 β_eq: ${Number(selectedRefRow.equity_eq_beta_pct ?? refBetaEqPct).toFixed(2)}%`
                  : '미저장 초안'}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 bg-slate-900/60 border border-slate-800 rounded-xl px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <Cpu className="w-3.5 h-3.5 text-emerald-400" />
              <span>
                Ref 주식 슬리브 가중 베타:{' '}
                <strong className="font-mono text-slate-200">
                  {eqSleeveWeightedBeta.toFixed(3)}
                </strong>{' '}
                (선진국주식 β={activeParams.betaEqMap.선진국주식.toFixed(2)}, 신흥국주식
                β={activeParams.betaEqMap.신흥국주식.toFixed(2)}, {bondAssetKey} β=
                {activeParams.betaEqMap[bondAssetKey].toFixed(2)})
              </span>
            </div>
            {Math.abs(eqSleeveWeightedBeta - 1) > 0.15 && (
              <span className="px-2 py-0.5 rounded bg-amber-950/60 text-amber-300 border border-amber-700/40 font-mono">
                슬리브 가중 β가 1.0 대비 ±15% 초과 — Ref 파라미터 확인 권장
              </span>
            )}
          </div>
        </CardBody>
      </Card>

      {/* 9대 자산군 구성표 & 연간 Ref 이력 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader
            title="1층 Ref 9대 자산군 구성표"
            subtitle={`귀속 모델(${boundModel ? formatModelCode(boundModel) : '-'})의 β_eq 및 기준 BM Primary Ticker 기준`}
          />
          <CardBody className="p-0 overflow-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-900 text-slate-400 border-b border-slate-800 whitespace-nowrap">
                <tr>
                  <th className="py-2.5 px-3">자산군</th>
                  <th className="py-2.5 px-3 text-right">Ref 비중(%)</th>
                  <th className="py-2.5 px-3 text-right">귀속 β_eq</th>
                  <th className="py-2.5 px-3 text-right">β 기여도(%)</th>
                  <th className="py-2.5 px-3">기준 BM Primary</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono">
                {MAJOR_9_ASSETS.map((asset) => {
                  const w = Number(derivedWeights[asset.key] || 0)
                  const beta = Number(activeParams.betaEqMap[asset.key] || 0)
                  const contrib = w * beta
                  const bm = activeParams.benchmarks[asset.key]
                  return (
                    <tr
                      key={asset.key}
                      className={`hover:bg-slate-800/40 ${
                        w > 0 ? 'bg-slate-900/30' : ''
                      }`}
                    >
                      <td className="py-2 px-3 font-sans font-medium text-slate-200 flex items-center gap-2">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: asset.color }}
                        />
                        {asset.label}
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-bold ${
                          w > 0 ? 'text-emerald-400' : 'text-slate-500'
                        }`}
                      >
                        {w.toFixed(2)}%
                      </td>
                      <td className="py-2 px-3 text-right text-slate-300">
                        {beta.toFixed(3)}
                      </td>
                      <td
                        className={`py-2 px-3 text-right ${
                          contrib > 0 ? 'text-sky-300' : 'text-slate-500'
                        }`}
                      >
                        {contrib.toFixed(2)}%
                      </td>
                      <td className="py-2 px-3 text-slate-400">
                        {bm?.primaryTicker || '-'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
              <tfoot className="bg-slate-900/80 border-t border-slate-700 font-mono font-bold text-slate-200">
                <tr>
                  <td className="py-2 px-3 font-sans">합계</td>
                  <td className="py-2 px-3 text-right text-emerald-400">
                    {(eqTotalPct + bondPct).toFixed(2)}%
                  </td>
                  <td className="py-2 px-3 text-right">-</td>
                  <td className="py-2 px-3 text-right text-sky-400">
                    {refBetaEqPct.toFixed(2)}%
                  </td>
                  <td className="py-2 px-3">-</td>
                </tr>
              </tfoot>
            </table>
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="연간 Ref 기간 정책 이력 (allocation_policies · REF)"
            subtitle="행 클릭 시 상단 Ref 편집기로 불러옵니다 (비중첩 기간 제약 적용)"
          />
          <CardBody className="p-0 overflow-auto max-h-[380px]">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="sticky top-0 bg-slate-900 text-slate-400 border-b border-slate-800 whitespace-nowrap">
                <tr>
                  <th className="py-2 px-3">적용기간</th>
                  <th className="py-2 px-2">모델</th>
                  <th className="py-2 px-2 text-right">주식비중</th>
                  <th className="py-2 px-2 text-right">β_eq</th>
                  <th className="py-2 px-3">근거 요약</th>
                  <th className="py-2 px-2 text-center">상태</th>
                  <th className="py-2 px-2 text-center">삭제</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {refPolicies.map((pol, idx) => {
                  const sDate = (pol.start_date || pol.effective_date || '').slice(0, 10)
                  const eDate = (pol.end_date || pol.effective_date || '').slice(0, 10)
                  const isActiveNow = sDate <= todayStr && todayStr <= eDate
                  const isFuture = sDate > todayStr
                  const boundSet = pol.parameter_set_id
                    ? modelMap.get(pol.parameter_set_id)
                    : undefined
                  const polEq =
                    Number(pol.weights_9?.선진국주식 || 0) +
                    Number(pol.weights_9?.신흥국주식 || 0)
                  return (
                    <tr
                      key={pol.id ?? idx}
                      onClick={() => onSelectPolicyForEdit(pol)}
                      className={`hover:bg-slate-800/40 cursor-pointer ${
                        refForm.id === pol.id ? 'bg-emerald-950/30' : ''
                      }`}
                    >
                      <td className="py-2 px-3 whitespace-nowrap">
                        <div className="font-mono font-semibold text-slate-200">
                          {pol.period_label || sDate}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500">
                          {sDate} ~ {eDate}
                        </div>
                      </td>
                      <td className="py-2 px-2 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                        {boundSet
                          ? formatModelCode(boundSet)
                          : pol.parameter_set_id
                          ? `#${pol.parameter_set_id}`
                          : '-'}
                      </td>
                      <td className="py-2 px-2 text-right font-mono text-emerald-300">
                        {polEq.toFixed(1)}%
                      </td>
                      <td className="py-2 px-2 text-right font-mono text-sky-300">
                        {pol.equity_eq_beta_pct
                          ? `${Number(pol.equity_eq_beta_pct).toFixed(2)}%`
                          : '-'}
                      </td>
                      <td
                        className="py-2 px-3 text-slate-400 max-w-[180px] truncate"
                        title={pol.rationale || ''}
                      >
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
                      <td
                        className="py-2 px-2 text-center"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {pol.id && (
                          <button
                            type="button"
                            onClick={() => {
                              if (
                                pol.id &&
                                confirm(
                                  `[${pol.period_label || sDate}] REF 정책을 삭제하시겠습니까?`
                                )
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
                {refPolicies.length === 0 && (
                  <tr>
                    <td
                      colSpan={7}
                      className="py-6 px-4 text-center text-slate-400"
                    >
                      아직 등록된 연간 Ref 정책이 없습니다. 상단에서{' '}
                      <span className="text-emerald-300 font-semibold">
                        [{thisYear}] Ref 신규 저장
                      </span>
                      으로 확정하세요. (미등록 연도는 ALM 글라이드패스로 자동 폴백됩니다)
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </CardBody>
        </Card>
      </div>
    </div>
  )
}
