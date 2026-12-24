'use client'

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { toast } from 'sonner'
import {
  abortAgentChat,
  approveToolExecution,
  createAgentSession,
  deleteAgentSession,
  fetchAgentHealth,
  fetchAgentUsage,
  fetchAlertsSummary,
  getDesktopAgentConfig,
  getSessionMessages,
  listAgentSessions,
  streamAgentChat,
  webCreateAgentSession,
  webDeleteAgentSession,
  webFetchAlertsSummary,
  webGetSessionMessages,
  webListAgentSessions,
  webStreamAgentChat,
} from '@/lib/agent/client'
import type {
  AgentAlertsSummary,
  AgentHealthResponse,
  AgentMessage,
  AgentModelOption,
  AgentRuntimeMode,
  AgentSession,
  AgentStreamState,
  AgentUsageResponse,
  DesktopAgentConfig,
  OutputEnvelope,
  ScreenContextSnapshot,
} from '@/lib/agent/types'
import { getAgentUiSnapshot, setAgentUi } from '@/lib/stores/navigation-state'

export interface LaunchModulePayload {
  moduleId?: string
  title: string
  prompt: string
  preferredModel?: string
  includeScreenContext?: boolean
}

const HELIUM_MODELS: AgentModelOption[] = [
  { id: 'gemini-helium-low', label: 'Helium Low', tier: 'pro' },
  { id: 'gemini-helium-medium', label: 'Helium Medium', tier: 'pro' },
  { id: 'gemini-helium-high', label: 'Helium High', tier: 'pro' },
  { id: 'gemini-4-neon-low', label: 'Neon Low', tier: 'flash' },
  { id: 'gemini-4-neon-medium', label: 'Neon Medium', tier: 'flash' },
  { id: 'gemini-4-neon-high', label: 'Neon High', tier: 'flash' },
]

function normalizeLegacyModel(model?: string | null): string {
  if (!model) return 'gemini-helium-medium'
  const lower = model.toLowerCase()
  if (lower.startsWith('gemini-4-hydrogen')) {
    return lower.replace('gemini-4-hydrogen', 'gemini-helium')
  }
  return model
}

interface AgentContextValue {
  agentMode: AgentRuntimeMode
  isDesktopAvailable: boolean
  isAgentAvailable: boolean
  health: AgentHealthResponse | null
  alertsSummary: AgentAlertsSummary | null
  usage: AgentUsageResponse | null
  isLoadingUsage: boolean
  refreshUsage: (force?: boolean) => Promise<void>
  isOpen: boolean
  setIsOpen: (open: boolean) => void
  drawerWidth: number
  setDrawerWidth: (width: number) => void
  isExpanded: boolean
  setIsExpanded: (expanded: boolean) => void
  sessions: AgentSession[]
  activeSessionId: string | null
  selectSession: (sessionId: string) => Promise<void>
  startNewSession: (title?: string, model?: string) => Promise<AgentSession | null>
  removeSession: (sessionId: string) => Promise<void>
  messages: AgentMessage[]
  isLoadingMessages: boolean
  sessionError: string | null
  streamState: AgentStreamState
  isStreaming: boolean
  selectedModel: string
  setSelectedModel: (model: string) => void
  models: AgentModelOption[]
  contextEnabled: boolean
  setContextEnabled: (enabled: boolean) => void
  authError: string | null
  registerPageContext: (ctx: ScreenContextSnapshot) => void
  unregisterPageContext: (route: string) => void
  sendMessage: (
    text: string,
    opts?: { screenshotBase64?: string | null; overrideSessionId?: string; overrideModel?: string; forceContext?: boolean }
  ) => Promise<void>
  abortActiveStream: () => Promise<void>
  respondApproval: (approvalId: string, decision: 'approve' | 'reject') => Promise<void>
  launchModule: (payload: LaunchModulePayload) => Promise<void>
  composerText: string
  setComposerText: (text: string) => void
  composerFocusSeq: number
  prefillPrompt: (text: string) => void
}

const AgentContext = createContext<AgentContextValue | null>(null)

function buildFallbackScreenContext(pathname: string): ScreenContextSnapshot {
  let fallbackText = ''
  if (typeof document !== 'undefined') {
    const main = document.querySelector('main')
    if (main) {
      fallbackText = (main.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 2000)
    }
  }
  return {
    context_enabled: true,
    route: pathname || '/',
    page_title: typeof document !== 'undefined' ? document.title : undefined,
    fallback_text: fallbackText,
  }
}

export function AgentProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const [desktopCfg, setDesktopCfg] = useState<DesktopAgentConfig | null>(null)
  const [health, setHealth] = useState<AgentHealthResponse | null>(null)
  const [alertsSummary, setAlertsSummary] = useState<AgentAlertsSummary | null>(null)
  const [usage, setUsage] = useState<AgentUsageResponse | null>(null)
  const [isLoadingUsage, setIsLoadingUsage] = useState<boolean>(false)
  const [isOpen, setIsOpenState] = useState<boolean>(false)
  const [drawerWidth, setDrawerWidthState] = useState<number>(460)
  const [isExpanded, setIsExpanded] = useState<boolean>(false)

  // Hydrate drawer UI state from sessionStorage after mount (prevents SSR hydration mismatch)
  useEffect(() => {
    const saved = getAgentUiSnapshot()
    if (saved.isOpen) setIsOpenState(true)
    if (saved.drawerWidth >= 360) setDrawerWidthState(saved.drawerWidth)
  }, [])

  const setIsOpen = useCallback((open: boolean) => {
    setIsOpenState(open)
    setAgentUi({ isOpen: open })
    if (!open) {
      setIsExpanded(false)
    }
  }, [])

  const setDrawerWidth = useCallback((width: number) => {
    setDrawerWidthState(width)
    setAgentUi({ drawerWidth: width })
  }, [])

  const [sessions, setSessions] = useState<AgentSession[]>([])
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [messages, setMessages] = useState<AgentMessage[]>([])
  const [isLoadingMessages, setIsLoadingMessages] = useState<boolean>(false)
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [streamState, setStreamState] = useState<AgentStreamState>('idle')
  const [selectedModel, setSelectedModel] = useState<string>('gemini-helium-medium')
  const [contextEnabled, setContextEnabled] = useState<boolean>(true)
  const [authError, setAuthError] = useState<string | null>(null)
  const [composerText, setComposerText] = useState<string>('')
  const [composerFocusSeq, setComposerFocusSeq] = useState<number>(0)

  const pageContextMapRef = useRef<Map<string, ScreenContextSnapshot>>(new Map())
  const abortControllerRef = useRef<AbortController | null>(null)
  const activeSessionIdRef = useRef<string | null>(null)
  const sessionFetchSeqRef = useRef<number>(0)

  const isStreaming = streamState !== 'idle'
  const isDesktopAvailable = Boolean(desktopCfg && health?.status === 'ok')
  const agentMode: AgentRuntimeMode = isDesktopAvailable ? 'desktop' : 'web'
  const isAgentAvailable = true

  const loadSessionMessages = useCallback(
    async (
      mode: AgentRuntimeMode,
      cfg: DesktopAgentConfig | null,
      sessionId: string,
      isCancelled?: () => boolean
    ) => {
      const seq = ++sessionFetchSeqRef.current
      activeSessionIdRef.current = sessionId
      setActiveSessionId(sessionId)
      setAgentUi({ activeSessionId: sessionId })
      setSessionError(null)
      setIsLoadingMessages(true)
      setMessages([])
      try {
        const msgs =
          mode === 'desktop' && cfg
            ? await getSessionMessages(cfg, sessionId)
            : await webGetSessionMessages(sessionId)
        if (isCancelled?.() || seq !== sessionFetchSeqRef.current) return
        setMessages(msgs)
      } catch (err) {
        if (isCancelled?.() || seq !== sessionFetchSeqRef.current) return
        const msg = err instanceof Error ? err.message : '대화 내역을 불러오지 못했습니다.'
        setSessionError(`대화 내역 조회 실패: ${msg}`)
        setMessages([])
      } finally {
        if (!isCancelled?.() && seq === sessionFetchSeqRef.current) {
          setIsLoadingMessages(false)
        }
      }
    },
    []
  )

  // Detect window.__DESKTOP_AGENT_CONFIG__ injected by pywebview
  useEffect(() => {
    const check = () => {
      const cfg = getDesktopAgentConfig()
      if (!cfg) return
      setDesktopCfg((prev) =>
        prev && prev.baseUrl === cfg.baseUrl && prev.token === cfg.token ? prev : cfg
      )
    }
    check()
    const onReady = () => check()
    window.addEventListener('desktop-agent-ready', onReady)
    const timer = window.setInterval(check, 1000)
    return () => {
      window.removeEventListener('desktop-agent-ready', onReady)
      window.clearInterval(timer)
    }
  }, [])

  const refreshUsage = useCallback(
    async (force = false) => {
      if (!desktopCfg) return
      setIsLoadingUsage(true)
      try {
        const res = await fetchAgentUsage(desktopCfg, { refresh: force })
        setUsage(res)
      } catch {
        setUsage((prev) => prev ?? { available: false, error: '사용량 조회 실패' })
      } finally {
        setIsLoadingUsage(false)
      }
    },
    [desktopCfg]
  )

  // Bootstrap Desktop sidecar when injected
  useEffect(() => {
    if (!desktopCfg) return
    let cancelled = false
    ;(async () => {
      try {
        const h = await fetchAgentHealth(desktopCfg)
        if (cancelled) return
        setHealth(h)
        if (h.config?.default_model) {
          setSelectedModel(normalizeLegacyModel(h.config.default_model))
        }

        void fetchAlertsSummary(desktopCfg)
          .then((alerts) => {
            if (!cancelled && alerts) setAlertsSummary(alerts)
          })
          .catch(() => {})

        setIsLoadingUsage(true)
        void fetchAgentUsage(desktopCfg)
          .then((u) => {
            if (!cancelled && u) setUsage(u)
          })
          .catch(() => {})
          .finally(() => {
            if (!cancelled) setIsLoadingUsage(false)
          })

        const sessList = await listAgentSessions(desktopCfg)
        if (cancelled) return
        setSessions(sessList)
        setSessionError(null)
        const savedSid = getAgentUiSnapshot().activeSessionId
        const preferred =
          (savedSid && sessList.find((s) => s.id === savedSid)) || sessList[0]
        if (preferred && !activeSessionIdRef.current) {
          if (preferred.model) setSelectedModel(normalizeLegacyModel(preferred.model))
          await loadSessionMessages('desktop', desktopCfg, preferred.id, () => cancelled)
        }
      } catch (err) {
        if (cancelled) return
        if (err instanceof Error && !err.message.startsWith('Health check failed')) {
          setSessionError(`대화 목록 조회 실패: ${err.message}`)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [desktopCfg, loadSessionMessages])

  // Bootstrap Web (Vercel / Browser) mode from Supabase via /api/agent/*
  useEffect(() => {
    if (desktopCfg) return
    let cancelled = false
    ;(async () => {
      try {
        void webFetchAlertsSummary()
          .then((alerts) => {
            if (!cancelled && alerts) setAlertsSummary(alerts)
          })
          .catch(() => {})

        const sessList = await webListAgentSessions()
        if (cancelled) return
        setSessions(sessList)
        setSessionError(null)
        const savedSid = getAgentUiSnapshot().activeSessionId
        const preferred =
          (savedSid && sessList.find((s) => s.id === savedSid)) || sessList[0]
        if (preferred && !activeSessionIdRef.current) {
          await loadSessionMessages('web', null, preferred.id, () => cancelled)
        }
      } catch (err) {
        if (cancelled) return
        // Ignore unauthenticated errors silently on login transitions
        const msg = err instanceof Error ? err.message : ''
        if (!msg.includes('401')) {
          setSessionError(`대화 목록 조회 실패: ${msg}`)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [desktopCfg, loadSessionMessages])

  const registerPageContext = useCallback((ctx: ScreenContextSnapshot) => {
    pageContextMapRef.current.set(ctx.route, ctx)
  }, [])

  const unregisterPageContext = useCallback((route: string) => {
    pageContextMapRef.current.delete(route)
  }, [])

  const selectSession = useCallback(
    async (sessionId: string) => {
      if (!sessionId) return
      const found = sessions.find((s) => s.id === sessionId)
      if (isDesktopAvailable && found?.model) {
        setSelectedModel(normalizeLegacyModel(found.model))
      }
      await loadSessionMessages(agentMode, desktopCfg, sessionId)
    },
    [agentMode, desktopCfg, isDesktopAvailable, sessions, loadSessionMessages]
  )

  const startNewSession = useCallback(
    async (title?: string, model?: string): Promise<AgentSession | null> => {
      const created =
        agentMode === 'desktop' && desktopCfg
          ? await createAgentSession(desktopCfg, {
              title: title || '새 대화',
              model: normalizeLegacyModel(model || selectedModel),
            })
          : await webCreateAgentSession({ title: title || '새 대화' })

      sessionFetchSeqRef.current += 1
      activeSessionIdRef.current = created.id
      setSessions((prev) => [created, ...prev])
      setActiveSessionId(created.id)
      setAgentUi({ activeSessionId: created.id })
      setSessionError(null)
      setIsLoadingMessages(false)
      setMessages([])
      return created
    },
    [agentMode, desktopCfg, selectedModel]
  )

  const removeSession = useCallback(
    async (sessionId: string) => {
      if (agentMode === 'desktop' && desktopCfg) {
        await deleteAgentSession(desktopCfg, sessionId)
      } else {
        await webDeleteAgentSession(sessionId)
      }
      const remaining = sessions.filter((s) => s.id !== sessionId)
      setSessions(remaining)
      if (activeSessionIdRef.current === sessionId) {
        if (remaining.length > 0) {
          if (isDesktopAvailable && remaining[0].model) {
            setSelectedModel(normalizeLegacyModel(remaining[0].model))
          }
          await loadSessionMessages(agentMode, desktopCfg, remaining[0].id)
        } else {
          sessionFetchSeqRef.current += 1
          activeSessionIdRef.current = null
          setActiveSessionId(null)
          setAgentUi({ activeSessionId: null })
          setSessionError(null)
          setIsLoadingMessages(false)
          setMessages([])
        }
      }
    },
    [agentMode, desktopCfg, isDesktopAvailable, sessions, loadSessionMessages]
  )

  const abortActiveStream = useCallback(async () => {
    abortControllerRef.current?.abort()
    abortControllerRef.current = null
    if (agentMode === 'desktop' && desktopCfg && activeSessionId) {
      await abortAgentChat(desktopCfg, activeSessionId).catch(() => {})
    }
    setStreamState('idle')
  }, [agentMode, desktopCfg, activeSessionId])

  const sendMessage = useCallback(
    async (
      text: string,
      opts?: {
        screenshotBase64?: string | null
        overrideSessionId?: string
        overrideModel?: string
        forceContext?: boolean
      }
    ) => {
      if (!text.trim()) return

      let targetSessionId = opts?.overrideSessionId || activeSessionId
      const targetModel =
        agentMode === 'desktop'
          ? normalizeLegacyModel(opts?.overrideModel || selectedModel)
          : 'gemini-helium-medium'

      if (!targetSessionId) {
        const created = await startNewSession(text.trim().slice(0, 32), targetModel)
        if (!created) return
        targetSessionId = created.id
      }

      const useCtx = opts?.forceContext ?? contextEnabled
      let screenCtx: ScreenContextSnapshot | null = null
      if (useCtx) {
        const registered = pageContextMapRef.current.get(pathname)
        screenCtx = registered
          ? { ...registered, context_enabled: true }
          : buildFallbackScreenContext(pathname)
      }

      const userMsg: AgentMessage = {
        id: `user-${Date.now()}`,
        role: 'user',
        content: text,
        timestamp: new Date().toISOString(),
      }
      const assistantId = `assistant-${Date.now()}`
      const assistantMsg: AgentMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        timestamp: new Date().toISOString(),
        envelopes: [],
        tool_calls: [],
        approvals: [],
      }

      setMessages((prev) => [...prev, userMsg, assistantMsg])
      setStreamState('thinking')
      setAuthError(null)

      const ctrl = new AbortController()
      abortControllerRef.current = ctrl

      const callbacks = {
        onEvent: (eventName: string, data: Record<string, unknown>) => {
          if (eventName === 'status') {
            const st = String(data.state || 'running') as AgentStreamState
            setStreamState(st)
          } else if (eventName === 'token') {
            const chunk = String(data.text || '')
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, content: m.content + chunk } : m))
            )
          } else if (eventName === 'tool_call') {
            setStreamState('tool_running')
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      tool_calls: [
                        ...(m.tool_calls || []),
                        {
                          call_id: String(data.call_id || ''),
                          tool_name: String(data.tool_name || 'tool'),
                          args_summary: String(data.args_summary || ''),
                          auto_approved: Boolean(data.auto_approved),
                          status: 'running',
                        },
                      ],
                    }
                  : m
              )
            )
          } else if (eventName === 'tool_result') {
            const callId = String(data.call_id || '')
            const tName = String(data.tool_name || '')
            const ok = Boolean(data.ok)
            const preview = String(data.preview || '')
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== assistantId) return m
                const list = m.tool_calls || []
                const hasCallIdMatch = callId !== '' && list.some((tc) => tc.call_id === callId)
                let updated = false
                const nextTools = list.map((tc) => {
                  if (updated) return tc
                  if (hasCallIdMatch ? tc.call_id === callId : tc.status === 'running' && (tc.tool_name === tName || (tc.call_id && tc.call_id === tName))) {
                    updated = true
                    return { ...tc, status: (ok ? 'done' : 'blocked') as 'done' | 'blocked', preview }
                  }
                  return tc
                })
                return { ...m, tool_calls: nextTools }
              })
            )
          } else if (eventName === 'tool_approval_required') {
            setStreamState('waiting_approval')
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      approvals: [
                        ...(m.approvals || []),
                        {
                          approval_id: String(data.approval_id || ''),
                          tool_name: String(data.tool_name || ''),
                          args_summary: String(data.args_summary || ''),
                          reason: String(data.reason || ''),
                          timeout_seconds:
                            typeof data.timeout_seconds === 'number' ? data.timeout_seconds : undefined,
                        },
                      ],
                    }
                  : m
              )
            )
          } else if (eventName === 'tool_approval_expired') {
            const approvalId = String(data.approval_id || '')
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      approvals: (m.approvals || []).map((a) =>
                        a.approval_id === approvalId ? { ...a, resolved: 'expired' as const } : a
                      ),
                    }
                  : m
              )
            )
            toast.warning(String(data.reason || '도구 실행 승인 대기 시간이 만료되어 자동 거절되었습니다.'))
          } else if (eventName === 'envelope') {
            const env = data as unknown as OutputEnvelope
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, envelopes: [...(m.envelopes || []), env] } : m
              )
            )
          } else if (eventName === 'error') {
            const code = String(data.code || 'RUNTIME_ERROR')
            const msg = String(data.message || '알 수 없는 오류')
            if (code === 'AUTH_EXPIRED') {
              setAuthError('Antigravity OAuth 로그인이 만료되었습니다. 터미널에서 `agy login` 실행 후 새로고침하세요.')
            }
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, content: m.content + `\n\n> ⚠️ **오류 (${code})**: ${msg}` }
                  : m
              )
            )
          }
        },
        onError: (err: Error) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    content: m.content + `\n\n> ⚠️ **연결 오류**: ${err.message}`,
                    tool_calls: (m.tool_calls || []).map((tc) =>
                      tc.status === 'running' ? { ...tc, status: 'blocked' as const } : tc
                    ),
                    approvals: (m.approvals || []).map((a) =>
                      !a.resolved ? { ...a, resolved: 'expired' as const } : a
                    ),
                  }
                : m
            )
          )
          setStreamState('idle')
          abortControllerRef.current = null
        },
        onComplete: () => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    tool_calls: (m.tool_calls || []).map((tc) =>
                      tc.status === 'running' ? { ...tc, status: 'done' as const } : tc
                    ),
                    approvals: (m.approvals || []).map((a) =>
                      !a.resolved ? { ...a, resolved: 'expired' as const } : a
                    ),
                  }
                : m
            )
          )
          setStreamState('idle')
          abortControllerRef.current = null
          if (agentMode === 'desktop' && desktopCfg) {
            listAgentSessions(desktopCfg).then(setSessions).catch(() => {})
            void refreshUsage(true)
          } else {
            webListAgentSessions().then(setSessions).catch(() => {})
          }
        },
      }

      if (agentMode === 'desktop' && desktopCfg) {
        await streamAgentChat(
          desktopCfg,
          {
            session_id: targetSessionId,
            message: text,
            model: targetModel,
            screen_context: screenCtx,
            screenshot_base64: opts?.screenshotBase64 || null,
          },
          callbacks,
          ctrl.signal
        )
      } else {
        await webStreamAgentChat(
          {
            session_id: targetSessionId,
            message: text,
            screen_context: screenCtx,
          },
          callbacks,
          ctrl.signal
        )
      }
    },
    [agentMode, desktopCfg, activeSessionId, selectedModel, contextEnabled, pathname, startNewSession, refreshUsage]
  )

  const respondApproval = useCallback(
    async (approvalId: string, decision: 'approve' | 'reject') => {
      if (agentMode !== 'desktop' || !desktopCfg || !activeSessionId) return
      try {
        await approveToolExecution(desktopCfg, {
          session_id: activeSessionId,
          approval_id: approvalId,
          decision,
        })
        setMessages((prev) =>
          prev.map((m) => ({
            ...m,
            approvals: (m.approvals || []).map((a) =>
              a.approval_id === approvalId
                ? { ...a, resolved: decision === 'approve' ? 'approved' : 'rejected' }
                : a
            ),
          }))
        )
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (/404|expired|not found/i.test(msg)) {
          setMessages((prev) =>
            prev.map((m) => ({
              ...m,
              approvals: (m.approvals || []).map((a) =>
                a.approval_id === approvalId ? { ...a, resolved: 'expired' as const } : a
              ),
            }))
          )
          toast.warning('승인 요청이 이미 만료되었거나 종료되었습니다. 필요 시 다시 요청해 주세요.')
        } else {
          toast.error(`승인 처리 실패: ${msg}`)
        }
      }
    },
    [agentMode, desktopCfg, activeSessionId]
  )

  const launchModule = useCallback(
    async (payload: LaunchModulePayload) => {
      setIsOpen(true)
      if (isStreaming) {
        const ok = window.confirm('진행 중인 답변을 중단하고 선택한 분석 모듈을 실행할까요?')
        if (!ok) return
        await abortActiveStream()
      }
      const targetModel =
        agentMode === 'desktop'
          ? normalizeLegacyModel(payload.preferredModel || selectedModel)
          : 'gemini-helium-medium'
      let targetSessionId = activeSessionId
      if (!targetSessionId) {
        const created = await startNewSession(payload.title, targetModel)
        if (!created) return
        targetSessionId = created.id
      }
      await sendMessage(payload.prompt, {
        overrideSessionId: targetSessionId,
        overrideModel: targetModel,
        forceContext: payload.includeScreenContext ?? false,
      })
    },
    [agentMode, isStreaming, abortActiveStream, selectedModel, activeSessionId, startNewSession, sendMessage, setIsOpen]
  )

  const prefillPrompt = useCallback(
    (text: string) => {
      setIsOpen(true)
      setComposerText(text)
      setComposerFocusSeq((seq) => seq + 1)
    },
    [setIsOpen]
  )

  return (
    <AgentContext.Provider
      value={{
        agentMode,
        isDesktopAvailable,
        isAgentAvailable,
        health,
        alertsSummary,
        usage,
        isLoadingUsage,
        refreshUsage,
        isOpen,
        setIsOpen,
        drawerWidth,
        setDrawerWidth,
        isExpanded,
        setIsExpanded,
        sessions,
        activeSessionId,
        selectSession,
        startNewSession,
        removeSession,
        messages,
        isLoadingMessages,
        sessionError,
        streamState,
        isStreaming,
        selectedModel,
        setSelectedModel,
        models: health?.models || HELIUM_MODELS,
        contextEnabled,
        setContextEnabled,
        authError,
        registerPageContext,
        unregisterPageContext,
        sendMessage,
        abortActiveStream,
        respondApproval,
        launchModule,
        composerText,
        setComposerText,
        composerFocusSeq,
        prefillPrompt,
      }}
    >
      {children}
    </AgentContext.Provider>
  )
}

export function useAgent() {
  const ctx = useContext(AgentContext)
  if (!ctx) throw new Error('useAgent must be used inside AgentProvider')
  return ctx
}

export function useDesktopAgentGate() {
  const ctx = useContext(AgentContext)
  return ctx?.isDesktopAvailable ?? false
}
