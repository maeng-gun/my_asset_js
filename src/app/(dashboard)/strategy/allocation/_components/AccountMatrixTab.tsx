'use client'

import { Fragment, useMemo, useState } from 'react'
import { useAllocationUiStore } from '@/lib/stores/navigation-state'
import { Card, CardBody } from '@/components/ui/card'
import {
  AccountAllocationLike,
  AccountLocationResult,
  AlmCashflowScheduleRow,
  MAJOR_9_ASSETS,
  Major9Key,
  RebalancingExecutionPlanRow,
  Weights9,
} from '@/lib/engine/alm-tpa-types'
import type { AllocationParameterBundle } from '@/lib/engine/parameter-types'
import { computeNonPensionBufferDeltaKrw } from '@/lib/engine/alm-projection'
import { isKrwBufferEligibleSubRow } from '@/lib/engine/location-solver'
import { ALLOCATION_ACCOUNTS } from '@/lib/engine/types'
import { formatKRW } from '@/lib/utils'
import { toast } from 'sonner'
import {
  ExecutionTaaSelectorBar,
  ExecutionTaaSelectorProps,
} from './ExecutionTaaSelectorBar'
import {
  AlertCircle,
  CalendarPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Coins,
  FolderOpen,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Trash2,
  TrendingUp,
  Undo2,
  Wallet,
  Wand2,
  X,
} from 'lucide-react'

interface AccountMatrixTabProps {
  accountAllo: AccountAllocationLike[]
  currentTotalEval: number
  targetTotalEval: number
  expectedInflow: number
  setExpectedInflow: (next: number | ((prev: number) => number)) => void
  cashflowSchedules: AlmCashflowScheduleRow[]
  currentAmounts: Record<Major9Key, number>
  taaWeights: Weights9
  executionTaaSelector: ExecutionTaaSelectorProps
  matrixOverrides: Record<string, number>
  updateMatrixOverride: (key: string, val: number, currentVal: number) => void
  onResetMatrix: () => void
  solverMode: 'no_sell' | 'tax_min_full'
  setSolverMode: (m: 'no_sell' | 'tax_min_full') => void
  onRunAutoSolve: () => void
  lastSolverResult: AccountLocationResult | null
  executionCount: number
  onGoExecution: () => void
  targetDeltaOverrides: Partial<Record<Major9Key, number>>
  onChangeTargetDeltaOverride: (key: Major9Key, val: number | null) => void
  cashTransferDeltas: Record<string, number>
  onChangeCashTransferDelta: (account: string, val: number) => void
  plansForSelectedTaa: RebalancingExecutionPlanRow[]
  activeDbPlan: RebalancingExecutionPlanRow | null
  hasUnsavedChanges: boolean
  isSavingPlan: boolean
  onSavePlan: (opts: { asNew: boolean; planName: string; memo?: string }) => Promise<void>
  onLoadPlan: (plan: RebalancingExecutionPlanRow) => Promise<void>
  onRevertToDbPlan: () => void
  onDeletePlan: (planId: number) => Promise<void>
  maturityFloorKrw?: number
  carveOutTargetKrw?: number
  finalMaturityDebtKrw?: number
  glideAlphaPct?: number
  nearestMaturityMonths?: number | null
  nonPensionKrwBufferBeforeKrw?: number
  eligibleHtmByAccountSub?: Record<string, number>
  ineligibleHtmByAccountSub?: Record<string, number>
  unitMode: 'won' | 'man'
  activeParams: AllocationParameterBundle
}

export function AccountMatrixTab({
  accountAllo,
  currentTotalEval,
  targetTotalEval,
  expectedInflow,
  setExpectedInflow,
  cashflowSchedules,
  currentAmounts,
  taaWeights,
  executionTaaSelector,
  matrixOverrides,
  updateMatrixOverride,
  onResetMatrix,
  solverMode,
  setSolverMode,
  onRunAutoSolve,
  lastSolverResult,
  executionCount,
  onGoExecution,
  targetDeltaOverrides,
  onChangeTargetDeltaOverride,
  cashTransferDeltas,
  onChangeCashTransferDelta,
  plansForSelectedTaa,
  activeDbPlan,
  hasUnsavedChanges,
  isSavingPlan,
  onSavePlan,
  onLoadPlan,
  onRevertToDbPlan,
  onDeletePlan,
  maturityFloorKrw = 0,
  carveOutTargetKrw = 0,
  finalMaturityDebtKrw = 0,
  glideAlphaPct = 0,
  nearestMaturityMonths = 24,
  nonPensionKrwBufferBeforeKrw,
  eligibleHtmByAccountSub,
  ineligibleHtmByAccountSub,
  unitMode,
  activeParams,
}: AccountMatrixTabProps) {
  const accountIpsRules = activeParams.accountIpsRules
  const nonPensionMortgageAccounts = activeParams.nonPensionMortgageAccounts
  const [allocationUi, setAllocationUi] = useAllocationUiStore()
  const matrixViewMode = allocationUi.matrixViewMode
  const setMatrixViewMode = (m: 'combined' | 'deltaOnly') =>
    setAllocationUi({ matrixViewMode: m })
  const [editingCell, setEditingCell] = useState<{
    rowKey: string
    rowLabel: string
    account: string
    majorKey: Major9Key
    currentVal: number
    targetVal: number
  } | null>(null)
  const [editInputVal, setEditInputVal] = useState('')
  const [editDeltaInputVal, setEditDeltaInputVal] = useState('')
  const step4Open = allocationUi.step4Open
  const setStep4Open = (v: boolean | ((prev: boolean) => boolean)) =>
    setAllocationUi((prev) => ({
      ...prev,
      step4Open: typeof v === 'function' ? v(prev.step4Open) : v,
    }))
  const [saveDialogMode, setSaveDialogMode] = useState<'new' | 'saveAs' | null>(null)
  const [planNameInput, setPlanNameInput] = useState('')
  const [planMemoInput, setPlanMemoInput] = useState('')
  const [editingTargetKey, setEditingTargetKey] = useState<Major9Key | null>(null)
  const [editingTargetVal, setEditingTargetVal] = useState('')

  const hubAcct =
    Object.values(accountIpsRules).find((r) => r.isHub)?.account ?? '한투'

  const fmtMoney = (val: number | null | undefined, withUnit = false): string => {
    if (val === null || val === undefined || isNaN(val)) return '0'
    if (unitMode === 'man') {
      return Math.round(val / 10_000).toLocaleString('ko-KR') + (withUnit ? ' 만원' : '')
    }
    return Math.round(val).toLocaleString('ko-KR') + (withUnit ? ' 원' : '')
  }

  const fmtDelta = (val: number | null | undefined, withUnit = false): string => {
    if (val === null || val === undefined || isNaN(val)) return '0'
    const sign = val > 0 ? '+' : ''
    return `${sign}${fmtMoney(val, withUnit)}`
  }

  const fmtPct1 = (part: number, total: number): string => {
    if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return '0.0%'
    return `${((part / total) * 100).toFixed(1)}%`
  }

  const invTargetTotal = Math.max(0, targetTotalEval - carveOutTargetKrw)
  const useHtmCarveOut = (nearestMaturityMonths ?? 24) > 12
  const carveOutHtm = carveOutTargetKrw > 0 && useHtmCarveOut ? carveOutTargetKrw : 0
  const carveOutCash = carveOutTargetKrw > 0 && !useHtmCarveOut ? carveOutTargetKrw : 0

  // Step 1~3: Formula target deltas + manual overrides (1~8), 9 현금성자산 auto-residual
  const formulaTargetTradeByMajor9 = useMemo(() => {
    const out = {} as Record<Major9Key, number>
    for (const m of MAJOR_9_ASSETS) {
      let targetAmt = invTargetTotal * ((taaWeights[m.key] || 0) / 100)
      if (m.key === '만기보유채권') targetAmt += carveOutHtm
      if (m.key === '현금성자산') targetAmt += carveOutCash
      out[m.key] = Math.round(targetAmt - (currentAmounts[m.key] || 0))
    }
    return out
  }, [taaWeights, invTargetTotal, carveOutHtm, carveOutCash, currentAmounts])

  const targetTradeByMajor9 = useMemo(() => {
    const out = {} as Record<Major9Key, number>
    let nonCashSum = 0
    for (const m of MAJOR_9_ASSETS) {
      if (m.key === '현금성자산') continue
      const ov = targetDeltaOverrides[m.key]
      const v = ov !== undefined && Number.isFinite(ov) ? Math.round(ov) : formulaTargetTradeByMajor9[m.key]
      out[m.key] = v
      nonCashSum += v
    }
    out.현금성자산 = Math.round(expectedInflow) - nonCashSum
    return out
  }, [formulaTargetTradeByMajor9, targetDeltaOverrides, expectedInflow])

  // Step 4: Account cash pre-allocation summary
  const accountCashInfo = useMemo(() => {
    const cashDef = MAJOR_9_ASSETS.find((a) => a.key === '현금성자산')!
    const curCash: Record<string, number> = {}
    let totalCurCash = 0
    for (const acct of ALLOCATION_ACCOUNTS) {
      let sum = 0
      for (const sub of cashDef.subRows) {
        const found = accountAllo.find(
          (r) =>
            r.자산군 === sub.자산군 &&
            r.세부자산군 === sub.세부자산군 &&
            r.세부자산군2 === sub.세부자산군2
        )
        sum += Number(found?.[acct] ?? 0) || 0
      }
      curCash[acct] = Math.round(sum)
      totalCurCash += Math.round(sum)
    }
    let nonHubTransferSum = 0
    const preTransfer: Record<string, number> = {}
    for (const acct of ALLOCATION_ACCOUNTS) {
      if (acct === hubAcct) continue
      const v = Math.round(Number(cashTransferDeltas[acct] ?? 0))
      preTransfer[acct] = v
      nonHubTransferSum += v
    }
    preTransfer[hubAcct] = Math.round(expectedInflow) - nonHubTransferSum
    const preCashAfter: Record<string, number> = {}
    for (const acct of ALLOCATION_ACCOUNTS) {
      preCashAfter[acct] = curCash[acct] + (preTransfer[acct] ?? 0)
    }
    return { curCash, preTransfer, preCashAfter, totalCurCash, poolTotal: totalCurCash + Math.round(expectedInflow) }
  }, [accountAllo, cashTransferDeltas, expectedInflow, hubAcct])

  const minRequiredCashKrw = Math.max(carveOutCash, 0)
  const projectedCashTotal = (currentAmounts.현금성자산 || 0) + (targetTradeByMajor9.현금성자산 || 0)

  // Allocated deltas per 9 major assets
  const majorAllocatedDeltas = useMemo(() => {
    const allocated = {} as Record<Major9Key, number>
    for (const major of MAJOR_9_ASSETS) {
      allocated[major.key] = 0
      for (const sub of major.subRows) {
        const rowKey = `${sub.자산군}_${sub.세부자산군}_${sub.세부자산군2}`
        const found = accountAllo.find(
          (r) =>
            r.자산군 === sub.자산군 &&
            r.세부자산군 === sub.세부자산군 &&
            r.세부자산군2 === sub.세부자산군2
        )
        for (const acct of ALLOCATION_ACCOUNTS) {
          const curVal = Number(found?.[acct] ?? 0) || 0
          const cellKey = `${rowKey}_${acct}`
          const targetVal =
            matrixOverrides[cellKey] !== undefined ? matrixOverrides[cellKey] : curVal
          allocated[major.key] += targetVal - curVal
        }
      }
    }
    return allocated
  }, [accountAllo, matrixOverrides])

  // Account totals and net deltas
  const accountDeltas = useMemo(() => {
    const curMap: Record<string, number> = {}
    const targetMap: Record<string, number> = {}
    const deltaMap: Record<string, number> = {}
    for (const acct of ALLOCATION_ACCOUNTS) {
      curMap[acct] = 0
      targetMap[acct] = 0
      deltaMap[acct] = 0
    }

    for (const major of MAJOR_9_ASSETS) {
      for (const sub of major.subRows) {
        const rowKey = `${sub.자산군}_${sub.세부자산군}_${sub.세부자산군2}`
        const found = accountAllo.find(
          (r) =>
            r.자산군 === sub.자산군 &&
            r.세부자산군 === sub.세부자산군 &&
            r.세부자산군2 === sub.세부자산군2
        )
        for (const acct of ALLOCATION_ACCOUNTS) {
          const curVal = Number(found?.[acct] ?? 0) || 0
          const cellKey = `${rowKey}_${acct}`
          const targetVal =
            matrixOverrides[cellKey] !== undefined ? matrixOverrides[cellKey] : curVal
          curMap[acct] += curVal
          targetMap[acct] += targetVal
          deltaMap[acct] += targetVal - curVal
        }
      }
    }
    return { curMap, targetMap, deltaMap }
  }, [accountAllo, matrixOverrides])

  const allocatedTotalEval = useMemo(
    () => Object.values(accountDeltas.targetMap).reduce((a, b) => a + b, 0),
    [accountDeltas.targetMap]
  )
  const totalNetDelta = useMemo(
    () => Object.values(accountDeltas.deltaMap).reduce((a, b) => a + b, 0),
    [accountDeltas.deltaMap]
  )

  // Live non-pension KRW mortgage buffer after matrix edits: B_cur(원화) + Δ(원화 적격 세부행, 부적격 채권 우선 매도)
  const nonPensionBufferAfter = useMemo(() => {
    let baseKrw = nonPensionKrwBufferBeforeKrw ?? 0
    if (nonPensionKrwBufferBeforeKrw === undefined) {
      for (const major of MAJOR_9_ASSETS) {
        if (major.key !== '만기보유채권' && major.key !== '현금성자산') continue
        for (const sub of major.subRows) {
          const found = accountAllo.find(
            (r) =>
              r.자산군 === sub.자산군 &&
              r.세부자산군 === sub.세부자산군 &&
              r.세부자산군2 === sub.세부자산군2
          )
          for (const acct of nonPensionMortgageAccounts) {
            if (!isKrwBufferEligibleSubRow(sub, accountIpsRules[acct])) continue
            baseKrw += Number(found?.[acct] ?? 0) || 0
          }
        }
      }
    }

    const deltaKrw = computeNonPensionBufferDeltaKrw({
      accountAllocation: accountAllo,
      matrixOverrides,
      nonPensionMortgageAccounts,
      accountIpsRules,
      eligibleHtmByAccountSub,
      ineligibleHtmByAccountSub,
    })
    return Math.max(0, Math.round(baseKrw + deltaKrw))
  }, [
    accountAllo,
    matrixOverrides,
    nonPensionMortgageAccounts,
    nonPensionKrwBufferBeforeKrw,
    accountIpsRules,
    eligibleHtmByAccountSub,
    ineligibleHtmByAccountSub,
  ])

  const handleAutoBalanceAccountCash = (acct: string) => {
    const isFx = Boolean(accountIpsRules[acct]?.fxOnly)
    const cashSub1 = '현금'
    const cashSub2 = isFx ? '외환' : '원화'
    const cashRowKey = `현금성_${cashSub1}_${cashSub2}`
    let otherDeltas = 0
    for (const major of MAJOR_9_ASSETS) {
      for (const sub of major.subRows) {
        const rowKey = `${sub.자산군}_${sub.세부자산군}_${sub.세부자산군2}`
        if (rowKey === cashRowKey) continue
        const found = accountAllo.find(
          (r) =>
            r.자산군 === sub.자산군 &&
            r.세부자산군 === sub.세부자산군 &&
            r.세부자산군2 === sub.세부자산군2
        )
        const curVal = Number(found?.[acct] ?? 0) || 0
        const cellKey = `${rowKey}_${acct}`
        const targetVal =
          matrixOverrides[cellKey] !== undefined ? matrixOverrides[cellKey] : curVal
        otherDeltas += targetVal - curVal
      }
    }

    const cashFound = accountAllo.find(
      (r) => r.자산군 === '현금성' && r.세부자산군 === cashSub1 && r.세부자산군2 === cashSub2
    )
    const currentCashVal = Number(cashFound?.[acct] ?? 0) || 0
    const targetNetFlow = accountCashInfo.preTransfer[acct] ?? 0
    const newCashTarget = currentCashVal + targetNetFlow - otherDeltas
    if (newCashTarget < 0) {
      toast.warning(
        `[${acct}] 매수 금액이 가용 현금보다 많아 잔고가 음수(${fmtMoney(newCashTarget, true)})가 됩니다.`
      )
    }
    updateMatrixOverride(`${cashRowKey}_${acct}`, newCashTarget, currentCashVal)
    toast.success(
      targetNetFlow !== 0
        ? `[${acct}] 사전 이체(${fmtDelta(targetNetFlow, true)}) 기준으로 계좌 내 현금(${cashSub2}) 상계 정산되었습니다.`
        : `[${acct}] 계좌 내 현금(${cashSub2})으로 상계 정산되었습니다.`
    )
  }

  const openCellEditor = (
    rowKey: string,
    rowLabel: string,
    account: string,
    majorKey: Major9Key,
    currentVal: number,
    targetVal: number
  ) => {
    setEditingCell({ rowKey, rowLabel, account, majorKey, currentVal, targetVal })
    setEditInputVal(String(Math.round(targetVal)))
    setEditDeltaInputVal(String(Math.round(targetVal - currentVal)))
  }

  const handleLoadScheduledQuarterlyInflow = () => {
    const monthlyPositive = cashflowSchedules
      .filter((s) => s.is_active && s.cadence === 'monthly' && s.amount_krw > 0)
      .reduce((acc, s) => acc + Number(s.amount_krw), 0)
    if (monthlyPositive <= 0) {
      setExpectedInflow(0)
      toast.info('등록된 정기 월간 현금 유입 스케줄이 없습니다.')
      return
    }
    const quarterlyPositive = Math.round(monthlyPositive * 3)
    setExpectedInflow(quarterlyPositive)
    toast.success(
      `3개월 누적 정기 유입(+${Math.round(quarterlyPositive / 10_000).toLocaleString()}만 원, 월 ${Math.round(monthlyPositive / 10_000).toLocaleString()}만×3)을 반영했습니다.`
    )
  }

  return (
    <div className="space-y-4">
      <ExecutionTaaSelectorBar {...executionTaaSelector} />

      {/* 실행용 총자산 목표금액 & 자금 유출입 컨트롤 바 (TWR 정책 비중·성과분석과 분리된 매매실행 시뮬레이터) */}
      <Card className="border-emerald-500/20 bg-gradient-to-r from-slate-900 via-slate-900 to-slate-900/90 shadow-lg">
        <CardBody className="p-4 sm:p-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 items-center">
            <div className="space-y-1 border-b md:border-b-0 md:border-r border-slate-800 pb-3 md:pb-0 pr-0 md:pr-4">
              <div className="flex items-center gap-1.5 text-xs text-slate-400 font-medium">
                <Wallet className="w-4 h-4 text-emerald-400" />
                현재 포트폴리오 총평가금액
              </div>
              <div className="text-xl font-bold font-mono text-slate-100">
                {formatKRW(currentTotalEval)} 원
              </div>
              <div className="text-[11px] text-slate-500">
                약 {Math.round(currentTotalEval / 10_000).toLocaleString()} 만원 (실행 기준선)
              </div>
            </div>

            <div className="space-y-2 border-b md:border-b-0 md:border-r border-slate-800 pb-3 md:pb-0 pr-0 md:pr-4">
              <div className="flex items-center justify-between text-xs font-medium">
                <span className="text-slate-300 flex items-center gap-1">
                  <Coins className="w-4 h-4 text-sky-400" />
                  이번 실행 예상 자금 유출입 (+입금 / -출금)
                </span>
                <span
                  className={`font-mono font-bold ${
                    expectedInflow > 0
                      ? 'text-emerald-400'
                      : expectedInflow < 0
                      ? 'text-rose-400'
                      : 'text-slate-400'
                  }`}
                >
                  {fmtDelta(expectedInflow, true)}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="number"
                  step={1_000_000}
                  value={expectedInflow}
                  onChange={(e) => setExpectedInflow(Number(e.target.value) || 0)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-1.5 text-sm font-mono text-slate-100 focus:outline-none focus:border-emerald-500"
                />
                <button
                  onClick={handleLoadScheduledQuarterlyInflow}
                  title="ALM 스케줄의 월간 정기 유입 3개월 누적(TAA 기준) 불러오기"
                  className="shrink-0 flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold bg-sky-950/60 hover:bg-sky-900/60 text-sky-300 border border-sky-700/40 cursor-pointer"
                >
                  <CalendarPlus className="w-3.5 h-3.5" />
                  정기유입
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {[-10_000_000, -5_000_000, -1_000_000, 0, 1_000_000, 5_000_000, 10_000_000].map(
                  (step) => (
                    <button
                      key={step}
                      onClick={() => {
                        if (step === 0) setExpectedInflow(0)
                        else setExpectedInflow((prev) => prev + step)
                      }}
                      className={`text-[11px] px-2 py-0.5 rounded-lg font-mono transition cursor-pointer ${
                        step === 0
                          ? 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                          : step > 0
                          ? 'bg-emerald-950/40 text-emerald-400 border border-emerald-500/20 hover:bg-emerald-900/40'
                          : 'bg-rose-950/40 text-rose-400 border border-rose-500/20 hover:bg-rose-900/40'
                      }`}
                    >
                      {step === 0 ? '0' : step > 0 ? `+${step / 10_000}만` : `${step / 10_000}만`}
                    </button>
                  )
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-medium">
                <span className="text-slate-300 flex items-center gap-1">
                  <TrendingUp className="w-4 h-4 text-emerald-400" />
                  실행 목표 총자산 (현재 + 유출입)
                </span>
                <span className="text-xs text-emerald-400 font-mono">
                  ({expectedInflow >= 0 ? '+' : ''}
                  {((expectedInflow / Math.max(1, currentTotalEval)) * 100).toFixed(1)}%)
                </span>
              </div>
              <input
                type="number"
                step={1_000_000}
                value={targetTotalEval}
                onChange={(e) => {
                  const nextTarget = Number(e.target.value) || currentTotalEval
                  setExpectedInflow(nextTarget - currentTotalEval)
                }}
                className="w-full bg-slate-950 border border-emerald-500/40 rounded-xl px-3 py-1.5 text-base font-bold font-mono text-emerald-400"
              />
              <div className="text-[11px] text-slate-400">
                {carveOutTargetKrw > 0
                  ? `격리 버퍼(${fmtMoney(carveOutTargetKrw, true)}) + 순수 투자 배분액(${fmtMoney(
                      invTargetTotal,
                      true
                    )}) = ${fmtMoney(targetTotalEval, true)}`
                  : `약 ${Math.round(targetTotalEval / 10_000).toLocaleString()} 만원 · 계좌 배정 솔버 전용(DB 미저장)`}
              </div>
            </div>
          </div>
        </CardBody>
      </Card>

      {/* DB 배정안 저장 / 불러오기 / 활성 지정 바 */}
      <div className="p-3.5 rounded-2xl bg-slate-900/95 border border-sky-500/25 text-xs space-y-2.5 shadow-md">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <FolderOpen className="w-4 h-4 text-sky-400 shrink-0" />
            <span className="font-semibold text-slate-200">저장된 11계좌 배정안:</span>
            <select
              value={activeDbPlan?.id ?? ''}
              onChange={(e) => {
                const id = Number(e.target.value)
                const found = plansForSelectedTaa.find((p) => p.id === id)
                if (found) void onLoadPlan(found)
              }}
              className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1 text-sky-200 font-medium max-w-[300px]"
            >
              <option value="">
                {plansForSelectedTaa.length > 0 ? '배정안 선택 (불러오기/활성전환)' : '저장된 배정안 없음'}
              </option>
              {plansForSelectedTaa.map((p) => {
                const dt = p.updated_at ? new Date(p.updated_at) : null
                const ts = dt
                  ? `${String(dt.getMonth() + 1).padStart(2, '0')}/${String(dt.getDate()).padStart(2, '0')} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
                  : ''
                return (
                  <option key={p.id} value={p.id}>
                    {p.is_active ? '★ ' : ''}
                    {p.plan_name} · {Math.round(Number(p.expected_inflow_krw) / 10_000).toLocaleString()}만 · {p.solver_mode === 'no_sell' ? '무매도' : '절세'} ({ts})
                  </option>
                )
              })}
            </select>
            {hasUnsavedChanges && (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 font-semibold text-[11px]">
                미저장 변경사항
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={isSavingPlan}
              onClick={() => {
                if (activeDbPlan) {
                  void onSavePlan({ asNew: false, planName: activeDbPlan.plan_name, memo: activeDbPlan.memo ?? '' })
                } else {
                  setPlanNameInput('')
                  setPlanMemoInput('')
                  setSaveDialogMode('new')
                }
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-semibold disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" /> DB 저장
            </button>
            <button
              type="button"
              disabled={isSavingPlan}
              onClick={() => {
                setPlanNameInput(activeDbPlan ? `${activeDbPlan.plan_name} (복사본)` : '')
                setPlanMemoInput(activeDbPlan?.memo ?? '')
                setSaveDialogMode('saveAs')
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-200 border border-sky-500/30 font-semibold disabled:opacity-50"
            >
              다른 이름으로 저장
            </button>
            {hasUnsavedChanges && activeDbPlan && (
              <button
                type="button"
                onClick={onRevertToDbPlan}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-950/50 hover:bg-amber-900/50 text-amber-200 border border-amber-700/40 font-semibold"
              >
                <Undo2 className="w-3.5 h-3.5" /> DB 저장본 원복
              </button>
            )}
            {activeDbPlan && (
              <button
                type="button"
                disabled={isSavingPlan}
                onClick={() => {
                  if (confirm(`"${activeDbPlan.plan_name}" 배정안을 DB에서 삭제하시겠습니까?`)) {
                    void onDeletePlan(activeDbPlan.id)
                  }
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-950/40 hover:bg-rose-900/60 text-rose-300 border border-rose-800/40 font-semibold disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" /> 삭제
              </button>
            )}
          </div>
        </div>

        {saveDialogMode && (
          <div className="pt-2.5 border-t border-slate-800 flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={planNameInput}
              onChange={(e) => setPlanNameInput(e.target.value)}
              placeholder="배정안 이름 (예: 2026Q4 500만 적립 절세안)"
              className="flex-1 min-w-[200px] bg-slate-950 border border-sky-500/40 rounded-lg px-2.5 py-1.5 text-slate-100"
            />
            <input
              type="text"
              value={planMemoInput}
              onChange={(e) => setPlanMemoInput(e.target.value)}
              placeholder="메모 (선택)"
              className="flex-1 min-w-[160px] bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-300"
            />
            <button
              type="button"
              disabled={!planNameInput.trim() || isSavingPlan}
              onClick={async () => {
                await onSavePlan({
                  asNew: true,
                  planName: planNameInput.trim(),
                  memo: planMemoInput.trim() || undefined,
                })
                setSaveDialogMode(null)
              }}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-50"
            >
              저장 & 활성 지정
            </button>
            <button
              type="button"
              onClick={() => setSaveDialogMode(null)}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700"
            >
              취소
            </button>
          </div>
        )}
      </div>

      {/* Step 5: 11계좌 절세 자동배정 솔버 바 */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 bg-slate-900/90 p-4 rounded-2xl border border-slate-800 shadow-md">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
            <span className="text-slate-400 px-2 font-medium">솔버 모드:</span>
            <button
              onClick={() => setSolverMode('no_sell')}
              className={`px-3 py-1 rounded-lg font-semibold transition ${
                solverMode === 'no_sell'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              무매도 단방향 (no_sell)
            </button>
            <button
              onClick={() => setSolverMode('tax_min_full')}
              className={`px-3 py-1 rounded-lg font-semibold transition ${
                solverMode === 'tax_min_full'
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              절세 우선 리밸런싱 (tax_min)
            </button>
          </div>

          <button
            onClick={onRunAutoSolve}
            title="Step 4 사전 현금배정 한도 내 배분 · 자산군별 계좌 우선순위(COMMON) 우선(동점 시 가용현금 순) · 1순위 세부자산군 집중 · 추가 자동 허브이체 없음"
            className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-gradient-to-r from-sky-600 to-emerald-600 hover:from-sky-500 hover:to-emerald-500 text-white shadow-lg"
          >
            <Wand2 className="w-3.5 h-3.5" />
            Step 5 · 11계좌 자동배정 초안 생성
          </button>

          <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
            <button
              onClick={() => setMatrixViewMode('combined')}
              className={`px-2.5 py-1 rounded-lg ${
                matrixViewMode === 'combined' ? 'bg-slate-800 text-slate-100 font-semibold' : 'text-slate-400'
              }`}
            >
              목표+Δ
            </button>
            <button
              onClick={() => setMatrixViewMode('deltaOnly')}
              className={`px-2.5 py-1 rounded-lg ${
                matrixViewMode === 'deltaOnly' ? 'bg-slate-800 text-slate-100 font-semibold' : 'text-slate-400'
              }`}
            >
              Δ만 보기
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={onResetMatrix}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-rose-950/40 hover:bg-rose-900/60 text-rose-300 border border-rose-800/40"
          >
            <RotateCcw className="w-3.5 h-3.5" /> 초기화
          </button>
          <button
            onClick={onGoExecution}
            className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white"
          >
            <CheckCircle2 className="w-4 h-4" /> 허브 이체 & 실행 요약 ({executionCount}개 계좌)
          </button>
        </div>
      </div>

      {/* 실시간 IPS 제약 검증 칩 */}
      <div className="p-3 bg-slate-900/70 border border-slate-800 rounded-xl text-xs flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-mono ${
              projectedCashTotal < 0
                ? 'bg-rose-950/60 text-rose-300 border-rose-600/50'
                : projectedCashTotal < minRequiredCashKrw
                ? 'bg-amber-950/50 text-amber-300 border-amber-600/40'
                : 'bg-emerald-950/40 text-emerald-300 border-emerald-700/40'
            }`}
          >
            현금성 목표잔고: {fmtMoney(projectedCashTotal, true)}
            {minRequiredCashKrw > 0 ? ` / 최소 ${fmtMoney(minRequiredCashKrw, true)}` : ''}
            {projectedCashTotal < 0 ? ' (음수 경고)' : projectedCashTotal < minRequiredCashKrw ? ' (미달)' : ' (충족)'}
          </span>
          {(maturityFloorKrw > 0 || finalMaturityDebtKrw > 0) && (
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-mono ${
                nonPensionBufferAfter >= maturityFloorKrw
                  ? 'bg-emerald-950/40 text-emerald-300 border-emerald-700/40'
                  : 'bg-amber-950/40 text-amber-300 border-amber-700/40'
              }`}
            >
              {nonPensionBufferAfter >= maturityFloorKrw ? (
                <ShieldCheck className="w-3.5 h-3.5" />
              ) : (
                <ShieldAlert className="w-3.5 h-3.5" />
              )}
              비연금 원화 버퍼: {fmtMoney(nonPensionBufferAfter, true)} / 목표{' '}
              {fmtMoney(maturityFloorKrw, true)} (α {glideAlphaPct}% · 최종{' '}
              {fmtMoney(finalMaturityDebtKrw, true)})
            </span>
          )}
          <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-300">
            폐쇄풀(추가납입 0): 한투ISA({fmtDelta(accountDeltas.deltaMap['한투ISA'] || 0)}) · 한투연금저축(
            {fmtDelta(accountDeltas.deltaMap['한투연금저축'] || 0)})
          </span>
          {lastSolverResult?.accountSummaries
            .filter((s) => s.dcIrpRiskyRatioPct !== undefined)
            .map((s) => (
              <span
                key={s.account}
                className={`px-2 py-1 rounded-lg font-mono border ${
                  (s.dcIrpRiskyRatioPct ?? 0) > 70
                    ? 'bg-rose-950/40 text-rose-300 border-rose-700/40'
                    : 'bg-slate-950 text-slate-300 border-slate-800'
                }`}
              >
                {s.account} 위험비중 {s.dcIrpRiskyRatioPct}%/70%
              </span>
            ))}
        </div>
        <div className="flex items-center gap-1.5 text-slate-400">
          <Sliders className="w-3.5 h-3.5 text-emerald-400" />
          <span>셀 클릭 시 금액 수동 미세조정 가능</span>
        </div>
      </div>

      {/* Step 4: 계좌별 현금성자산 사전 재배정 카드 (기본 펼침) */}
      <Card className="border-sky-500/20">
        <button
          type="button"
          onClick={() => setStep4Open((prev) => !prev)}
          className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-slate-800/30 transition"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-sky-200">
            {step4Open ? <ChevronDown className="w-4 h-4 text-sky-400" /> : <ChevronRight className="w-4 h-4 text-sky-400" />}
            <span>Step 4 · 계좌별 현금성자산 사전 재배정 (자동 허브이체 없음)</span>
            <span className="font-mono font-normal text-slate-400">
              풀 {fmtMoney(accountCashInfo.poolTotal, true)} (보유 {fmtMoney(accountCashInfo.totalCurCash)} + 유출입 {fmtDelta(expectedInflow)})
            </span>
          </div>
          <span className="text-[11px] text-slate-400">
            {hubAcct} 잔여 자동정산 · 각 계좌 가용현금 한도 내 Step 5 매수
          </span>
        </button>
        {step4Open && (
          <CardBody className="pt-0 pb-3 px-4 overflow-x-auto border-t border-slate-800/70">
            <table className="w-full text-[11px] text-left border-collapse mt-2">
              <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                <tr className="whitespace-nowrap">
                  <th className="py-1.5 px-2">항목</th>
                  {ALLOCATION_ACCOUNTS.map((acct) => {
                    const rule = accountIpsRules[acct]
                    const isHub = acct === hubAcct
                    return (
                      <th key={acct} className="py-1.5 px-1.5 text-right min-w-[82px]">
                        <div>{acct}</div>
                        <div className="text-[9px] font-normal text-slate-500">
                          {isHub ? '허브·자동' : rule?.allowNewContribution === false ? '폐쇄풀' : rule?.withdrawalAllowed === false ? '인출잠금' : '자유'}
                        </div>
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50 font-mono">
                <tr>
                  <td className="py-1.5 px-2 font-sans text-slate-400">현재 현금</td>
                  {ALLOCATION_ACCOUNTS.map((acct) => (
                    <td key={acct} className="py-1.5 px-1.5 text-right text-slate-300">
                      {fmtMoney(accountCashInfo.curCash[acct])}
                    </td>
                  ))}
                </tr>
                <tr>
                  <td className="py-1.5 px-2 font-sans text-sky-300">사전 이체</td>
                  {ALLOCATION_ACCOUNTS.map((acct) => {
                    const isHub = acct === hubAcct
                    const v = accountCashInfo.preTransfer[acct] ?? 0
                    const rule = accountIpsRules[acct]
                    const capBreach =
                      !isHub &&
                      ((rule?.annualContributionCapKrw && v > rule.annualContributionCapKrw) ||
                        (rule?.allowNewContribution === false && v > 0) ||
                        (rule?.withdrawalAllowed === false && v < 0))
                    return (
                      <td key={acct} className="py-1 px-1 text-right">
                        {isHub ? (
                          <span className={`font-semibold ${v >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {fmtDelta(v)}
                          </span>
                        ) : (
                          <div className="space-y-0.5">
                            <input
                              type="number"
                              step={unitMode === 'man' ? 10 : 100000}
                              value={unitMode === 'man' ? Math.round(v / 10_000) : v}
                              onChange={(e) => {
                                const raw = Number(e.target.value) || 0
                                onChangeCashTransferDelta(acct, unitMode === 'man' ? raw * 10_000 : raw)
                              }}
                              className={`w-full px-1.5 py-0.5 bg-slate-950 border rounded text-right text-[11px] ${
                                capBreach ? 'border-amber-500 text-amber-300' : 'border-slate-700 text-slate-100'
                              }`}
                            />
                            {capBreach && (
                              <div className="text-[9px] font-sans text-amber-400">
                                {rule?.allowNewContribution === false && v > 0
                                  ? '폐쇄풀'
                                  : rule?.withdrawalAllowed === false && v < 0
                                  ? '인출잠금'
                                  : '한도초과'}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                    )
                  })}
                </tr>
                <tr className="bg-slate-900/60">
                  <td className="py-1.5 px-2 font-sans text-slate-200 font-semibold">배정 전 현금</td>
                  {ALLOCATION_ACCOUNTS.map((acct) => {
                    const after = accountCashInfo.preCashAfter[acct] ?? 0
                    return (
                      <td
                        key={acct}
                        className={`py-1.5 px-1.5 text-right font-semibold ${
                          after < 0 ? 'text-rose-400' : 'text-emerald-300'
                        }`}
                      >
                        {fmtMoney(after)}
                        {after < 0 && <div className="text-[9px] font-sans text-rose-400">현금부족</div>}
                      </td>
                    )
                  })}
                </tr>
              </tbody>
            </table>
          </CardBody>
        )}
      </Card>

      {/* 9대 자산군 × 22 세부행 × 11 계좌 매트릭스 */}
      <Card>
        <CardBody className="p-0 overflow-auto max-h-[calc(100vh-300px)]">
          <table className="w-full text-xs text-left border-collapse">
            <thead className="sticky top-0 z-20">
              <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 font-medium whitespace-nowrap">
                <th className="py-3 px-3 min-w-[165px] sticky left-0 z-30 bg-slate-900 border-r border-slate-800 shadow-[2px_0_5px_rgba(0,0,0,0.5)]">
                  9대 자산군 / 세부자산군
                </th>
                {ALLOCATION_ACCOUNTS.map((acct) => (
                  <th
                    key={acct}
                    title={accountIpsRules[acct]?.role || acct}
                    className="py-3 px-2 text-right min-w-[85px]"
                  >
                    <div>{acct}</div>
                    <div className="text-[9px] text-slate-500 font-normal">
                      {accountIpsRules[acct]?.isHub
                        ? '중앙허브'
                        : accountIpsRules[acct]?.allowNewContribution === false
                        ? '폐쇄풀'
                        : accountIpsRules[acct]?.withdrawalAllowed === false
                        ? '인출잠금'
                        : '자유'}
                    </div>
                  </th>
                ))}
                <th className="py-3 px-3 text-right font-bold text-slate-100 border-l border-slate-800 bg-slate-900 min-w-[90px]">
                  합계
                </th>
                <th className="py-3 px-3 text-right font-bold text-slate-300 min-w-[64px]">
                  비중
                </th>
                <th className="py-3 px-3 text-right font-bold text-sky-400 min-w-[85px]">목표 증감</th>
                <th className="py-3 px-3 text-right font-bold text-emerald-400 min-w-[85px]">
                  배분 증감
                </th>
                <th className="py-3 px-3 text-right font-bold text-slate-100 min-w-[90px]">
                  배분 잔액
                </th>
                <th className="py-3 px-3 text-right font-bold text-emerald-300 min-w-[70px]">
                  배분 비중
                </th>
                <th className="py-3 px-3 text-right font-bold text-amber-400 min-w-[95px]">
                  미배분 잔액
                </th>
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-800/60 font-mono whitespace-nowrap">
              {MAJOR_9_ASSETS.map((major) => {
                const targetTradeAmt = targetTradeByMajor9[major.key] || 0
                const allocatedDelta = majorAllocatedDeltas[major.key] || 0
                const unallocatedRemaining = targetTradeAmt - allocatedDelta
                const isCompleted = Math.abs(unallocatedRemaining) < 50_000

                return (
                  <Fragment key={major.key}>
                    <tr className="bg-slate-900/90 font-semibold text-slate-200 border-t-2 border-slate-700/80">
                      <td className="py-2.5 px-3 font-sans sticky left-0 z-10 bg-slate-900 border-r border-slate-800 shadow-[2px_0_5px_rgba(0,0,0,0.5)]">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: major.color }}
                          />
                          <span className="font-bold text-slate-100">{major.label}</span>
                        </div>
                      </td>

                      {ALLOCATION_ACCOUNTS.map((acct) => {
                        let acctSubTotal = 0
                        let acctSubDelta = 0
                        for (const sub of major.subRows) {
                          const rowKey = `${sub.자산군}_${sub.세부자산군}_${sub.세부자산군2}`
                          const found = accountAllo.find(
                            (r) =>
                              r.자산군 === sub.자산군 &&
                              r.세부자산군 === sub.세부자산군 &&
                              r.세부자산군2 === sub.세부자산군2
                          )
                          const cur = Number(found?.[acct] ?? 0) || 0
                          const target =
                            matrixOverrides[`${rowKey}_${acct}`] !== undefined
                              ? matrixOverrides[`${rowKey}_${acct}`]
                              : cur
                          acctSubTotal += target
                          acctSubDelta += target - cur
                        }
                        return (
                          <td
                            key={acct}
                            className={`py-2 px-2 text-right ${
                              acctSubTotal === 0 ? 'text-slate-600' : 'text-slate-300'
                            }`}
                          >
                            {matrixViewMode === 'deltaOnly' ? (
                              acctSubDelta !== 0 ? (
                                <span
                                  className={acctSubDelta > 0 ? 'text-emerald-400' : 'text-rose-400'}
                                >
                                  {fmtDelta(acctSubDelta)}
                                </span>
                              ) : (
                                '-'
                              )
                            ) : acctSubTotal === 0 ? (
                              '-'
                            ) : (
                              fmtMoney(acctSubTotal)
                            )}
                          </td>
                        )
                      })}

                      <td className="py-2 px-3 text-right font-bold border-l border-slate-800 text-slate-100">
                        {fmtMoney(currentAmounts[major.key] || 0)}
                      </td>
                      <td className="py-2 px-3 text-right font-semibold text-slate-300">
                        {fmtPct1(currentAmounts[major.key] || 0, currentTotalEval)}
                      </td>
                      <td className="py-2 px-3 text-right font-bold text-sky-400">
                        {major.key === '현금성자산' ? (
                          <div className="flex flex-col items-end leading-tight">
                            <span>{fmtDelta(targetTradeAmt)}</span>
                            <span className="text-[9px] font-sans font-normal text-amber-300">잔여 자동</span>
                          </div>
                        ) : editingTargetKey === major.key ? (
                          <div className="flex items-center justify-end gap-1">
                            <input
                              type="number"
                              autoFocus
                              value={editingTargetVal}
                              onChange={(e) => setEditingTargetVal(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  const raw = Number(editingTargetVal) || 0
                                  onChangeTargetDeltaOverride(
                                    major.key,
                                    unitMode === 'man' ? raw * 10_000 : raw
                                  )
                                  setEditingTargetKey(null)
                                } else if (e.key === 'Escape') {
                                  setEditingTargetKey(null)
                                }
                              }}
                              className="w-20 bg-slate-950 border border-sky-500 rounded px-1.5 py-0.5 text-right text-sky-200 text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const raw = Number(editingTargetVal) || 0
                                onChangeTargetDeltaOverride(
                                  major.key,
                                  unitMode === 'man' ? raw * 10_000 : raw
                                )
                                setEditingTargetKey(null)
                              }}
                              className="text-emerald-400 hover:text-emerald-300"
                            >
                              <Check className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              title={`공식 산출: ${fmtDelta(formulaTargetTradeByMajor9[major.key], true)} (클릭하여 직접 수정)`}
                              onClick={() => {
                                setEditingTargetKey(major.key)
                                setEditingTargetVal(
                                  String(
                                    unitMode === 'man'
                                      ? Math.round(targetTradeAmt / 10_000)
                                      : Math.round(targetTradeAmt)
                                  )
                                )
                              }}
                              className={`hover:underline cursor-pointer ${
                                targetDeltaOverrides[major.key] !== undefined
                                  ? 'text-amber-300'
                                  : 'text-sky-400'
                              }`}
                            >
                              {fmtDelta(targetTradeAmt)}
                            </button>
                            {targetDeltaOverrides[major.key] !== undefined && (
                              <button
                                type="button"
                                title="공식값으로 원복"
                                onClick={() => onChangeTargetDeltaOverride(major.key, null)}
                                className="text-slate-400 hover:text-amber-300 text-[10px]"
                              >
                                ↺
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-bold ${
                          allocatedDelta > 0
                            ? 'text-emerald-400'
                            : allocatedDelta < 0
                            ? 'text-rose-400'
                            : 'text-slate-400'
                        }`}
                      >
                        {fmtDelta(allocatedDelta)}
                      </td>
                      <td className="py-2 px-3 text-right font-bold text-slate-100">
                        {fmtMoney((currentAmounts[major.key] || 0) + allocatedDelta)}
                      </td>
                      <td className="py-2 px-3 text-right font-semibold text-emerald-300">
                        {fmtPct1(
                          (currentAmounts[major.key] || 0) + allocatedDelta,
                          allocatedTotalEval
                        )}
                      </td>
                      <td className="py-2 px-3 text-right font-bold">
                        {isCompleted ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 text-[10px] border border-emerald-500/30">
                            <Check className="w-3 h-3" /> 완료
                          </span>
                        ) : (
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono ${
                              unallocatedRemaining > 0
                                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                                : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                            }`}
                          >
                            {unallocatedRemaining > 0 ? '부족 ' : '초과 '}
                            {fmtDelta(unallocatedRemaining)}
                          </span>
                        )}
                      </td>
                    </tr>

                    {major.subRows.map((sub) => {
                      const rowKey = `${sub.자산군}_${sub.세부자산군}_${sub.세부자산군2}`
                      const found = accountAllo.find(
                        (r) =>
                          r.자산군 === sub.자산군 &&
                          r.세부자산군 === sub.세부자산군 &&
                          r.세부자산군2 === sub.세부자산군2
                      )

                      let rowCurTotal = 0
                      let rowTargetTotal = 0
                      let rowDelta = 0
                      for (const acct of ALLOCATION_ACCOUNTS) {
                        const cur = Number(found?.[acct] ?? 0) || 0
                        const target =
                          matrixOverrides[`${rowKey}_${acct}`] !== undefined
                            ? matrixOverrides[`${rowKey}_${acct}`]
                            : cur
                        rowCurTotal += cur
                        rowTargetTotal += target
                        rowDelta += target - cur
                      }

                      return (
                        <tr key={rowKey} className="hover:bg-slate-800/40 transition">
                          <td className="py-2 px-3 font-sans text-slate-300 pl-6 sticky left-0 z-10 bg-slate-950 border-r border-slate-800 shadow-[2px_0_5px_rgba(0,0,0,0.5)] truncate max-w-[180px]">
                            {sub.name}
                          </td>
                          {ALLOCATION_ACCOUNTS.map((acct) => {
                            const curVal = Number(found?.[acct] ?? 0) || 0
                            const cellKey = `${rowKey}_${acct}`
                            const isOverridden = matrixOverrides[cellKey] !== undefined
                            const targetVal = isOverridden ? matrixOverrides[cellKey] : curVal
                            const delta = targetVal - curVal
                            const ipsAllowed =
                              accountIpsRules[acct]?.allowedMajor9.includes(major.key) ?? true

                            return (
                              <td
                                key={acct}
                                onClick={() =>
                                  openCellEditor(
                                    rowKey,
                                    `${acct} > ${sub.name}`,
                                    acct,
                                    major.key,
                                    curVal,
                                    targetVal
                                  )
                                }
                                title={`${ipsAllowed ? 'IPS 허용' : '⚠️ IPS 비허용 자산군'} | 현재: ${fmtMoney(
                                  curVal,
                                  true
                                )}, 목표: ${fmtMoney(targetVal, true)}`}
                                className={`py-2 px-2 text-right cursor-pointer transition select-none ${
                                  isOverridden
                                    ? delta > 0
                                      ? 'bg-emerald-950/40 hover:bg-emerald-900/50 text-emerald-300 font-semibold'
                                      : 'bg-rose-950/40 hover:bg-rose-900/50 text-rose-300 font-semibold'
                                    : curVal === 0
                                    ? ipsAllowed
                                      ? 'text-slate-600 hover:bg-slate-800/50'
                                      : 'text-slate-700/60 bg-slate-950/40 hover:bg-slate-800/50'
                                    : 'text-slate-300 hover:bg-slate-800/60'
                                }`}
                              >
                                {matrixViewMode === 'deltaOnly' ? (
                                  delta !== 0 ? (
                                    <span className={delta > 0 ? 'text-emerald-400' : 'text-rose-400'}>
                                      {fmtDelta(delta)}
                                    </span>
                                  ) : (
                                    '-'
                                  )
                                ) : (
                                  <div>
                                    <div>{targetVal === 0 ? '-' : fmtMoney(targetVal)}</div>
                                    {isOverridden && delta !== 0 && (
                                      <div
                                        className={`text-[9px] font-mono leading-none ${
                                          delta > 0 ? 'text-emerald-400' : 'text-rose-400'
                                        }`}
                                      >
                                        {fmtDelta(delta)}
                                      </div>
                                    )}
                                  </div>
                                )}
                              </td>
                            )
                          })}
                          <td className="py-2 px-3 text-right font-semibold border-l border-slate-800 text-slate-200 bg-slate-900/40">
                            {fmtMoney(rowCurTotal)}
                          </td>
                          <td className="py-2 px-3 text-right text-slate-400 bg-slate-900/30">
                            {fmtPct1(rowCurTotal, currentTotalEval)}
                          </td>
                          <td className="py-2 px-3 text-right text-slate-600">-</td>
                          <td
                            className={`py-2 px-3 text-right ${
                              rowDelta > 0
                                ? 'text-emerald-400'
                                : rowDelta < 0
                                ? 'text-rose-400'
                                : 'text-slate-500'
                            }`}
                          >
                            {rowDelta !== 0 ? fmtDelta(rowDelta) : '-'}
                          </td>
                          <td className="py-2 px-3 text-right font-semibold text-slate-200 bg-slate-900/40">
                            {fmtMoney(rowTargetTotal)}
                          </td>
                          <td className="py-2 px-3 text-right text-emerald-300/90 bg-slate-900/30">
                            {fmtPct1(rowTargetTotal, allocatedTotalEval)}
                          </td>
                          <td className="py-2 px-3 text-right text-slate-600">-</td>
                        </tr>
                      )
                    })}
                  </Fragment>
                )
              })}
            </tbody>

            <tfoot className="border-t-2 border-slate-600 bg-slate-900 text-slate-200">
              <tr className="whitespace-nowrap">
                <td className="py-2.5 px-3 font-sans font-semibold sticky left-0 z-10 bg-slate-900 border-r border-slate-800 text-slate-400">
                  현재 계좌 합계
                </td>
                {ALLOCATION_ACCOUNTS.map((acct) => (
                  <td key={acct} className="py-2 px-2 text-right text-slate-400">
                    {fmtMoney(accountDeltas.curMap[acct])}
                  </td>
                ))}
                <td className="py-2.5 px-3 text-right font-bold border-l border-slate-800 text-slate-300">
                  {fmtMoney(currentTotalEval)}
                </td>
                <td className="py-2.5 px-3 text-right font-semibold text-slate-300">
                  {currentTotalEval > 0 ? '100.0%' : '0.0%'}
                </td>
                <td colSpan={5} className="text-slate-600 px-3 text-center">
                  (현재 총자산)
                </td>
              </tr>

              <tr className="whitespace-nowrap bg-slate-900/80 font-semibold">
                <td className="py-2.5 px-3 font-sans sticky left-0 z-10 bg-slate-900 border-r border-slate-800 text-emerald-400">
                  배분 후 계좌 합계
                </td>
                {ALLOCATION_ACCOUNTS.map((acct) => (
                  <td key={acct} className="py-2 px-2 text-right text-slate-100">
                    {fmtMoney(accountDeltas.targetMap[acct])}
                  </td>
                ))}
                <td className="py-2.5 px-3 text-right text-slate-600 border-l border-slate-800">
                  -
                </td>
                <td className="py-2.5 px-3 text-right text-slate-600">-</td>
                <td className="py-2.5 px-3 text-right text-sky-400 font-mono">
                  {fmtDelta(expectedInflow)}
                </td>
                <td
                  className={`py-2.5 px-3 text-right font-mono ${
                    totalNetDelta > 0
                      ? 'text-emerald-400'
                      : totalNetDelta < 0
                      ? 'text-rose-400'
                      : 'text-slate-400'
                  }`}
                >
                  {fmtDelta(totalNetDelta)}
                </td>
                <td className="py-2.5 px-3 text-right font-bold text-emerald-400">
                  {fmtMoney(allocatedTotalEval)}
                </td>
                <td className="py-2.5 px-3 text-right font-semibold text-emerald-300">
                  {allocatedTotalEval > 0 ? '100.0%' : '0.0%'}
                </td>
                <td className="text-slate-400 px-3 text-right font-mono text-xs">
                  목표: {fmtMoney(targetTotalEval)}
                </td>
              </tr>

              <tr className="whitespace-nowrap bg-slate-950/90 font-bold border-t border-slate-800">
                <td className="py-3 px-3 font-sans sticky left-0 z-10 bg-slate-950 border-r border-slate-800 text-sky-400">
                  <div>계좌 순증감 (입출금)</div>
                  <div className="text-[10px] text-slate-500 font-normal">Step 4 사전이체 기준 정산</div>
                </td>
                {ALLOCATION_ACCOUNTS.map((acct) => {
                  const netDelta = accountDeltas.deltaMap[acct] || 0
                  const preTarget = accountCashInfo.preTransfer[acct] ?? 0
                  const settleGap = netDelta - preTarget
                  const isZero = Math.abs(netDelta) < 1000
                  const isBalanced = Math.abs(settleGap) < 1000
                  return (
                    <td key={acct} className="py-2.5 px-2 text-right">
                      <div
                        className={
                          isZero
                            ? 'text-slate-400'
                            : netDelta > 0
                            ? 'text-emerald-400'
                            : 'text-rose-400'
                        }
                      >
                        {isZero ? '0' : fmtDelta(netDelta)}
                      </div>
                      {isBalanced ? (
                        preTarget !== 0 && (
                          <div className="mt-1 text-[9px] font-sans font-normal text-emerald-400/80">
                            이체일치
                          </div>
                        )
                      ) : (
                        <button
                          onClick={() => handleAutoBalanceAccountCash(acct)}
                          title={`사전 이체(${fmtDelta(preTarget, true)}) 대비 차액 ${fmtDelta(settleGap, true)} 현금 정산`}
                          className="mt-1 text-[9px] px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-sky-300 font-sans font-normal border border-slate-700"
                        >
                          현금정산
                        </button>
                      )}
                    </td>
                  )
                })}
                <td className="py-3 px-3 text-right text-slate-600 border-l border-slate-800">-</td>
                <td className="py-3 px-3 text-right text-slate-600">-</td>
                <td className="py-3 px-3 text-right font-bold text-sky-400">
                  {fmtDelta(expectedInflow)}
                </td>
                <td className="py-3 px-3 text-right font-bold text-sky-400">
                  {fmtDelta(totalNetDelta)}
                </td>
                <td colSpan={3} className="px-3 text-right text-xs font-mono">
                  {Math.abs(totalNetDelta - expectedInflow) < 50_000 ? (
                    <span className="text-emerald-400 font-semibold flex items-center justify-end gap-1">
                      <Check className="w-4 h-4" /> 목표 유출입과 일치
                    </span>
                  ) : (
                    <span className="text-amber-400 flex items-center justify-end gap-1">
                      <AlertCircle className="w-4 h-4" /> 유출입 목표({fmtMoney(expectedInflow)})와
                      격차
                    </span>
                  )}
                </td>
              </tr>
            </tfoot>
          </table>
        </CardBody>
      </Card>

      {/* 셀 편집 모달 */}
      {editingCell && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-md p-6 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-100">{editingCell.rowLabel}</h3>
                <p className="text-xs text-slate-400 font-medium">
                  9대 자산군: {editingCell.majorKey} • 계좌: {editingCell.account}
                </p>
              </div>
              <button
                onClick={() => setEditingCell(null)}
                className="p-1 rounded-lg hover:bg-slate-800 text-slate-400"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {!accountIpsRules[editingCell.account]?.allowedMajor9.includes(
              editingCell.majorKey
            ) && (
              <div className="p-2.5 rounded-xl bg-amber-950/40 border border-amber-600/40 text-xs text-amber-300 flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>
                  [{editingCell.account}] IPS 규정상 {editingCell.majorKey} 신규 편입이 제한되어
                  있습니다.
                </span>
              </div>
            )}

            <div className="space-y-4 text-xs">
              <div className="flex items-center justify-between p-3 rounded-xl bg-slate-950 border border-slate-800">
                <span className="text-slate-400">현재 보유 평가금액:</span>
                <span className="font-mono font-bold text-slate-200 text-sm">
                  {formatKRW(editingCell.currentVal)} 원
                </span>
              </div>

              <div className="space-y-1.5">
                <label className="text-slate-300 font-medium flex items-center justify-between">
                  <span>변경 후 목표금액 (원)</span>
                  <span className="text-slate-500 font-mono">
                    약 {Math.round(Number(editInputVal || 0) / 10_000).toLocaleString()} 만원
                  </span>
                </label>
                <input
                  type="number"
                  step={100_000}
                  value={editInputVal}
                  onChange={(e) => {
                    const val = e.target.value
                    setEditInputVal(val)
                    setEditDeltaInputVal(String((Number(val) || 0) - editingCell.currentVal))
                  }}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono text-slate-100"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-slate-300 font-medium flex items-center justify-between">
                  <span>매수(+)/매도(-) 증감액 (Δ)</span>
                  <span
                    className={`font-mono font-bold ${
                      Number(editDeltaInputVal || 0) > 0
                        ? 'text-emerald-400'
                        : Number(editDeltaInputVal || 0) < 0
                        ? 'text-rose-400'
                        : 'text-slate-400'
                    }`}
                  >
                    {Number(editDeltaInputVal || 0) > 0 ? '+' : ''}
                    {Math.round(Number(editDeltaInputVal || 0) / 10_000).toLocaleString()} 만원
                  </span>
                </label>
                <input
                  type="number"
                  step={100_000}
                  value={editDeltaInputVal}
                  onChange={(e) => {
                    const delta = e.target.value
                    setEditDeltaInputVal(delta)
                    setEditInputVal(String(editingCell.currentVal + (Number(delta) || 0)))
                  }}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono text-slate-100"
                />
              </div>

              <div className="flex flex-wrap gap-1.5">
                {[-5_000_000, -1_000_000, -500_000, 500_000, 1_000_000, 5_000_000].map((step) => (
                  <button
                    key={step}
                    onClick={() => {
                      const curTarget = Number(editInputVal) || editingCell.currentVal
                      const nextTarget = Math.max(0, curTarget + step)
                      setEditInputVal(String(nextTarget))
                      setEditDeltaInputVal(String(nextTarget - editingCell.currentVal))
                    }}
                    className={`px-2.5 py-1 rounded-lg text-xs font-mono ${
                      step > 0
                        ? 'bg-emerald-950/40 text-emerald-400 border border-emerald-500/20'
                        : 'bg-rose-950/40 text-rose-400 border border-rose-500/20'
                    }`}
                  >
                    {step > 0 ? `+${step / 10_000}만` : `${step / 10_000}만`}
                  </button>
                ))}
                <button
                  onClick={() => {
                    setEditInputVal('0')
                    setEditDeltaInputVal(String(-editingCell.currentVal))
                  }}
                  className="px-2.5 py-1 rounded-lg text-xs bg-slate-800 text-rose-300"
                >
                  전액 매도
                </button>
                <button
                  onClick={() => {
                    setEditInputVal(String(editingCell.currentVal))
                    setEditDeltaInputVal('0')
                  }}
                  className="px-2.5 py-1 rounded-lg text-xs bg-slate-800 text-slate-300"
                >
                  원래대로
                </button>
              </div>

              {(() => {
                const targetTradeAmt = targetTradeByMajor9[editingCell.majorKey] || 0
                const allocatedDelta = majorAllocatedDeltas[editingCell.majorKey] || 0
                const currentCellDelta = editingCell.targetVal - editingCell.currentVal
                const remainingForOthers = targetTradeAmt - (allocatedDelta - currentCellDelta)
                return (
                  <button
                    onClick={() => {
                      const newTarget = Math.max(0, editingCell.currentVal + remainingForOthers)
                      setEditInputVal(String(newTarget))
                      setEditDeltaInputVal(String(newTarget - editingCell.currentVal))
                    }}
                    className="w-full py-2 px-3 rounded-xl bg-sky-950/40 hover:bg-sky-900/50 text-sky-300 border border-sky-600/30 flex items-center justify-between font-semibold"
                  >
                    <span>⭐ [{editingCell.majorKey}] 미배분 잔액 전액 반영</span>
                    <span className="font-mono text-sky-400">
                      {fmtDelta(remainingForOthers, true)}
                    </span>
                  </button>
                )
              })()}
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-800">
              <button
                onClick={() => setEditingCell(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-800 text-slate-300"
              >
                취소
              </button>
              <button
                onClick={() => {
                  const finalTarget = Number(editInputVal) || 0
                  updateMatrixOverride(
                    `${editingCell.rowKey}_${editingCell.account}`,
                    finalTarget,
                    editingCell.currentVal
                  )
                  setEditingCell(null)
                  toast.success(`${editingCell.rowLabel} 목표금액이 반영되었습니다.`)
                }}
                className="px-5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white"
              >
                적용하기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
