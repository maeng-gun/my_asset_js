'use client'

import {
  AlmConfigRow,
  FactorCapBreach,
  LiabilityWithSummary,
  MAJOR_9_KEYS,
  Weights9,
  computeEquityEqBeta,
} from '@/lib/engine/alm-tpa-types'
import type { AllocationParameterBundle } from '@/lib/engine/parameter-types'
import type { ExcludedHtmBondItem } from '@/lib/engine/alm-projection'
import { ShieldAlert, ShieldCheck, Landmark, Activity, Layers } from 'lucide-react'

interface SatelliteSummary {
  satellitePct: number
  maxClusterName: string
  maxClusterPct: number
  maxFactorName?: string
  maxFactorPct?: number
  maxFactorCapPct?: number | null
  factorCapBreaches?: FactorCapBreach[]
  individualStockPct: number
  maxSingleStockName: string
  maxSingleStockPct: number
}

interface AlmTpaBannerProps {
  currentTotalEval: number
  almConfig: AlmConfigRow | null
  liabilities?: LiabilityWithSummary[]
  currentWeights: Weights9
  refWeights: Weights9
  saaWeights: Weights9
  taaWeights: Weights9
  asOfDate?: string
  nonPensionDebtBufferKrw: number
  targetBufferKrw?: number
  carvedBufferKrw?: number
  finalMaturityDebtKrw?: number
  glideAlphaPct?: number
  carveOutEnabled?: boolean
  excludedHtmBonds?: ExcludedHtmBondItem[]
  totalExcludedHtmBondKrw?: number
  satelliteSummary: SatelliteSummary
  unitMode: 'won' | 'man'
  activeParams: AllocationParameterBundle
  activePeriodSummary?: {
    refLabel?: string
    refModel?: string
    saaLabel?: string
    saaModel?: string
    taaLabel?: string
    taaModel?: string
  }
}

export function AlmTpaBanner({
  currentTotalEval,
  almConfig,
  liabilities = [],
  currentWeights,
  refWeights,
  saaWeights,
  taaWeights,
  asOfDate,
  nonPensionDebtBufferKrw,
  targetBufferKrw,
  carvedBufferKrw,
  finalMaturityDebtKrw,
  glideAlphaPct = 0,
  carveOutEnabled = true,
  excludedHtmBonds = [],
  totalExcludedHtmBondKrw = 0,
  satelliteSummary,
  unitMode,
  activeParams,
  activePeriodSummary,
}: AlmTpaBannerProps) {
  void almConfig
  const fmtMoney = (val: number) => {
    if (unitMode === 'man') {
      return `${Math.round(val / 10_000).toLocaleString('ko-KR')}만`
    }
    return `${Math.round(val).toLocaleString('ko-KR')}원`
  }

  const longTermDebt = liabilities
    .filter((l) => !l.repay_at_maturity && (Number(l.current_principal_krw) || 0) > 0)
    .reduce((acc, l) => acc + (Number(l.current_principal_krw) || 0), 0)
  const allMaturityDebt = liabilities
    .filter((l) => l.repay_at_maturity && (Number(l.current_principal_krw) || 0) > 0)
    .reduce((acc, l) => acc + (Number(l.current_principal_krw) || 0), 0)
  const maturityDebts = liabilities.filter(
    (l) =>
      l.repay_at_maturity &&
      l.non_pension_only &&
      (Number(l.current_principal_krw) || 0) > 0
  )
  const fDebt =
    finalMaturityDebtKrw ??
    maturityDebts.reduce((acc, l) => acc + (Number(l.current_principal_krw) || 0), 0)
  const bTarget = targetBufferKrw ?? fDebt
  const bCarved =
    carvedBufferKrw ?? (carveOutEnabled ? Math.min(nonPensionDebtBufferKrw, bTarget) : 0)
  const hasMaturityBuffer = fDebt > 0

  const netWorth = currentTotalEval - (longTermDebt + allMaturityDebt)
  const pureInvestmentAssets = Math.max(0, currentTotalEval - bCarved)
  const leverageRatio = netWorth > 0 ? pureInvestmentAssets / netWorth : 0

  const bufferRatioPct =
    bTarget > 0 ? Math.min(100, (nonPensionDebtBufferKrw / bTarget) * 100) : 100
  const bufferGapKrw = nonPensionDebtBufferKrw - bTarget
  const fDebtRatioPct = currentTotalEval > 0 ? (fDebt / currentTotalEval) * 100 : 0
  const bTargetRatioPct = currentTotalEval > 0 ? (bTarget / currentTotalEval) * 100 : 0

  const afterMaturityExcluded = excludedHtmBonds.filter((b) => b.reason === 'after_debt_maturity')
  const missingMaturityExcluded = excludedHtmBonds.filter(
    (b) => b.reason === 'missing_maturity_date'
  )
  const afterExcludedAmt = afterMaturityExcluded.reduce((a, b) => a + b.amountKrw, 0)
  const missingExcludedAmt = missingMaturityExcluded.reduce((a, b) => a + b.amountKrw, 0)
  void totalExcludedHtmBondKrw

  const curBeta = computeEquityEqBeta(currentWeights, activeParams.betaEqMap)
  const saaBeta = computeEquityEqBeta(saaWeights, activeParams.betaEqMap)
  const taaBeta = computeEquityEqBeta(taaWeights, activeParams.betaEqMap)
  const refBeta = computeEquityEqBeta(refWeights, activeParams.betaEqMap)

  const refEqPct = Number(((refWeights.선진국주식 ?? 0) + (refWeights.신흥국주식 ?? 0)).toFixed(1))
  const saaTol = activeParams.guardrails.saaBetaTolPct
  const taaTol = activeParams.guardrails.taaBetaTolPct
  const satMax = activeParams.guardrails.satelliteMaxPct
  const clusterMax = activeParams.guardrails.singleClusterMaxPct

  const satOver = satelliteSummary.satellitePct > satMax
  const breaches = satelliteSummary.factorCapBreaches ?? []
  const factorOver = breaches.length > 0 || (satelliteSummary.factorCapBreaches === undefined && satelliteSummary.maxClusterPct > clusterMax)
  const displayFactorName = satelliteSummary.maxFactorName || satelliteSummary.maxClusterName || '-'
  const displayFactorPct = satelliteSummary.maxFactorPct ?? satelliteSummary.maxClusterPct
  const displayFactorCap = satelliteSummary.maxFactorCapPct !== undefined ? satelliteSummary.maxFactorCapPct : clusterMax

  // Verify 9-asset sum
  const taaSum = MAJOR_9_KEYS.reduce((a, k) => a + (taaWeights[k] || 0), 0)

  return (
    <div
      className={`grid grid-cols-1 md:grid-cols-2 ${
        hasMaturityBuffer ? 'xl:grid-cols-4' : 'xl:grid-cols-3'
      } gap-3`}
    >
      {/* 1. 0층 가계 ALM 대차대조표 */}
      <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-1.5">
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span className="flex items-center gap-1.5 font-medium text-sky-300">
            <Landmark className="w-3.5 h-3.5" />
            0층 가계 ALM 대차대조표
          </span>
          <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-sky-950/60 text-sky-300 border border-sky-700/40">
            L = A_inv/NW {leverageRatio.toFixed(2)}x
          </span>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <div className="text-lg font-bold font-mono text-slate-100">
            순자본(NW) {fmtMoney(netWorth)}
          </div>
          <div className="text-[11px] font-mono text-slate-400 text-right">
            A {fmtMoney(currentTotalEval)} · A_inv {fmtMoney(pureInvestmentAssets)}
          </div>
        </div>
        <div className="text-[11px] text-slate-400 flex items-center justify-between">
          <span>장기차입 {fmtMoney(longTermDebt)}</span>
          <span>
            {allMaturityDebt > 0
              ? `만기상환 ${fmtMoney(allMaturityDebt)}`
              : `비연금 원화 버퍼 ${fmtMoney(nonPensionDebtBufferKrw)}`}
          </span>
        </div>
      </div>

      {/* 2. 조건부: 비연금 원화 만기부채 버퍼 (해당 부채가 존재할 때만 표시) */}
      {hasMaturityBuffer && (
        <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-300">
              비연금 원화 만기부채 버퍼 ({maturityDebts.length}건)
            </span>
            {bufferGapKrw >= 0 ? (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
                <ShieldCheck className="w-3.5 h-3.5" /> 목표 충족
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-400">
                <ShieldAlert className="w-3.5 h-3.5" /> {fmtMoney(Math.abs(bufferGapKrw))} 부족
              </span>
            )}
          </div>
          <div className="flex items-baseline justify-between font-mono">
            <span className="text-lg font-bold text-slate-100">
              {fmtMoney(nonPensionDebtBufferKrw)}
            </span>
            <span className="text-[11px] text-slate-400">
              목표 B_target {fmtMoney(bTarget)} (α {glideAlphaPct}%)
            </span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
            <div
              className={`h-full transition-all ${
                bufferGapKrw >= 0 ? 'bg-emerald-500' : 'bg-amber-500'
              }`}
              style={{ width: `${Math.max(4, bufferRatioPct)}%` }}
            />
          </div>
          <div className="text-[10px] text-slate-500 font-mono truncate">
            최종 F_debt {fmtMoney(fDebt)} (총자산 대비 {fDebtRatioPct.toFixed(1)}%) · 현재 목표 {bTargetRatioPct.toFixed(1)}%
            {afterMaturityExcluded.length > 0 &&
              ` · 만기초과 제외 ${afterMaturityExcluded.length}건(${fmtMoney(afterExcludedAmt)})`}
            {missingMaturityExcluded.length > 0 && (
              <span className="text-amber-400">
                {` · 만기미등록 ${missingMaturityExcluded.length}건(${fmtMoney(missingExcludedAmt)})`}
              </span>
            )}
          </div>
        </div>
      )}

      {/* 3. 1층 Ref 주식등가 펀딩비율 */}
      <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-1.5">
        <div className="flex items-center justify-between text-xs gap-2">
          <span className="flex items-center gap-1.5 font-medium text-emerald-300 truncate">
            <Activity className="w-3.5 h-3.5 shrink-0" />
            1층 Ref 주식등가 펀딩비율 (β_eq)
          </span>
          <span className="text-[11px] text-slate-400 font-mono shrink-0">
            기준 {refBeta.toFixed(2)}% (명목{' '}
            {Number.isInteger(refEqPct) ? refEqPct.toFixed(0) : refEqPct.toFixed(1)}%)
          </span>
        </div>
        <div className="grid grid-cols-3 gap-2 pt-0.5 font-mono text-center">
          <div className="bg-slate-950/70 rounded-lg p-1.5 border border-slate-800">
            <div className="text-[10px] text-slate-500 font-sans">현재</div>
            <div
              className={`text-xs font-bold ${
                Math.abs(curBeta - refBeta) > taaTol ? 'text-amber-400' : 'text-slate-200'
              }`}
            >
              {curBeta.toFixed(2)}%
            </div>
          </div>
          <div className="bg-slate-950/70 rounded-lg p-1.5 border border-slate-800">
            <div className="text-[10px] text-slate-500 font-sans">
              SAA ({refBeta.toFixed(1)}±{saaTol})
            </div>
            <div
              className={`text-xs font-bold ${
                Math.abs(saaBeta - refBeta) > saaTol ? 'text-amber-400' : 'text-sky-400'
              }`}
            >
              {saaBeta.toFixed(2)}%
            </div>
          </div>
          <div className="bg-slate-950/70 rounded-lg p-1.5 border border-slate-800">
            <div className="text-[10px] text-slate-500 font-sans">
              TAA ({refBeta.toFixed(1)}±{taaTol})
            </div>
            <div
              className={`text-xs font-bold ${
                Math.abs(taaBeta - refBeta) > taaTol ? 'text-rose-400' : 'text-emerald-400'
              }`}
            >
              {taaBeta.toFixed(2)}%
            </div>
          </div>
        </div>
        <div className="text-[10px] text-slate-500 flex items-center justify-between gap-2 font-mono">
          <span
            className="truncate text-sky-400/90"
            title={
              activePeriodSummary
                ? `Ref ${activePeriodSummary.refLabel ?? '-'} (${activePeriodSummary.refModel ?? '-'}) · SAA ${activePeriodSummary.saaLabel ?? '-'} (${activePeriodSummary.saaModel ?? '-'}) · TAA ${activePeriodSummary.taaLabel ?? '-'} (${activePeriodSummary.taaModel ?? '-'})`
                : undefined
            }
          >
            {asOfDate ? `현 상태 (${asOfDate}) · ` : ''}
            {activePeriodSummary
              ? `Ref ${activePeriodSummary.refLabel ?? '-'} · SAA ${activePeriodSummary.saaLabel ?? '-'} · TAA ${activePeriodSummary.taaLabel ?? '-'}`
              : ''}
          </span>
          <span className="shrink-0">TAA 합계 {taaSum.toFixed(2)}%</span>
        </div>
      </div>

      {/* 4. 리스크 가드레일 위성/팩터 하드캡 */}
      <div className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="flex items-center gap-1.5 font-medium text-purple-300">
            <Layers className="w-3.5 h-3.5" />
            리스크 가드레일 위성·팩터 캡
          </span>
          <span
            className={`text-[11px] font-semibold px-2 py-0.5 rounded ${
              satOver || factorOver
                ? 'bg-rose-950/60 text-rose-300 border border-rose-700/40'
                : 'bg-emerald-950/60 text-emerald-300 border border-emerald-700/40'
            }`}
          >
            {satOver
              ? '위성 초과'
              : breaches.length > 0
              ? `팩터 초과 ${breaches.length}건`
              : factorOver
              ? '팩터 초과'
              : '캡 정상'}
          </span>
        </div>
        <div className="flex items-baseline justify-between font-mono">
          <span className={`text-lg font-bold ${satOver ? 'text-rose-400' : 'text-emerald-400'}`}>
            Satellite {satelliteSummary.satellitePct.toFixed(1)}%
          </span>
          <span className="text-[11px] text-slate-400">상한 ≤ {satMax.toFixed(1)}%</span>
        </div>
        <div className="text-[11px] text-slate-400 flex items-center justify-between truncate gap-2">
          <span className="truncate" title={displayFactorName}>
            최대팩터: {displayFactorName} ({displayFactorPct.toFixed(1)}%
            {displayFactorCap !== null ? ` / ${displayFactorCap}%` : ''})
          </span>
          <span className="shrink-0 font-mono">
            개별주 {satelliteSummary.individualStockPct.toFixed(1)}%
          </span>
        </div>
      </div>
    </div>
  )
}
