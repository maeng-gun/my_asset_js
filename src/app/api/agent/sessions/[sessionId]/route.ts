import { NextRequest, NextResponse } from 'next/server'
import { requireAuthenticatedAgentUser } from '@/lib/agent/web-auth'
import { TABLES } from '@/lib/supabase/tables'

export const dynamic = 'force-dynamic'

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ sessionId: string }> }
) {
  const auth = await requireAuthenticatedAgentUser()
  if (!auth.ok) return auth.response

  const { sessionId } = await context.params
  if (!sessionId) {
    return NextResponse.json({ error: 'sessionId is required' }, { status: 400 })
  }

  const { error } = await auth.supabase
    .from(TABLES.cio_agent_sessions)
    .delete()
    .eq('id', sessionId)

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ deleted: true })
}
