'use client'

import React, { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { BookOpen, ShieldCheck, SlidersHorizontal } from 'lucide-react'
import { Tabs, TabItem } from '@/components/ui/tabs'
import { useRegisterAgentPageContext } from '@/hooks/useRegisterAgentPageContext'
import { useRestoreScrollPosition } from '@/hooks/useRestoreScrollPosition'
import { useGuideTabStore } from '@/lib/stores/navigation-state'
import {
  getActiveParameterBundle,
  getAllocationPolicies,
  getAlmConfig,
  getAssetStrategyTags,
  getParameterSets,
  getRiskFactors,
} from '@/lib/actions/db'
import {
  AllocationPolicyRow,
  AlmConfigRow,
  AssetStrategyTagRow,
  RiskFactorRow,
} from '@/lib/engine/alm-tpa-types'
import {
  ALL_PARAMETER_DOMAINS,
  AllocationParameterBundle,
  ParameterSetRow,
  formatModelCode,
} from '@/lib/engine/parameter-types'
import {
  extractBoundModelOverrides,
  resolveOperationalPoliciesAsOf,
} from '@/lib/engine/policy-resolver'
import { usePeriodBoundBundle } from '@/hooks/usePeriodBoundBundle'
import type { LocalGuidePayload } from '@/lib/local-guide'
import { GuidePromptDirectoryTab } from './GuidePromptDirectoryTab'
import { GuideIpsReferenceTab } from './GuideIpsReferenceTab'
import { GuidePrinciplesTab } from './GuidePrinciplesTab'

const TABS: TabItem[] = [
  { id: 'directory', label: '메뉴별 질문 가이드', icon: BookOpen },
  { id: 'ips', label: '계좌 IPS · 자산분류', icon: ShieldCheck },
  { id: 'principles', label: '원칙 · 경보 · 활용팁', icon: SlidersHorizontal },
]

export function CioGuideClient({ payload }: { payload: LocalGuidePayload }) {
  const [activeTab, setActiveTab] = useGuideTabStore()
  useRestoreScrollPosition(`/guide::${activeTab}`)

  useRegisterAgentPageContext({
    route: '/guide',
    page_title: 'CIO 가이드',
    active_tab: activeTab,
  })

  const { data: activeBundle = null } = useQuery({
    queryKey: ['active-parameter-bundle'],
    queryFn: async () => (await getActiveParameterBundle()) as AllocationParameterBundle | null,
  })

  const { data: policies = [] } = useQuery({
    queryKey: ['allocation-policies'],
    queryFn: async () => (await getAllocationPolicies()) as AllocationPolicyRow[],
  })

  const { data: riskFactors = [] } = useQuery({
    queryKey: ['risk-factors', false],
    queryFn: async () => (await getRiskFactors(false)) as RiskFactorRow[],
  })

  const { data: almConfig = null } = useQuery({
    queryKey: ['alm-config'],
    queryFn: async () => (await getAlmConfig()) as AlmConfigRow | null,
  })

  const { data: parameterSets = [] } = useQuery({
    queryKey: ['parameter-sets'],
    queryFn: async () => (await getParameterSets()) as ParameterSetRow[],
  })

  const { data: strategyTags = [] } = useQuery({
    queryKey: ['asset-strategy-tags'],
    queryFn: async () => (await getAssetStrategyTags()) as AssetStrategyTagRow[],
  })

  const resolvedPoliciesPre = useMemo(() => {
    if (!activeBundle) return null
    const todayStr = new Date().toISOString().slice(0, 10)
    return resolveOperationalPoliciesAsOf(todayStr, {
      policies,
      almConfig,
      refPolicy: activeBundle.refPolicy,
      parameterSets,
    })
  }, [activeBundle, policies, almConfig, parameterSets])

  const boundOverrides = useMemo(
    () => extractBoundModelOverrides(resolvedPoliciesPre),
    [resolvedPoliciesPre]
  )
  const { bundle: boundBundle } = usePeriodBoundBundle(activeBundle, boundOverrides)
  const effectiveBundle = boundBundle ?? activeBundle

  const resolvedPolicies = useMemo(() => {
    if (!effectiveBundle) return null
    const todayStr = new Date().toISOString().slice(0, 10)
    return resolveOperationalPoliciesAsOf(todayStr, {
      policies,
      almConfig,
      refPolicy: effectiveBundle.refPolicy,
      parameterSets,
    })
  }, [effectiveBundle, policies, almConfig, parameterSets])

  const domainBadges = effectiveBundle
    ? ALL_PARAMETER_DOMAINS.map((d) => {
        const s = effectiveBundle.domainSets?.[d]
        return s ? formatModelCode(s) : d
      })
    : []

  const taggedCount = strategyTags.length || payload.taggedTickersCount

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 px-1">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-slate-100">
            {payload.catalog.title}
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-0.5">
            {payload.catalog.subtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {domainBadges.length > 0 && (
            <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold">
              {domainBadges.join(' · ')}
            </span>
          )}
          <span className="px-2.5 py-1 rounded-full bg-slate-900 text-slate-300 border border-slate-800">
            15팩터({riskFactors.length || 15}개) · 보조태그 {taggedCount}종
          </span>
          <span className="px-2.5 py-1 rounded-full bg-slate-900 text-slate-400 border border-slate-800">
            카탈로그 v{payload.catalog.version} ({payload.catalog.updated_at})
          </span>
        </div>
      </div>

      <Tabs tabs={TABS} activeTab={activeTab} onChange={setActiveTab} />

      {activeTab === 'directory' && (
        <GuidePromptDirectoryTab sections={payload.catalog.sections} />
      )}

      {activeTab === 'ips' && (
        <GuideIpsReferenceTab
          activeBundle={effectiveBundle ?? null}
          saaWeights={resolvedPolicies?.saa.weights9 ?? null}
          taaWeights={resolvedPolicies?.taa.weights9 ?? null}
          saaLabel={resolvedPolicies?.saa.periodLabel ?? null}
          taaLabel={resolvedPolicies?.taa.periodLabel ?? null}
          riskFactors={riskFactors}
          accountTaxMeta={payload.accountTaxMeta}
        />
      )}

      {activeTab === 'principles' && (
        <GuidePrinciplesTab
          catalog={payload.catalog}
          activeBundle={effectiveBundle ?? null}
          almConfig={almConfig}
          riskFactors={riskFactors}
          alertRules={payload.alertRules}
        />
      )}
    </div>
  )
}
