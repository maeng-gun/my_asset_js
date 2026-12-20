'use client'

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getParameterBundleForModels } from '@/lib/actions/db'
import { AllocationParameterBundle, ParameterDomain } from '@/lib/engine/parameter-types'

export function usePeriodBoundBundle(
  activeBundle: AllocationParameterBundle | null | undefined,
  overrides: Partial<Record<ParameterDomain, number | null | undefined>>
): {
  bundle: AllocationParameterBundle | null | undefined
  isFetching: boolean
  hasBoundOverrides: boolean
} {
  const { REF: reqRef, SAA: reqSaa, TAA: reqTaa, COMMON: reqCommon } = overrides

  const normalizedOverrides = useMemo(() => {
    const result: Partial<Record<ParameterDomain, number>> = {}
    if (!activeBundle) return result

    const requestedByDomain: Record<ParameterDomain, number | null | undefined> = {
      REF: reqRef,
      SAA: reqSaa,
      TAA: reqTaa,
      COMMON: reqCommon,
    }
    const domains: ParameterDomain[] = ['REF', 'SAA', 'TAA', 'COMMON']
    for (const dom of domains) {
      const requestedId = requestedByDomain[dom]
      const activeId = activeBundle.domainSets?.[dom]?.id
      if (
        typeof requestedId === 'number' &&
        Number.isInteger(requestedId) &&
        requestedId > 0 &&
        requestedId !== activeId
      ) {
        result[dom] = requestedId
      }
    }
    return result
  }, [activeBundle, reqRef, reqSaa, reqTaa, reqCommon])

  const hasBoundOverrides =
    normalizedOverrides.REF !== undefined ||
    normalizedOverrides.SAA !== undefined ||
    normalizedOverrides.TAA !== undefined ||
    normalizedOverrides.COMMON !== undefined

  const refKey = normalizedOverrides.REF ?? activeBundle?.domainSets?.REF?.id ?? null
  const saaKey = normalizedOverrides.SAA ?? activeBundle?.domainSets?.SAA?.id ?? null
  const taaKey = normalizedOverrides.TAA ?? activeBundle?.domainSets?.TAA?.id ?? null
  const commonKey = normalizedOverrides.COMMON ?? activeBundle?.domainSets?.COMMON?.id ?? null

  const { data, isFetching } = useQuery({
    queryKey: ['bound-parameter-bundle', refKey, saaKey, taaKey, commonKey],
    queryFn: () => getParameterBundleForModels(normalizedOverrides),
    enabled: Boolean(activeBundle) && hasBoundOverrides,
    staleTime: 60_000,
    placeholderData: (prev) => prev ?? activeBundle ?? undefined,
  })

  if (!activeBundle) {
    return { bundle: activeBundle, isFetching: false, hasBoundOverrides: false }
  }

  if (!hasBoundOverrides) {
    return { bundle: activeBundle, isFetching: false, hasBoundOverrides: false }
  }

  return {
    bundle: data ?? activeBundle,
    isFetching,
    hasBoundOverrides: true,
  }
}
