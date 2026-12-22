'use client'

import React, { useEffect, useRef, useState } from 'react'
import { Camera, Eye, EyeOff, RefreshCw, Send, Square, X } from 'lucide-react'
import { toast } from 'sonner'
import type { AgentUsageResponse } from '@/lib/agent/types'

function formatKstTime(iso?: string | null): string {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  try {
    const parts = new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(d)
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')} KST`
  } catch {
    return d.toISOString()
  }
}

async function captureMainViewportPng(): Promise<string | null> {
  if (typeof document === 'undefined') return null
  const mainEl = document.querySelector('main')
  if (!mainEl) return null

  const rect = mainEl.getBoundingClientRect()
  const maxWidth = 1280
  const scale = rect.width > maxWidth ? maxWidth / rect.width : 1
  const w = Math.max(320, Math.round(rect.width * scale))
  const h = Math.max(200, Math.round(Math.min(rect.height, window.innerHeight) * scale))

  // Serialize visible main element into an SVG foreignObject for zero-dependency capture
  const clone = mainEl.cloneNode(true) as HTMLElement
  clone.style.margin = '0'
  clone.style.backgroundColor = '#020617'
  const serialized = new XMLSerializer().serializeToString(clone)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <foreignObject width="100%" height="100%" transform="scale(${scale})">
      <div xmlns="http://www.w3.org/1999/xhtml">${serialized}</div>
    </foreignObject>
  </svg>`

  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)

  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          URL.revokeObjectURL(url)
          resolve(null)
          return
        }
        ctx.fillStyle = '#020617'
        ctx.fillRect(0, 0, w, h)
        ctx.drawImage(img, 0, 0, w, h)
        const dataUrl = canvas.toDataURL('image/png')
        URL.revokeObjectURL(url)
        resolve(dataUrl)
      } catch {
        URL.revokeObjectURL(url)
        resolve(null)
      }
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      resolve(null)
    }
    img.src = url
  })
}

export function AgentComposer({
  text,
  onChangeText,
  focusSeq,
  isStreaming,
  contextEnabled,
  onToggleContext,
  usage,
  isLoadingUsage,
  onRefreshUsage,
  showUsageBadge = true,
  showScreenshot = true,
  onSend,
  onAbort,
}: {
  text: string
  onChangeText: (next: string) => void
  focusSeq?: number
  isStreaming: boolean
  contextEnabled: boolean
  onToggleContext: (next: boolean) => void
  usage?: AgentUsageResponse | null
  isLoadingUsage?: boolean
  onRefreshUsage?: () => void
  showUsageBadge?: boolean
  showScreenshot?: boolean
  onSend: (text: string, screenshotBase64?: string | null) => Promise<void>
  onAbort: () => Promise<void>
}) {
  const [screenshot, setScreenshot] = useState<string | null>(null)
  const [capturing, setCapturing] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    if (!focusSeq) return
    const el = textareaRef.current
    if (!el) return
    el.focus()
    const len = el.value.length
    el.setSelectionRange(len, len)
  }, [focusSeq])

  const handleSubmit = async () => {
    const trimmed = text.trim()
    if (!trimmed || isStreaming) return
    const attached = screenshot
    onChangeText('')
    setScreenshot(null)
    await onSend(trimmed, attached)
  }

  const handleCapture = async () => {
    setCapturing(true)
    try {
      const png = await captureMainViewportPng()
      if (png) {
        setScreenshot(png)
        toast.success('현재 화면 캡처를 첨부했습니다.')
      } else {
        toast.error('화면 캡처에 실패했습니다. 텍스트 컨텍스트로 질의하세요.')
      }
    } finally {
      setCapturing(false)
    }
  }

  return (
    <div className="border-t border-slate-800 bg-slate-950/90 p-3 space-y-2">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
          <button
            type="button"
            onClick={() => onToggleContext(!contextEnabled)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors ${
              contextEnabled
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-slate-900 border-slate-700 text-slate-400'
            }`}
            title="켜면 현재 보고 있는 페이지의 계좌·필터·요약 지표를 함께 전달합니다."
          >
            {contextEnabled ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
            <span>화면 컨텍스트 {contextEnabled ? 'ON' : 'OFF'}</span>
          </button>

          {showUsageBadge && (() => {
            const five = usage?.five_hour
            const week = usage?.weekly
            const hasData = Boolean(usage?.available && (five || week))
            const maxUsed = Math.max(five?.used_pct ?? 0, week?.used_pct ?? 0)
            const toneClass = !hasData
              ? 'bg-slate-900 border-slate-700 text-slate-400'
              : maxUsed >= 90
              ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
              : maxUsed >= 70
              ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
              : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'

            const tooltip = hasData
              ? [
                  `Gemini 모델 한도 소진율 (클릭하여 새로고침)`,
                  five
                    ? `• 5시간: 소진 ${five.used_pct.toFixed(1)}% (잔여 ${five.remaining_pct.toFixed(1)}% · 초기화 ${formatKstTime(five.reset_time)})`
                    : null,
                  week
                    ? `• 주간: 소진 ${week.used_pct.toFixed(1)}% (잔여 ${week.remaining_pct.toFixed(1)}% · 초기화 ${formatKstTime(week.reset_time)})`
                    : null,
                ]
                  .filter(Boolean)
                  .join('\n')
              : usage?.error
              ? `Gemini 사용량 조회 불가: ${usage.error} (클릭하여 재시도)`
              : 'Gemini 모델 사용량 조회 (클릭하여 새로고침)'

            return (
              <button
                type="button"
                onClick={() => onRefreshUsage?.()}
                disabled={isLoadingUsage}
                title={tooltip}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-mono border transition-colors hover:brightness-110 disabled:opacity-70 ${toneClass}`}
              >
                <RefreshCw className={`w-2.5 h-2.5 shrink-0 ${isLoadingUsage ? 'animate-spin' : ''}`} />
                <span className="whitespace-nowrap">
                  {hasData
                    ? `5h ${Math.round(five?.used_pct ?? 0)}% · 주간 ${Math.round(week?.used_pct ?? 0)}%`
                    : isLoadingUsage
                    ? '한도...'
                    : '한도 -'}
                </span>
              </button>
            )
          })()}
        </div>

        {showScreenshot && (
          <button
            type="button"
            onClick={handleCapture}
            disabled={capturing || isStreaming}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 disabled:opacity-50 shrink-0"
            title="현재 메인 화면 스크린샷을 멀티모달 이미지로 첨부합니다."
          >
            <Camera className="w-3 h-3 text-sky-400" />
            <span>{capturing ? '캡처 중...' : '화면 캡처'}</span>
          </button>
        )}
      </div>

      {/* Screenshot preview */}
      {screenshot && (
        <div className="relative inline-block rounded-lg overflow-hidden border border-slate-700">
          <img src={screenshot} alt="Attached screen" className="h-14 w-auto object-cover" />
          <button
            type="button"
            onClick={() => setScreenshot(null)}
            className="absolute top-0.5 right-0.5 p-0.5 rounded-full bg-slate-950/80 text-slate-200 hover:text-white"
            aria-label="캡처 제거"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Input box */}
      <div className="flex items-end gap-2">
        <textarea
          ref={textareaRef}
          rows={2}
          value={text}
          onChange={(e) => onChangeText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              handleSubmit()
            }
          }}
          placeholder="포트폴리오 질의, 리밸런싱 시나리오, 볼트 저장 요청..."
          className="flex-1 resize-none rounded-xl bg-slate-900 border border-slate-700 focus:border-emerald-500 focus:outline-none px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500"
        />

        {isStreaming ? (
          <button
            type="button"
            onClick={onAbort}
            className="h-9 px-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white inline-flex items-center gap-1 text-xs font-semibold shrink-0"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
            <span>중단</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={handleSubmit}
            disabled={!text.trim()}
            className="h-9 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white inline-flex items-center gap-1 text-xs font-semibold shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
            <span>전송</span>
          </button>
        )}
      </div>
    </div>
  )
}
