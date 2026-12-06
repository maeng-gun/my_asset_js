import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { TABLES } from '@/lib/supabase/tables'
import { LiabilityTransactionRow, LiabilityTxType } from '@/lib/engine/alm-tpa-types'
import { syncLiabilityCashflowSchedules } from '@/lib/services/liability-sync'

const VALID_TX_TYPES = new Set<LiabilityTxType>(['drawdown', 'repayment', 'interest'])

async function validateNoOverRepayment(
  txs: LiabilityTransactionRow[]
): Promise<{ ok: boolean; principal: number }> {
  let drawdown = 0
  let repayment = 0
  for (const t of txs) {
    const amt = Number(t.amount_krw) || 0
    if (t.tx_type === 'drawdown') drawdown += amt
    else if (t.tx_type === 'repayment') repayment += amt
  }
  const principal = drawdown - repayment
  return { ok: principal >= 0, principal }
}

export async function GET(req: NextRequest) {
  try {
    const supabase = createAdminClient()
    const { searchParams } = new URL(req.url)
    const liabilityId = searchParams.get('liabilityId')
    const startDate = searchParams.get('startDate')
    const endDate = searchParams.get('endDate')

    let query = supabase
      .from(TABLES.liability_transactions)
      .select('*')
      .order('tx_date', { ascending: false })
      .order('id', { ascending: false })

    if (liabilityId) query = query.eq('liability_id', Number(liabilityId))
    if (startDate) query = query.gte('tx_date', startDate.slice(0, 10))
    if (endDate) query = query.lte('tx_date', endDate.slice(0, 10))

    const { data, error } = await query
    if (error) throw new Error(error.message)

    return NextResponse.json({ success: true, transactions: data || [] })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : '부채 거래내역 조회 실패'
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const supabase = createAdminClient()
    const body = await req.json()
    const liabilityId = Number(body.liability_id)
    const txType = body.tx_type as LiabilityTxType
    const txDate = String(body.tx_date || '').slice(0, 10)
    const amountKrw = Math.round(Number(body.amount_krw) || 0)

    if (!liabilityId || !VALID_TX_TYPES.has(txType) || !txDate || amountKrw <= 0) {
      return NextResponse.json(
        { success: false, error: '유효하지 않은 부채 거래 입력값입니다.' },
        { status: 400 }
      )
    }

    if (txType === 'repayment') {
      const { data: existing, error: exErr } = await supabase
        .from(TABLES.liability_transactions)
        .select('*')
        .eq('liability_id', liabilityId)
      if (exErr) throw new Error(exErr.message)

      const simulated = [
        ...((existing || []) as LiabilityTransactionRow[]),
        {
          id: -1,
          liability_id: liabilityId,
          tx_date: txDate,
          tx_type: txType,
          amount_krw: amountKrw,
          note: null,
        },
      ]
      const check = await validateNoOverRepayment(simulated)
      if (!check.ok) {
        return NextResponse.json(
          {
            success: false,
            error: `상환금액이 현재 잔여원금을 초과합니다. (부족액: ${Math.abs(check.principal).toLocaleString('ko-KR')}원)`,
          },
          { status: 400 }
        )
      }
    }

    const { data, error } = await supabase
      .from(TABLES.liability_transactions)
      .insert({
        liability_id: liabilityId,
        tx_date: txDate,
        tx_type: txType,
        amount_krw: amountKrw,
        note: body.note ? String(body.note).trim() : null,
      })
      .select('*')
      .single()

    if (error) throw new Error(error.message)

    if (txType === 'drawdown' || txType === 'repayment') {
      await syncLiabilityCashflowSchedules(supabase, liabilityId)
    }

    return NextResponse.json({ success: true, data }, { status: 201 })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : '부채 거래 등록 실패'
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const supabase = createAdminClient()
    const body = await req.json()
    const id = Number(body.id)
    if (!id) {
      return NextResponse.json({ success: false, error: '유효한 거래 id가 필요합니다.' }, { status: 400 })
    }

    const { data: currentTx, error: curErr } = await supabase
      .from(TABLES.liability_transactions)
      .select('*')
      .eq('id', id)
      .single()
    if (curErr || !currentTx) {
      return NextResponse.json({ success: false, error: '거래를 찾을 수 없습니다.' }, { status: 404 })
    }

    const liabilityId = Number(body.liability_id ?? currentTx.liability_id)
    const txType = (body.tx_type ?? currentTx.tx_type) as LiabilityTxType
    const txDate = String(body.tx_date ?? currentTx.tx_date).slice(0, 10)
    const amountKrw = Math.round(Number(body.amount_krw ?? currentTx.amount_krw) || 0)

    if (!VALID_TX_TYPES.has(txType) || !txDate || amountKrw <= 0) {
      return NextResponse.json({ success: false, error: '유효하지 않은 수정값입니다.' }, { status: 400 })
    }

    const { data: existing, error: exErr } = await supabase
      .from(TABLES.liability_transactions)
      .select('*')
      .eq('liability_id', liabilityId)
    if (exErr) throw new Error(exErr.message)

    const simulated = ((existing || []) as LiabilityTransactionRow[])
      .filter((t) => t.id !== id)
      .concat({
        id,
        liability_id: liabilityId,
        tx_date: txDate,
        tx_type: txType,
        amount_krw: amountKrw,
        note: null,
      })

    const check = await validateNoOverRepayment(simulated)
    if (!check.ok) {
      return NextResponse.json(
        {
          success: false,
          error: '수정 시 누적 상환액이 차입원금을 초과하게 됩니다.',
        },
        { status: 400 }
      )
    }

    const { data, error } = await supabase
      .from(TABLES.liability_transactions)
      .update({
        liability_id: liabilityId,
        tx_date: txDate,
        tx_type: txType,
        amount_krw: amountKrw,
        note: body.note !== undefined ? (body.note ? String(body.note).trim() : null) : currentTx.note,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .select('*')
      .single()

    if (error) throw new Error(error.message)

    if (
      txType === 'drawdown' ||
      txType === 'repayment' ||
      currentTx.tx_type === 'drawdown' ||
      currentTx.tx_type === 'repayment'
    ) {
      await syncLiabilityCashflowSchedules(supabase, liabilityId)
      if (liabilityId !== currentTx.liability_id) {
        await syncLiabilityCashflowSchedules(supabase, currentTx.liability_id)
      }
    }

    return NextResponse.json({ success: true, data })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : '부채 거래 수정 실패'
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const supabase = createAdminClient()
    const { searchParams } = new URL(req.url)
    const id = Number(searchParams.get('id'))
    if (!id) {
      return NextResponse.json({ success: false, error: '유효한 id가 필요합니다.' }, { status: 400 })
    }

    const { data: currentTx, error: curErr } = await supabase
      .from(TABLES.liability_transactions)
      .select('*')
      .eq('id', id)
      .single()
    if (curErr || !currentTx) {
      return NextResponse.json({ success: false, error: '거래를 찾을 수 없습니다.' }, { status: 404 })
    }

    const { data: existing, error: exErr } = await supabase
      .from(TABLES.liability_transactions)
      .select('*')
      .eq('liability_id', currentTx.liability_id)
    if (exErr) throw new Error(exErr.message)

    const simulated = ((existing || []) as LiabilityTransactionRow[]).filter((t) => t.id !== id)
    const check = await validateNoOverRepayment(simulated)
    if (!check.ok) {
      return NextResponse.json(
        {
          success: false,
          error: '이 차입 거래를 삭제하면 누적 상환액이 차입원금을 초과하게 됩니다.',
        },
        { status: 400 }
      )
    }

    const { error } = await supabase
      .from(TABLES.liability_transactions)
      .delete()
      .eq('id', id)
    if (error) throw new Error(error.message)

    if (currentTx.tx_type === 'drawdown' || currentTx.tx_type === 'repayment') {
      await syncLiabilityCashflowSchedules(supabase, currentTx.liability_id)
    }

    return NextResponse.json({ success: true })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : '부채 거래 삭제 실패'
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}
