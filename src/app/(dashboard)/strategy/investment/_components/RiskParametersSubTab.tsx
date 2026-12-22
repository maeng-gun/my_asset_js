'use client'

import { useMemo, useState } from 'react'
import { useInvestmentUiStore } from '@/lib/stores/navigation-state'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Card, CardBody, CardHeader } from '@/components/ui/card'
import {
  getParameterSetDetail,
  getParameterSets,
  getRiskFactors,
  ParameterValueUpdateItem,
  toggleRiskFactorActive,
  updateParameterValues,
  upsertRiskFactor,
} from '@/lib/actions/db'
import {
  FACTOR_PILLAR_META,
  FactorPillarCode,
  RiskFactorRow,
} from '@/lib/engine/alm-tpa-types'
import { ParameterSetRow, ParameterValueRow } from '@/lib/engine/parameter-types'
import { toast } from 'sonner'
import { Plus, Save, Shield, Sliders } from 'lucide-react'

const GUARDRAIL_KEYS_1 = [
  { key: 'te_warn_pct', label: '추적오차 TE 경보(%)', step: '0.1' },
  { key: 'rc_ratio_warn', label: 'RC/W 편중 경보(배)', step: '0.1' },
  { key: 'rc_min_weight_pct', label: 'RC 점검 최소비중(%)', step: '0.5' },
] as const

const GUARDRAIL_KEYS_2 = [
  { key: 'satellite_max_pct', label: 'Satellite 상한(%)', step: '0.5' },
  { key: 'single_cluster_max_pct', label: '단일 클러스터 상한(레거시/폴백 %)', step: '0.5' },
  { key: 'individual_stock_total_max_pct', label: '개별주 합산 상한(%)', step: '0.5' },
  { key: 'single_stock_max_pct', label: '단일 개별주 상한(%)', step: '0.5' },
] as const

export function RiskParametersSubTab() {
  const queryClient = useQueryClient()

  const { data: parameterSets = [] } = useQuery({
    queryKey: ['parameter-sets', 'SAA'],
    queryFn: async () => (await getParameterSets('SAA')) as ParameterSetRow[],
  })

  const activeSet = useMemo(
    () => parameterSets.find((s) => s.status === 'active') ?? parameterSets[0] ?? null,
    [parameterSets]
  )
  const [investmentUi, setInvestmentUi] = useInvestmentUiStore()
  const selectedSetId = investmentUi.riskParamSetId
  const setSelectedSetId = (id: number | null) => setInvestmentUi({ riskParamSetId: id })
  const targetSetId = selectedSetId ?? activeSet?.id ?? null

  const { data: setDetail } = useQuery({
    queryKey: ['parameter-set-detail', targetSetId],
    queryFn: async () =>
      targetSetId ? await getParameterSetDetail(targetSetId) : null,
    enabled: targetSetId !== null,
  })

  const [guardrailOverrides, setGuardrailOverrides] = useState<Record<string, number>>({})
  const [isSavingGuardrails, setIsSavingGuardrails] = useState(false)

  const guardrailDrafts = useMemo(() => {
    const base: Record<string, number> = {}
    if (setDetail?.values) {
      for (const v of setDetail.values as ParameterValueRow[]) {
        if (v.param_group === 'guardrails') {
          base[v.param_key] = Number(v.value_json ?? 0)
        }
      }
    }
    return { ...base, ...guardrailOverrides }
  }, [setDetail, guardrailOverrides])

  const handleSaveGuardrails = async () => {
    if (!targetSetId) return
    setIsSavingGuardrails(true)
    try {
      const allKeys = [...GUARDRAIL_KEYS_1, ...GUARDRAIL_KEYS_2].map((g) => g.key)
      const items: ParameterValueUpdateItem[] = allKeys.map((key) => ({
        param_group: 'guardrails',
        param_key: key,
        asset_scope: '_GLOBAL',
        value_json: Number(guardrailDrafts[key] ?? 0),
        source_type: 'manual',
      }))
      await updateParameterValues(targetSetId, items)
      setGuardrailOverrides({})
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['active-parameter-bundle'] }),
        queryClient.invalidateQueries({ queryKey: ['parameter-sets'] }),
        queryClient.invalidateQueries({ queryKey: ['parameter-set-detail', targetSetId] }),
      ])
      toast.success('전사 리스크 가드레일 7개 항목을 저장했습니다.')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '가드레일 저장 실패')
    } finally {
      setIsSavingGuardrails(false)
    }
  }

  // Standard Risk Factors Master Management
  const { data: riskFactors = [] } = useQuery({
    queryKey: ['risk-factors', 'all'],
    queryFn: async () => await getRiskFactors(true),
  })

  const [factorOverrides, setFactorOverrides] = useState<Record<string, RiskFactorRow>>({})
  const [savingFactorCode, setSavingFactorCode] = useState<string | null>(null)

  const factorDrafts = useMemo(() => {
    const base: Record<string, RiskFactorRow> = {}
    for (const rf of riskFactors) {
      base[rf.factor_code] = { ...rf }
    }
    return { ...base, ...factorOverrides }
  }, [riskFactors, factorOverrides])

  const [newFactor, setNewFactor] = useState<{
    factor_code: string
    display_name: string
    pillar_code: FactorPillarCode
    cap_pct: string
    sort_order: number
    color_hex: string
    description: string
  }>({
    factor_code: '',
    display_name: '',
    pillar_code: 'tech_innovation',
    cap_pct: '15',
    sort_order: 160,
    color_hex: '#38bdf8',
    description: '',
  })
  const [isAddingFactor, setIsAddingFactor] = useState(false)

  const handleSaveFactor = async (code: string) => {
    const draft = factorDrafts[code]
    if (!draft) return
    setSavingFactorCode(code)
    try {
      await upsertRiskFactor({
        factor_code: draft.factor_code,
        display_name: draft.display_name,
        pillar_code: draft.pillar_code,
        cap_pct: draft.cap_pct,
        sort_order: draft.sort_order,
        color_hex: draft.color_hex,
        description: draft.description,
        is_active: draft.is_active,
      })
      setFactorOverrides((prev) => {
        const next = { ...prev }
        delete next[code]
        return next
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['risk-factors'] }),
        queryClient.invalidateQueries({ queryKey: ['active-parameter-bundle'] }),
      ])
      toast.success(`${draft.display_name} 팩터 설정을 저장했습니다.`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '팩터 저장 실패')
    } finally {
      setSavingFactorCode(null)
    }
  }

  const handleToggleFactorActive = async (rf: RiskFactorRow) => {
    try {
      await toggleRiskFactorActive(rf.factor_code, !rf.is_active)
      await queryClient.invalidateQueries({ queryKey: ['risk-factors'] })
      toast.success(`${rf.display_name} 상태가 변경되었습니다.`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '상태 변경 실패')
    }
  }

  const handleAddNewFactor = async () => {
    if (!newFactor.factor_code.trim() || !newFactor.display_name.trim()) {
      toast.error('팩터 코드와 표시 이름을 입력하세요.')
      return
    }
    setIsAddingFactor(true)
    try {
      await upsertRiskFactor({
        factor_code: newFactor.factor_code.trim(),
        display_name: newFactor.display_name.trim(),
        pillar_code: newFactor.pillar_code,
        cap_pct: newFactor.cap_pct === '' ? null : Number(newFactor.cap_pct),
        sort_order: Number(newFactor.sort_order) || 160,
        color_hex: newFactor.color_hex || '#38bdf8',
        description: newFactor.description || null,
        is_active: true,
      })
      await queryClient.invalidateQueries({ queryKey: ['risk-factors'] })
      setNewFactor({
        factor_code: '',
        display_name: '',
        pillar_code: 'tech_innovation',
        cap_pct: '15',
        sort_order: 160,
        color_hex: '#38bdf8',
        description: '',
      })
      toast.success('신규 표준 리스크 팩터가 추가되었습니다.')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '팩터 추가 실패')
    } finally {
      setIsAddingFactor(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* 1. TPA · Core-Satellite 전사 리스크 가드레일 (7개) */}
      <Card>
        <CardHeader
          title={
            <span className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-emerald-400" />
              TPA · Core-Satellite 전사 리스크 가드레일 (7개)
            </span>
          }
          subtitle="배분전략 (1. Ref·공통 / 2. SAA 파라미터)과 연동되는 전사 리스크 통제 파라미터 (활성 세트 직접 편집 가능)"
          action={
            <div className="flex items-center gap-2 text-xs">
              <select
                value={targetSetId ?? ''}
                onChange={(e) => setSelectedSetId(Number(e.target.value))}
                className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-slate-200"
              >
                {parameterSets.map((s) => (
                  <option key={s.id} value={s.id}>
                    [{s.status}] {s.version_label}
                  </option>
                ))}
              </select>
              <button
                onClick={handleSaveGuardrails}
                disabled={isSavingGuardrails || !targetSetId}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {isSavingGuardrails ? '저장 중...' : '가드레일 저장'}
              </button>
            </div>
          }
        />
        <CardBody className="space-y-4 text-xs">
          <div className="space-y-2">
            <div className="text-[11px] font-semibold text-slate-300">
              ① TPA 포트폴리오 리스크 경보 (3개)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {GUARDRAIL_KEYS_1.map((g) => (
                <div key={g.key} className="p-3 rounded-xl bg-slate-950/60 border border-slate-800">
                  <div className="text-slate-400 mb-1.5">{g.label}</div>
                  <input
                    type="number"
                    step={g.step}
                    value={guardrailDrafts[g.key] ?? 0}
                    onChange={(e) =>
                      setGuardrailOverrides((prev) => ({
                        ...prev,
                        [g.key]: parseFloat(e.target.value) || 0,
                      }))
                    }
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 font-mono text-slate-100"
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-2 pt-3 border-t border-slate-800/70">
            <div className="text-[11px] font-semibold text-slate-300">
              ② Core-Satellite · 종목 집중도 상한 (4개)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {GUARDRAIL_KEYS_2.map((g) => (
                <div key={g.key} className="p-3 rounded-xl bg-slate-950/60 border border-slate-800">
                  <div className="text-slate-400 mb-1.5">{g.label}</div>
                  <input
                    type="number"
                    step={g.step}
                    value={guardrailDrafts[g.key] ?? 0}
                    onChange={(e) =>
                      setGuardrailOverrides((prev) => ({
                        ...prev,
                        [g.key]: parseFloat(e.target.value) || 0,
                      }))
                    }
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 font-mono text-slate-100"
                  />
                </div>
              ))}
            </div>
          </div>
        </CardBody>
      </Card>

      {/* 2. 표준 리스크 팩터 마스터 관리 (5대 거시 축 × 15개 팩터) */}
      <Card>
        <CardHeader
          title={
            <span className="flex items-center gap-2">
              <Sliders className="w-4 h-4 text-sky-400" />
              표준 리스크 팩터 마스터 관리 (5대 거시 축 · 개별 Cap)
            </span>
          }
          subtitle="팩터별 개별 상한(cap_pct) 설정 또는 모니터링 전용(상한 없음) 전환"
        />
        <CardBody className="space-y-4">
          <div className="overflow-auto rounded-xl border border-slate-800">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                <tr className="whitespace-nowrap">
                  <th className="py-2.5 px-3">거시 축 (Pillar)</th>
                  <th className="py-2.5 px-3">코드</th>
                  <th className="py-2.5 px-3">표시 이름</th>
                  <th className="py-2.5 px-3">개별 상한 (cap_pct)</th>
                  <th className="py-2.5 px-3">모니터링 전용</th>
                  <th className="py-2.5 px-3">순서</th>
                  <th className="py-2.5 px-3">상태</th>
                  <th className="py-2.5 px-3 text-right">저장</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {riskFactors.map((rf) => {
                  const d = factorDrafts[rf.factor_code] ?? rf
                  const isMonitoringOnly = d.cap_pct === null || d.cap_pct === undefined
                  return (
                    <tr key={rf.factor_code} className="hover:bg-slate-800/30">
                      <td className="py-2 px-3">
                        <span
                          className="inline-block px-2 py-0.5 rounded text-[10px] font-semibold border"
                          style={{
                            borderColor: `${FACTOR_PILLAR_META[d.pillar_code]?.color || '#64748b'}55`,
                            color: FACTOR_PILLAR_META[d.pillar_code]?.color || '#cbd5e1',
                          }}
                        >
                          {FACTOR_PILLAR_META[d.pillar_code]?.label || d.pillar_label}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-400">
                        {rf.factor_code}
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          value={d.display_name}
                          onChange={(e) =>
                            setFactorOverrides((prev) => ({
                              ...prev,
                              [rf.factor_code]: { ...d, display_name: e.target.value },
                            }))
                          }
                          className="w-40 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="number"
                          step="1"
                          min="1"
                          max="100"
                          disabled={isMonitoringOnly}
                          value={isMonitoringOnly ? '' : Number(d.cap_pct)}
                          placeholder="상한 없음"
                          onChange={(e) =>
                            setFactorOverrides((prev) => ({
                              ...prev,
                              [rf.factor_code]: {
                                ...d,
                                cap_pct: e.target.value === '' ? null : parseFloat(e.target.value),
                              },
                            }))
                          }
                          className="w-24 bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-slate-100 disabled:opacity-40"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-300">
                          <input
                            type="checkbox"
                            checked={isMonitoringOnly}
                            onChange={(e) =>
                              setFactorOverrides((prev) => ({
                                ...prev,
                                [rf.factor_code]: {
                                  ...d,
                                  cap_pct: e.target.checked ? null : 20,
                                },
                              }))
                            }
                          />
                          <span>모니터링</span>
                        </label>
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="number"
                          value={d.sort_order}
                          onChange={(e) =>
                            setFactorOverrides((prev) => ({
                              ...prev,
                              [rf.factor_code]: {
                                ...d,
                                sort_order: parseInt(e.target.value, 10) || 100,
                              },
                            }))
                          }
                          className="w-16 bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-slate-200"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <button
                          onClick={() => handleToggleFactorActive(rf)}
                          className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                            rf.is_active
                              ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-700/40'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {rf.is_active ? '활성' : '비활성'}
                        </button>
                      </td>
                      <td className="py-2 px-3 text-right">
                        <button
                          onClick={() => handleSaveFactor(rf.factor_code)}
                          disabled={savingFactorCode === rf.factor_code}
                          className="px-2.5 py-1 rounded bg-sky-600/80 hover:bg-sky-500 text-white font-medium disabled:opacity-50"
                        >
                          {savingFactorCode === rf.factor_code ? '...' : '저장'}
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {/* 신규 표준 팩터 추가 폼 */}
          <div className="p-4 rounded-xl bg-slate-950/60 border border-slate-800 space-y-3 text-xs">
            <div className="font-semibold text-slate-200 flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5 text-emerald-400" /> 신규 표준 리스크 팩터 추가
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
              <input
                type="text"
                placeholder="factor_code (영문 스네이크)"
                value={newFactor.factor_code}
                onChange={(e) => setNewFactor((p) => ({ ...p, factor_code: e.target.value }))}
                className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 font-mono text-slate-100"
              />
              <input
                type="text"
                placeholder="표시 이름 (예: 우주·방산)"
                value={newFactor.display_name}
                onChange={(e) => setNewFactor((p) => ({ ...p, display_name: e.target.value }))}
                className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100"
              />
              <select
                value={newFactor.pillar_code}
                onChange={(e) =>
                  setNewFactor((p) => ({ ...p, pillar_code: e.target.value as FactorPillarCode }))
                }
                className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100"
              >
                {Object.values(FACTOR_PILLAR_META).map((m) => (
                  <option key={m.code} value={m.code}>
                    {m.label}
                  </option>
                ))}
              </select>
              <input
                type="number"
                placeholder="상한 % (빈칸=모니터링)"
                value={newFactor.cap_pct}
                onChange={(e) => setNewFactor((p) => ({ ...p, cap_pct: e.target.value }))}
                className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 font-mono text-slate-100"
              />
              <input
                type="text"
                placeholder="설명 (선택)"
                value={newFactor.description}
                onChange={(e) => setNewFactor((p) => ({ ...p, description: e.target.value }))}
                className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100"
              />
              <button
                onClick={handleAddNewFactor}
                disabled={isAddingFactor}
                className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-50"
              >
                {isAddingFactor ? '추가 중...' : '팩터 추가'}
              </button>
            </div>
          </div>
        </CardBody>
      </Card>
    </div>
  )
}
