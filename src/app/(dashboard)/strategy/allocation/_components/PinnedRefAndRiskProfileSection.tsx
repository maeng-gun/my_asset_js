'use client'

import { useMemo, useState } from 'react'
import { Card, CardBody, CardHeader } from '@/components/ui/card'
import {
  LtcmaModelInputs,
  Weights9,
  computeEquityEqBeta,
  formatPolicyPeriodLabel,
} from '@/lib/engine/alm-tpa-types'
import {
  AllocationParameterBundle,
  ParameterSetRow,
  formatModelCode,
} from '@/lib/engine/parameter-types'
import { evaluateTpaRiskMetrics } from '@/lib/engine/saa-taa-optimizer'
import type { PeriodFormState } from './SaaDesignerTab'

interface PinnedRefAndRiskProfileSectionProps {
  currentWeights: Weights9
  refWeights: Weights9
  refSourceLabel: string
  saaWeights: Weights9
  taaWeights: Weights9
  ltcmaInputs: LtcmaModelInputs
  activeParams: AllocationParameterBundle
  parameterSets: ParameterSetRow[]
  onSaveRefOverride: (form: PeriodFormState) => Promise<void>
  isSaving: boolean
}

export function PinnedRefAndRiskProfileSection({
  currentWeights,
  refWeights,
  refSourceLabel,
  saaWeights,
  taaWeights,
  ltcmaInputs,
  activeParams,
  parameterSets,
  onSaveRefOverride,
  isSaving,
}: PinnedRefAndRiskProfileSectionProps) {
  const [showRefSnapshotForm, setShowRefSnapshotForm] = useState(false)
  const [refSnapStart, setRefSnapStart] = useState(`${new Date().getFullYear()}-01-01`)
  const [refSnapEnd, setRefSnapEnd] = useState(`${new Date().getFullYear()}-12-31`)
  const [refSnapLabel, setRefSnapLabel] = useState(`${new Date().getFullYear()} Ref`)
  const [refSnapSetId, setRefSnapSetId] = useState<number | null>(
    activeParams.domainSets?.REF?.id ?? null
  )
  const [refSnapRationale, setRefSnapRationale] = useState('')

  const refModelSets = useMemo(
    () => parameterSets.filter((s) => (s.domain || 'COMMON') === 'REF'),
    [parameterSets]
  )

  const refBetaEqPct = useMemo(
    () => computeEquityEqBeta(refWeights, activeParams.betaEqMap),
    [refWeights, activeParams.betaEqMap]
  )

  const riskComparison = useMemo(() => {
    return {
      current: evaluateTpaRiskMetrics(currentWeights, refWeights, activeParams, {
        ltcmaOverride: ltcmaInputs,
      }),
      ref: evaluateTpaRiskMetrics(refWeights, refWeights, activeParams, {
        ltcmaOverride: ltcmaInputs,
      }),
      saa: evaluateTpaRiskMetrics(saaWeights, refWeights, activeParams, {
        ltcmaOverride: ltcmaInputs,
        targetBetaEqPct: refBetaEqPct,
        betaTolerancePct: activeParams.guardrails.saaBetaTolPct,
      }),
      taa: evaluateTpaRiskMetrics(taaWeights, refWeights, activeParams, {
        ltcmaOverride: ltcmaInputs,
        targetBetaEqPct: refBetaEqPct,
        betaTolerancePct: activeParams.guardrails.taaBetaTolPct,
      }),
    }
  }, [currentWeights, refWeights, saaWeights, taaWeights, activeParams, ltcmaInputs, refBetaEqPct])

  const refEqPct = Number(((refWeights.선진국주식 ?? 0) + (refWeights.신흥국주식 ?? 0)).toFixed(0))

  return (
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

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center font-mono">
            <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
              <div className="text-[10px] text-slate-400 font-sans">기대수익률</div>
              <div className="text-sm font-bold text-slate-100">{riskComparison.ref.expectedReturnPct}%</div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
              <div className="text-[10px] text-slate-400 font-sans">예상 변동성</div>
              <div className="text-sm font-bold text-slate-100">{riskComparison.ref.volatilityPct}%</div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
              <div className="text-[10px] text-slate-400 font-sans">주식등가 β_eq</div>
              <div className="text-sm font-bold text-sky-400">{riskComparison.ref.equityEqBetaPct}%</div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
              <div className="text-[10px] text-slate-400 font-sans">구성 (선/신/채)</div>
              <div className="text-xs font-bold text-slate-300">
                {refWeights.선진국주식}/{refWeights.신흥국주식}/
                {refWeights[activeParams.refPolicy.bondAssetKey]}
              </div>
            </div>
          </div>
        </CardBody>
      </Card>

      <Card className="border-slate-800">
        <CardHeader
          title="계층별 TPA 리스크 프로필 비교"
          subtitle="1층 Ref vs 2층 SAA vs 3층 TAA vs 현재 포트폴리오"
        />
        <CardBody className="p-0 overflow-auto">
          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="bg-slate-900 text-slate-400 border-b border-slate-800">
                <th className="py-2.5 px-3">포트폴리오 계층</th>
                <th className="py-2.5 px-2.5 text-right">기대수익</th>
                <th className="py-2.5 px-2.5 text-right">변동성</th>
                <th className="py-2.5 px-2.5 text-right">주식등가 β_eq</th>
                <th className="py-2.5 px-2.5 text-right">추적오차 TE</th>
                <th className="py-2.5 px-2.5 text-right">Sharpe 추정</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono">
              {[
                { name: `1층 Ref (${refEqPct}:${(100 - refEqPct).toFixed(0)} 기준선)`, m: riskComparison.ref },
                { name: '2층 SAA', m: riskComparison.saa },
                { name: '3층 TAA', m: riskComparison.taa },
                { name: '현재 포트폴리오 (실측)', m: riskComparison.current },
              ].map((row) => (
                <tr key={row.name} className="hover:bg-slate-800/40">
                  <td className="py-2 px-3 font-sans font-semibold text-slate-200 whitespace-nowrap">
                    {row.name}
                  </td>
                  <td className="py-2 px-2.5 text-right text-emerald-400">
                    {row.m.expectedReturnPct.toFixed(2)}%
                  </td>
                  <td className="py-2 px-2.5 text-right text-slate-300">
                    {row.m.volatilityPct.toFixed(2)}%
                  </td>
                  <td className="py-2 px-2.5 text-right text-sky-400 font-bold">
                    {row.m.equityEqBetaPct.toFixed(2)}%
                  </td>
                  <td className="py-2 px-2.5 text-right text-amber-300">
                    {row.m.trackingErrorPct.toFixed(2)}%
                  </td>
                  <td className="py-2 px-2.5 text-right text-slate-200">
                    {row.m.sharpeEstimate.toFixed(3)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardBody>
      </Card>
    </div>
  )
}
