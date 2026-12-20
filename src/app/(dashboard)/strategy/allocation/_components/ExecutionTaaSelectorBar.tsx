'use client'

import { Calendar, Layers, Sliders } from 'lucide-react'
import { AllocationPolicyRow } from '@/lib/engine/alm-tpa-types'
import { ParameterSetRow, formatModelCode } from '@/lib/engine/parameter-types'

export interface ExecutionTaaSelectorProps {
  taaPolicies: AllocationPolicyRow[]
  parameterSets?: ParameterSetRow[]
  selectedTaaId: number | null
  defaultOperationalTaaId: number | null
  selectedTaaLabel: string
  selectedTaaPeriodRange: string
  selectedTaaModelLabel: string | null
  selectedTaaBetaEqPct: number
  isFallbackTaa?: boolean
  overrideCount: number
  overrideCountByTaaKey?: Record<string, number>
  onSelectTaaId: (id: number | null) => void
}

export function ExecutionTaaSelectorBar({
  taaPolicies,
  parameterSets = [],
  selectedTaaId,
  defaultOperationalTaaId,
  selectedTaaLabel,
  selectedTaaPeriodRange,
  selectedTaaModelLabel,
  selectedTaaBetaEqPct,
  isFallbackTaa = false,
  overrideCount,
  overrideCountByTaaKey = {},
  onSelectTaaId,
}: ExecutionTaaSelectorProps) {
  const modelMap = new Map<number, ParameterSetRow>()
  for (const s of parameterSets) modelMap.set(s.id, s)

  const getModelCode = (pol: AllocationPolicyRow): string | null => {
    if (!pol.parameter_set_id) return null
    const found = modelMap.get(pol.parameter_set_id)
    return found ? formatModelCode(found) : `#${pol.parameter_set_id}`
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-slate-900/95 border border-emerald-500/25 text-xs shadow-md">
      <div className="flex flex-wrap items-center gap-2.5">
        <Calendar className="w-4 h-4 text-emerald-400 shrink-0" />
        <span className="font-semibold text-slate-200">
          실행 대상 TAA 기간 선택 (TAA 전용):
        </span>

        {taaPolicies.length > 0 ? (
          <select
            value={selectedTaaId ?? ''}
            onChange={(e) => {
              const id = Number(e.target.value)
              onSelectTaaId(Number.isFinite(id) && id > 0 ? id : null)
            }}
            className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1 text-emerald-300 font-mono font-semibold cursor-pointer"
          >
            {taaPolicies.map((pol) => {
              const polId = pol.id ?? null
              const isDefault = polId !== null && polId === defaultOperationalTaaId
              const mCode = getModelCode(pol)
              const adjCount = polId !== null ? overrideCountByTaaKey[String(polId)] ?? 0 : 0
              return (
                <option key={polId ?? pol.period_label} value={polId ?? ''}>
                  [{pol.period_label}] {pol.start_date} ~ {pol.end_date}
                  {isDefault ? ' (현행)' : ''}
                  {mCode ? ` · ${mCode}` : ''}
                  {adjCount > 0 ? ` · 조정 ${adjCount}건` : ''}
                </option>
              )
            })}
          </select>
        ) : (
          <span className="px-2.5 py-1 rounded-lg bg-amber-950/50 text-amber-300 border border-amber-700/50 font-mono">
            등록된 TAA 기간 없음 · {selectedTaaLabel} 폴백 적용 중
          </span>
        )}

        {isFallbackTaa && taaPolicies.length > 0 && (
          <span className="px-2 py-0.5 rounded-full bg-amber-950/60 text-amber-300 border border-amber-700/50">
            미등록 폴백 기준
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 font-mono">
        <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-300">
          기간 {selectedTaaPeriodRange}
        </span>
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-sky-300">
          <Layers className="w-3 h-3" />
          모델 {selectedTaaModelLabel ?? '-'}
        </span>
        <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-emerald-300 font-bold">
          목표 β_eq {selectedTaaBetaEqPct.toFixed(2)}%
        </span>
        <span
          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border ${
            overrideCount > 0
              ? 'bg-emerald-950/50 text-emerald-300 border-emerald-700/40'
              : 'bg-slate-950 text-slate-400 border-slate-800'
          }`}
        >
          <Sliders className="w-3 h-3" />
          조정 {overrideCount}건
        </span>
      </div>
    </div>
  )
}
