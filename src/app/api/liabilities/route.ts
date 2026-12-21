import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { TABLES } from '@/lib/supabase/tables'
import { computeLiabilityBalances, shouldAutoEnableRepayAtMaturity } from '@/lib/engine/liability-engine'
import { LiabilityRow, LiabilityTransactionRow } from '@/lib/engine/alm-tpa-types'
import { syncLiabilityCashflowSchedules } from '@/lib/services/liability-sync'

export async function GET(req: NextRequest) {
  try {
    const supabase = createAdminClient()
    const { searchParams } = new URL(req.url)
    const asOfDate = searchParams.get('asOfDate') || undefined

    const [{ data: liabRows, error: lErr }, { data: txRows, error: tErr }] =
      await Promise.all([
        supabase.from(TABLES.liabilities).select('*').order('id', { ascending: true }),
        supabase
          .from(TABLES.liability_transactions)
          .select('*')
          .order('tx_date', { ascending: true })
          .order('id', { ascending: true }),
      ])

    if (lErr) throw new Error(lErr.message)
    if (tErr) throw new Error(tErr.message)

    const result = computeLiabilityBalances(
      (liabRows || []) as LiabilityRow[],
      (txRows || []) as LiabilityTransactionRow[],
      asOfDate
    )

    return NextResponse.json({
      success: true,
      ...result,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : '부채 목록 조회 실패'
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const supabase = createAdminClient()
    const body = await req.json()
    const title = String(body.title || '').trim()
    if (!title) {
      return NextResponse.json({ success: false, error: '종목명은 필수입니다.' }, { status: 400 })
    }

    const payload = {
      title,
      lender: body.lender ? String(body.lender).trim() : null,
      maturity_date: body.maturity_date ? String(body.maturity_date).slice(0, 10) : null,
      note: body.note ? String(body.note).trim() : null,
    }

    const { data, error } = await supabase
      .from(TABLES.liabilities)
      .insert(payload)
      .select('*')
      .single()

    if (error) throw new Error(error.message)

    return NextResponse.json({ success: true, data }, { status: 201 })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : '부채 종목 등록 실패'
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const supabase = createAdminClient()
    const body = await req.json()
    const id = Number(body.id)
    if (!id || Number.isNaN(id)) {
      return NextResponse.json({ success: false, error: '유효한 id가 필요합니다.' }, { status: 400 })
    }

    const scope = body.scope === 'alm' ? 'alm' : 'master'
    const ensureCashflowSchedule = Boolean(body.ensureCashflowSchedule)
    let autoEnabledRepayAtMaturity = false
    const updatePayload: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    }

    if (scope === 'master') {
      if (body.title !== undefined) {
        const title = String(body.title).trim()
        if (!title) {
          return NextResponse.json({ success: false, error: '종목명은 비울 수 없습니다.' }, { status: 400 })
        }
        updatePayload.title = title
      }
      if (body.lender !== undefined) {
        updatePayload.lender = body.lender ? String(body.lender).trim() : null
      }
      if (body.maturity_date !== undefined) {
        updatePayload.maturity_date = body.maturity_date
          ? String(body.maturity_date).slice(0, 10)
          : null
      }
      if (body.note !== undefined) {
        updatePayload.note = body.note ? String(body.note).trim() : null
      }
    } else {
      if (body.annual_rate_pct !== undefined) {
        updatePayload.annual_rate_pct = Number(body.annual_rate_pct) || 0
      }
      if (body.rate_type !== undefined) {
        updatePayload.rate_type = body.rate_type
      }
      if (body.interest_cadence !== undefined) {
        updatePayload.interest_cadence =
          body.interest_cadence === 'monthly' ? 'monthly' : 'annual'
      }
      if (body.repay_at_maturity !== undefined) {
        updatePayload.repay_at_maturity = Boolean(body.repay_at_maturity)
      }
      if (body.non_pension_only !== undefined) {
        updatePayload.non_pension_only = Boolean(body.non_pension_only)
      }
      if (body.interest_account !== undefined) {
        updatePayload.interest_account = String(body.interest_account || '한투').trim()
      }

      if (ensureCashflowSchedule) {
        const { data: existingRow, error: existingErr } = await supabase
          .from(TABLES.liabilities)
          .select('annual_rate_pct, repay_at_maturity, maturity_date')
          .eq('id', id)
          .single()

        if (existingErr) throw new Error(existingErr.message)

        const effectiveRate =
          updatePayload.annual_rate_pct !== undefined
            ? Number(updatePayload.annual_rate_pct) || 0
            : Number(existingRow?.annual_rate_pct) || 0
        const effectiveRepayAtMaturity =
          updatePayload.repay_at_maturity !== undefined
            ? Boolean(updatePayload.repay_at_maturity)
            : Boolean(existingRow?.repay_at_maturity)

        if (
          shouldAutoEnableRepayAtMaturity({
            ensureCashflowSchedule: true,
            annualRatePct: effectiveRate,
            repayAtMaturity: effectiveRepayAtMaturity,
            maturityDate: existingRow?.maturity_date,
          })
        ) {
          updatePayload.repay_at_maturity = true
          autoEnabledRepayAtMaturity = true
        }
      }
    }

    const { data, error } = await supabase
      .from(TABLES.liabilities)
      .update(updatePayload)
      .eq('id', id)
      .select('*')
      .single()

    if (error) throw new Error(error.message)

    const syncResult = await syncLiabilityCashflowSchedules(supabase, id)

    return NextResponse.json({
      success: true,
      data,
      syncResult,
      autoEnabledRepayAtMaturity,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : '부채 수정 실패'
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const supabase = createAdminClient()
    const { searchParams } = new URL(req.url)
    const id = Number(searchParams.get('id'))
    if (!id || Number.isNaN(id)) {
      return NextResponse.json({ success: false, error: '유효한 id가 필요합니다.' }, { status: 400 })
    }

    const { count, error: cntErr } = await supabase
      .from(TABLES.liability_transactions)
      .select('id', { count: 'exact', head: true })
      .eq('liability_id', id)

    if (cntErr) throw new Error(cntErr.message)
    if ((count || 0) > 0) {
      return NextResponse.json(
        {
          success: false,
          error: '거래내역이 존재하는 부채 종목은 삭제할 수 없습니다. (거래내역 먼저 삭제 필요)',
        },
        { status: 409 }
      )
    }

    const { error } = await supabase.from(TABLES.liabilities).delete().eq('id', id)
    if (error) throw new Error(error.message)

    return NextResponse.json({ success: true })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : '부채 삭제 실패'
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}
