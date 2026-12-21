import { SupabaseClient } from '@supabase/supabase-js'
import { TABLES } from '@/lib/supabase/tables'
import { LiabilityRow, LiabilityTransactionRow } from '@/lib/engine/alm-tpa-types'
export { shouldAutoEnableRepayAtMaturity } from '@/lib/engine/liability-engine'

export interface SyncLiabilityResult {
  liabilityId: number
  currentPrincipalKrw: number
  interestSynced: boolean
  principalSynced: boolean
  createdCount: number
  updatedCount: number
  deactivatedCount: number
  activeScheduleCount: number
}

/**
 * 부채 원장(liabilities + liability_transactions)과 alm_cashflow_schedules 간의
 * 양방향 자동 동기화 서비스.
 * - 완제(currentPrincipal <= 0) 시 연결된 모든 스케줄을 is_active = false 처리
 * - 활성(currentPrincipal > 0) 시 이자(debt_interest) 및 만기원금(debt_principal) 스케줄 Upsert
 */
export async function syncLiabilityCashflowSchedules(
  supabase: SupabaseClient,
  liabilityId: number
): Promise<SyncLiabilityResult> {
  const [{ data: liability, error: liabErr }, { data: txRows, error: txErr }] =
    await Promise.all([
      supabase.from(TABLES.liabilities).select('*').eq('id', liabilityId).single(),
      supabase
        .from(TABLES.liability_transactions)
        .select('*')
        .eq('liability_id', liabilityId)
        .order('tx_date', { ascending: true }),
    ])

  if (liabErr || !liability) {
    throw new Error(`[syncLiabilityCashflowSchedules] 부채 조회 실패: ${liabErr?.message}`)
  }
  if (txErr) {
    throw new Error(`[syncLiabilityCashflowSchedules] 거래 조회 실패: ${txErr.message}`)
  }

  const l = liability as LiabilityRow
  const txs = (txRows || []) as LiabilityTransactionRow[]

  let totalDrawdown = 0
  let totalRepayment = 0
  let firstDrawdownDate: string | null = null

  for (const tx of txs) {
    const amt = Number(tx.amount_krw) || 0
    if (tx.tx_type === 'drawdown') {
      totalDrawdown += amt
      if (!firstDrawdownDate || tx.tx_date < firstDrawdownDate) {
        firstDrawdownDate = tx.tx_date.slice(0, 10)
      }
    } else if (tx.tx_type === 'repayment') {
      totalRepayment += amt
    }
  }

  const currentPrincipal = totalDrawdown - totalRepayment

  const { data: existingSchedules, error: schedErr } = await supabase
    .from(TABLES.alm_cashflow_schedules)
    .select('*')
    .eq('liability_id', liabilityId)

  if (schedErr) {
    throw new Error(`[syncLiabilityCashflowSchedules] 스케줄 조회 실패: ${schedErr.message}`)
  }

  const existingList = existingSchedules || []
  const interestSched = existingList.find((s) => s.flow_type === 'debt_interest')
  const principalSched = existingList.find((s) => s.flow_type === 'debt_principal')

  let createdCount = 0
  let updatedCount = 0
  let deactivatedCount = 0
  let interestSynced = false
  let principalSynced = false

  // 1. 완제 처리: 연결된 모든 스케줄 비활성화
  if (currentPrincipal <= 0) {
    const activeExisting = existingList.filter((s) => s.is_active).length
    if (existingList.length > 0) {
      const { error: deactErr } = await supabase
        .from(TABLES.alm_cashflow_schedules)
        .update({ is_active: false, updated_at: new Date().toISOString() })
        .eq('liability_id', liabilityId)
      if (deactErr) {
        throw new Error(`[syncLiabilityCashflowSchedules] 완제 비활성화 실패: ${deactErr.message}`)
      }
      deactivatedCount = activeExisting
    }
    return {
      liabilityId,
      currentPrincipalKrw: currentPrincipal,
      interestSynced: false,
      principalSynced: false,
      createdCount,
      updatedCount,
      deactivatedCount,
      activeScheduleCount: 0,
    }
  }

  const account = l.interest_account || '한투'
  const annualRate = Number(l.annual_rate_pct) || 0
  const interestCadence = l.interest_cadence === 'monthly' ? 'monthly' : 'annual'
  const defaultStartDate =
    firstDrawdownDate || `${new Date().getFullYear()}-12-31`

  // 2. 이자 스케줄 (debt_interest) 동기화
  if (annualRate > 0) {
    const annualInterest = currentPrincipal * (annualRate / 100)
    const periodicAmount =
      interestCadence === 'monthly'
        ? -Math.round(annualInterest / 12)
        : -Math.round(annualInterest)

    if (interestSched) {
      const { error: upErr } = await supabase
        .from(TABLES.alm_cashflow_schedules)
        .update({
          title: `${l.title} 이자`,
          account,
          cadence: interestCadence,
          amount_krw: periodicAmount,
          end_date: l.maturity_date || null,
          is_active: true,
          updated_at: new Date().toISOString(),
        })
        .eq('id', interestSched.id)
      if (upErr) throw new Error(`[sync] 이자 스케줄 업데이트 실패: ${upErr.message}`)
      updatedCount += 1
    } else {
      const { error: insErr } = await supabase
        .from(TABLES.alm_cashflow_schedules)
        .insert({
          title: `${l.title} 이자`,
          account,
          flow_type: 'debt_interest',
          cadence: interestCadence,
          amount_krw: periodicAmount,
          growth_rate_pct: 0,
          start_date: defaultStartDate,
          end_date: l.maturity_date || null,
          is_active: true,
          liability_id: liabilityId,
          note: '부채 원장 자동 동기화',
        })
      if (insErr) throw new Error(`[sync] 이자 스케줄 생성 실패: ${insErr.message}`)
      createdCount += 1
    }
    interestSynced = true
  } else if (interestSched && interestSched.is_active) {
    await supabase
      .from(TABLES.alm_cashflow_schedules)
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq('id', interestSched.id)
    deactivatedCount += 1
  }

  // 3. 만기원금 스케줄 (debt_principal) 동기화
  if (l.repay_at_maturity && l.maturity_date) {
    if (principalSched) {
      const { error: upErr } = await supabase
        .from(TABLES.alm_cashflow_schedules)
        .update({
          title: `${l.title} 만기상환`,
          account,
          cadence: 'one_off',
          amount_krw: -currentPrincipal,
          start_date: l.maturity_date,
          end_date: l.maturity_date,
          is_active: true,
          updated_at: new Date().toISOString(),
        })
        .eq('id', principalSched.id)
      if (upErr) throw new Error(`[sync] 만기상환 스케줄 업데이트 실패: ${upErr.message}`)
      updatedCount += 1
    } else {
      const { error: insErr } = await supabase
        .from(TABLES.alm_cashflow_schedules)
        .insert({
          title: `${l.title} 만기상환`,
          account,
          flow_type: 'debt_principal',
          cadence: 'one_off',
          amount_krw: -currentPrincipal,
          growth_rate_pct: 0,
          start_date: l.maturity_date,
          end_date: l.maturity_date,
          is_active: true,
          liability_id: liabilityId,
          note: '부채 원장 자동 동기화',
        })
      if (insErr) throw new Error(`[sync] 만기상환 스케줄 생성 실패: ${insErr.message}`)
      createdCount += 1
    }
    principalSynced = true
  } else if (principalSched && principalSched.is_active) {
    await supabase
      .from(TABLES.alm_cashflow_schedules)
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq('id', principalSched.id)
    deactivatedCount += 1
  }

  return {
    liabilityId,
    currentPrincipalKrw: currentPrincipal,
    interestSynced,
    principalSynced,
    createdCount,
    updatedCount,
    deactivatedCount,
    activeScheduleCount: (interestSynced ? 1 : 0) + (principalSynced ? 1 : 0),
  }
}
