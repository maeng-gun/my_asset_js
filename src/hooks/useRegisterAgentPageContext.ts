'use client'

import { useEffect } from 'react'
import { useAgent } from '@/contexts/AgentContext'
import type { ScreenContextSnapshot } from '@/lib/agent/types'

/**
 * Registers structured page context (route, active tab, filters, summary)
 * for the desktop AI agent with a 250ms debounce and automatic cleanup.
 */
export function useRegisterAgentPageContext(snapshot: ScreenContextSnapshot | null) {
  const { registerPageContext, unregisterPageContext } = useAgent()
  const serialized = snapshot ? JSON.stringify(snapshot) : ''

  useEffect(() => {
    if (!snapshot) return
    const timer = window.setTimeout(() => {
      registerPageContext(snapshot)
    }, 250)
    return () => {
      window.clearTimeout(timer)
      unregisterPageContext(snapshot.route)
    }
  }, [serialized, registerPageContext, unregisterPageContext]) // eslint-disable-line react-hooks/exhaustive-deps
}
