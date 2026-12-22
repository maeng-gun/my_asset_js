import { NextRequest, NextResponse } from 'next/server'
import { requireAuthenticatedAgentUser } from '@/lib/agent/web-auth'
import { TABLES } from '@/lib/supabase/tables'

export const dynamic = 'force-dynamic'

export async function GET() {
  const auth = await requireAuthenticatedAgentUser()
  if (!auth.ok) return auth.response

  const { data, error } = await auth.supabase
    .from(TABLES.cio_agent_sessions)
    .select('id,title,model,source,message_count,updated_at,created_at')
    .order('updated_at', { ascending: false })

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json(data || [])
}

export async function POST(req: NextRequest) {
  const auth = await requireAuthenticatedAgentUser()
  if (!auth.ok) return auth.response

  const body = (await req.json().catch(() => ({}))) as { title?: string }
  const title = (body.title || '새 대화').trim() || '새 대화'
  const now = new Date().toISOString()

  const { data, error } = await auth.supabase
    .from(TABLES.cio_agent_sessions)
    .insert({
      title,
      model: 'gemini-helium-medium',
      source: 'web',
      message_count: 0,
      created_at: now,
      updated_at: now,
    })
    .select('id,title,model,source,message_count,updated_at,created_at')
    .single()

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json(data)
}
