'use client'

import React, { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { useAgent, useDesktopAgentGate } from '@/contexts/AgentContext'

export function GuideInteractiveFrame({ html }: { html: string }) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const isDesktop = useDesktopAgentGate()
  const { launchModule } = useAgent()

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) {
        return
      }
      const data = event.data
      if (!data || data.type !== 'CIO_LAUNCH_MODULE' || typeof data.prompt !== 'string') {
        return
      }
      if (!isDesktop) {
        toast.info('데스크톱 앱(MyAsset) 환경에서만 에이전트 자동 실행이 가능합니다.')
        return
      }
      void launchModule({
        title: typeof data.title === 'string' && data.title.trim() ? data.title.trim() : 'CIO 분석 모듈',
        prompt: data.prompt,
        includeScreenContext: false,
      })
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [isDesktop, launchModule])

  return (
    <iframe
      ref={iframeRef}
      srcDoc={html}
      title="portfolio-cio 개인 CIO 사용설명서"
      sandbox="allow-scripts allow-same-origin"
      className="w-full h-[calc(100vh-165px)] min-h-[640px] rounded-2xl border border-slate-800 bg-slate-950 shadow-lg"
    />
  )
}
