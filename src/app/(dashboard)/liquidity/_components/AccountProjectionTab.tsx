'use client'

import { useState } from 'react'
import { Card, CardBody, CardHeader } from '@/components/ui/card'
import { ALLOCATION_ACCOUNTS } from '@/lib/engine/types'
import { formatKRW } from '@/lib/utils'

interface AccountProjectionTabProps {
  liquidityData?: {
    currentStatus?: Array<Record<string, string | number>>
    totalProjection?: Array<Record<string, string | number>>
    cashProjection?: Array<Record<string, string | number>>
    acctOrder?: string[]
  }
  horizonMonths: 12 | 24 | 36
  setHorizonMonths: (m: 12 | 24 | 36) => void
  isLoading: boolean
}

export function AccountProjectionTab({
  liquidityData,
  horizonMonths,
  setHorizonMonths,
  isLoading,
}: AccountProjectionTabProps) {
  const [unitMode, setUnitMode] = useState<'won' | 'man'>('man')

  const accounts = liquidityData?.acctOrder || [...ALLOCATION_ACCOUNTS]

  const fmtCell = (val: number) => {
    if (val === 0) return '-'
    if (unitMode === 'man') {
      return `${Math.round(val / 10_000).toLocaleString('ko-KR')}만`
    }
    return formatKRW(val)
  }

  return (
    <div className="space-y-6">
      {/* 상단 필터 바 */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-2xl bg-slate-900/90 border border-slate-800 text-xs">
        <div className="flex items-center gap-2">
          <span className="text-slate-400 font-medium">투사 기간:</span>
          <div className="flex items-center bg-slate-950 p-1 rounded-xl border border-slate-800">
            {([12, 24, 36] as const).map((m) => (
              <button
                key={m}
                onClick={() => setHorizonMonths(m)}
                className={`px-3 py-1 rounded-lg font-medium transition ${
                  horizonMonths === m
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {m}개월
              </button>
            ))}
          </div>
          {isLoading && <span className="text-slate-500 animate-pulse">계산 중...</span>}
        </div>

        <div className="flex items-center bg-slate-950 p-1 rounded-xl border border-slate-800">
          <button
            onClick={() => setUnitMode('man')}
            className={`px-3 py-1 rounded-lg font-medium transition ${
              unitMode === 'man'
                ? 'bg-sky-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            만원 단위
          </button>
          <button
            onClick={() => setUnitMode('won')}
            className={`px-3 py-1 rounded-lg font-medium transition ${
              unitMode === 'won'
                ? 'bg-sky-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            원 단위
          </button>
        </div>
      </div>

      {/* 1. 현재 계좌별 총자산 및 현금성자산 현황 */}
      <Card>
        <CardHeader
          title="계좌별 현재 총자산 및 현금성자산 현황"
          subtitle="현재 시점의 11개 계좌별 총자산 및 즉시 가용 현금성 잔액"
        />
        <CardBody className="p-0 overflow-auto">
          <table className="w-full text-xs sm:text-sm text-left border-collapse">
            <thead className="sticky top-0 z-10">
              <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 font-medium whitespace-nowrap">
                <th className="py-3 px-4">구분</th>
                {accounts.map((a) => (
                  <th key={a} className="py-3 px-3 text-right">
                    {a}
                  </th>
                ))}
                <th className="py-3 px-4 text-right font-bold text-slate-100 border-l border-slate-800 bg-slate-900/60">
                  합계
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono">
              {(liquidityData?.currentStatus || []).map((r, i) => (
                <tr key={i} className="hover:bg-slate-800/40 transition">
                  <td className="py-3 px-4 font-sans font-semibold text-slate-200 whitespace-nowrap">
                    {r.구분}
                  </td>
                  {accounts.map((a) => {
                    const val = Number(r[a]) || 0
                    return (
                      <td
                        key={a}
                        className={`py-3 px-3 text-right whitespace-nowrap ${
                          val === 0 ? 'text-slate-600' : 'text-slate-200'
                        }`}
                      >
                        {fmtCell(val)}
                      </td>
                    )
                  })}
                  <td className="py-3 px-4 text-right font-bold text-emerald-400 border-l border-slate-800 bg-slate-900/40 whitespace-nowrap">
                    {fmtCell(Number(r.합계) || 0)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardBody>
      </Card>

      {/* 2. 월별 총자산 시계열 투사 */}
      <Card>
        <CardHeader
          title={`월별 총자산 시계열 투사 (${horizonMonths}개월 · 순수 현금흐름)`}
          subtitle="통합 현금흐름 스케줄의 계좌별 유출입 누적을 반영한 미래 총자산 추이 (투자성과 제외)"
        />
        <CardBody className="p-0 overflow-auto max-h-[420px]">
          <table className="w-full text-xs sm:text-sm text-left border-collapse">
            <thead className="sticky top-0 z-10">
              <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 font-medium whitespace-nowrap">
                <th className="py-3 px-4">거래월</th>
                {accounts.map((a) => (
                  <th key={a} className="py-3 px-3 text-right">
                    {a}
                  </th>
                ))}
                <th className="py-3 px-4 text-right font-bold text-slate-100 border-l border-slate-800 bg-slate-900/60">
                  총자산 합계
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono">
              {(liquidityData?.totalProjection || []).map((r, i) => (
                <tr key={i} className="hover:bg-slate-800/40 transition">
                  <td className="py-2.5 px-4 font-sans font-semibold text-emerald-400 whitespace-nowrap">
                    {r.거래월}
                  </td>
                  {accounts.map((a) => {
                    const val = Number(r[a]) || 0
                    return (
                      <td
                        key={a}
                        className={`py-2.5 px-3 text-right whitespace-nowrap ${
                          val === 0 ? 'text-slate-600' : 'text-slate-200'
                        }`}
                      >
                        {fmtCell(val)}
                      </td>
                    )
                  })}
                  <td className="py-2.5 px-4 text-right font-bold text-emerald-400 border-l border-slate-800 bg-slate-900/40 whitespace-nowrap">
                    {fmtCell(Number(r.합계) || 0)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardBody>
      </Card>

      {/* 3. 월별 가용자금 및 현금성자산 투사 */}
      <Card>
        <CardHeader
          title={`월별 가용자금 및 현금성자산 투사 (${horizonMonths}개월)`}
          subtitle="통합 현금흐름 스케줄 및 만기도래 채권/ELS 자금 유입을 반영한 계좌별 현금 유동성 추이"
        />
        <CardBody className="p-0 overflow-auto max-h-[420px]">
          <table className="w-full text-xs sm:text-sm text-left border-collapse">
            <thead className="sticky top-0 z-10">
              <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 font-medium whitespace-nowrap">
                <th className="py-3 px-4">거래월</th>
                {accounts.map((a) => (
                  <th key={a} className="py-3 px-3 text-right">
                    {a}
                  </th>
                ))}
                <th className="py-3 px-4 text-right font-bold text-slate-100 border-l border-slate-800 bg-slate-900/60">
                  가용자금 합계
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono">
              {(liquidityData?.cashProjection || []).map((r, i) => (
                <tr key={i} className="hover:bg-slate-800/40 transition">
                  <td className="py-2.5 px-4 font-sans font-semibold text-sky-400 whitespace-nowrap">
                    {r.거래월}
                  </td>
                  {accounts.map((a) => {
                    const val = Number(r[a]) || 0
                    return (
                      <td
                        key={a}
                        className={`py-2.5 px-3 text-right whitespace-nowrap ${
                          val === 0 ? 'text-slate-600' : 'text-slate-200'
                        }`}
                      >
                        {fmtCell(val)}
                      </td>
                    )
                  })}
                  <td className="py-2.5 px-4 text-right font-bold text-sky-400 border-l border-slate-800 bg-slate-900/40 whitespace-nowrap">
                    {fmtCell(Number(r.합계) || 0)}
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
