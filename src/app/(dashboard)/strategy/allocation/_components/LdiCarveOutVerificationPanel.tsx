'use client'

import { useMemo } from 'react'
import { Card, CardBody, CardHeader } from '@/components/ui/card'
import { MAJOR_9_ASSETS, Weights9 } from '@/lib/engine/alm-tpa-types'
import {
  computeCarveOutRepaymentPreview,
  ExcludedHtmBondItem,
} from '@/lib/engine/alm-projection'
import { ShieldAlert, ShieldCheck } from 'lucide-react'

interface LdiCarveOutVerificationPanelProps {
  title: string
  targetWeights9: Weights9
  totalAssetsKrw: number
  currentBufferKrw: number
  targetBufferKrw: number
  finalMaturityDebtKrw: number
  glideAlphaPct: number
  carveOutEnabled: boolean
  nearestMaturityMonths?: number | null
  excludedHtmBonds?: ExcludedHtmBondItem[]
  unitMode: 'won' | 'man'
}

export function LdiCarveOutVerificationPanel({
  title,
  targetWeights9,
  totalAssetsKrw,
  currentBufferKrw,
  targetBufferKrw,
  finalMaturityDebtKrw,
  glideAlphaPct,
  carveOutEnabled,
  nearestMaturityMonths = 24,
  excludedHtmBonds = [],
  unitMode,
}: LdiCarveOutVerificationPanelProps) {
  const fmtMoney = (val: number) => {
    if (unitMode === 'man') return `${Math.round(val / 10_000).toLocaleString('ko-KR')}만`
    return `${Math.round(val).toLocaleString('ko-KR')}원`
  }

  const preview = useMemo(
    () =>
      computeCarveOutRepaymentPreview({
        targetWeights9,
        totalAssetsKrw,
        targetBufferKrw,
        finalMaturityDebtKrw,
        carveOutEnabled,
        nearestMaturityMonths,
      }),
    [
      targetWeights9,
      totalAssetsKrw,
      targetBufferKrw,
      finalMaturityDebtKrw,
      carveOutEnabled,
      nearestMaturityMonths,
    ]
  )

  if (finalMaturityDebtKrw <= 0) return null

  const targetSharePct =
    totalAssetsKrw > 0 ? Number(((targetBufferKrw / totalAssetsKrw) * 100).toFixed(2)) : 0
  const finalSharePct =
    totalAssetsKrw > 0 ? Number(((finalMaturityDebtKrw / totalAssetsKrw) * 100).toFixed(2)) : 0
  const bufferMet = currentBufferKrw >= targetBufferKrw
  const afterExcluded = excludedHtmBonds.filter((b) => b.reason === 'after_debt_maturity')
  const missingExcluded = excludedHtmBonds.filter((b) => b.reason === 'missing_maturity_date')
  const afterExcludedAmt = afterExcluded.reduce((a, b) => a + b.amountKrw, 0)
  const missingExcludedAmt = missingExcluded.reduce((a, b) => a + b.amountKrw, 0)

  return (
    <Card className="border-sky-500/20">
      <CardHeader
        title={`LDI 부채버퍼 · 상환 전후 비중 검증 패널 (${title})`}
        subtitle={
          carveOutEnabled
            ? `Carve-Out ON: 순수 투자자산 A_inv(${fmtMoney(
                preview.invTargetTotalKrw
              )}) 100% 기준을 유지하고 만기부채 목표 B_target(${fmtMoney(
                targetBufferKrw
              )})을 별도 격리하여 상환 직후 비중 변동 0.0%p를 보장합니다`
            : `Carve-Out OFF: 총자산 통합 모드 — 만기 상환(${fmtMoney(
                finalMaturityDebtKrw
              )}) 직후 안전자산 축소 및 위험자산 비중 상승 충격을 시뮬레이션합니다`
        }
        action={
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${
              bufferMet
                ? 'bg-emerald-950/50 text-emerald-300 border-emerald-700/40'
                : 'bg-amber-950/50 text-amber-300 border-amber-700/40'
            }`}
          >
            {bufferMet ? <ShieldCheck className="w-3.5 h-3.5" /> : <ShieldAlert className="w-3.5 h-3.5" />}
            {bufferMet
              ? `원화 버퍼 충족 (${fmtMoney(currentBufferKrw)} / ${fmtMoney(targetBufferKrw)})`
              : `원화 버퍼 부족 (${fmtMoney(currentBufferKrw)} / ${fmtMoney(targetBufferKrw)})`}
          </span>
        }
      />
      <CardBody className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs font-mono">
          <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
            <div className="text-[11px] text-slate-400 font-sans">현재 비연금 원화 버퍼 (B_cur)</div>
            <div className="text-base font-bold text-slate-100 mt-0.5">{fmtMoney(currentBufferKrw)}</div>
            {(afterExcluded.length > 0 || missingExcluded.length > 0) && (
              <div className="text-[10px] font-sans mt-1 space-y-0.5">
                {afterExcluded.length > 0 && (
                  <div className="text-slate-400">
                    만기초과 제외 {afterExcluded.length}건 · {fmtMoney(afterExcludedAmt)} (A_inv 유지)
                  </div>
                )}
                {missingExcluded.length > 0 && (
                  <div className="text-amber-400">
                    만기미등록 제외 {missingExcluded.length}건 · {fmtMoney(missingExcludedAmt)}
                  </div>
                )}
              </div>
            )}
          </div>
          <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
            <div className="text-[11px] text-slate-400 font-sans">
              당시점 격리 목표 (B_target · α={glideAlphaPct}%)
            </div>
            <div className="text-base font-bold text-sky-300 mt-0.5">
              {fmtMoney(targetBufferKrw)}{' '}
              <span className="text-xs text-slate-400 font-normal">({targetSharePct}%)</span>
            </div>
          </div>
          <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
            <div className="text-[11px] text-slate-400 font-sans">최종 만기부채 원금 (F_debt)</div>
            <div className="text-base font-bold text-amber-300 mt-0.5">
              {fmtMoney(finalMaturityDebtKrw)}{' '}
              <span className="text-xs text-slate-400 font-normal">({finalSharePct}%)</span>
            </div>
          </div>
        </div>

        <div className="overflow-auto">
          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 whitespace-nowrap">
                <th className="py-2 px-3">9대 전략자산군</th>
                <th className="py-2 px-3 text-right text-sky-300">순수 투자자산(A_inv) 목표</th>
                <th className="py-2 px-3 text-right">총자산(A) 합산 비중</th>
                <th className="py-2 px-3 text-right text-emerald-300">만기 상환 직후 예상 비중</th>
                <th className="py-2 px-3 text-right">상환 전후 변동</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono whitespace-nowrap">
              {preview.rows.map((row) => {
                const meta = MAJOR_9_ASSETS.find((m) => m.key === row.key)
                const isDriftZero = Math.abs(row.deltaPostRepayPct) < 0.05
                return (
                  <tr key={row.key} className="hover:bg-slate-800/30">
                    <td className="py-1.5 px-3 font-sans text-slate-200 font-medium">
                      {meta?.label ?? row.key}
                    </td>
                    <td className="py-1.5 px-3 text-right text-sky-300 font-bold">
                      {row.invTargetPct.toFixed(2)}%
                    </td>
                    <td className="py-1.5 px-3 text-right text-slate-300">
                      {row.totalAssetPct.toFixed(2)}%
                    </td>
                    <td className="py-1.5 px-3 text-right text-emerald-300 font-bold">
                      {row.postRepayPct.toFixed(2)}%
                    </td>
                    <td
                      className={`py-1.5 px-3 text-right font-semibold ${
                        isDriftZero ? 'text-emerald-400' : 'text-amber-300'
                      }`}
                    >
                      {row.deltaPostRepayPct > 0 ? '+' : ''}
                      {row.deltaPostRepayPct.toFixed(2)}%p
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </CardBody>
    </Card>
  )
}
