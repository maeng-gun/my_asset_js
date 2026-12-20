import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { TABLES } from '@/lib/supabase/tables'
import { fetchAll } from '@/lib/supabase/utils'
import { AlloTableLikeRow, runAllocationBacktest } from '@/lib/engine/backtest'
import { AllocationPolicyRow } from '@/lib/engine/alm-tpa-types'
import {
  getActiveParameterBundle,
  getAlmConfig,
  getParameterBundleForModels,
} from '@/lib/actions/db'
import {
  extractBoundModelOverrides,
  resolveOperationalPoliciesAsOf,
} from '@/lib/engine/policy-resolver'

export async function GET(req: NextRequest) {
  try {
    const supabase = createAdminClient()
    const { searchParams } = new URL(req.url)
    const baseMonth = searchParams.get('baseMonth') || '2024-05'

    const [activeBundle, almConfig, { data: alloRows }, { data: policyRows }] = await Promise.all([
      getActiveParameterBundle(),
      getAlmConfig(),
      fetchAll(supabase, TABLES.allo_table, '행번호'),
      supabase
        .from(TABLES.allocation_policies)
        .select('*')
        .order('start_date', { ascending: true }),
    ])

    if (!activeBundle) {
      return NextResponse.json(
        {
          success: false,
          error: 'NO_ACTIVE_PARAMETER_SET',
          message:
            '활성화된 모델 파라미터 세트가 없습니다. [배분전략 > 1. Ref·공통] 또는 각 탭 파라미터에서 세트를 승인해 주세요.',
        },
        { status: 422 }
      )
    }

    const policies = (policyRows || []) as AllocationPolicyRow[]
    const todayStr = new Date().toISOString().slice(0, 10)
    const resolvedToday = resolveOperationalPoliciesAsOf(todayStr, {
      policies,
      almConfig,
      refPolicy: activeBundle.refPolicy,
    })
    const overrides = extractBoundModelOverrides(resolvedToday)
    const hasOverrides = (['REF', 'SAA', 'TAA'] as const).some(
      (dom) => overrides[dom] && overrides[dom] !== activeBundle.domainSets?.[dom]?.id
    )
    const effectiveBundle = hasOverrides
      ? (await getParameterBundleForModels(overrides)) ?? activeBundle
      : activeBundle

    const strategies = await runAllocationBacktest(
      (alloRows || []) as AlloTableLikeRow[],
      policies,
      effectiveBundle,
      almConfig
    )

    return NextResponse.json({
      success: true,
      baseMonth,
      strategies,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Allocation analytics error'
    console.error('[API /api/portfolio/analytics/allocation] Error:', err)
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}
