'use client'

import React, { useState } from 'react'
import { useRouter } from 'next/navigation'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Loader2,
  ShieldAlert,
  Sparkles,
  Wrench,
  X,
  XCircle,
} from 'lucide-react'
import { EChartsWrapper } from '@/components/charts/echarts-wrapper'
import { getDesktopAgentConfig, revealLocalFile } from '@/lib/agent/client'
import {
  setAllocationUi,
  setGuideTab,
  setHoldingsTab,
  setInvestmentUi,
  setLiquidityUi,
  setProfitUi,
  setTradingTab,
} from '@/lib/stores/navigation-state'
import type {
  AgentMessage,
  EnvelopeChart,
  EnvelopeDeeplink,
  EnvelopeDraftAction,
} from '@/lib/agent/types'

function chartToEChartsOption(chart: EnvelopeChart): Record<string, unknown> {
  if (chart.echarts_hint && Object.keys(chart.echarts_hint).length > 0) {
    return {
      backgroundColor: 'transparent',
      ...chart.echarts_hint,
    }
  }

  const baseText = { color: '#cbd5e1', fontSize: 11 }
  if (chart.type === 'pie') {
    const firstSeries = (chart.series?.[0] || {}) as Record<string, unknown>
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'item' },
      legend: { bottom: 0, textStyle: baseText },
      series: [
        {
          name: chart.title,
          type: 'pie',
          radius: ['40%', '68%'],
          label: { color: '#e2e8f0', fontSize: 10 },
          data: firstSeries.data || [],
          ...firstSeries,
        },
      ],
    }
  }

  return {
    backgroundColor: 'transparent',
    tooltip: { trigger: 'axis' },
    legend: { top: 0, textStyle: baseText },
    grid: { left: 42, right: 42, top: 32, bottom: 28 },
    xAxis: {
      type: 'category',
      data: chart.x_axis || [],
      axisLabel: baseText,
    },
    yAxis: {
      type: 'value',
      axisLabel: baseText,
      splitLine: { lineStyle: { color: '#1e293b' } },
    },
    series: (chart.series || []).map((s) => ({
      type: chart.type === 'line' || chart.type === 'fan' ? 'line' : 'bar',
      ...s,
    })),
  }
}

function renderKatex(expr: string, displayMode: boolean): string {
  try {
    return katex.renderToString(expr.trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
    })
  } catch {
    return expr
  }
}

function renderEvidenceBadge(rawText: string, key: React.Key): React.ReactNode | null {
  const match = rawText.trim().match(/^\[(Fact|Estimate|Opinion(?:\/[^\]\r\n]+)?)\]$/i)
  if (!match) return null
  const label = match[1]
  const lowered = label.toLowerCase()
  const badgeStyle = lowered === 'fact'
    ? 'bg-sky-500/25 border border-sky-400/75 text-sky-200'
    : lowered === 'estimate'
    ? 'bg-amber-500/25 border border-amber-400/75 text-amber-200'
    : 'bg-fuchsia-500/25 border border-fuchsia-400/75 text-fuchsia-200'

  return (
    <span
      key={key}
      className={`inline-flex items-center px-1.5 py-0.5 mx-0.5 rounded-md font-sans font-bold text-[11px] leading-tight tracking-tight align-baseline ${badgeStyle}`}
    >
      [{label}]
    </span>
  )
}

function isLocalFileTarget(href: string): boolean {
  return /^file:\/\//i.test(href) || /^[A-Za-z]:[\\/]/.test(href)
}

function extractBasenameFromTarget(target: string): string {
  const withoutFragment = target.split('#')[0].split('?')[0]
  let decoded = withoutFragment
  try {
    decoded = decodeURIComponent(withoutFragment)
  } catch {
    // keep raw segment if malformed percent encoding
  }
  const parts = decoded.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || target
}

function extractDisplayLabel(rawLabel: string, href: string): string {
  const cleaned = rawLabel.trim().replace(/^`+|`+$/g, '')
  if (!cleaned) return extractBasenameFromTarget(href)
  if (/^(?:[A-Za-z]:[\\/]|\/|file:\/\/)/i.test(cleaned)) {
    return extractBasenameFromTarget(cleaned)
  }
  return cleaned
}

function renderInlineMarkdown(
  text: string,
  onRevealFile?: (target: string) => void
): React.ReactNode[] {
  const tokenRegex =
    /(`[^`]+`|\*\*[^*]+\*\*|<br\s*\/?>|\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|(?<!\\)\$(?!\s)(?:[^$\n\\]|\\.)+?(?<!\s)(?<!\\)\$(?![0-9])|\[[^\]\r\n]+\]\((?:https?:\/\/|file:\/\/\/?|[A-Za-z]:[\\/])(?:[^()\r\n]|\((?:[^()\r\n]|\([^()\r\n]*\))*\))+\)|file:\/\/\/(?:[^\s()\]>]|(?:\((?:[^()\r\n]|\([^()\r\n]*\))*\)))+|\[(?:Fact|Estimate|Opinion(?:\/[^\]\r\n]+)?)\])/gi
  const parts = text.split(tokenRegex)
  return parts.map((part, idx) => {
    if (!part) return null
    if (/^<br\s*\/?>$/i.test(part)) {
      return <br key={idx} />
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      const inner = part.slice(1, -1)
      const badge = renderEvidenceBadge(inner, idx)
      if (badge) return badge
      return (
        <code
          key={idx}
          style={{ whiteSpace: 'normal', overflowWrap: 'anywhere', wordBreak: 'break-all' }}
          className="px-1 py-0.5 rounded bg-slate-800/90 text-emerald-300 font-mono text-xs"
        >
          {inner}
        </code>
      )
    }
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={idx} className="font-semibold text-slate-100">
          {renderInlineMarkdown(part.slice(2, -2), onRevealFile)}
        </strong>
      )
    }
    const evidenceBadge = renderEvidenceBadge(part, idx)
    if (evidenceBadge) {
      return evidenceBadge
    }
    const linkMatch = part.match(
      /^\[([^\]\r\n]+)\]\(((?:https?:\/\/|file:\/\/\/?|[A-Za-z]:[\\/])(?:[^()\r\n]|\((?:[^()\r\n]|\([^()\r\n]*\))*\))+)\)$/i
    )
    if (linkMatch) {
      const rawLabel = linkMatch[1]
      const href = linkMatch[2].trim()
      const displayLabel = extractDisplayLabel(rawLabel, href)
      if (isLocalFileTarget(href)) {
        return (
          <button
            key={idx}
            type="button"
            onClick={() => onRevealFile?.(href)}
            title={`탐색기에서 열기: ${displayLabel}`}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 mx-0.5 rounded bg-slate-800/80 hover:bg-slate-700/90 border border-slate-700/80 hover:border-sky-400/50 text-sky-300 hover:text-sky-200 font-mono text-xs underline decoration-sky-400/50 underline-offset-2 cursor-pointer transition-colors align-baseline"
          >
            <FolderOpen className="w-3 h-3 shrink-0 text-sky-400" />
            <span>{displayLabel}</span>
          </button>
        )
      }
      return (
        <a
          key={idx}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-sky-300 hover:text-sky-200 underline decoration-sky-400/50 underline-offset-2 break-all"
        >
          {displayLabel}
        </a>
      )
    }
    if (/^file:\/\/\/(?:[^\s()\]>]|(?:\((?:[^()\r\n]|\([^()\r\n]*\))*\)))+$/i.test(part)) {
      const displayLabel = extractBasenameFromTarget(part)
      return (
        <button
          key={idx}
          type="button"
          onClick={() => onRevealFile?.(part)}
          title={`탐색기에서 열기: ${displayLabel}`}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 mx-0.5 rounded bg-slate-800/80 hover:bg-slate-700/90 border border-slate-700/80 hover:border-sky-400/50 text-sky-300 hover:text-sky-200 font-mono text-xs underline decoration-sky-400/50 underline-offset-2 cursor-pointer transition-colors align-baseline"
        >
          <FolderOpen className="w-3 h-3 shrink-0 text-sky-400" />
          <span>{displayLabel}</span>
        </button>
      )
    }
    if (
      (part.startsWith('$$') && part.endsWith('$$')) ||
      (part.startsWith('\\[') && part.endsWith('\\]'))
    ) {
      const expr = part.slice(2, -2)
      return (
        <span
          key={idx}
          className="inline-block max-w-full overflow-x-auto align-middle my-1 text-slate-100"
          dangerouslySetInnerHTML={{ __html: renderKatex(expr, true) }}
        />
      )
    }
    if (part.startsWith('\\(') && part.endsWith('\\)')) {
      const expr = part.slice(2, -2)
      return (
        <span
          key={idx}
          className="inline-block align-baseline text-slate-100"
          dangerouslySetInnerHTML={{ __html: renderKatex(expr, false) }}
        />
      )
    }
    if (part.startsWith('$') && part.endsWith('$') && part.length >= 2) {
      const expr = part.slice(1, -1)
      return (
        <span
          key={idx}
          className="inline-block align-baseline text-slate-100"
          dangerouslySetInnerHTML={{ __html: renderKatex(expr, false) }}
        />
      )
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>
  })
}

function SimpleMarkdown({
  content,
  onRevealFile,
}: {
  content: string
  onRevealFile?: (target: string) => void
}) {
  const lines = content.split(/\r?\n/)
  const blocks: React.ReactNode[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    // Display math block ($$ ... $$ or \[ ... \])
    if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) {
      const isDollar = trimmed.startsWith('$$')
      const closeToken = isDollar ? '$$' : '\\]'
      const innerSingle = trimmed.length > 4 && trimmed.endsWith(closeToken) ? trimmed.slice(2, -2) : null
      if (innerSingle !== null && !innerSingle.includes(closeToken)) {
        blocks.push(
          <div
            key={`math-${i}`}
            className="my-2 overflow-x-auto py-1 text-center text-slate-100"
            dangerouslySetInnerHTML={{ __html: renderKatex(innerSingle, true) }}
          />
        )
        i++
        continue
      }
      if (trimmed === '$$' || trimmed === '\\[' || !trimmed.endsWith(closeToken)) {
        const mathLines: string[] = []
        const firstRest = trimmed.slice(2)
        if (firstRest) mathLines.push(firstRest)
        i++
        while (i < lines.length) {
          const curTrimmed = lines[i].trim()
          if (curTrimmed.endsWith(closeToken)) {
            const lastPart = curTrimmed.slice(0, -2)
            if (lastPart) mathLines.push(lastPart)
            i++
            break
          }
          mathLines.push(lines[i])
          i++
        }
        blocks.push(
          <div
            key={`math-${i}`}
            className="my-2 overflow-x-auto py-1 text-center text-slate-100"
            dangerouslySetInnerHTML={{ __html: renderKatex(mathLines.join('\n'), true) }}
          />
        )
        continue
      }
    }

    // Code block
    if (line.trim().startsWith('```')) {
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i++
      }
      i++
      blocks.push(
        <pre
          key={`code-${i}`}
          className="my-2 p-2.5 rounded-lg bg-slate-950/90 border border-slate-800 overflow-x-auto text-xs font-mono text-slate-200"
        >
          {codeLines.join('\n')}
        </pre>
      )
      continue
    }

    // Markdown table
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) {
      const parseRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim())

      const headers = parseRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(parseRow(lines[i]))
        i++
      }
      const colWeights = headers.map((h, cIdx) => {
        const cleanCell = (raw: string) =>
          raw
            .replace(/\[([^\]\r\n]+)\]\((?:[^()\r\n]|\((?:[^()\r\n]|\([^()\r\n]*\))*\))+\)/g, '$1')
            .replace(/`|<br\s*\/?>/gi, '')
        const sampleLens = [cleanCell(h).length, ...rows.slice(0, 8).map((r) => cleanCell(r[cIdx] || '').length)]
        const maxLen = Math.max(...sampleLens, 1)
        return Math.min(Math.max(maxLen, 2), 28)
      })
      const totalWeight = colWeights.reduce((acc, w) => acc + w, 0) || 1

      blocks.push(
        <div key={`tbl-${i}`} className="my-2 w-full max-w-full overflow-hidden rounded-lg border border-slate-800">
          <table className="w-full table-fixed border-collapse text-left text-[13px]">
            <colgroup>
              {colWeights.map((w, idx) => (
                <col key={idx} style={{ width: `${((w / totalWeight) * 100).toFixed(1)}%` }} />
              ))}
            </colgroup>
            <thead className="bg-slate-900/90 text-slate-300">
              <tr>
                {headers.map((h, idx) => (
                  <th
                    key={idx}
                    style={{ whiteSpace: 'normal', overflowWrap: 'anywhere', wordBreak: 'break-word' }}
                    className="px-1.5 py-1.5 font-semibold border-b border-slate-800 align-top"
                  >
                    {renderInlineMarkdown(h, onRevealFile)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {rows.map((r, rIdx) => (
                <tr key={rIdx} className="hover:bg-slate-900/40">
                  {r.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      style={{ whiteSpace: 'normal', overflowWrap: 'anywhere', wordBreak: 'break-word' }}
                      className="px-1.5 py-1.5 text-slate-300 align-top"
                    >
                      {renderInlineMarkdown(cell, onRevealFile)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
      continue
    }

    // Headings
    const headingMatch = line.match(/^(#{1,3})\s+(.*)$/)
    if (headingMatch) {
      const level = headingMatch[1].length
      const cls =
        level === 1
          ? 'text-base font-bold text-slate-100 mt-2.5 mb-1'
          : level === 2
          ? 'text-sm font-bold text-emerald-300 mt-2 mb-1'
          : 'text-sm font-semibold text-sky-300 mt-1.5 mb-0.5'
      blocks.push(
        <div key={`h-${i}`} className={cls}>
          {renderInlineMarkdown(headingMatch[2], onRevealFile)}
        </div>
      )
      i++
      continue
    }

    // Blockquote
    if (line.trim().startsWith('>')) {
      blocks.push(
        <div
          key={`bq-${i}`}
          className="my-1.5 pl-2.5 border-l-2 border-amber-500/70 text-sm text-amber-200/90 bg-amber-500/5 py-1 pr-2 rounded-r"
        >
          {renderInlineMarkdown(line.replace(/^\s*>\s?/, ''), onRevealFile)}
        </div>
      )
      i++
      continue
    }

    // List item
    if (/^\s*[-*]\s+/.test(line)) {
      blocks.push(
        <div key={`li-${i}`} className="flex gap-1.5 text-sm text-slate-200 leading-relaxed pl-1">
          <span className="text-emerald-400">•</span>
          <span>{renderInlineMarkdown(line.replace(/^\s*[-*]\s+/, ''), onRevealFile)}</span>
        </div>
      )
      i++
      continue
    }

    if (line.trim() === '') {
      blocks.push(<div key={`sp-${i}`} className="h-1.5" />)
      i++
      continue
    }

    blocks.push(
      <p key={`p-${i}`} className="text-sm text-slate-200 leading-relaxed break-words [overflow-wrap:anywhere]">
        {renderInlineMarkdown(line, onRevealFile)}
      </p>
    )
    i++
  }

  return <div className="space-y-0.5">{blocks}</div>
}

export function AgentMessageList({
  messages,
  isLoading = false,
  isStreaming = false,
  onRespondApproval,
}: {
  messages: AgentMessage[]
  isLoading?: boolean
  isStreaming?: boolean
  onRespondApproval: (approvalId: string, decision: 'approve' | 'reject') => Promise<void>
}) {
  const router = useRouter()
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({})
  const [submittingApprovals, setSubmittingApprovals] = useState<Record<string, boolean>>({})

  const handleApprovalClick = async (approvalId: string, decision: 'approve' | 'reject') => {
    if (submittingApprovals[approvalId]) return
    setSubmittingApprovals((prev) => ({ ...prev, [approvalId]: true }))
    try {
      await onRespondApproval(approvalId, decision)
    } finally {
      setSubmittingApprovals((prev) => {
        const next = { ...prev }
        delete next[approvalId]
        return next
      })
    }
  }

  const handleRevealFile = async (target: string) => {
    const cfg = getDesktopAgentConfig()
    if (!cfg) {
      toast.info('로컬 파일 탐색기 열기는 데스크톱 앱(MyAsset)에서만 지원됩니다.')
      return
    }
    try {
      await revealLocalFile(cfg, target)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '파일 위치를 열지 못했습니다.'
      toast.error(msg)
    }
  }

  const handleDeeplink = (dl: EnvelopeDeeplink) => {
    if (dl.tab) {
      if (dl.route.startsWith('/holdings')) {
        setHoldingsTab(dl.tab)
      } else if (dl.route.startsWith('/trading')) {
        setTradingTab(dl.tab)
      } else if (dl.route.startsWith('/liquidity')) {
        setLiquidityUi({ activeTab: dl.tab })
      } else if (dl.route.startsWith('/profit')) {
        setProfitUi({ activeTab: dl.tab })
      } else if (dl.route.startsWith('/strategy/allocation')) {
        setAllocationUi({ activeTab: dl.tab })
      } else if (dl.route.startsWith('/strategy/investment')) {
        setInvestmentUi({ activeTab: dl.tab })
      } else if (dl.route.startsWith('/guide')) {
        setGuideTab(dl.tab)
      }
    }
    const targetUrl = dl.tab && dl.route.startsWith('/strategy') ? `${dl.route}?tab=${encodeURIComponent(dl.tab)}` : dl.route
    router.push(targetUrl)
    toast.success(`화면 이동: ${dl.label}`)
  }

  const handleDraftAction = (action: EnvelopeDraftAction) => {
    if (action.type === 'allocation_matrix_override') {
      const key = action.storage_key || 'myasset_rebalancing_matrix_overrides_v1'
      window.localStorage.setItem(key, JSON.stringify(action.payload))
      toast.success('배분표 임시 초안을 로컬에 적용했습니다. (DB 미저장 · 배분전략 화면에서 검토 후 저장하세요)')
      router.push('/strategy/allocation')
    } else if (action.type === 'asset_strategy_tag_draft') {
      const key = action.storage_key || 'myasset_strategy_tag_draft_v1'
      window.localStorage.setItem(key, JSON.stringify(action.payload))
      window.dispatchEvent(new CustomEvent('myasset-strategy-tag-draft', { detail: action.payload }))
      setTradingTab('asset')
      router.push('/trading')
      toast.success('전략 보조 태그 초안을 편집기에 채웠습니다. (DB 미저장 · 검토 후 [보조 태그 저장]을 누르세요)')
    } else {
      toast.info(`${action.label || action.type} 초안이 준비되었습니다.`)
    }
  }

  if (messages.length === 0) {
    if (isLoading) {
      return (
        <div className="flex-1 flex flex-col items-center justify-center text-center px-6 py-10 text-slate-400 gap-2">
          <Loader2 className="w-5 h-5 animate-spin text-emerald-400" />
          <p className="text-xs text-slate-400">대화 내역을 불러오는 중...</p>
        </div>
      )
    }
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-center px-6 py-10 text-slate-400">
        <div className="w-11 h-11 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center mb-3">
          <Sparkles className="w-5 h-5 text-emerald-400" />
        </div>
        <p className="text-base font-semibold text-slate-200">My Asset 개인 CIO 에이전트</p>
        <p className="text-sm text-slate-400 mt-1.5 leading-relaxed max-w-xs">
          현재 보고 있는 화면의 계좌·필터를 인식해 포트폴리오 분석, 리밸런싱 시나리오, 옵시디언 인박스 저장을 수행합니다.
        </p>
      </div>
    )
  }

  return (
    <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3.5">
      {messages.map((msg, msgIdx) => {
        const isUser = msg.role === 'user'
        const toolsOpen = expandedTools[msg.id] ?? false
        const isActivelyStreamingMsg = Boolean(isStreaming && msgIdx === messages.length - 1)

        return (
          <div key={msg.id} className={`flex flex-col min-w-0 w-full ${isUser ? 'items-end' : 'items-start'}`}>
            <div
              className={`min-w-0 max-w-[94%] rounded-2xl px-3.5 py-2.5 [overflow-wrap:anywhere] ${
                isUser
                  ? 'bg-emerald-600/20 border border-emerald-500/30 text-slate-100 text-sm'
                  : 'bg-slate-900/90 border border-slate-800 text-slate-200 w-full'
              }`}
            >
              {/* Tool call badges */}
              {!isUser && msg.tool_calls && msg.tool_calls.length > 0 && (
                <div className="mb-2">
                  <button
                    type="button"
                    onClick={() => setExpandedTools((prev) => ({ ...prev, [msg.id]: !toolsOpen }))}
                    className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 hover:text-slate-200 bg-slate-950/70 border border-slate-800 rounded-lg px-2 py-1"
                  >
                    <Wrench className="w-3 h-3 text-sky-400" />
                    <span>도구 실행 {msg.tool_calls.length}건</span>
                    {toolsOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                  </button>
                  {toolsOpen && (
                    <div className="mt-1.5 space-y-1">
                      {msg.tool_calls.map((tc, idx) => (
                        <div
                          key={tc.call_id || idx}
                          className="flex items-center justify-between gap-2 text-[11px] px-2 py-1 rounded bg-slate-950/60 border border-slate-800/80"
                        >
                          <span className="font-mono text-sky-300 truncate">{tc.tool_name}</span>
                          <span className="flex items-center gap-1 shrink-0">
                            {tc.status === 'running' && (
                              <>
                                <Loader2 className="w-3 h-3 animate-spin text-amber-400" />
                                <span className="text-amber-300">실행 중</span>
                              </>
                            )}
                            {tc.status === 'done' && (
                              <>
                                <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                                <span className="text-emerald-300">완료</span>
                              </>
                            )}
                            {tc.status === 'blocked' && (
                              <>
                                <XCircle className="w-3 h-3 text-rose-400" />
                                <span className="text-rose-300">차단</span>
                              </>
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* HITL Approval Cards */}
              {!isUser &&
                msg.approvals?.map((ap) => (
                  <div
                    key={ap.approval_id}
                    className="mb-2.5 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs space-y-2"
                  >
                    <div className="flex items-start gap-2">
                      <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="font-semibold text-amber-200">도구 실행 승인 요청: {ap.tool_name}</div>
                        <div className="text-[11px] text-slate-300 mt-0.5">{ap.reason}</div>
                        <div className="text-[10px] font-mono text-slate-400 mt-1 break-all bg-slate-950/60 p-1.5 rounded">
                          {ap.args_summary}
                        </div>
                      </div>
                    </div>
                    {!ap.resolved ? (
                      <div className="flex items-center gap-2 justify-end">
                        <button
                          type="button"
                          disabled={Boolean(submittingApprovals[ap.approval_id])}
                          onClick={() => void handleApprovalClick(ap.approval_id, 'reject')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <X className="w-3 h-3" /> 거절
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(submittingApprovals[ap.approval_id])}
                          onClick={() => void handleApprovalClick(ap.approval_id, 'approve')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <Check className="w-3 h-3" /> 승인
                        </button>
                      </div>
                    ) : ap.resolved === 'expired' ? (
                      <div className="text-[11px] text-right font-semibold text-amber-300">
                        ⏱️ 승인 시간 만료 (자동 거절됨)
                      </div>
                    ) : (
                      <div className="text-[11px] text-right font-semibold text-slate-300">
                        {ap.resolved === 'approved' ? '✅ 승인됨' : '⛔ 거절됨'}
                      </div>
                    )}
                  </div>
                ))}

              {/* Main text */}
              {isUser ? (
                <div className="whitespace-pre-wrap leading-relaxed">{msg.content}</div>
              ) : msg.content ? (
                <SimpleMarkdown content={msg.content} onRevealFile={handleRevealFile} />
              ) : isActivelyStreamingMsg ? (
                <div className="flex items-center gap-1.5 text-xs text-slate-400 py-1">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                  <span>응답 생성 중...</span>
                </div>
              ) : (msg.envelopes && msg.envelopes.length > 0) ||
                (msg.tool_calls && msg.tool_calls.length > 0) ||
                (msg.approvals && msg.approvals.length > 0) ? (
                <div className="text-xs text-slate-400 py-1">
                  작업이 종료되었습니다. (추가 텍스트 응답 없음)
                </div>
              ) : (
                <div className="text-xs text-slate-500 py-1">응답 내용이 없습니다.</div>
              )}

              {/* Level 3 Output Envelopes */}
              {!isUser &&
                msg.envelopes?.map((env, eIdx) => (
                  <div key={eIdx} className="mt-3 pt-2.5 border-t border-slate-800 space-y-2.5">
                    {/* Inline ECharts */}
                    {env.charts?.map((chart) => (
                      <div
                        key={chart.id}
                        className="rounded-xl bg-slate-950/80 border border-slate-800 p-2.5"
                      >
                        <div className="text-[11px] font-semibold text-slate-200 mb-1.5">{chart.title}</div>
                        <EChartsWrapper option={chartToEChartsOption(chart)} height="210px" />
                      </div>
                    ))}

                    {/* Deep links */}
                    {env.deeplinks && env.deeplinks.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {env.deeplinks.map((dl, dIdx) => (
                          <button
                            key={dIdx}
                            type="button"
                            onClick={() => handleDeeplink(dl)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-sky-300 text-[11px] font-medium transition-colors"
                          >
                            <span>{dl.label}</span>
                            <ArrowUpRight className="w-3 h-3" />
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Draft Actions */}
                    {env.draft_actions && env.draft_actions.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {env.draft_actions.map((act, aIdx) => (
                          <button
                            key={aIdx}
                            type="button"
                            onClick={() => handleDraftAction(act)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 text-[11px] font-semibold transition-colors"
                          >
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                            <span>{act.label || '배분표에 임시 초안 적용(DB 미저장)'}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}
