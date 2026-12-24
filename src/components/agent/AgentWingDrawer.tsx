'use client'

import React, { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Bell, Bot, Maximize2, MessageSquare, Minimize2, Plus, Trash2, X } from 'lucide-react'
import { useAgent } from '@/contexts/AgentContext'
import type { AgentAlertItem } from '@/lib/agent/types'
import { AgentComposer } from './AgentComposer'
import { AgentMessageList } from './AgentMessageList'

const SEV_ORDER: Record<string, number> = { Critical: 0, Warning: 1, Info: 2 }
const SEV_STYLE: Record<string, string> = {
  Critical: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  Warning: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  Info: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
}

export function AgentWingDrawer() {
  const {
    agentMode,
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
    isStreaming,
    selectedModel,
    setSelectedModel,
    models,
    contextEnabled,
    setContextEnabled,
    authError,
    sendMessage,
    abortActiveStream,
    respondApproval,
    composerText,
    setComposerText,
    composerFocusSeq,
  } = useAgent()

  const [showAlerts, setShowAlerts] = useState(false)
  const resizingRef = useRef(false)

  useEffect(() => {
    const getMaxWidth = () => Math.max(360, Math.floor(window.innerWidth / 2))

    const onMove = (e: MouseEvent) => {
      if (!resizingRef.current) return
      const next = Math.min(getMaxWidth(), Math.max(360, window.innerWidth - e.clientX))
      setDrawerWidth(next)
    }
    const onUp = () => {
      if (!resizingRef.current) return
      resizingRef.current = false
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
    }
    const onWindowResize = () => {
      const maxW = getMaxWidth()
      if (drawerWidth > maxW) {
        setDrawerWidth(maxW)
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('resize', onWindowResize)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('resize', onWindowResize)
    }
  }, [drawerWidth, setDrawerWidth])

  const alertCount = alertsSummary?.count || 0
  const warnings = health?.warnings || []

  const groupedAlerts = useMemo(() => {
    const list = alertsSummary?.alerts || []
    const byCat = new Map<string, AgentAlertItem[]>()
    for (const item of list) {
      const cat = item.category || '기타'
      const arr = byCat.get(cat) || []
      arr.push(item)
      byCat.set(cat, arr)
    }
    return Array.from(byCat.entries())
      .map(([category, items]) => {
        const sorted = [...items].sort(
          (a, b) => (SEV_ORDER[a.severity] ?? 9) - (SEV_ORDER[b.severity] ?? 9)
        )
        const minSev = sorted.length > 0 ? (SEV_ORDER[sorted[0].severity] ?? 9) : 9
        return { category, items: sorted, minSev }
      })
      .sort((a, b) => a.minSev - b.minSev || b.items.length - a.items.length)
  }, [alertsSummary?.alerts])

  // Render on both Desktop (full agy) and Web/Vercel (lightweight Helium Medium)

  return (
    <>
      {/* Right-edge floating toggle button */}
      {!isOpen && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className="fixed right-4 bottom-6 z-40 inline-flex items-center gap-2 px-3.5 py-2.5 rounded-full bg-slate-900/95 hover:bg-slate-800 border border-emerald-500/40 shadow-xl shadow-black/50 text-slate-100 text-xs font-semibold transition-all"
          title="개인 CIO 에이전트 열기"
        >
          <Bot className="w-4 h-4 text-emerald-400" />
          <span>CIO 에이전트</span>
          {alertCount > 0 && (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[10px]">
              <Bell className="w-2.5 h-2.5" />
              {alertCount}
            </span>
          )}
        </button>
      )}

      {/* Split Right Panel / Fullscreen Drawer (kept mounted to preserve scroll, composer, and UI state) */}
      <aside
        aria-hidden={!isOpen}
        style={isExpanded ? undefined : { width: `${drawerWidth}px` }}
        className={
          !isOpen
            ? 'hidden'
            : isExpanded
            ? 'fixed inset-0 z-[60] flex flex-col w-screen h-screen bg-slate-950'
            : 'sticky top-0 h-screen shrink-0 z-40 flex flex-col bg-slate-950/98 backdrop-blur-md border-l border-slate-800 shadow-2xl shadow-black/70'
        }
      >
          {/* Left resize handle (split mode only, up to 50% of window width) */}
          {!isExpanded && (
            <div
              onMouseDown={() => {
                resizingRef.current = true
                document.body.style.userSelect = 'none'
                document.body.style.cursor = 'ew-resize'
              }}
              className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-emerald-500/40 transition-colors z-10"
              title="드래그하여 너비 조절 (최대 화면 절반)"
            />
          )}

          {/* Header */}
          <div className="px-3.5 py-2.5 border-b border-slate-800 bg-slate-900/80 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Bot className="w-4 h-4 text-emerald-400 shrink-0" />
                <span className="text-xs font-bold text-slate-100 truncate">My Asset CIO 에이전트</span>
                {alertCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowAlerts((prev) => !prev)}
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-[10px] transition-colors"
                    title="부팅 시 점검된 주의/경고 알림 보기"
                  >
                    <Bell className="w-2.5 h-2.5" />
                    {alertCount}
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => startNewSession()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 text-emerald-300 text-[11px] font-medium"
                >
                  <Plus className="w-3 h-3" />
                  <span>새 대화</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsExpanded(!isExpanded)}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                  aria-label={isExpanded ? '분할 화면으로 접기' : '전체 화면으로 펼치기'}
                  title={isExpanded ? '분할 화면으로 접기' : '전체 화면으로 펼치기'}
                >
                  {isExpanded ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                  aria-label="대화창 닫기"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Session + Model selectors */}
            <div className="flex items-center gap-1.5">
              <select
                value={activeSessionId || ''}
                onChange={(e) => {
                  if (e.target.value) void selectSession(e.target.value)
                }}
                className="flex-1 min-w-0 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-[11px] text-slate-200 focus:outline-none focus:border-emerald-500"
              >
                {sessions.length === 0 && <option value="">대화 기록 없음</option>}
                {sessions.length > 0 && !activeSessionId && (
                  <option value="" disabled>
                    대화 선택...
                  </option>
                )}
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title} ({s.message_count})
                  </option>
                ))}
              </select>

              {activeSessionId && (
                <button
                  type="button"
                  onClick={() => removeSession(activeSessionId)}
                  className="p-1 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-slate-800"
                  title="현재 세션 삭제"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}

              {isDesktopAvailable ? (
                <select
                  value={selectedModel}
                  onChange={(e) => setSelectedModel(e.target.value)}
                  className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-[11px] text-sky-300 focus:outline-none focus:border-emerald-500"
                >
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              ) : (
                <span
                  className="px-2 py-1 rounded-lg bg-slate-950 border border-sky-500/30 text-[10px] font-semibold text-sky-300 whitespace-nowrap shrink-0"
                  title="웹/배포 환경은 Gemini Helium (Medium) 경량 모드로 고정됩니다."
                >
                  Helium Medium
                </span>
              )}
            </div>
          </div>

          {/* Alerts Panel (when badge clicked) */}
          {showAlerts && alertCount > 0 && (
            <div className="px-3.5 py-2.5 bg-slate-900/95 border-b border-amber-500/30 text-[11px] space-y-2.5 max-h-80 overflow-y-auto">
              <div className="flex items-center justify-between gap-2 sticky top-0 bg-slate-900/95 py-0.5 z-10">
                <div className="min-w-0">
                  <span className="font-semibold text-amber-300">
                    포트폴리오 점검 경보 ({alertCount}건 · 클릭하여 해결방법 질문)
                  </span>
                  {agentMode === 'web' && alertsSummary?.checked_at && (
                    <p className="text-[10px] text-slate-400">
                      최근 데스크톱 동기화: {new Date(alertsSummary.checked_at).toLocaleString('ko-KR')}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowAlerts(false)
                    void sendMessage('현재 감지된 포트폴리오 주의/경고 알림 전체를 심각도·영역별 우선순위로 요약하고 핵심 조치사항을 알려줘.')
                  }}
                  className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 font-medium shrink-0"
                >
                  전체 요약
                </button>
              </div>
              <div className="space-y-2.5">
                {groupedAlerts.map((grp) => (
                  <div key={grp.category} className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] font-bold text-slate-400 px-1">
                      <span>{grp.category}</span>
                      <span>{grp.items.length}건</span>
                    </div>
                    <div className="space-y-1">
                      {grp.items.map((al, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => {
                            setShowAlerts(false)
                            void sendMessage(
                              `아래 포트폴리오 점검 경보의 원인과 구체적인 해결 방법을 분석해줘:\n` +
                                `- 심각도: ${al.severity}\n` +
                                `- 영역: ${al.category}\n` +
                                `- 제목: ${al.title}\n` +
                                `- 상세: ${al.detail}`
                            )
                          }}
                          className="w-full text-left p-2 rounded-lg bg-slate-950/85 hover:bg-slate-800/90 border border-slate-800 hover:border-emerald-500/40 transition-colors group space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className={`px-1.5 py-0.2 rounded border text-[9px] font-bold shrink-0 ${
                                  SEV_STYLE[al.severity] || SEV_STYLE.Info
                                }`}
                              >
                                {al.severity}
                              </span>
                              <span className="font-semibold text-slate-100 truncate">
                                {al.title || al.category}
                              </span>
                            </div>
                            <span className="inline-flex items-center gap-0.5 text-[10px] text-emerald-400 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                              <MessageSquare className="w-2.5 h-2.5" />
                              해결 질문
                            </span>
                          </div>
                          {al.detail && (
                            <p className="text-[10px] text-slate-400 leading-snug line-clamp-2">
                              {al.detail}
                            </p>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Warnings / Auth / Session Error Banner */}
          {(authError || sessionError || warnings.length > 0) && (
            <div className="px-3.5 py-2 bg-amber-500/10 border-b border-amber-500/30 text-[11px] text-amber-200 space-y-1">
              {authError && (
                <div className="flex items-start gap-1.5 font-medium text-rose-300">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{authError}</span>
                </div>
              )}
              {sessionError && (
                <div className="flex items-start gap-1.5 font-medium text-rose-300">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{sessionError}</span>
                </div>
              )}
              {warnings.map((w, idx) => (
                <div key={idx} className="flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {/* Messages */}
          <AgentMessageList
            messages={messages}
            isLoading={isLoadingMessages}
            isStreaming={isStreaming}
            onRespondApproval={respondApproval}
          />

          {/* Composer */}
          <AgentComposer
            text={composerText}
            onChangeText={setComposerText}
            focusSeq={composerFocusSeq}
            isStreaming={isStreaming}
            contextEnabled={contextEnabled}
            onToggleContext={setContextEnabled}
            usage={usage}
            isLoadingUsage={isLoadingUsage}
            onRefreshUsage={() => {
              void refreshUsage(true)
            }}
            showUsageBadge={isDesktopAvailable}
            showScreenshot={isDesktopAvailable}
            onSend={(txt, shot) => sendMessage(txt, { screenshotBase64: shot })}
            onAbort={abortActiveStream}
          />
        </aside>
    </>
  )
}
