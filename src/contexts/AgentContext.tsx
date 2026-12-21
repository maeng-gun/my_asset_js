'use client'

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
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
} from '@/lib/agent/client'
import type {
  AgentAlertsSummary,
  AgentHealthResponse,
  AgentMessage,
  AgentModelOption,
  AgentSession,
  AgentStreamState,
  AgentUsageResponse,
  DesktopAgentConfig,
  OutputEnvelope,
  ScreenContextSnapshot,
} from '@/lib/agent/types'

export interface LaunchModulePayload {
  moduleId?: string
  title: string
  prompt: string
  preferredModel?: string
  includeScreenContext?: boolean
}

interface AgentContextValue {
  isDesktopAvailable: boolean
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
  const [isOpen, setIsOpenState] = useState(false)
  const [drawerWidth, setDrawerWidth] = useState(460)
  const [isExpanded, setIsExpanded] = useState(false)

  const setIsOpen = useCallback((open: boolean) => {
    setIsOpenState(open)
    if (!open) {
      setIsExpanded(false)
    }
  }, [])
  const [sessions, setSessions] = useState<AgentSession[]>([])
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [messages, setMessages] = useState<AgentMessage[]>([])
  const [isLoadingMessages, setIsLoadingMessages] = useState<boolean>(false)
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [streamState, setStreamState] = useState<AgentStreamState>('idle')
  const [selectedModel, setSelectedModel] = useState<string>('gemini-3.1-pro')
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

  const loadSessionMessages = useCallback(
    async (cfg: DesktopAgentConfig, sessionId: string, isCancelled?: () => boolean) => {
      const seq = ++sessionFetchSeqRef.current
      activeSessionIdRef.current = sessionId
      setActiveSessionId(sessionId)
      setSessionError(null)
      setIsLoadingMessages(true)
      setMessages([])
      try {
        const msgs = await getSessionMessages(cfg, sessionId)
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

  // Bootstrap health, alerts badge, usage, and sessions once desktop config is ready
  useEffect(() => {
    if (!desktopCfg) return
    let cancelled = false
    ;(async () => {
      try {
        const h = await fetchAgentHealth(desktopCfg)
        if (cancelled) return
        setHealth(h)
        if (h.config?.default_model) {
          setSelectedModel(h.config.default_model)
        }

        // Fetch alerts & usage independently so slow calls never block session history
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
        if (sessList.length > 0 && !activeSessionIdRef.current) {
          if (sessList[0].model) setSelectedModel(sessList[0].model)
          await loadSessionMessages(desktopCfg, sessList[0].id, () => cancelled)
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

  const registerPageContext = useCallback((ctx: ScreenContextSnapshot) => {
    pageContextMapRef.current.set(ctx.route, ctx)
  }, [])

  const unregisterPageContext = useCallback((route: string) => {
    pageContextMapRef.current.delete(route)
  }, [])

  const selectSession = useCallback(
    async (sessionId: string) => {
      if (!desktopCfg || !sessionId) return
      const found = sessions.find((s) => s.id === sessionId)
      if (found?.model) setSelectedModel(found.model)
      await loadSessionMessages(desktopCfg, sessionId)
    },
    [desktopCfg, sessions, loadSessionMessages]
  )

  const startNewSession = useCallback(
    async (title?: string, model?: string): Promise<AgentSession | null> => {
      if (!desktopCfg) return null
      const created = await createAgentSession(desktopCfg, {
        title: title || '새 대화',
        model: model || selectedModel,
      })
      sessionFetchSeqRef.current += 1
      activeSessionIdRef.current = created.id
      setSessions((prev) => [created, ...prev])
      setActiveSessionId(created.id)
      setSessionError(null)
      setIsLoadingMessages(false)
      setMessages([])
      return created
    },
    [desktopCfg, selectedModel]
  )

  const removeSession = useCallback(
    async (sessionId: string) => {
      if (!desktopCfg) return
      await deleteAgentSession(desktopCfg, sessionId)
      const remaining = sessions.filter((s) => s.id !== sessionId)
      setSessions(remaining)
      if (activeSessionIdRef.current === sessionId) {
        if (remaining.length > 0) {
          if (remaining[0].model) setSelectedModel(remaining[0].model)
          await loadSessionMessages(desktopCfg, remaining[0].id)
        } else {
          sessionFetchSeqRef.current += 1
          activeSessionIdRef.current = null
          setActiveSessionId(null)
          setSessionError(null)
          setIsLoadingMessages(false)
          setMessages([])
        }
      }
    },
    [desktopCfg, sessions, loadSessionMessages]
  )

  const abortActiveStream = useCallback(async () => {
    abortControllerRef.current?.abort()
    abortControllerRef.current = null
    if (desktopCfg && activeSessionId) {
      await abortAgentChat(desktopCfg, activeSessionId).catch(() => {})
    }
    setStreamState('idle')
  }, [desktopCfg, activeSessionId])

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
      if (!desktopCfg || !text.trim()) return

      let targetSessionId = opts?.overrideSessionId || activeSessionId
      const targetModel = opts?.overrideModel || selectedModel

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

      await streamAgentChat(
        desktopCfg,
        {
          session_id: targetSessionId,
          message: text,
          model: targetModel,
          screen_context: screenCtx,
          screenshot_base64: opts?.screenshotBase64 || null,
        },
        {
          onEvent: (eventName, data) => {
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
              const tName = String(data.tool_name || '')
              const ok = Boolean(data.ok)
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? {
                        ...m,
                        tool_calls: (m.tool_calls || []).map((tc) =>
                          tc.tool_name === tName && tc.status === 'running'
                            ? { ...tc, status: ok ? 'done' : 'blocked', preview: String(data.preview || '') }
                            : tc
                        ),
                      }
                    : m
                )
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
                          },
                        ],
                      }
                    : m
                )
              )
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
          onError: (err) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, content: m.content + `\n\n> ⚠️ **연결 오류**: ${err.message}` }
                  : m
              )
            )
            setStreamState('idle')
          },
          onComplete: () => {
            setStreamState('idle')
            abortControllerRef.current = null
            if (desktopCfg) {
              listAgentSessions(desktopCfg)
                .then(setSessions)
                .catch(() => {})
              void refreshUsage(true)
            }
          },
        },
        ctrl.signal
      )
    },
    [desktopCfg, activeSessionId, selectedModel, contextEnabled, pathname, startNewSession, refreshUsage]
  )

  const respondApproval = useCallback(
    async (approvalId: string, decision: 'approve' | 'reject') => {
      if (!desktopCfg || !activeSessionId) return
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
    },
    [desktopCfg, activeSessionId]
  )

  const launchModule = useCallback(
    async (payload: LaunchModulePayload) => {
      if (!desktopCfg) return
      setIsOpen(true)
      if (isStreaming) {
        const ok = window.confirm('진행 중인 답변을 중단하고 선택한 분석 모듈을 실행할까요?')
        if (!ok) return
        await abortActiveStream()
      }
      const targetModel = payload.preferredModel || selectedModel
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
    [desktopCfg, isStreaming, abortActiveStream, selectedModel, activeSessionId, startNewSession, sendMessage, setIsOpen]
  )

  const prefillPrompt = useCallback(
    (text: string) => {
      if (!desktopCfg) return
      setIsOpen(true)
      setComposerText(text)
      setComposerFocusSeq((seq) => seq + 1)
    },
    [desktopCfg, setIsOpen]
  )

  return (
    <AgentContext.Provider
      value={{
        isDesktopAvailable,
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
        models: health?.models || [
          { id: 'gemini-4-hydrogen-low', label: 'Hydrogen Low', tier: 'pro' },
          { id: 'gemini-4-hydrogen-medium', label: 'Hydrogen Medium', tier: 'pro' },
          { id: 'gemini-4-hydrogen-high', label: 'Hydrogen High', tier: 'pro' },
          { id: 'gemini-4-neon-low', label: 'Neon Low', tier: 'flash' },
          { id: 'gemini-4-neon-medium', label: 'Neon Medium', tier: 'flash' },
          { id: 'gemini-4-neon-high', label: 'Neon High', tier: 'flash' },
        ],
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
