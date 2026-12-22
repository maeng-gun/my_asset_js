'use client'

import React, { useMemo } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import {
  Activity,
  BookOpen,
  Coins,
  Copy,
  ExternalLink,
  Layers,
  LayoutDashboard,
  Lightbulb,
  LineChart,
  MessageSquarePlus,
  Play,
  Receipt,
  Sparkles,
} from 'lucide-react'
import { Card, CardBody, CardHeader } from '@/components/ui/card'
import { useAgent } from '@/contexts/AgentContext'
import type { GuideMenuSection, GuidePromptItem } from '@/lib/local-guide'

const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  LayoutDashboard,
  Activity,
  Layers,
  Receipt,
  Coins,
  LineChart,
  Lightbulb,
  BookOpen,
}

export function GuidePromptDirectoryTab({ sections }: { sections: GuideMenuSection[] }) {
  const { isDesktopAvailable, launchModule, prefillPrompt } = useAgent()

  const orderedSections = useMemo(
    () =>
      [...sections]
        .sort((a, b) => a.order - b.order)
        .map((sec) => ({
          ...sec,
          totalPrompts: sec.subtabs.reduce((acc, st) => acc + st.prompts.length, 0),
        })),
    [sections]
  )

  const totalPrompts = useMemo(
    () => orderedSections.reduce((acc, s) => acc + s.totalPrompts, 0),
    [orderedSections]
  )

  const handleInstantAsk = (item: GuidePromptItem) => {
    void launchModule({
      moduleId: item.id,
      title: item.title,
      prompt: item.prompt,
      includeScreenContext: false,
    })
  }

  const handlePrefill = (item: GuidePromptItem) => {
    prefillPrompt(item.prompt)
    toast.info('CIO 대화창 입력창에 질문을 채웠습니다. 조건을 수정해 전송하세요.')
  }

  const handleCopyPrompt = async (item: GuidePromptItem) => {
    try {
      await navigator.clipboard.writeText(item.prompt)
      toast.success('질문 문구를 클립보드에 복사했습니다.')
    } catch {
      toast.error('클립보드 복사에 실패했습니다.')
    }
  }

  const scrollToAnchor = (id: string) => {
    const el = document.getElementById(id)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }

  return (
    <div className="flex flex-col lg:flex-row gap-6 items-start">
      {/* 좌측 고정 목차(TOC) — 내부 세로 스크롤 없이 전체 목차 표시 */}
      <aside className="w-full lg:w-64 shrink-0 lg:sticky lg:top-20">
        <Card>
          <CardHeader className="py-3 px-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                웹앱 메뉴 목차
              </span>
              <span className="text-[11px] text-emerald-400 font-semibold">
                {totalPrompts}개 질문
              </span>
            </div>
          </CardHeader>
          <CardBody className="p-2 space-y-1">
            {orderedSections.map((sec) => {
              const Icon = ICON_MAP[sec.icon] || BookOpen
              return (
                <div key={sec.id} className="space-y-0.5">
                  <button
                    type="button"
                    onClick={() => scrollToAnchor(`guide-sec-${sec.id}`)}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-xs font-semibold text-slate-200 hover:bg-slate-800/80 transition"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Icon className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span className="truncate">
                        {sec.order}. {sec.menu_name}
                      </span>
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] text-slate-400 shrink-0">
                      {sec.totalPrompts}
                    </span>
                  </button>
                  <div className="pl-6 space-y-0.5">
                    {sec.subtabs.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => scrollToAnchor(`guide-sub-${st.id}`)}
                        className="w-full text-left px-2 py-1 rounded text-[11px] text-slate-400 hover:text-emerald-300 hover:bg-slate-800/40 truncate transition"
                      >
                        · {st.label}
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
          </CardBody>
        </Card>
      </aside>

      {/* 우측 1열 문서형 카드 */}
      <div className="flex-1 min-w-0 w-full space-y-6">
        {orderedSections.map((sec) => {
          const Icon = ICON_MAP[sec.icon] || BookOpen
          return (
            <section
              key={sec.id}
              id={`guide-sec-${sec.id}`}
              className="scroll-mt-24"
            >
              <Card>
                <CardHeader className="py-4 px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-900/90">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                        <Icon className="w-3.5 h-3.5" />
                        {sec.order}. {sec.menu_name}
                      </span>
                      <code className="text-[11px] px-2 py-0.5 rounded bg-slate-950 text-slate-400 border border-slate-800">
                        {sec.route}
                      </code>
                      {sec.cli_commands.map((cmd) => (
                        <code
                          key={cmd}
                          className="text-[11px] px-2 py-0.5 rounded bg-slate-800/80 text-sky-300"
                        >
                          {cmd}
                        </code>
                      ))}
                    </div>
                    <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                      {sec.summary}
                    </p>
                  </div>

                  <Link
                    href={sec.route}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 transition shrink-0 self-start sm:self-center"
                  >
                    <span>해당 화면 열기</span>
                    <ExternalLink className="w-3.5 h-3.5 text-emerald-400" />
                  </Link>
                </CardHeader>

                <CardBody className="p-5 space-y-6">
                  {sec.subtabs.map((st) => (
                    <div
                      key={st.id}
                      id={`guide-sub-${st.id}`}
                      className="scroll-mt-24 space-y-3"
                    >
                      <div className="pb-2 border-b border-slate-800/80">
                        <h3 className="text-sm font-bold text-slate-100">
                          {st.label}
                        </h3>
                        <p className="text-xs text-slate-400 mt-0.5">
                          {st.description}
                        </p>
                      </div>

                      <div className="space-y-2.5">
                        {st.prompts.map((item) => {
                          const isTemplate = item.mode === 'template'
                          return (
                            <div
                              key={item.id}
                              className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-950/75 border border-slate-800/90 hover:border-slate-700 transition"
                            >
                              <div className="space-y-1.5 min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-xs font-bold text-slate-100">
                                    {item.title}
                                  </span>
                                  <span
                                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                                      isTemplate
                                        ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                                        : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                    }`}
                                  >
                                    {isTemplate ? (
                                      <>
                                        <MessageSquarePlus className="w-2.5 h-2.5" />
                                        입력 템플릿
                                      </>
                                    ) : (
                                      <>
                                        <Sparkles className="w-2.5 h-2.5" />
                                        즉시 실행
                                      </>
                                    )}
                                  </span>
                                  {item.cli_hint && (
                                    <code className="text-[10px] px-1.5 py-0.5 rounded bg-slate-900 text-slate-400 border border-slate-800">
                                      {item.cli_hint}
                                    </code>
                                  )}
                                </div>

                                <p className="text-sm text-slate-200 leading-relaxed">
                                  &ldquo;{item.prompt}&rdquo;
                                </p>

                                {item.placeholder_hint && (
                                  <p className="text-[11px] text-sky-400/90">
                                    * {item.placeholder_hint}
                                  </p>
                                )}
                              </div>

                              <div className="flex items-center gap-2 shrink-0">
                                {isDesktopAvailable ? (
                                  isTemplate ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => handlePrefill(item)}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white shadow-sm transition cursor-pointer"
                                      >
                                        <MessageSquarePlus className="w-3.5 h-3.5" />
                                        <span>입력창 채우기</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleInstantAsk(item)}
                                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 transition cursor-pointer"
                                        title="예시 문구 그대로 즉시 실행합니다"
                                      >
                                        <Play className="w-3 h-3 text-emerald-400" />
                                        <span>예시 실행</span>
                                      </button>
                                    </>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => handleInstantAsk(item)}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm transition cursor-pointer"
                                      >
                                        <Play className="w-3.5 h-3.5 fill-current" />
                                        <span>바로 질문</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handlePrefill(item)}
                                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 transition cursor-pointer"
                                        title="질문을 CIO 대화창 입력창에 채워 수정한 뒤 보냅니다"
                                      >
                                        <MessageSquarePlus className="w-3.5 h-3.5 text-sky-400" />
                                        <span>입력창</span>
                                      </button>
                                    </>
                                  )
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => void handleCopyPrompt(item)}
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 transition cursor-pointer"
                                    title="질문 문구를 클립보드에 복사합니다"
                                  >
                                    <Copy className="w-3.5 h-3.5 text-emerald-400" />
                                    <span>복사</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </CardBody>
              </Card>
            </section>
          )
        })}
      </div>
    </div>
  )
}
