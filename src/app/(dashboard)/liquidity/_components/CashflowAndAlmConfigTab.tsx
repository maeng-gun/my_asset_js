'use client'

import { useState } from 'react'
import {
  useLiquidityUiStore,
  type LiquidityScheduleFormState,
} from '@/lib/stores/navigation-state'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Card, CardBody, CardHeader } from '@/components/ui/card'
import {
  addAlmCashflowSchedule,
  deleteAlmCashflowSchedule,
  saveAlmConfig,
  updateAlmCashflowSchedule,
} from '@/lib/actions/db'
import {
  AlmCadence,
  AlmCashflowScheduleRow,
  AlmConfigRow,
  AlmFlowType,
  AlmGlidePathStage,
  DEFAULT_MATURITY_BUFFER_POLICY,
  LiabilityInterestCadence,
  LiabilityRateType,
  LiabilityWithSummary,
  MaturityBufferCurveType,
  MaturityBufferEnforcePolicy,
  MaturityBufferPolicy,
  normalizeMaturityBufferPolicy,
  resolveGlidePathEquityPct,
} from '@/lib/engine/alm-tpa-types'
import { computeMaturityGlideRatio } from '@/lib/engine/alm-projection'
import { ALLOCATION_ACCOUNTS } from '@/lib/engine/types'
import { formatKRW } from '@/lib/utils'
import { toast } from 'sonner'
import {
  CalendarClock,
  Check,
  Edit2,
  Landmark,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react'

const FLOW_TYPE_LABELS: Record<AlmFlowType, string> = {
  salary_saving: '월급 순저축',
  employer_pension: '회사 퇴직연금',
  personal_pension: '개인연금 납입',
  debt_interest: '차입 이자 유출',
  debt_principal: '원금 상환',
  child_handover: '자녀 승계 유출',
  other_inflow: '기타 입금',
  other_outflow: '기타 출금',
}

const OUTFLOW_TYPES = new Set<AlmFlowType>([
  'debt_interest',
  'debt_principal',
  'child_handover',
  'other_outflow',
])

const CADENCE_LABELS: Record<AlmCadence, string> = {
  monthly: '매월 (monthly)',
  annual: '매년 (annual)',
  annual_jan: '매년 (annual)',
  annual_dec: '매년 (annual)',
  one_off: '일회성 (one_off)',
}

const SELECTABLE_CADENCES: Array<'monthly' | 'annual' | 'one_off'> = [
  'monthly',
  'annual',
  'one_off',
]

const DEFAULT_ALM_CONFIG: AlmConfigRow = {
  id: 'default',
  birth_year: 1985,
  accumulation_end_age: 60,
  pension_start_age: 67,
  max_tolerable_mdd_pct: -30.0,
  liabilities: [
    {
      id: 'parents_loan',
      title: '부모님 차입 투자자금',
      principal_krw: 120_000_000,
      annual_rate_pct: 3.25,
      rate_type: 'floating_deposit',
      start_date: '2024-01-01',
      maturity_date: null,
      repay_at_maturity: false,
      non_pension_only: false,
    },
  ],
  glide_path: [
    {
      stage: '핵심 축적기',
      age_start: 42,
      age_end: 54,
      equity_ref_pct: 75,
      bond_ref_pct: 25,
      annual_step_pct: 0,
    },
    {
      stage: '소득 전환기 (Bond Tent)',
      age_start: 55,
      age_end: 62,
      equity_ref_pct: 60,
      bond_ref_pct: 40,
      annual_step_pct: -2,
    },
    {
      stage: '은퇴 인출기',
      age_start: 63,
      age_end: 90,
      equity_ref_pct: 57.5,
      bond_ref_pct: 42.5,
      annual_step_pct: 0,
    },
  ],
  tax_offsets: {
    spouse_external_pension_insurance_krw: 3_600_000,
    pension_tax_credit_limit_krw: 9_000_000,
  },
  maturity_buffer_policy: DEFAULT_MATURITY_BUFFER_POLICY,
}

interface ScheduleFormState {
  id: number | null
  title: string
  account: string
  flow_type: AlmFlowType
  cadence: AlmCadence
  direction: 'inflow' | 'outflow'
  amount_abs_krw: number
  growth_rate_pct: number
  start_date: string
  end_date: string
  is_active: boolean
  note: string
}

const TODAY_STR = new Date().toISOString().slice(0, 10)

const EMPTY_SCHEDULE_FORM: ScheduleFormState = {
  id: null,
  title: '',
  account: '한투',
  flow_type: 'other_inflow',
  cadence: 'one_off',
  direction: 'inflow',
  amount_abs_krw: 0,
  growth_rate_pct: 0,
  start_date: TODAY_STR,
  end_date: TODAY_STR,
  is_active: true,
  note: '',
}

interface CashflowAndAlmConfigTabProps {
  almConfig: AlmConfigRow | null
  liabilities: LiabilityWithSummary[]
  schedules: AlmCashflowScheduleRow[]
  maturityList: Array<{
    계좌: string
    종목명: string
    종목코드: string
    평가금액: number
    만기일: string
  }>
  nonPensionMortgageAccounts?: string[]
}

export function CashflowAndAlmConfigTab({
  almConfig,
  liabilities,
  schedules,
  maturityList,
  nonPensionMortgageAccounts = [],
}: CashflowAndAlmConfigTabProps) {
  const queryClient = useQueryClient()
  const [configDraft, setConfigDraft] = useState<AlmConfigRow | null>(null)
  const activeConfig = configDraft ?? almConfig ?? DEFAULT_ALM_CONFIG

  const [liquidityUi, setLiquidityUi] = useLiquidityUiStore()
  const schedForm = liquidityUi.schedForm as unknown as ScheduleFormState
  const setSchedForm = (
    updater: ScheduleFormState | ((prev: ScheduleFormState) => ScheduleFormState)
  ) =>
    setLiquidityUi((prev) => ({
      ...prev,
      schedForm: (typeof updater === 'function'
        ? updater(prev.schedForm as unknown as ScheduleFormState)
        : updater) as unknown as LiquidityScheduleFormState,
    }))
  const schedFilter = liquidityUi.schedFilter
  const setSchedFilter = (f: 'all' | 'recurring' | 'one_off' | 'active') =>
    setLiquidityUi({ schedFilter: f })
  const showRepaidLiabilities = liquidityUi.showRepaidLiabilities
  const setShowRepaidLiabilities = (v: boolean | ((prev: boolean) => boolean)) =>
    setLiquidityUi((prev) => ({
      ...prev,
      showRepaidLiabilities: typeof v === 'function' ? v(prev.showRepaidLiabilities) : v,
    }))
  const [liabDrafts, setLiabDrafts] = useState<Record<number, Partial<LiabilityWithSummary>>>({})

  const invalidateAllCashflowQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['alm-cashflow-schedules'] })
    queryClient.invalidateQueries({ queryKey: ['liquidity-analytics'] })
    queryClient.invalidateQueries({ queryKey: ['liabilities'] })
  }

  // Mutations
  const hasUnsavedAlmChanges =
    Boolean(configDraft) || Object.keys(liabDrafts).length > 0

  const saveConfigMutation = useMutation({
    mutationFn: async () => {
      await saveAlmConfig(activeConfig)

      const dirtyIds = Object.keys(liabDrafts).map((k) => Number(k))
      if (dirtyIds.length > 0) {
        const liabById = new Map(liabilities.map((l) => [l.id, l]))
        await Promise.all(
          dirtyIds.map(async (id) => {
            const base = liabById.get(id)
            if (!base) return
            const merged = { ...base, ...(liabDrafts[id] || {}) }
            const res = await fetch('/api/liabilities', {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                id,
                scope: 'alm',
                ensureCashflowSchedule: false,
                annual_rate_pct: Number(merged.annual_rate_pct) || 0,
                rate_type: merged.rate_type,
                interest_cadence: merged.interest_cadence,
                repay_at_maturity: Boolean(merged.repay_at_maturity),
                non_pension_only: Boolean(merged.non_pension_only),
                interest_account: merged.interest_account || '한투',
              }),
            })
            const json = await res.json()
            if (!res.ok || !json.success) {
              throw new Error(json.error || `부채(${base.title}) ALM 설정 저장 실패`)
            }
          })
        )
      }
      return dirtyIds.length
    },
    onSuccess: (savedLiabCount) => {
      toast.success(
        savedLiabCount > 0
          ? `가계 ALM 마스터 설정 및 부채 ALM 속성(${savedLiabCount}건)이 저장되었습니다.`
          : '가계 ALM 마스터 설정(alm_config)이 저장되었습니다.'
      )
      setConfigDraft(null)
      setLiabDrafts({})
      queryClient.invalidateQueries({ queryKey: ['alm-config'] })
      queryClient.invalidateQueries({ queryKey: ['active-parameter-bundle'] })
      invalidateAllCashflowQueries()
    },
    onError: (err: Error) => toast.error(`ALM 설정 저장 오류: ${err.message}`),
  })

  const saveScheduleMutation = useMutation({
    mutationFn: async () => {
      if (!schedForm.title.trim()) throw new Error('항목명을 입력하세요.')
      if (schedForm.amount_abs_krw <= 0) throw new Error('금액(원)을 0보다 크게 입력하세요.')

      const signedAmt =
        schedForm.direction === 'outflow'
          ? -Math.abs(schedForm.amount_abs_krw)
          : Math.abs(schedForm.amount_abs_krw)

      const isOneOff = schedForm.cadence === 'one_off'
      const payload = {
        title: schedForm.title,
        account: schedForm.account,
        flow_type: schedForm.flow_type,
        cadence: schedForm.cadence,
        amount_krw: signedAmt,
        growth_rate_pct: isOneOff ? 0 : schedForm.growth_rate_pct,
        start_date: schedForm.start_date,
        end_date: isOneOff ? schedForm.start_date : schedForm.end_date || null,
        is_active: schedForm.is_active,
        note: schedForm.note || null,
      }
      if (schedForm.id !== null) {
        await updateAlmCashflowSchedule(schedForm.id, payload)
      } else {
        await addAlmCashflowSchedule(payload)
      }
    },
    onSuccess: () => {
      toast.success(
        schedForm.id !== null
          ? '현금흐름 스케줄이 수정되었습니다.'
          : '새 현금흐름 스케줄이 추가되었습니다.'
      )
      setSchedForm(EMPTY_SCHEDULE_FORM)
      invalidateAllCashflowQueries()
    },
    onError: (err: Error) => toast.error(`스케줄 저장 오류: ${err.message}`),
  })

  const toggleScheduleMutation = useMutation({
    mutationFn: async ({ id, is_active }: { id: number; is_active: boolean }) => {
      await updateAlmCashflowSchedule(id, { is_active })
    },
    onSuccess: () => invalidateAllCashflowQueries(),
  })

  const deleteScheduleMutation = useMutation({
    mutationFn: async (id: number) => {
      await deleteAlmCashflowSchedule(id)
    },
    onSuccess: () => {
      toast.success('현금흐름 스케줄이 삭제되었습니다.')
      if (schedForm.id !== null) setSchedForm(EMPTY_SCHEDULE_FORM)
      invalidateAllCashflowQueries()
    },
    onError: (err: Error) => toast.error(`삭제 오류: ${err.message}`),
  })

  const activeScheduleCountByLiability = new Map<number, number>()
  for (const s of schedules) {
    if (s.liability_id != null && s.is_active) {
      activeScheduleCountByLiability.set(
        s.liability_id,
        (activeScheduleCountByLiability.get(s.liability_id) ?? 0) + 1
      )
    }
  }

  const registerLiabilityCashflowMutation = useMutation({
    mutationFn: async (l: LiabilityWithSummary) => {
      const merged = { ...l, ...(liabDrafts[l.id] || {}) }
      const wasRegistered = (activeScheduleCountByLiability.get(l.id) ?? 0) > 0
      const res = await fetch('/api/liabilities', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: l.id,
          scope: 'alm',
          ensureCashflowSchedule: true,
          annual_rate_pct: Number(merged.annual_rate_pct) || 0,
          rate_type: merged.rate_type,
          interest_cadence: merged.interest_cadence,
          repay_at_maturity: Boolean(merged.repay_at_maturity),
          non_pension_only: Boolean(merged.non_pension_only),
          interest_account: merged.interest_account || '한투',
        }),
      })
      const json = await res.json()
      if (!res.ok || !json.success) {
        throw new Error(json.error || '부채 현금흐름 등록 실패')
      }
      return {
        id: l.id,
        title: l.title,
        wasRegistered,
        autoEnabledRepayAtMaturity: Boolean(json.autoEnabledRepayAtMaturity),
        activeScheduleCount: Number(json.syncResult?.activeScheduleCount ?? 0),
      }
    },
    onSuccess: (res) => {
      if (res.activeScheduleCount === 0) {
        toast.warning(
          `'${res.title}'에 생성할 현금흐름이 없습니다. 연이율(%)을 입력하거나 [부채 관리]에서 만기일을 등록해 주세요.`
        )
      } else if (res.autoEnabledRepayAtMaturity) {
        toast.success(
          `'${res.title}' 만기상환을 자동 활성화하여 현금흐름 스케줄러에 등록했습니다.`
        )
      } else if (res.wasRegistered) {
        toast.success(`'${res.title}' 현금흐름 스케줄이 최신 설정으로 재동기화되었습니다.`)
      } else {
        toast.success(`'${res.title}'이(가) 통합 현금흐름 스케줄러에 등록되었습니다.`)
      }
      setLiabDrafts((prev) => {
        const next = { ...prev }
        delete next[res.id]
        return next
      })
      invalidateAllCashflowQueries()
    },
    onError: (err: Error) => toast.error(err.message),
  })

  const filteredSchedules = schedules.filter((s) => {
    if (schedFilter === 'recurring') return s.cadence !== 'one_off'
    if (schedFilter === 'one_off') return s.cadence === 'one_off'
    if (schedFilter === 'active') return s.is_active
    return true
  })

  const visibleLiabilities = showRepaidLiabilities
    ? liabilities
    : liabilities.filter((l) => l.current_principal_krw > 0)

  const totalMaturityKrw = maturityList.reduce((acc, m) => acc + (Number(m.평가금액) || 0), 0)

  const updateConfigField = <K extends keyof AlmConfigRow>(key: K, val: AlmConfigRow[K]) => {
    setConfigDraft((prev) => ({ ...(prev ?? activeConfig), [key]: val }))
  }

  const bufferPolicy = normalizeMaturityBufferPolicy(activeConfig.maturity_buffer_policy)
  const updateBufferPolicy = (patch: Partial<MaturityBufferPolicy>) => {
    updateConfigField('maturity_buffer_policy', {
      ...bufferPolicy,
      ...patch,
    })
  }

  const maturityBufferPreview = (() => {
    const asOfYm = new Date().toISOString().slice(0, 7)
    const [curY, curM] = asOfYm.split('-').map((n) => parseInt(n, 10) || 0)
    const activeMatDebts = liabilities.filter(
      (l) => l.repay_at_maturity && l.non_pension_only && (Number(l.current_principal_krw) || 0) > 0
    )
    let fDebt = 0
    let bTarget = 0
    for (const d of activeMatDebts) {
      const matDate = (d.maturity_date || `${curY + 3}-12-31`).slice(0, 10)
      const [matY, matM] = matDate.split('-').map((n) => parseInt(n, 10) || 0)
      const monthsRem = Math.max(0, (matY - curY) * 12 + (matM - curM))
      const principal = Math.round(Number(d.current_principal_krw) || 0)
      const alpha = computeMaturityGlideRatio(monthsRem, bufferPolicy)
      fDebt += principal
      bTarget += Math.round(principal * alpha)
    }
    const alphaPct = fDebt > 0 ? Number(((bTarget / fDebt) * 100).toFixed(1)) : 0
    return { count: activeMatDebts.length, fDebt, bTarget, alphaPct }
  })()

  const updateLiabilityDraft = (id: number, patch: Partial<LiabilityWithSummary>) => {
    setLiabDrafts((prev) => ({
      ...prev,
      [id]: { ...(prev[id] || {}), ...patch },
    }))
  }

  return (
    <div className="space-y-6">
      {/* 1. 0층 가계 ALM 마스터 설정 (alm_config CRUD + 만기부채 글라이드패스 옵션) */}
      <Card className="border-sky-500/20">
        <CardHeader
          title={
            <span className="flex items-center gap-2 text-sky-300">
              <Landmark className="w-4 h-4" />
              0층 가계 ALM 마스터 설정 (부채 · 생애주기 · 글라이드패스 · 세무 오프셋)
            </span>
          }
          subtitle="가계 차입 부채 내역, 생애주기 글라이드패스 및 LDI 만기부채 격리 정책을 관리합니다"
          action={
            <div className="flex items-center gap-2">
              {hasUnsavedAlmChanges && (
                <button
                  onClick={() => {
                    setConfigDraft(null)
                    setLiabDrafts({})
                  }}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs bg-slate-800 hover:bg-slate-700 text-slate-300"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> 되돌리기
                </button>
              )}
              <button
                onClick={() => saveConfigMutation.mutate()}
                disabled={saveConfigMutation.isPending}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" /> ALM 설정 DB 저장
              </button>
            </div>
          }
        />
        <CardBody className="space-y-5">
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
            <div>
              <label className="text-slate-400 block mb-1">출생연도</label>
              <input
                type="number"
                value={activeConfig.birth_year}
                onChange={(e) =>
                  updateConfigField('birth_year', parseInt(e.target.value, 10) || 1985)
                }
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg font-mono text-slate-100"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">근로축적 종료(세)</label>
              <input
                type="number"
                value={activeConfig.accumulation_end_age}
                onChange={(e) =>
                  updateConfigField('accumulation_end_age', parseInt(e.target.value, 10) || 60)
                }
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg font-mono text-slate-100"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">연금개시(세)</label>
              <input
                type="number"
                value={activeConfig.pension_start_age}
                onChange={(e) =>
                  updateConfigField('pension_start_age', parseInt(e.target.value, 10) || 67)
                }
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg font-mono text-slate-100"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">최대 감내 MDD(%)</label>
              <input
                type="number"
                step={1}
                value={activeConfig.max_tolerable_mdd_pct}
                onChange={(e) =>
                  updateConfigField('max_tolerable_mdd_pct', parseFloat(e.target.value) || -28)
                }
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg font-mono text-rose-300"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">배우자 외부연금(원/년)</label>
              <input
                type="number"
                step={100_000}
                value={activeConfig.tax_offsets?.spouse_external_pension_insurance_krw ?? 3_600_000}
                onChange={(e) =>
                  updateConfigField('tax_offsets', {
                    ...activeConfig.tax_offsets,
                    spouse_external_pension_insurance_krw: parseInt(e.target.value, 10) || 0,
                  })
                }
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg font-mono text-slate-100"
              />
            </div>
          </div>

          {/* 생애주기 글라이드패스 (1층 Ref 기준) */}
          <div className="space-y-2 pt-2 border-t border-slate-800/80">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                  생애주기 글라이드패스 (1층 Ref 기준 주식:채권 목표)
                </span>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  연령 구간별 1층 Ref 기준 비중을 설정하면 배분전략·성과귀속·30년 ALM 투사가 자동 연동됩니다.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {(() => {
                  const curYear = new Date().getFullYear()
                  const curAge = curYear - (activeConfig.birth_year || 1985)
                  const eqPct = resolveGlidePathEquityPct(curAge, activeConfig) ?? 75
                  return (
                    <span className="px-2.5 py-1 rounded-lg bg-sky-950/60 border border-sky-700/40 font-mono text-[11px] text-sky-300">
                      {curYear}년(만 {curAge}세) Ref 기준: 주식 {eqPct}% / 채권{' '}
                      {Number((100 - eqPct).toFixed(2))}%
                    </span>
                  )
                })()}
                <button
                  type="button"
                  onClick={() => {
                    const existing = activeConfig.glide_path || []
                    const lastEnd = existing.length > 0 ? existing[existing.length - 1].age_end : 41
                    const nextStage: AlmGlidePathStage = {
                      stage: `단계 ${existing.length + 1}`,
                      age_start: lastEnd + 1,
                      age_end: lastEnd + 10,
                      equity_ref_pct: 60,
                      bond_ref_pct: 40,
                      annual_step_pct: 0,
                      note: '',
                    }
                    updateConfigField('glide_path', [...existing, nextStage])
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold"
                >
                  <PlusCircle className="w-3.5 h-3.5 text-emerald-400" /> 단계 추가
                </button>
              </div>
            </div>

            <div className="overflow-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 whitespace-nowrap">
                    <th className="py-2 px-2">단계명</th>
                    <th className="py-2 px-2 text-right">시작(세)</th>
                    <th className="py-2 px-2 text-right">종료(세)</th>
                    <th className="py-2 px-2 text-right">주식 Ref(%)</th>
                    <th className="py-2 px-2 text-right">채권 Ref(%)</th>
                    <th className="py-2 px-2 text-right">연간 체감(%p/년)</th>
                    <th className="py-2 px-2">비고</th>
                    <th className="py-2 px-2 text-center">삭제</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {(activeConfig.glide_path || []).map((st, idx) => {
                    const updateStage = (patch: Partial<AlmGlidePathStage>) => {
                      const next = (activeConfig.glide_path || []).map((row, rIdx) => {
                        if (rIdx !== idx) return row
                        const merged = { ...row, ...patch }
                        merged.bond_ref_pct = Number(
                          Math.max(0, 100 - (Number(merged.equity_ref_pct) || 0)).toFixed(2)
                        )
                        return merged
                      })
                      updateConfigField('glide_path', next)
                    }
                    return (
                      <tr key={idx}>
                        <td className="py-1.5 px-2">
                          <input
                            type="text"
                            value={st.stage}
                            onChange={(e) => updateStage({ stage: e.target.value })}
                            className="w-40 bg-slate-950 border border-slate-800 rounded px-2 py-1 text-slate-100"
                          />
                        </td>
                        <td className="py-1.5 px-2 text-right">
                          <input
                            type="number"
                            value={st.age_start}
                            onChange={(e) =>
                              updateStage({ age_start: parseInt(e.target.value, 10) || 0 })
                            }
                            className="w-16 bg-slate-950 border border-slate-800 rounded px-2 py-1 text-right font-mono text-slate-100"
                          />
                        </td>
                        <td className="py-1.5 px-2 text-right">
                          <input
                            type="number"
                            value={st.age_end}
                            onChange={(e) =>
                              updateStage({ age_end: parseInt(e.target.value, 10) || 0 })
                            }
                            className="w-16 bg-slate-950 border border-slate-800 rounded px-2 py-1 text-right font-mono text-slate-100"
                          />
                        </td>
                        <td className="py-1.5 px-2 text-right">
                          <input
                            type="number"
                            step={0.5}
                            min={0}
                            max={100}
                            value={st.equity_ref_pct}
                            onChange={(e) =>
                              updateStage({
                                equity_ref_pct: Math.max(
                                  0,
                                  Math.min(100, parseFloat(e.target.value) || 0)
                                ),
                              })
                            }
                            className="w-20 bg-slate-950 border border-slate-800 rounded px-2 py-1 text-right font-mono text-sky-300"
                          />
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono text-slate-400">
                          {Number((100 - (Number(st.equity_ref_pct) || 0)).toFixed(1))}%
                        </td>
                        <td className="py-1.5 px-2 text-right">
                          <input
                            type="number"
                            step={0.5}
                            value={st.annual_step_pct}
                            onChange={(e) =>
                              updateStage({ annual_step_pct: parseFloat(e.target.value) || 0 })
                            }
                            className="w-20 bg-slate-950 border border-slate-800 rounded px-2 py-1 text-right font-mono text-amber-300"
                          />
                        </td>
                        <td className="py-1.5 px-2">
                          <input
                            type="text"
                            value={st.note || ''}
                            onChange={(e) => updateStage({ note: e.target.value })}
                            className="w-56 bg-slate-950 border border-slate-800 rounded px-2 py-1 text-slate-300"
                          />
                        </td>
                        <td className="py-1.5 px-2 text-center">
                          <button
                            type="button"
                            onClick={() => {
                              const next = (activeConfig.glide_path || []).filter(
                                (_, rIdx) => rIdx !== idx
                              )
                              updateConfigField('glide_path', next)
                            }}
                            className="p-1 rounded hover:bg-slate-700 text-rose-400"
                            title="단계 삭제"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* 차입 부채 ALM 설정 (원장은 [운용기록] -> 부채 관리에서 관리) */}
          <div className="space-y-2 pt-2 border-t border-slate-800/80">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />
                  가계 차입 부채 ALM 설정 (부채 원장 SSOT 연동)
                </span>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  신규 부채 등록 및 차입·상환 거래 입력은 [운용기록] &gt; 부채 관리 탭에서 진행합니다. 속성 일괄 저장은 상단 &apos;ALM 설정 DB 저장&apos;, 통합 현금흐름 스케줄러 반영은 우측 &apos;등록&apos; 버튼을 사용하세요.
                </p>
              </div>
              <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showRepaidLiabilities}
                  onChange={(e) => setShowRepaidLiabilities(e.target.checked)}
                  className="accent-emerald-500"
                />
                완제 부채 보기
              </label>
            </div>
            <div className="overflow-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 whitespace-nowrap">
                    <th className="py-2 px-2">종목명</th>
                    <th className="py-2 px-2 text-right">잔여원금(원)</th>
                    <th className="py-2 px-2">만기일</th>
                    <th className="py-2 px-2 text-right">연이율(%)</th>
                    <th className="py-2 px-2">금리유형</th>
                    <th className="py-2 px-2">이자주기</th>
                    <th className="py-2 px-2">이자계좌</th>
                    <th className="py-2 px-2 text-center">만기상환</th>
                    <th className="py-2 px-2 text-center">비연금하한</th>
                    <th className="py-2 px-2 text-center">현금흐름</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {visibleLiabilities.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-6 text-center text-slate-500">
                        표시할 차입 부채가 없습니다. [운용기록] &gt; 부채 관리에서 부채 및 차입 거래를 등록하세요.
                      </td>
                    </tr>
                  ) : (
                    visibleLiabilities.map((l) => {
                      const d = { ...l, ...(liabDrafts[l.id] || {}) }
                      const isDirty = Boolean(liabDrafts[l.id])
                      const isRegistered = (activeScheduleCountByLiability.get(l.id) ?? 0) > 0
                      return (
                        <tr key={l.id}>
                          <td className="py-1.5 px-2 font-medium text-slate-100 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span>{l.title}</span>
                              {isRegistered && (
                                <span
                                  className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px] font-semibold"
                                  title="통합 현금흐름 스케줄러에 등록됨"
                                >
                                  등록됨
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-1.5 px-2 text-right font-mono text-rose-300 whitespace-nowrap">
                            {formatKRW(l.current_principal_krw)}
                          </td>
                          <td className="py-1.5 px-2 font-mono text-slate-400 whitespace-nowrap">
                            {l.maturity_date || '무만기'}
                          </td>
                          <td className="py-1.5 px-2">
                            <input
                              type="number"
                              step={0.05}
                              value={d.annual_rate_pct}
                              onChange={(e) =>
                                updateLiabilityDraft(l.id, {
                                  annual_rate_pct: parseFloat(e.target.value) || 0,
                                })
                              }
                              className="w-20 bg-slate-950 border border-slate-800 rounded px-2 py-1 text-right font-mono text-slate-100"
                            />
                          </td>
                          <td className="py-1.5 px-2">
                            <select
                              value={d.rate_type}
                              onChange={(e) =>
                                updateLiabilityDraft(l.id, {
                                  rate_type: e.target.value as LiabilityRateType,
                                })
                              }
                              className="bg-slate-950 border border-slate-800 rounded px-2 py-1 text-slate-200"
                            >
                              <option value="fixed">고정금리</option>
                              <option value="floating_deposit">예금연동</option>
                              <option value="floating_market">시장연동</option>
                            </select>
                          </td>
                          <td className="py-1.5 px-2">
                            <select
                              value={d.interest_cadence}
                              onChange={(e) =>
                                updateLiabilityDraft(l.id, {
                                  interest_cadence: e.target.value as LiabilityInterestCadence,
                                })
                              }
                              className="bg-slate-950 border border-slate-800 rounded px-2 py-1 text-slate-200"
                            >
                              <option value="annual">연간</option>
                              <option value="monthly">매월</option>
                            </select>
                          </td>
                          <td className="py-1.5 px-2">
                            <select
                              value={d.interest_account}
                              onChange={(e) =>
                                updateLiabilityDraft(l.id, { interest_account: e.target.value })
                              }
                              className="bg-slate-950 border border-slate-800 rounded px-2 py-1 text-slate-200"
                            >
                              {ALLOCATION_ACCOUNTS.map((acct) => (
                                <option key={acct} value={acct}>
                                  {acct}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-1.5 px-2 text-center">
                            <input
                              type="checkbox"
                              checked={d.repay_at_maturity}
                              onChange={(e) =>
                                updateLiabilityDraft(l.id, { repay_at_maturity: e.target.checked })
                              }
                              className="accent-emerald-500"
                            />
                          </td>
                          <td className="py-1.5 px-2 text-center">
                            <input
                              type="checkbox"
                              checked={d.non_pension_only}
                              onChange={(e) =>
                                updateLiabilityDraft(l.id, { non_pension_only: e.target.checked })
                              }
                              className="accent-emerald-500"
                            />
                          </td>
                          <td className="py-1.5 px-2 text-center">
                            <button
                              onClick={() => registerLiabilityCashflowMutation.mutate(l)}
                              disabled={registerLiabilityCashflowMutation.isPending}
                              title={
                                isRegistered
                                  ? isDirty
                                    ? '변경된 ALM 속성을 저장하고 현금흐름 스케줄러에 재동기화합니다'
                                    : '이미 등록됨 · 클릭 시 최신 설정으로 현금흐름 스케줄러에 재동기화합니다'
                                  : '통합 현금흐름 스케줄러에 등록합니다 (만기일이 있는 무이자 부채는 만기상환 자동 활성화)'
                              }
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 transition whitespace-nowrap disabled:opacity-50 ${
                                !isRegistered
                                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                                  : isDirty
                                  ? 'bg-amber-600 hover:bg-amber-500 text-white'
                                  : 'bg-emerald-950/60 border border-emerald-500/40 hover:bg-emerald-900/60 text-emerald-300'
                              }`}
                            >
                              {!isRegistered ? (
                                <PlusCircle className="w-3 h-3" />
                              ) : isDirty ? (
                                <RefreshCw className="w-3 h-3" />
                              ) : (
                                <Check className="w-3 h-3" />
                              )}
                              등록
                            </button>
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* 만기부채 글라이드패스 옵션 (LDI 격리 버킷 · 램프업 정책) */}
          <div className="space-y-3 pt-3 border-t border-slate-800/80">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <span className="font-semibold text-amber-300 flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />
                  만기부채 글라이드패스 옵션 (LDI 격리 버킷 · Carve-Out)
                </span>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  만기 상환 부채의 잔여개월에 따라 비연금 원화 버퍼(만기보유채권+현금성) 목표를 점진적으로 적립하고, LDI 격리 버킷으로 순수 투자 비중(Ref·SAA·TAA 100%)을 보호합니다.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <span className="px-2.5 py-1 rounded-lg bg-amber-950/50 border border-amber-700/40 text-amber-200">
                  현재 α = {maturityBufferPreview.alphaPct}% · B_target {formatKRW(maturityBufferPreview.bTarget)}원 / F_debt {formatKRW(maturityBufferPreview.fDebt)}원
                </span>
                {nonPensionMortgageAccounts.length > 0 && (
                  <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-300">
                    연동 비연금적격계좌: {nonPensionMortgageAccounts.join(' · ')}
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 text-xs">
              <div className="flex flex-col justify-between">
                <label className="text-slate-400 block mb-1">LDI 격리 버킷 (Carve-Out)</label>
                <label className="flex items-center gap-2 px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={bufferPolicy.carve_out_enabled}
                    onChange={(e) => updateBufferPolicy({ carve_out_enabled: e.target.checked })}
                    className="accent-emerald-500"
                  />
                  <span className={bufferPolicy.carve_out_enabled ? 'text-emerald-300 font-semibold' : 'text-slate-400'}>
                    {bufferPolicy.carve_out_enabled ? 'ON (순수투자 분리)' : 'OFF (총자산 통합)'}
                  </span>
                </label>
              </div>

              <div>
                <label className="text-slate-400 block mb-1">적립 개시 시점 (만기 N개월 전)</label>
                <input
                  type="number"
                  min={0}
                  max={120}
                  value={bufferPolicy.ramp_start_months}
                  onChange={(e) => {
                    const v = Math.max(0, parseInt(e.target.value, 10) || 0)
                    updateBufferPolicy({
                      ramp_start_months: Math.max(v, bufferPolicy.full_lock_months),
                    })
                  }}
                  className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg font-mono text-slate-100"
                />
              </div>

              <div>
                <label className="text-slate-400 block mb-1">100% 도달 시점 (만기 M개월 전)</label>
                <input
                  type="number"
                  min={0}
                  max={120}
                  value={bufferPolicy.full_lock_months}
                  onChange={(e) => {
                    const v = Math.max(0, parseInt(e.target.value, 10) || 0)
                    updateBufferPolicy({
                      full_lock_months: v,
                      ramp_start_months: Math.max(bufferPolicy.ramp_start_months, v),
                    })
                  }}
                  className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg font-mono text-slate-100"
                />
              </div>

              <div>
                <label className="text-slate-400 block mb-1">적립 곡선 형태</label>
                <select
                  value={bufferPolicy.curve_type}
                  onChange={(e) =>
                    updateBufferPolicy({ curve_type: e.target.value as MaturityBufferCurveType })
                  }
                  className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                >
                  <option value="linear">선형 (균등 적립)</option>
                  <option value="convex">만기근접가속형 (볼록 u²)</option>
                </select>
              </div>

              <div>
                <label className="text-slate-400 block mb-1">미달 시 정책 제어</label>
                <select
                  value={bufferPolicy.enforce_policy}
                  onChange={(e) =>
                    updateBufferPolicy({
                      enforce_policy: e.target.value as MaturityBufferEnforcePolicy,
                    })
                  }
                  className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                >
                  <option value="warn_allow_save">경고 표시 + 수동저장 허용</option>
                  <option value="hard_block_save">미달 시 저장 차단</option>
                  <option value="off">경고 끄기</option>
                </select>
              </div>
            </div>
          </div>
        </CardBody>
      </Card>

      {/* 2. 통합 현금흐름 스케줄러 (정기 + 일회성 단일 SSOT) */}
      <Card className="border-emerald-500/20">
        <CardHeader
          title={
            <span className="flex items-center gap-2 text-emerald-300">
              <CalendarClock className="w-4 h-4" />
              통합 현금흐름 스케줄러 (정기 생애주기 · 일회성 입출금)
            </span>
          }
          subtitle="여기에 등록된 모든 스케줄은 향후 1년 순수 유동성 차트, 계좌별 월간표, 30년 팬차트, 대시보드 30일 일정에 실시간 동시 반영됩니다"
        />
        <CardBody className="space-y-4">
          {/* 입력/수정 폼 */}
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 text-xs">
            <div className="col-span-2 sm:col-span-2">
              <label className="text-slate-400 block mb-1">항목명</label>
              <input
                type="text"
                value={schedForm.title}
                onChange={(e) => setSchedForm((p) => ({ ...p, title: e.target.value }))}
                placeholder="예: 한투 월급 순저축, 상여금 입금, 자동차 교체"
                className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">계좌</label>
              <select
                value={schedForm.account}
                onChange={(e) => setSchedForm((p) => ({ ...p, account: e.target.value }))}
                className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
              >
                {ALLOCATION_ACCOUNTS.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-slate-400 block mb-1">유형</label>
              <select
                value={schedForm.flow_type}
                onChange={(e) => {
                  const ft = e.target.value as AlmFlowType
                  setSchedForm((p) => ({
                    ...p,
                    flow_type: ft,
                    direction:
                      p.id === null
                        ? OUTFLOW_TYPES.has(ft)
                          ? 'outflow'
                          : 'inflow'
                        : p.direction,
                  }))
                }}
                className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
              >
                {(Object.keys(FLOW_TYPE_LABELS) as AlmFlowType[]).map((ft) => (
                  <option key={ft} value={ft}>
                    {FLOW_TYPE_LABELS[ft]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-slate-400 block mb-1">주기</label>
              <select
                value={schedForm.cadence}
                onChange={(e) => {
                  const cd = e.target.value as AlmCadence
                  setSchedForm((p) => ({
                    ...p,
                    cadence: cd,
                    end_date: cd === 'one_off' ? p.start_date : p.end_date,
                  }))
                }}
                className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
              >
                {SELECTABLE_CADENCES.map((cd) => (
                  <option key={cd} value={cd}>
                    {CADENCE_LABELS[cd]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-slate-400 block mb-1">입출금 구분</label>
              <select
                value={schedForm.direction}
                onChange={(e) =>
                  setSchedForm((p) => ({
                    ...p,
                    direction: e.target.value as 'inflow' | 'outflow',
                  }))
                }
                className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
              >
                <option value="inflow">입금 (+)</option>
                <option value="outflow">출금 (-)</option>
              </select>
            </div>

            <div>
              <label className="text-slate-400 block mb-1">금액 (원)</label>
              <input
                type="number"
                min={0}
                step={100_000}
                value={schedForm.amount_abs_krw || ''}
                onChange={(e) =>
                  setSchedForm((p) => ({
                    ...p,
                    amount_abs_krw: Math.abs(parseInt(e.target.value, 10) || 0),
                  }))
                }
                placeholder="예: 3500000"
                className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg font-mono text-slate-100"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">연 증가율(%)</label>
              <input
                type="number"
                step={0.5}
                disabled={schedForm.cadence === 'one_off'}
                value={schedForm.cadence === 'one_off' ? 0 : schedForm.growth_rate_pct}
                onChange={(e) =>
                  setSchedForm((p) => ({
                    ...p,
                    growth_rate_pct: parseFloat(e.target.value) || 0,
                  }))
                }
                className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg font-mono text-slate-100 disabled:opacity-40"
              />
            </div>
            <div>
              <label
                className="text-slate-400 block mb-1"
                title="매월/매년 스케줄은 시작일의 일(DD)에 발생합니다"
              >
                {schedForm.cadence === 'one_off' ? '발생일' : '시작일 (일/DD 반영)'}
              </label>
              <input
                type="date"
                value={schedForm.start_date}
                onChange={(e) =>
                  setSchedForm((p) => ({
                    ...p,
                    start_date: e.target.value,
                    end_date: p.cadence === 'one_off' ? e.target.value : p.end_date,
                  }))
                }
                className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 [color-scheme:dark]"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">종료일</label>
              <input
                type="date"
                disabled={schedForm.cadence === 'one_off'}
                value={schedForm.cadence === 'one_off' ? schedForm.start_date : schedForm.end_date}
                onChange={(e) => setSchedForm((p) => ({ ...p, end_date: e.target.value }))}
                className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 [color-scheme:dark] disabled:opacity-40"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">비고</label>
              <input
                type="text"
                value={schedForm.note}
                onChange={(e) => setSchedForm((p) => ({ ...p, note: e.target.value }))}
                className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
              />
            </div>
            <div className="flex items-end gap-2">
              <button
                onClick={() => saveScheduleMutation.mutate()}
                disabled={saveScheduleMutation.isPending}
                className="flex-1 flex items-center justify-center gap-1 py-1.5 px-3 rounded-lg font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition disabled:opacity-50"
              >
                {schedForm.id !== null ? (
                  <>
                    <Check className="w-3.5 h-3.5" /> 수정
                  </>
                ) : (
                  <>
                    <PlusCircle className="w-3.5 h-3.5" /> 추가
                  </>
                )}
              </button>
              {schedForm.id !== null && (
                <button
                  onClick={() => setSchedForm(EMPTY_SCHEDULE_FORM)}
                  className="py-1.5 px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
                >
                  취소
                </button>
              )}
            </div>
          </div>

          {/* 필터 바 */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
              {(
                [
                  { id: 'all', label: `전체 (${schedules.length})` },
                  {
                    id: 'recurring',
                    label: `정기 (${schedules.filter((s) => s.cadence !== 'one_off').length})`,
                  },
                  {
                    id: 'one_off',
                    label: `일회성 (${schedules.filter((s) => s.cadence === 'one_off').length})`,
                  },
                  {
                    id: 'active',
                    label: `활성 (${schedules.filter((s) => s.is_active).length})`,
                  },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  onClick={() => setSchedFilter(f.id)}
                  className={`px-2.5 py-1 rounded-lg font-medium transition ${
                    schedFilter === f.id
                      ? 'bg-slate-800 text-emerald-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <span className="text-[11px] text-slate-500">
              ※ 정기 스케줄의 실제 발생일(DD)은 시작일 날짜를 따릅니다. (예: 21일 급여이체 →
              시작일 21일 지정)
            </span>
          </div>

          {/* 스케줄 테이블 */}
          <div className="overflow-auto max-h-96">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="sticky top-0 z-10">
                <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 whitespace-nowrap">
                  <th className="py-2.5 px-3 text-center">활성</th>
                  <th className="py-2.5 px-3">항목명</th>
                  <th className="py-2.5 px-3">계좌</th>
                  <th className="py-2.5 px-3">유형</th>
                  <th className="py-2.5 px-3">주기</th>
                  <th className="py-2.5 px-3 text-right">금액</th>
                  <th className="py-2.5 px-3 text-right">성장률</th>
                  <th className="py-2.5 px-3">기간</th>
                  <th className="py-2.5 px-3 text-center">관리</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filteredSchedules.map((s) => (
                  <tr
                    key={s.id}
                    className={`hover:bg-slate-800/40 transition ${
                      schedForm.id === s.id ? 'bg-emerald-950/30' : ''
                    } ${!s.is_active ? 'opacity-50' : ''}`}
                  >
                    <td className="py-2 px-3 text-center">
                      <input
                        type="checkbox"
                        checked={s.is_active}
                        onChange={(e) =>
                          s.id &&
                          toggleScheduleMutation.mutate({ id: s.id, is_active: e.target.checked })
                        }
                        className="accent-emerald-500"
                      />
                    </td>
                    <td className="py-2 px-3">
                      <div className="flex items-center gap-1.5 font-medium text-slate-100">
                        <span>{s.title}</span>
                        {s.liability_id != null && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-semibold whitespace-nowrap">
                            부채 자동연동
                          </span>
                        )}
                      </div>
                      {s.note && <div className="text-[10px] text-slate-500">{s.note}</div>}
                    </td>
                    <td className="py-2 px-3 text-slate-300">{s.account}</td>
                    <td className="py-2 px-3 text-slate-400">
                      {FLOW_TYPE_LABELS[s.flow_type] || s.flow_type}
                    </td>
                    <td className="py-2 px-3 text-slate-400">
                      {CADENCE_LABELS[s.cadence] || s.cadence}
                    </td>
                    <td
                      className={`py-2 px-3 text-right font-mono font-bold ${
                        s.amount_krw >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {s.amount_krw >= 0 ? '+' : ''}
                      {formatKRW(s.amount_krw)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono text-slate-400">
                      {Number(s.growth_rate_pct || 0).toFixed(1)}%
                    </td>
                    <td className="py-2 px-3 font-mono text-slate-400 whitespace-nowrap">
                      {s.cadence === 'one_off'
                        ? s.start_date
                        : `${s.start_date} ~ ${s.end_date || '계속'}`}
                    </td>
                    <td className="py-2 px-3 text-center">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          onClick={() =>
                            setSchedForm({
                              id: s.id ?? null,
                              title: s.title,
                              account: s.account,
                              flow_type: s.flow_type,
                              cadence:
                                s.cadence === 'annual_jan' || s.cadence === 'annual_dec'
                                  ? 'annual'
                                  : s.cadence,
                              direction: s.amount_krw < 0 ? 'outflow' : 'inflow',
                              amount_abs_krw: Math.abs(s.amount_krw),
                              growth_rate_pct: Number(s.growth_rate_pct) || 0,
                              start_date: s.start_date,
                              end_date: s.end_date || '',
                              is_active: s.is_active,
                              note: s.note || '',
                            })
                          }
                          className="p-1 rounded hover:bg-slate-700 text-sky-400"
                          title="편집"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => {
                            if (s.id && confirm(`'${s.title}' 스케줄을 삭제하시겠습니까?`)) {
                              deleteScheduleMutation.mutate(s.id)
                            }
                          }}
                          className="p-1 rounded hover:bg-slate-700 text-rose-400"
                          title="삭제"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardBody>
      </Card>

      {/* 3. 만기도래 내역 (채권/ELS) */}
      <Card>
        <CardHeader
          title="만기도래 예정 자산 (만기보유채권 · ELS)"
          subtitle="만기 시 현금성 가용자금으로 자동 유입되어 1년 유동성 차트 및 계좌별 가용자금 투사에 반영됩니다"
          action={
            <span className="px-3 py-1 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-emerald-400">
              합계 {formatKRW(totalMaturityKrw)}원 ({maturityList.length}건)
            </span>
          }
        />
        <CardBody className="p-0 overflow-auto max-h-64">
          {maturityList.length === 0 ? (
            <div className="p-6 text-center text-slate-500 text-xs">
              현재 등록된 만기도래 예정 상품이 없습니다.
            </div>
          ) : (
            <table className="w-full text-xs text-left border-collapse">
              <thead className="sticky top-0 z-10">
                <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 font-medium">
                  <th className="py-2.5 px-4">만기일</th>
                  <th className="py-2.5 px-4">계좌</th>
                  <th className="py-2.5 px-4">종목명</th>
                  <th className="py-2.5 px-4 text-right">평가금액</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono">
                {maturityList.map((m, i) => (
                  <tr key={i} className="hover:bg-slate-800/40 transition">
                    <td className="py-2 px-4 font-sans text-slate-300">{m.만기일}</td>
                    <td className="py-2 px-4 font-sans font-semibold text-slate-200">{m.계좌}</td>
                    <td className="py-2 px-4 font-sans text-slate-100">{m.종목명}</td>
                    <td className="py-2 px-4 text-right font-medium text-emerald-400">
                      {formatKRW(m.평가금액)}원
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardBody>
      </Card>
    </div>
  )
}
