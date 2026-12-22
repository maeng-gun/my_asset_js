import { NextRequest } from 'next/server'
import { requireAuthenticatedAgentUser } from '@/lib/agent/web-auth'
import { executeWebAgentTool, WEB_AGENT_TOOL_DECLARATIONS } from '@/lib/agent/web-tools'
import type { OutputEnvelope, ScreenContextSnapshot, ToolCallBadge } from '@/lib/agent/types'
import { TABLES } from '@/lib/supabase/tables'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const GEMINI_MODEL = 'gemini-helium'
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:streamGenerateContent?alt=sse`

const SYSTEM_INSTRUCTION = [
  '당신은 사용자의 개인 포트폴리오 CIO 및 자산관리 AI 어시스턴트입니다 (웹/Vercel 경량 모드 · Gemini Helium Medium 고정).',
  '',
  '[핵심 원칙]',
  '- 모든 포트폴리오 수치·비중·정책·리스크 팩터는 반드시 제공된 읽기 전용 DB 조회 도구를 호출해 근거로 삼으세요. 근거 없는 추정이나 암산은 금지합니다.',
  '- 응답 상단에 핵심 결론(BLUF, 3줄 이내)을 제시하고, 사실·추정·의견을 `[Fact]`, `[Estimate]`, `[Opinion]` 태그로 구분하세요.',
  '- 웹 경량 환경에서는 로컬 파일 쓰기, 옵시디언 인박스 저장, Python CLI 실행, DB 직접 쓰기가 불가능합니다. 해당 요청이 들어오면 데스크톱 앱(MyAsset)에서 실행하도록 친절히 안내하세요.',
  '- 폐기 테이블(asset_ratio, holdings, pension, pension_daily, macro_*)은 언급하거나 가정하지 마세요.',
  '',
  '[전략 보조 태그 & 15개 직교 리스크 팩터 추천 규칙 (운용기록 > 투자종목 관리)]',
  '- 사용자가 ETF·펀드·개별주식의 전략 보조 태그나 15개 리스크 팩터 추천을 요청하면:',
  '  1) 반드시 `research_product_for_tags(ticker_code, asset_name)`를 호출해 DB 메타·기존 태그·SCD2 분류 변경 예약 이력·KRW OLS β_eq·네이버 ETF 요약·활성 risk_factors를 조회하세요.',
  '  2) 통일 매핑 규칙:',
  '     - strategy_role: `core`(광범위 대표지수·TDF·종합/국채·배당/인컴·만기보유채권/약정형 RP/정기예금), `satellite`(섹터/테마·집중지수(나스닥100 367380/133690 예외)·개별주·원자재·집중액티브), `cash`(현금성 예수금·수시RP·CMA·KOFR/CD)',
  '     - economic_currency: KRW | USD | JPY | VND | HKD_CNY | EUR | HEDGED',
  '     - is_pension_safe_override: DC/IRP 70% 규제상 적격 TDF·채권혼합형(주식≤40%)·채권형 특례 여부',
  '     - equity_beta_override: 1순위 market_beta의 KRW OLS β_eq(월간≥24개월 우선, 부족 시 주간≥12주), 2순위 구조적 β_eq (소수 2자리)',
  '     - factor_weights: active_risk_factors 목록 내 코드만 사용하여 합계 정확히 100.00% (MECE), 각 항목 rationale에 근거 1줄 요약',
  '  3) 추천 완료 시 반드시 `build_strategy_tag_draft` 도구를 호출해 "편집기에 전략 태그 초안 채우기 (DB 미저장)" 버튼을 발행하고, 사용자가 편집기에서 검토 후 [보조 태그 저장]을 누르도록 안내하세요.',
  '- `asset_classification_history`에 미래 분류 전환 예약이 있는 종목은 리포트에 전환 예정 사실을 명시하세요.',
].join('\n')

interface GeminiPart {
  text?: string
  thought?: boolean
  functionCall?: { name: string; args?: Record<string, unknown> }
  functionResponse?: { name: string; response: Record<string, unknown> }
}

interface GeminiContent {
  role: 'user' | 'model'
  parts: GeminiPart[]
}

function sseLine(event: string, data: Record<string, unknown>): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

export async function POST(req: NextRequest) {
  const auth = await requireAuthenticatedAgentUser()
  if (!auth.ok) return auth.response

  const body = (await req.json().catch(() => ({}))) as {
    session_id?: string
    message?: string
    screen_context?: ScreenContextSnapshot | null
  }

  const sessionId = (body.session_id || '').trim()
  const message = (body.message || '').trim()
  const screenContext = body.screen_context ?? null

  if (!sessionId || !message) {
    return new Response(JSON.stringify({ error: 'session_id와 message가 필요합니다.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const encoder = new TextEncoder()

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: Record<string, unknown>) => {
        try {
          controller.enqueue(encoder.encode(sseLine(event, data)))
        } catch {
          // client disconnected
        }
      }

      const apiKey = (process.env.GEMINI_API_KEY || '').trim()
      if (!apiKey) {
        send('error', {
          code: 'MISSING_API_KEY',
          message:
            'GEMINI_API_KEY 환경변수가 설정되지 않았습니다. Vercel 프로젝트 Settings → Environment Variables에 GEMINI_API_KEY를 등록하고 재배포해 주세요. (로컬 풀 기능은 데스크톱 앱 MyAsset에서 agy CLI로 바로 사용할 수 있습니다.)',
        })
        controller.close()
        return
      }

      try {
        // Verify session exists
        const { data: sessionRow, error: sessErr } = await auth.supabase
          .from(TABLES.cio_agent_sessions)
          .select('id,title')
          .eq('id', sessionId)
          .maybeSingle()

        if (sessErr || !sessionRow) {
          send('error', { code: 'SESSION_NOT_FOUND', message: '대화를 찾을 수 없습니다.' })
          controller.close()
          return
        }

        send('status', { state: 'thinking' })

        // Persist user message
        const now = new Date().toISOString()
        const updates: Record<string, unknown> = {
          updated_at: now,
          model: 'gemini-helium-medium',
        }
        if (sessionRow.title === '새 대화') {
          updates.title = message.split(/\r?\n/)[0].slice(0, 36)
        }
        await auth.supabase
          .from(TABLES.cio_agent_sessions)
          .update(updates)
          .eq('id', sessionId)

        await auth.supabase.from(TABLES.cio_agent_messages).insert({
          session_id: sessionId,
          role: 'user',
          content: message,
          created_at: now,
        })

        // Load recent history (exclude the just-inserted user message? easier to select last 17 and use all)
        const { data: histRows } = await auth.supabase
          .from(TABLES.cio_agent_messages)
          .select('role,content,created_at')
          .eq('session_id', sessionId)
          .order('created_at', { ascending: false })
          .limit(17)

        const orderedHist = (histRows || []).slice().reverse()
        const contents: GeminiContent[] = []
        for (let i = 0; i < orderedHist.length; i++) {
          const row = orderedHist[i]
          const role = row.role === 'assistant' ? 'model' : 'user'
          let text = String(row.content || '')
          const isLastUserMsg = i === orderedHist.length - 1 && role === 'user'
          if (isLastUserMsg && screenContext) {
            text = `[현재 화면 컨텍스트]\n\`\`\`json\n${JSON.stringify(screenContext)}\n\`\`\`\n\n[사용자 질문]\n${text}`
          }
          if (!text.trim()) continue
          // Merge consecutive same-role messages if any
          if (contents.length > 0 && contents[contents.length - 1].role === role) {
            contents[contents.length - 1].parts.push({ text })
          } else {
            contents.push({ role, parts: [{ text }] })
          }
        }

        let fullAssistantText = ''
        const envelopes: OutputEnvelope[] = []
        const toolCallsLog: ToolCallBadge[] = []
        const MAX_ROUNDS = 6

        for (let round = 0; round < MAX_ROUNDS; round++) {
          if (req.signal.aborted) break

          const payload = {
            systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
            contents,
            tools: [{ functionDeclarations: WEB_AGENT_TOOL_DECLARATIONS }],
            generationConfig: {
              thinkingConfig: { thinkingLevel: 'MEDIUM' },
            },
          }

          const resp = await fetch(`${GEMINI_ENDPOINT}&key=${encodeURIComponent(apiKey)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: req.signal,
          })

          if (!resp.ok || !resp.body) {
            const errTxt = await resp.text().catch(() => resp.statusText)
            throw new Error(`Gemini API 오류 (${resp.status}): ${errTxt.slice(0, 400)}`)
          }

          send('status', { state: 'running' })

          const reader = resp.body.getReader()
          const decoder = new TextDecoder('utf-8')
          let buffer = ''
          const pendingFunctionCalls: Array<{ name: string; args: Record<string, unknown> }> = []
          const modelPartsForHistory: GeminiPart[] = []

          const processSseData = (rawData: string) => {
            if (!rawData || rawData === '[DONE]') return
            let parsed: Record<string, unknown>
            try {
              parsed = JSON.parse(rawData) as Record<string, unknown>
            } catch {
              return
            }
            const candidates = (parsed.candidates as Array<Record<string, unknown>>) || []
            const content = candidates[0]?.content as { parts?: GeminiPart[] } | undefined
            const parts = content?.parts || []
            for (const p of parts) {
              if (p.thought) continue
              if (p.functionCall?.name) {
                const fc = {
                  name: p.functionCall.name,
                  args: (p.functionCall.args || {}) as Record<string, unknown>,
                }
                pendingFunctionCalls.push(fc)
                modelPartsForHistory.push({ functionCall: fc })
              } else if (typeof p.text === 'string' && p.text.length > 0) {
                fullAssistantText += p.text
                modelPartsForHistory.push({ text: p.text })
                send('token', { text: p.text })
              }
            }
          }

          while (true) {
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            const lines = buffer.split(/\r?\n/)
            buffer = lines.pop() ?? ''
            for (const line of lines) {
              if (line.startsWith('data:')) {
                processSseData(line.slice(5).trim())
              }
            }
          }
          if (buffer.startsWith('data:')) {
            processSseData(buffer.slice(5).trim())
          }

          if (pendingFunctionCalls.length === 0) {
            break
          }

          contents.push({ role: 'model', parts: modelPartsForHistory })
          const toolResponseParts: GeminiPart[] = []

          for (let i = 0; i < pendingFunctionCalls.length; i++) {
            const fc = pendingFunctionCalls[i]
            const callId = `web-${round}-${i}-${Date.now()}`
            const argsSummary = JSON.stringify(fc.args).slice(0, 200)
            send('tool_call', {
              call_id: callId,
              tool_name: fc.name,
              args_summary: argsSummary,
              auto_approved: true,
            })

            const prevEnvLen = envelopes.length
            const result = await executeWebAgentTool(fc.name, fc.args, auth.supabase, envelopes)
            const ok = result.ok !== false

            toolCallsLog.push({
              call_id: callId,
              tool_name: fc.name,
              args_summary: argsSummary,
              auto_approved: true,
              status: ok ? 'done' : 'blocked',
              preview: JSON.stringify(result).slice(0, 240),
            })

            send('tool_result', {
              call_id: callId,
              tool_name: fc.name,
              ok,
              preview: JSON.stringify(result).slice(0, 240),
            })

            if (envelopes.length > prevEnvLen) {
              for (const env of envelopes.slice(prevEnvLen)) {
                send('envelope', env as unknown as Record<string, unknown>)
              }
            }

            toolResponseParts.push({
              functionResponse: {
                name: fc.name,
                response: result,
              },
            })
          }

          contents.push({ role: 'user', parts: toolResponseParts })
        }

        const trimmed = fullAssistantText.trim()
        if (trimmed || envelopes.length > 0) {
          const doneTs = new Date().toISOString()
          await auth.supabase.from(TABLES.cio_agent_messages).insert({
            session_id: sessionId,
            role: 'assistant',
            content: trimmed,
            envelopes,
            tool_calls: toolCallsLog,
            approvals: [],
            created_at: doneTs,
          })
          await auth.supabase
            .from(TABLES.cio_agent_sessions)
            .update({ updated_at: doneTs })
            .eq('id', sessionId)
        }

        send('done', { session_id: sessionId })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (!req.signal.aborted) {
          send('error', { code: 'WEB_AGENT_ERROR', message: msg })
        }
      } finally {
        controller.close()
      }
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  })
}
