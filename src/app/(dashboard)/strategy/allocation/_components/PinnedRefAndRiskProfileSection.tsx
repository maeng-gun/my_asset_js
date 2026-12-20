'use client'

import { useMemo } from 'react'
import { Card, CardBody, CardHeader } from '@/components/ui/card'
import {
  LtcmaModelInputs,
  Weights9,
  computeEquityEqBeta,
} from '@/lib/engine/alm-tpa-types'
import { AllocationParameterBundle } from '@/lib/engine/parameter-types'
import {
  OperationalPoliciesSummary,
  QuarterKey,
  formatQuarterKey,
  getQuarterDateRange,
  getQuarterMidpointDate,
  parseQuarterKey,
  shiftQuarter,
} from '@/lib/engine/policy-resolver'
import { evaluateTpaRiskMetrics } from '@/lib/engine/saa-taa-optimizer'
import { Calendar, ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react'

interface PinnedRefAndRiskProfileSectionProps {
  currentWeights: Weights9
  selectedQuarter: QuarterKey
  currentQuarter: QuarterKey
  onSelectQuarter: (next: QuarterKey) => void
  availableYears: number[]
  quarterSummary: OperationalPoliciesSummary
  quarterBundle: AllocationParameterBundle
  quarterLtcma: LtcmaModelInputs
  isFetchingBoundParams?: boolean
}

export function PinnedRefAndRiskProfileSection({
  currentWeights,
  selectedQuarter,
  currentQuarter,
  onSelectQuarter,
  availableYears,
  quarterSummary,
  quarterBundle,
  quarterLtcma,
  isFetchingBoundParams = false,
}: PinnedRefAndRiskProfileSectionProps) {
  const selectedQuarterKey = formatQuarterKey(selectedQuarter)
  const currentQuarterKey = formatQuarterKey(currentQuarter)
  const isCurrentQuarter = selectedQuarterKey === currentQuarterKey

  const quarterOptions = useMemo(() => {
    const years = Array.from(new Set(availableYears)).sort((a, b) => a - b)
    const minYr = years.length > 0 ? years[0] : currentQuarter.year - 1
    const maxYr = years.length > 0 ? years[years.length - 1] : currentQuarter.year + 1
    const opts: Array<{ key: string; q: QuarterKey; label: string }> = []
    for (let y = maxYr; y >= minYr; y--) {
      for (let q = 4 as 1 | 2 | 3 | 4; q >= 1; q = (q - 1) as 1 | 2 | 3 | 4) {
        const qk: QuarterKey = { year: y, quarter: q }
        const code = formatQuarterKey(qk)
        opts.push({
          key: code,
          q: qk,
          label: code === currentQuarterKey ? `${code} (현행)` : code,
        })
        if (q === 1) break
      }
    }
    return opts
  }, [availableYears, currentQuarter.year, currentQuarterKey])

  const refWeights = quarterSummary.ref.weights9
  const saaWeights = quarterSummary.saa.weights9
  const taaWeights = quarterSummary.taa.weights9

  const refBetaEqPct = useMemo(
    () => computeEquityEqBeta(refWeights, quarterBundle.betaEqMap),
    [refWeights, quarterBundle.betaEqMap]
  )

  const riskComparison = useMemo(() => {
    return {
      current: evaluateTpaRiskMetrics(currentWeights, refWeights, quarterBundle, {
        ltcmaOverride: quarterLtcma,
      }),
      ref: evaluateTpaRiskMetrics(refWeights, refWeights, quarterBundle, {
        ltcmaOverride: quarterLtcma,
      }),
      saa: evaluateTpaRiskMetrics(saaWeights, refWeights, quarterBundle, {
        ltcmaOverride: quarterLtcma,
        targetBetaEqPct: refBetaEqPct,
        betaTolerancePct: quarterBundle.guardrails.saaBetaTolPct,
      }),
      taa: evaluateTpaRiskMetrics(taaWeights, refWeights, quarterBundle, {
        ltcmaOverride: quarterLtcma,
        targetBetaEqPct: refBetaEqPct,
        betaTolerancePct: quarterBundle.guardrails.taaBetaTolPct,
      }),
    }
  }, [
    currentWeights,
    refWeights,
    saaWeights,
    taaWeights,
    quarterBundle,
    quarterLtcma,
    refBetaEqPct,
  ])

  const refEqPct = Number(
    ((refWeights.선진국주식 ?? 0) + (refWeights.신흥국주식 ?? 0)).toFixed(1)
  )
  const qRange = getQuarterDateRange(selectedQuarter.year, selectedQuarter.quarter)
  const qMid = getQuarterMidpointDate(selectedQuarter.year, selectedQuarter.quarter)

  const dmPct = Number((refWeights.선진국주식 ?? 0).toFixed(1))
  const emPct = Number((refWeights.신흥국주식 ?? 0).toFixed(1))
  const bondAssetKey = quarterBundle.refPolicy.bondAssetKey
  const bondPct = Number((refWeights[bondAssetKey] ?? 0).toFixed(1))

  const renderLayerBadge = (
    prefix: 'Ref' | 'SAA' | 'TAA',
    point: OperationalPoliciesSummary['ref']
  ) => {
    const isFallback = point.source !== 'explicit'
    return (
      <span
        key={prefix}
        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-mono border ${
          isFallback
            ? 'bg-amber-950/50 text-amber-300 border-amber-700/50'
            : 'bg-slate-900 text-slate-200 border-slate-700'
        }`}
        title={`${prefix} 기간: ${point.startDate} ~ ${point.endDate} (출처: ${point.source})`}
      >
        <span className="font-semibold text-slate-400">{prefix}:</span>
        <span>{point.periodLabel}</span>
        {point.modelLabel && (
          <span className="text-sky-300">({point.modelLabel})</span>
        )}
      </span>
    )
  }

  return (
    <div className="space-y-3">
      {/* 분기 귀속 선택 바 + 매칭 배지 (DB 확정 정책 전용, 하단 편집 초안과 독립) */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5 rounded-2xl bg-slate-900/90 border border-slate-800 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <Calendar className="w-4 h-4 text-sky-400 shrink-0" />
          <span className="font-semibold text-slate-200">
            분기 리스크 프로필 귀속 기간:
          </span>
          <div className="inline-flex items-center rounded-lg bg-slate-950 border border-slate-800 p-0.5">
            <button
              type="button"
              onClick={() => onSelectQuarter(shiftQuarter(selectedQuarter, -1))}
              className="inline-flex items-center gap-0.5 px-2 py-1 rounded-md hover:bg-slate-800 text-slate-300 cursor-pointer"
              title="이전 분기"
            >
              <ChevronLeft className="w-3.5 h-3.5" /> 이전 분기
            </button>
            <select
              value={selectedQuarterKey}
              onChange={(e) => {
                const parsed = parseQuarterKey(e.target.value)
                if (parsed) onSelectQuarter(parsed)
              }}
              className="bg-slate-950 text-sky-300 font-mono font-bold px-2.5 py-1 focus:outline-none cursor-pointer"
            >
              {quarterOptions.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => onSelectQuarter(shiftQuarter(selectedQuarter, 1))}
              className="inline-flex items-center gap-0.5 px-2 py-1 rounded-md hover:bg-slate-800 text-slate-300 cursor-pointer"
              title="다음 분기"
            >
              다음 분기 <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {!isCurrentQuarter && (
            <button
              type="button"
              onClick={() => onSelectQuarter(currentQuarter)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" /> 현행 분기
            </button>
          )}
          <span className="text-[11px] font-mono text-slate-500">
            {qRange.startDate} ~ {qRange.endDate} (기준일 {qMid})
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {renderLayerBadge('Ref', quarterSummary.ref)}
          {renderLayerBadge('SAA', quarterSummary.saa)}
          {renderLayerBadge('TAA', quarterSummary.taa)}
          {isFetchingBoundParams && (
            <span className="px-2 py-1 rounded-lg bg-sky-950/60 text-sky-300 border border-sky-700/40 text-[11px]">
              모델 동기화 중...
            </span>
          )}
        </div>
      </div>

      {/* 2개 비교 카드 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="border-sky-500/20">
          <CardHeader
            title={`1층 Ref 기준 포트폴리오 (${quarterSummary.ref.periodLabel})`}
            subtitle={`DB 확정 귀속 · 선진/신흥(${quarterBundle.refPolicy.dmEmSplitRatio.dm}:${quarterBundle.refPolicy.dmEmSplitRatio.em}) · ${bondAssetKey} · 모델 ${quarterSummary.ref.modelLabel ?? '-'}`}
          />
          <CardBody className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center font-mono">
              <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
                <div className="text-[10px] text-slate-400 font-sans">기대수익률</div>
                <div className="text-sm font-bold text-slate-100">
                  {riskComparison.ref.expectedReturnPct}%
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
                <div className="text-[10px] text-slate-400 font-sans">예상 변동성</div>
                <div className="text-sm font-bold text-slate-100">
                  {riskComparison.ref.volatilityPct}%
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
                <div className="text-[10px] text-slate-400 font-sans">주식등가 β_eq</div>
                <div className="text-sm font-bold text-sky-400">
                  {riskComparison.ref.equityEqBetaPct}%
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
                <div className="text-[10px] text-slate-400 font-sans">구성 (선/신/채)</div>
                <div className="text-xs font-bold text-slate-300">
                  {dmPct}/{emPct}/{bondPct}
                </div>
              </div>
            </div>
          </CardBody>
        </Card>

        <Card className="border-slate-800">
          <CardHeader
            title={`계층별 TPA 리스크 프로필 비교 (${selectedQuarterKey})`}
            subtitle="선택 분기의 DB 확정 1층 Ref vs 2층 SAA vs 3층 TAA vs 현재 포트폴리오"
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
                  {
                    name: `1층 Ref (${refEqPct}:${(100 - refEqPct).toFixed(
                      Number.isInteger(100 - refEqPct) ? 0 : 1
                    )} 기준선)`,
                    m: riskComparison.ref,
                  },
                  {
                    name: `2층 SAA (${quarterSummary.saa.periodLabel})`,
                    m: riskComparison.saa,
                  },
                  {
                    name: `3층 TAA (${quarterSummary.taa.periodLabel})`,
                    m: riskComparison.taa,
                  },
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
    </div>
  )
}
