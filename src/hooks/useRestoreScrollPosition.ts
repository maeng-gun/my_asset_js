'use client'

import { useEffect, useRef } from 'react'
import { getScrollPosition, setScrollPosition } from '@/lib/stores/navigation-state'

/**
 * Persists and restores window.scrollY for a given route+tab key inside sessionStorage.
 * Retries briefly as async React Query content expands the page height, and cancels
 * immediately if the user interacts via wheel/touch/keydown.
 */
export function useRestoreScrollPosition(scrollKey: string) {
  const restoringRef = useRef(false)

  useEffect(() => {
    if (typeof window === 'undefined' || !scrollKey) return

    const targetY = getScrollPosition(scrollKey)
    let cancelled = false
    let rafId: number | null = null
    let timerId: number | null = null
    let attempts = 0
    const MAX_ATTEMPTS = 12

    const cancelRestore = () => {
      cancelled = true
      restoringRef.current = false
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      if (timerId !== null) window.clearTimeout(timerId)
    }

    const tryRestore = () => {
      if (cancelled) return
      const maxScroll = Math.max(
        0,
        document.documentElement.scrollHeight - window.innerHeight
      )
      const desired = Math.min(targetY, maxScroll)
      window.scrollTo({ top: desired, behavior: 'auto' })
      attempts += 1
      if (Math.abs(window.scrollY - targetY) > 12 && attempts < MAX_ATTEMPTS) {
        timerId = window.setTimeout(() => {
          rafId = window.requestAnimationFrame(tryRestore)
        }, 60)
      } else {
        restoringRef.current = false
      }
    }

    if (targetY > 0) {
      restoringRef.current = true
      rafId = window.requestAnimationFrame(tryRestore)
    }

    let saveRaf: number | null = null
    const handleScroll = () => {
      if (restoringRef.current) return
      if (saveRaf !== null) return
      saveRaf = window.requestAnimationFrame(() => {
        saveRaf = null
        setScrollPosition(scrollKey, window.scrollY)
      })
    }

    window.addEventListener('scroll', handleScroll, { passive: true })
    window.addEventListener('wheel', cancelRestore, { passive: true })
    window.addEventListener('touchstart', cancelRestore, { passive: true })
    window.addEventListener('keydown', cancelRestore, { passive: true })

    return () => {
      cancelRestore()
      if (saveRaf !== null) window.cancelAnimationFrame(saveRaf)
      window.removeEventListener('scroll', handleScroll)
      window.removeEventListener('wheel', cancelRestore)
      window.removeEventListener('touchstart', cancelRestore)
      window.removeEventListener('keydown', cancelRestore)
    }
  }, [scrollKey])
}
