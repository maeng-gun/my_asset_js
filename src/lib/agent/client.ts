import type {
  AgentAlertsSummary,
  AgentHealthResponse,
  AgentMessage,
  AgentSession,
  AgentUsageResponse,
  DesktopAgentConfig,
  ScreenContextSnapshot,
} from './types'

export function getDesktopAgentConfig(): DesktopAgentConfig | null {
  if (typeof window === 'undefined') return null
  const cfg = window.__DESKTOP_AGENT_CONFIG__
  if (!cfg || !cfg.baseUrl || !cfg.token) return null
  return cfg
}

async function fetchWithToken<T>(
  cfg: DesktopAgentConfig,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers || {})
  headers.set('X-Agent-Token', cfg.token)
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const res = await fetch(`${cfg.baseUrl}${path}`, {
    ...init,
    headers,
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Agent API ${res.status}: ${text || res.statusText}`)
  }
  return res.json() as Promise<T>
}

async function fetchWebJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers || {})
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const res = await fetch(path, {
    ...init,
    headers,
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Web Agent API ${res.status}: ${text || res.statusText}`)
  }
  return res.json() as Promise<T>
}

export async function fetchAgentHealth(cfg: DesktopAgentConfig): Promise<AgentHealthResponse> {
  const res = await fetch(`${cfg.baseUrl}/health`)
  if (!res.ok) throw new Error(`Health check failed: ${res.status}`)
  return res.json() as Promise<AgentHealthResponse>
}

export async function fetchAlertsSummary(cfg: DesktopAgentConfig): Promise<AgentAlertsSummary> {
  return fetchWithToken<AgentAlertsSummary>(cfg, '/alerts/summary')
}

export async function webFetchAlertsSummary(): Promise<AgentAlertsSummary> {
  return fetchWebJson<AgentAlertsSummary>('/api/agent/alerts')
}

export async function fetchAgentUsage(
  cfg: DesktopAgentConfig,
  opts?: { refresh?: boolean }
): Promise<AgentUsageResponse> {
  const query = opts?.refresh ? '?refresh=1' : ''
  return fetchWithToken<AgentUsageResponse>(cfg, `/usage${query}`)
}

export async function listAgentSessions(cfg: DesktopAgentConfig): Promise<AgentSession[]> {
  return fetchWithToken<AgentSession[]>(cfg, '/sessions')
}

export async function webListAgentSessions(): Promise<AgentSession[]> {
  return fetchWebJson<AgentSession[]>('/api/agent/sessions')
}

export async function createAgentSession(
  cfg: DesktopAgentConfig,
  params?: { title?: string; model?: string }
): Promise<AgentSession> {
  return fetchWithToken<AgentSession>(cfg, '/sessions', {
    method: 'POST',
    body: JSON.stringify(params || {}),
  })
}

export async function webCreateAgentSession(params?: { title?: string }): Promise<AgentSession> {
  return fetchWebJson<AgentSession>('/api/agent/sessions', {
    method: 'POST',
    body: JSON.stringify(params || {}),
  })
}

export async function getSessionMessages(
  cfg: DesktopAgentConfig,
  sessionId: string
): Promise<AgentMessage[]> {
  return fetchWithToken<AgentMessage[]>(cfg, `/sessions/${encodeURIComponent(sessionId)}/messages`)
}

export async function webGetSessionMessages(sessionId: string): Promise<AgentMessage[]> {
  return fetchWebJson<AgentMessage[]>(`/api/agent/sessions/${encodeURIComponent(sessionId)}/messages`)
}

export async function deleteAgentSession(
  cfg: DesktopAgentConfig,
  sessionId: string
): Promise<void> {
  await fetchWithToken(cfg, `/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  })
}

export async function webDeleteAgentSession(sessionId: string): Promise<void> {
  await fetchWebJson(`/api/agent/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  })
}

export async function approveToolExecution(
  cfg: DesktopAgentConfig,
  payload: { session_id: string; approval_id: string; decision: 'approve' | 'reject' }
): Promise<void> {
  await fetchWithToken(cfg, '/chat/approve', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export async function abortAgentChat(cfg: DesktopAgentConfig, sessionId: string): Promise<void> {
  await fetchWithToken(cfg, '/chat/abort', {
    method: 'POST',
    body: JSON.stringify({ session_id: sessionId }),
  })
}

export async function revealLocalFile(
  cfg: DesktopAgentConfig,
  target: string
): Promise<{ revealed: boolean; path?: string }> {
  return fetchWithToken<{ revealed: boolean; path?: string }>(cfg, '/files/reveal', {
    method: 'POST',
    body: JSON.stringify({ target }),
  })
}

export interface StreamChatCallbacks {
  onEvent: (eventName: string, data: Record<string, unknown>) => void
  onError: (err: Error) => void
  onComplete: () => void
}

async function consumeSseStream(
  res: Response,
  callbacks: StreamChatCallbacks
): Promise<void> {
  if (!res.ok || !res.body) {
    const msg = await res.text().catch(() => res.statusText)
    throw new Error(`Stream error (${res.status}): ${msg}`)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let currentEvent = 'message'
  let dataLines: string[] = []

  const flush = () => {
    if (dataLines.length === 0) return
    const raw = dataLines.join('\n')
    dataLines = []
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      callbacks.onEvent(currentEvent, parsed)
    } catch {
      callbacks.onEvent(currentEvent, { raw })
    }
    currentEvent = 'message'
  }

  while (true) {
    const { value, done } = await reader.read()
    if (done) {
      flush()
      break
    }
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() ?? ''

    for (const line of lines) {
      if (line === '') {
        flush()
      } else if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim()
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim())
      }
    }
  }

  callbacks.onComplete()
}

export async function streamAgentChat(
  cfg: DesktopAgentConfig,
  payload: {
    session_id: string
    message: string
    model?: string
    screen_context?: ScreenContextSnapshot | null
    screenshot_base64?: string | null
  },
  callbacks: StreamChatCallbacks,
  signal?: AbortSignal
): Promise<void> {
  try {
    const res = await fetch(`${cfg.baseUrl}/chat/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Agent-Token': cfg.token,
      },
      body: JSON.stringify(payload),
      signal,
    })
    await consumeSseStream(res, callbacks)
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      callbacks.onComplete()
      return
    }
    callbacks.onError(err instanceof Error ? err : new Error(String(err)))
  }
}

export async function webStreamAgentChat(
  payload: {
    session_id: string
    message: string
    screen_context?: ScreenContextSnapshot | null
  },
  callbacks: StreamChatCallbacks,
  signal?: AbortSignal
): Promise<void> {
  try {
    const res = await fetch('/api/agent/chat/stream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal,
    })
    await consumeSseStream(res, callbacks)
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      callbacks.onComplete()
      return
    }
    callbacks.onError(err instanceof Error ? err : new Error(String(err)))
  }
}
