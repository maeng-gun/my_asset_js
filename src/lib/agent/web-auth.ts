import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

export async function requireAuthenticatedAgentUser() {
  const supabase = await createClient()
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser()

  if (error || !user) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { error: '로그인이 필요합니다.' },
        { status: 401 }
      ),
    }
  }

  const allowedEmailsRaw = process.env.ALLOWED_EMAILS
  if (allowedEmailsRaw) {
    const allowedEmails = allowedEmailsRaw
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
    if (allowedEmails.length > 0 && user.email && !allowedEmails.includes(user.email.toLowerCase())) {
      return {
        ok: false as const,
        response: NextResponse.json(
          { error: '허용되지 않은 사용자입니다.' },
          { status: 403 }
        ),
      }
    }
  }

  return {
    ok: true as const,
    supabase,
    user,
  }
}
