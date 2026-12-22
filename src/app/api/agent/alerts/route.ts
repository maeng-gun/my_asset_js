import { NextResponse } from 'next/server'
import { requireAuthenticatedAgentUser } from '@/lib/agent/web-auth'
import { TABLES } from '@/lib/supabase/tables'

export const dynamic = 'force-dynamic'

export async function GET() {
  const auth = await requireAuthenticatedAgentUser()
  if (!auth.ok) return auth.response

  const { data, error } = await auth.supabase
    .from(TABLES.cio_runtime_snapshots)
    .select('payload,updated_at')
    .eq('key', 'alerts_summary')
    .maybeSingle()

  if (error) {
    return NextResponse.json(
      { count: 0, alerts: [], available: false, error: error.message },
      { status: 500 }
    )
  }

  if (!data?.payload) {
    return NextResponse.json({
      count: 0,
      alerts: [],
      available: false,
      checked_at: null,
    })
  }

  const payload = data.payload as Record<string, unknown>
  return NextResponse.json({
    ...payload,
    checked_at: payload.checked_at || data.updated_at || null,
  })
}
