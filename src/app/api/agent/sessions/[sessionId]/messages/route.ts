import { NextRequest, NextResponse } from 'next/server'
import { requireAuthenticatedAgentUser } from '@/lib/agent/web-auth'
import { TABLES } from '@/lib/supabase/tables'

export const dynamic = 'force-dynamic'

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ sessionId: string }> }
) {
  const auth = await requireAuthenticatedAgentUser()
  if (!auth.ok) return auth.response

  const { sessionId } = await context.params
  if (!sessionId) {
    return NextResponse.json({ error: 'sessionId is required' }, { status: 400 })
  }

  const { data, error } = await auth.supabase
    .from(TABLES.cio_agent_messages)
    .select('id,role,content,envelopes,tool_calls,approvals,created_at')
    .eq('session_id', sessionId)
    .order('created_at', { ascending: true })

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const messages = (data || []).map((row) => ({
    id: row.id,
    role: row.role,
    content: row.content || '',
    timestamp: row.created_at,
    envelopes: Array.isArray(row.envelopes) ? row.envelopes : [],
    tool_calls: Array.isArray(row.tool_calls) ? row.tool_calls : [],
    approvals: Array.isArray(row.approvals) ? row.approvals : [],
  }))

  return NextResponse.json(messages)
}
