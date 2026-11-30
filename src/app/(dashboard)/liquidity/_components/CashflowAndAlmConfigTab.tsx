'use client'

import { useState } from 'react'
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
  AlmLiability,
} from '@/lib/engine/alm-tpa-types'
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
  monthly: '매월',
  annual: '매년 (시작일)',
  annual_jan: '매년 1월',
  annual_dec: '매년 12월',
  one_off: '일회성',
}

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
  schedules: AlmCashflowScheduleRow[]
  maturityList: Array<{
    계좌: string
    종목명: string
    종목코드: string
    평가금액: number
    만기일: string
  }>
}

export function CashflowAndAlmConfigTab({
  almConfig,
  schedules,
  maturityList,
}: CashflowAndAlmConfigTabProps) {
  const queryClient = useQueryClient()
  const [configDraft, setConfigDraft] = useState<AlmConfigRow | null>(null)
  const activeConfig = configDraft ?? almConfig ?? DEFAULT_ALM_CONFIG

  const [schedForm, setSchedForm] = useState<ScheduleFormState>(EMPTY_SCHEDULE_FORM)
  const [schedFilter, setSchedFilter] = useState<'all' | 'recurring' | 'one_off' | 'active'>('all')

  const invalidateAllCashflowQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['alm-cashflow-schedules'] })
    queryClient.invalidateQueries({ queryKey: ['liquidity-analytics'] })
  }

  // Mutations
  const saveConfigMutation = useMutation({
    mutationFn: async () => {
      await saveAlmConfig(activeConfig)
    },
    onSuccess: () => {
      toast.success('가계 ALM 마스터 설정(alm_config)이 저장되었습니다.')
      setConfigDraft(null)
      queryClient.invalidateQueries({ queryKey: ['alm-config'] })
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

  const syncDebtSchedulesMutation = useMutation({
    mutationFn: async (targetLiabilities: AlmLiability[]) => {
      const retirementEndYear =
        (activeConfig.birth_year || 1985) + (activeConfig.accumulation_end_age || 60)
      const defaultEndDate = `${retirementEndYear}-12-31`

      let createdCount = 0
      let updatedCount = 0

      for (const l of targetLiabilities) {
        const principal = Math.round(Number(l.principal_krw) || 0)
        if (principal <= 0) continue

        const tag = `[debt:${l.id}]`
        const annualRate = Number(l.annual_rate_pct) || 0

        // 1) Annual interest outflow schedule
        if (annualRate > 0) {
          const annualInterest = -Math.round(principal * (annualRate / 100))
          const interestTitle = `${l.title} 이자 (연 ${annualRate}%)`
          const interestEnd = l.maturity_date || defaultEndDate
          const existingInt = schedules.find(
            (s) =>
              s.flow_type === 'debt_interest' &&
              ((s.note && s.note.includes(tag)) ||
                s.title.startsWith(l.title) ||
                (l.id === 'parents_loan' && s.title.includes('부모님 차입금 이자')))
          )
          if (existingInt?.id) {
            await updateAlmCashflowSchedule(existingInt.id, {
              title: interestTitle,
              amount_krw: annualInterest,
              end_date: interestEnd,
              is_active: true,
              note: `${tag} 자동 동기화`,
            })
            updatedCount++
          } else {
            await addAlmCashflowSchedule({
              title: interestTitle,
              account: '한투',
              flow_type: 'debt_interest',
              cadence: 'annual_dec',
              amount_krw: annualInterest,
              growth_rate_pct: 0,
              start_date: l.start_date || TODAY_STR,
              end_date: interestEnd,
              is_active: true,
              note: `${tag} 자동 동기화`,
            })
            createdCount++
          }
        }

        // 2) Maturity principal repayment schedule
        if (l.repay_at_maturity && l.maturity_date) {
          const matDate = l.maturity_date.slice(0, 10)
          const principalTitle = `${l.title} 만기 원금 상환`
          const existingPrinc = schedules.find(
            (s) =>
              s.flow_type === 'debt_principal' &&
              ((s.note && s.note.includes(tag)) || s.title.startsWith(l.title))
          )
          if (existingPrinc?.id) {
            await updateAlmCashflowSchedule(existingPrinc.id, {
              title: principalTitle,
              amount_krw: -principal,
              start_date: matDate,
              end_date: matDate,
              is_active: true,
              note: `${tag} 만기상환 자동 동기화`,
            })
            updatedCount++
          } else {
            await addAlmCashflowSchedule({
              title: principalTitle,
              account: '한투',
              flow_type: 'debt_principal',
              cadence: 'one_off',
              amount_krw: -principal,
              growth_rate_pct: 0,
              start_date: matDate,
              end_date: matDate,
              is_active: true,
              note: `${tag} 만기상환 자동 동기화`,
            })
            createdCount++
          }
        }
      }

      return { createdCount, updatedCount }
    },
    onSuccess: ({ createdCount, updatedCount }) => {
      toast.success(`부채 스케줄 반영 완료 (신규 ${createdCount}건 / 업데이트 ${updatedCount}건)`)
      invalidateAllCashflowQueries()
    },
    onError: (err: Error) => toast.error(`부채 스케줄 반영 오류: ${err.message}`),
  })

  const filteredSchedules = schedules.filter((s) => {
    if (schedFilter === 'recurring') return s.cadence !== 'one_off'
    if (schedFilter === 'one_off') return s.cadence === 'one_off'
    if (schedFilter === 'active') return s.is_active
    return true
  })

  const totalMaturityKrw = maturityList.reduce((acc, m) => acc + (Number(m.평가금액) || 0), 0)

  const updateConfigField = <K extends keyof AlmConfigRow>(key: K, val: AlmConfigRow[K]) => {
    setConfigDraft((prev) => ({ ...(prev ?? activeConfig), [key]: val }))
  }

  const updateLiability = (idx: number, patch: Partial<AlmLiability>) => {
    const next = activeConfig.liabilities.map((l, i) => (i === idx ? { ...l, ...patch } : l))
    updateConfigField('liabilities', next)
  }

  return (
    <div className="space-y-6">
      {/* 1. 통합 현금흐름 스케줄러 (정기 + 일회성 단일 SSOT) */}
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
                {(Object.keys(CADENCE_LABELS) as AlmCadence[]).map((cd) => (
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
                      <div className="font-medium text-slate-100">{s.title}</div>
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
                              cadence: s.cadence,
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

      {/* 2. 만기도래 내역 (채권/ELS) */}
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

      {/* 3. 0층 가계 ALM 마스터 설정 (alm_config CRUD) */}
      <Card className="border-sky-500/20">
        <CardHeader
          title={
            <span className="flex items-center gap-2 text-sky-300">
              <Landmark className="w-4 h-4" />
              0층 가계 ALM 마스터 설정 (부채 · 생애주기 · 글라이드패스 · 세무 오프셋)
            </span>
          }
          subtitle="가계 차입 부채 내역 및 생애주기 파라미터를 관리합니다"
          action={
            <div className="flex items-center gap-2">
              {configDraft && (
                <button
                  onClick={() => setConfigDraft(null)}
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

          {/* 차입 부채 목록 편집 */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />
                가계 차입 부채 내역 (liabilities)
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    if (
                      activeConfig.liabilities.length > 0 &&
                      confirm(
                        '등록된 부채의 연간 이자 및 만기상환 원금을 위 통합 현금흐름 스케줄러에 자동 생성/동기화하시겠습니까?'
                      )
                    ) {
                      syncDebtSchedulesMutation.mutate(activeConfig.liabilities)
                    }
                  }}
                  disabled={
                    syncDebtSchedulesMutation.isPending || activeConfig.liabilities.length === 0
                  }
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-950/60 hover:bg-emerald-900/60 border border-emerald-700/40 text-emerald-300 font-semibold disabled:opacity-50"
                >
                  <RefreshCw className="w-3 h-3" />
                  이자·만기상환 스케줄 자동 반영
                </button>
                <button
                  onClick={() =>
                    updateConfigField('liabilities', [
                      ...activeConfig.liabilities,
                      {
                        id: `debt_${Date.now()}`,
                        title: '신규 차입금',
                        principal_krw: 0,
                        annual_rate_pct: 3.0,
                        rate_type: 'fixed',
                        start_date: TODAY_STR,
                        maturity_date: null,
                        repay_at_maturity: false,
                        non_pension_only: false,
                      },
                    ])
                  }
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 font-semibold"
                >
                  + 부채 추가
                </button>
              </div>
            </div>
            <div className="overflow-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="bg-slate-900 text-slate-400 border-b border-slate-800">
                    <th className="py-2 px-2">부채명</th>
                    <th className="py-2 px-2 text-right">원금(원)</th>
                    <th className="py-2 px-2 text-right">연이율(%)</th>
                    <th className="py-2 px-2">만기일</th>
                    <th className="py-2 px-2 text-center">만기상환</th>
                    <th className="py-2 px-2 text-center">비연금하한</th>
                    <th className="py-2 px-2 text-center">삭제</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {activeConfig.liabilities.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-slate-500">
                        등록된 차입 부채가 없습니다.
                      </td>
                    </tr>
                  ) : (
                    activeConfig.liabilities.map((l, idx) => (
                      <tr key={l.id}>
                        <td className="py-1.5 px-2">
                          <input
                            type="text"
                            value={l.title}
                            onChange={(e) => updateLiability(idx, { title: e.target.value })}
                            className="w-full bg-slate-950 border border-slate-800 rounded px-2 py-1 text-slate-100"
                          />
                        </td>
                        <td className="py-1.5 px-2">
                          <input
                            type="number"
                            step={1_000_000}
                            value={l.principal_krw}
                            onChange={(e) =>
                              updateLiability(idx, {
                                principal_krw: parseInt(e.target.value, 10) || 0,
                              })
                            }
                            className="w-32 bg-slate-950 border border-slate-800 rounded px-2 py-1 text-right font-mono text-rose-300"
                          />
                        </td>
                        <td className="py-1.5 px-2">
                          <input
                            type="number"
                            step={0.05}
                            value={l.annual_rate_pct}
                            onChange={(e) =>
                              updateLiability(idx, {
                                annual_rate_pct: parseFloat(e.target.value) || 0,
                              })
                            }
                            className="w-20 bg-slate-950 border border-slate-800 rounded px-2 py-1 text-right font-mono text-slate-100"
                          />
                        </td>
                        <td className="py-1.5 px-2">
                          <input
                            type="date"
                            value={l.maturity_date || ''}
                            onChange={(e) =>
                              updateLiability(idx, { maturity_date: e.target.value || null })
                            }
                            className="bg-slate-950 border border-slate-800 rounded px-2 py-1 text-slate-200 [color-scheme:dark]"
                          />
                        </td>
                        <td className="py-1.5 px-2 text-center">
                          <input
                            type="checkbox"
                            checked={l.repay_at_maturity}
                            onChange={(e) =>
                              updateLiability(idx, { repay_at_maturity: e.target.checked })
                            }
                            className="accent-emerald-500"
                          />
                        </td>
                        <td className="py-1.5 px-2 text-center">
                          <input
                            type="checkbox"
                            checked={l.non_pension_only}
                            onChange={(e) =>
                              updateLiability(idx, { non_pension_only: e.target.checked })
                            }
                            className="accent-emerald-500"
                          />
                        </td>
                        <td className="py-1.5 px-2 text-center">
                          <button
                            onClick={() =>
                              updateConfigField(
                                'liabilities',
                                activeConfig.liabilities.filter((_, i) => i !== idx)
                              )
                            }
                            className="p-1 text-slate-500 hover:text-rose-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </CardBody>
      </Card>
    </div>
  )
}
