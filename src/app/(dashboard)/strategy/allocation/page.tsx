'use client'

import { useState, useMemo, useSyncExternalStore, useCallback, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Tabs, TabItem } from '@/components/ui/tabs'
import {
  useAllocationUiStore,
  type WorkspaceSubTab as StoreWorkspaceSubTab,
} from '@/lib/stores/navigation-state'
import { useRestoreScrollPosition } from '@/hooks/useRestoreScrollPosition'
import {
  getLatestPortfolioSummary,
  getAlloTableRows,
  getAlmConfig,
  getAlmCashflowSchedules,
  getAllocationPolicies,
  upsertAllocationPolicy,
  deleteAllocationPolicy,
  getAssetStrategyTags,
  getRiskFactors,
  getAssetFactorWeights,
  getActiveParameterBundle,
  getParameterBundleForModels,
  getParameterSets,
  getParameterSetDetail,
  getBondMaturityMap,
  getRebalancingExecutionPlans,
  saveRebalancingExecutionPlan,
  activateRebalancingExecutionPlan,
  deleteRebalancingExecutionPlan,
} from '@/lib/actions/db'
import { toast } from 'sonner'
import { LatestPortfolioSummary } from '@/lib/engine/types'
import {
  AccountAllocationLike,
  AccountLocationResult,
  AllocationPolicyRow,
  AlmCashflowScheduleRow,
  AlmConfigRow,
  LiabilityWithSummary,
  AssetFactorWeightRow,
  AssetStrategyTagRow,
  CorridorRule,
  HoldingLike,
  LtcmaModelInputs,
  MAJOR_9_ASSETS,
  MAJOR_9_KEYS,
  Major9Key,
  RebalancingExecutionPlanRow,
  RiskFactorRow,
  TaaScorecard4Axis,
  Weights9,
  buildPeriodPreset,
  computeEquityEqBeta,
  createZeroWeights9,
  normalizeMaturityBufferPolicy,
  normalizeWeights9,
  sumWeights9,
  withResidualCashWeight9,
} from '@/lib/engine/alm-tpa-types'
import {
  computeCarveOutInvestmentAmounts,
  computeMaturityDebtTracker,
} from '@/lib/engine/alm-projection'
import {
  AllocationParameterBundle,
  ParameterDomain,
  ParameterSetRow,
  ParameterValueRow,
  buildRefWeightsFromPolicy,
  deriveGlidePathEquityPct,
  formatModelCode,
} from '@/lib/engine/parameter-types'
import {
  QuarterKey,
  extractBoundModelOverrides,
  getQuarterFromDate,
  resolveOperationalPoliciesAsOf,
  resolvePoliciesForQuarter,
  resolvePolicyForDate,
} from '@/lib/engine/policy-resolver'
import { usePeriodBoundBundle } from '@/hooks/usePeriodBoundBundle'
import { solveAccountLocation } from '@/lib/engine/location-solver'
import { computeLookThroughFactorExposure } from '@/lib/engine/attribution-engine'
import { Card, CardBody } from '@/components/ui/card'
import { ParameterManagerTab } from './_components/ParameterManagerTab'
import { AlmTpaBanner } from './_components/AlmTpaBanner'
import { PinnedRefAndRiskProfileSection } from './_components/PinnedRefAndRiskProfileSection'
import { useRegisterAgentPageContext } from '@/hooks/useRegisterAgentPageContext'
import { RefPortfolioTab } from './_components/RefPortfolioTab'
import { PeriodFormState, SaaDesignerTab } from './_components/SaaDesignerTab'
import { TaaScorecardTab } from './_components/TaaScorecardTab'
import { AccountMatrixTab } from './_components/AccountMatrixTab'
import { ExecutionSummaryTab } from './_components/ExecutionSummaryTab'
import type { ExecutionTaaSelectorProps } from './_components/ExecutionTaaSelectorBar'
import { AlertTriangle, CheckCircle2, Compass, Database, Grid, Sliders } from 'lucide-react'

const TABS: TabItem[] = [
  { id: 'ref', label: '1. Ref·공통', icon: Database },
  { id: 'saa', label: '2. SAA 최적화', icon: Compass },
  { id: 'taa', label: '3. TAA 틸트', icon: Sliders },
  { id: 'matrix', label: '4. 계좌 배정·실행', icon: Grid },
  { id: 'execution', label: '5. 실행 요약', icon: CheckCircle2 },
]

type WorkspaceSubTab = 'params' | 'main'

const LOCAL_STORAGE_KEY_SIM_STATE_V2 = 'myasset_rebalancing_sim_state_v2'

interface SimDraftState {
  basePlanId: number | null
  expectedInflow: number
  solverMode: 'no_sell' | 'tax_min_full'
  targetDeltaOverrides: Partial<Record<Major9Key, number>>
  cashTransferDeltas: Record<string, number>
  matrixOverrides: Record<string, number>
  updatedAt: string
}

function readSimDraftsMap(): Record<string, SimDraftState> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY_SIM_STATE_V2)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, SimDraftState>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeSimDraftsMap(map: Record<string, SimDraftState>) {
  if (typeof window === 'undefined') return
  try {
    if (Object.keys(map).length === 0) {
      window.localStorage.removeItem(LOCAL_STORAGE_KEY_SIM_STATE_V2)
    } else {
      window.localStorage.setItem(LOCAL_STORAGE_KEY_SIM_STATE_V2, JSON.stringify(map))
    }
  } catch {
    // ignore
  }
}

function normalizeSimSnapshot(s: {
  expectedInflow: number
  solverMode: 'no_sell' | 'tax_min_full'
  targetDeltaOverrides: Partial<Record<Major9Key, number>>
  cashTransferDeltas: Record<string, number>
  matrixOverrides: Record<string, number>
}): string {
  const sortObj = (o: Record<string, number | undefined>) =>
    Object.fromEntries(
      Object.entries(o || {})
        .filter(([, v]) => v !== undefined && v !== null)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, Math.round(Number(v))])
    )
  return JSON.stringify({
    expectedInflow: Math.round(Number(s.expectedInflow) || 0),
    solverMode: s.solverMode,
    targetDeltaOverrides: sortObj(s.targetDeltaOverrides as Record<string, number | undefined>),
    cashTransferDeltas: sortObj(s.cashTransferDeltas),
    matrixOverrides: sortObj(s.matrixOverrides),
  })
}

function formatPlanTimestamp(iso: string | null | undefined): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(
    d.getHours()
  ).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const LOCAL_STORAGE_KEY_OVERRIDES_V1 = 'myasset_rebalancing_matrix_overrides_v1'
const LOCAL_STORAGE_KEY_OVERRIDES_V2 = 'myasset_rebalancing_matrix_overrides_v2'
const LEGACY_V1_MIGRATION_SLOT = '__legacy_v1__'
const EMPTY_OVERRIDES: Record<string, number> = {}
const EMPTY_OVERRIDES_BY_TAA: Record<string, Record<string, number>> = {}
let cachedV2Signature: string | null = null
let cachedV2Parsed: Record<string, Record<string, number>> = EMPTY_OVERRIDES_BY_TAA
const overrideListeners = new Set<() => void>()

function subscribeOverrides(listener: () => void) {
  overrideListeners.add(listener)
  const onStorage = (e: StorageEvent) => {
    if (e.key === LOCAL_STORAGE_KEY_OVERRIDES_V2 || e.key === LOCAL_STORAGE_KEY_OVERRIDES_V1) {
      listener()
    }
  }
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)
  return () => {
    overrideListeners.delete(listener)
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
  }
}

function getOverridesSnapshot(): Record<string, Record<string, number>> {
  if (typeof window === 'undefined') return EMPTY_OVERRIDES_BY_TAA
  try {
    const rawV2 = window.localStorage.getItem(LOCAL_STORAGE_KEY_OVERRIDES_V2)
    const rawV1 = rawV2 ? null : window.localStorage.getItem(LOCAL_STORAGE_KEY_OVERRIDES_V1)
    const sig = `${rawV2 ?? ''}|${rawV1 ?? ''}`
    if (sig === cachedV2Signature) return cachedV2Parsed
    cachedV2Signature = sig

    if (rawV2) {
      const parsed = JSON.parse(rawV2) as Record<string, Record<string, number>>
      cachedV2Parsed = parsed && typeof parsed === 'object' ? parsed : EMPTY_OVERRIDES_BY_TAA
      return cachedV2Parsed
    }
    if (rawV1) {
      const parsedV1 = JSON.parse(rawV1) as Record<string, number>
      if (parsedV1 && typeof parsedV1 === 'object' && Object.keys(parsedV1).length > 0) {
        cachedV2Parsed = { [LEGACY_V1_MIGRATION_SLOT]: parsedV1 }
        return cachedV2Parsed
      }
    }
    cachedV2Parsed = EMPTY_OVERRIDES_BY_TAA
    return cachedV2Parsed
  } catch {
    return EMPTY_OVERRIDES_BY_TAA
  }
}

function getOverridesServerSnapshot(): Record<string, Record<string, number>> {
  return EMPTY_OVERRIDES_BY_TAA
}

function writeOverridesStorage(
  taaKey: string,
  nextForTaa: Record<string, number>,
  defaultMigrationKey: string
) {
  if (typeof window === 'undefined') return
  try {
    const currentSnapshot = getOverridesSnapshot()
    const merged: Record<string, Record<string, number>> = { ...currentSnapshot }
    if (merged[LEGACY_V1_MIGRATION_SLOT]) {
      const legacyData = merged[LEGACY_V1_MIGRATION_SLOT]
      delete merged[LEGACY_V1_MIGRATION_SLOT]
      if (!merged[defaultMigrationKey] && Object.keys(legacyData).length > 0) {
        merged[defaultMigrationKey] = legacyData
      }
    }
    if (Object.keys(nextForTaa).length === 0) {
      delete merged[taaKey]
    } else {
      merged[taaKey] = nextForTaa
    }
    window.localStorage.removeItem(LOCAL_STORAGE_KEY_OVERRIDES_V1)
    if (Object.keys(merged).length === 0) {
      window.localStorage.removeItem(LOCAL_STORAGE_KEY_OVERRIDES_V2)
      cachedV2Signature = '|'
      cachedV2Parsed = EMPTY_OVERRIDES_BY_TAA
    } else {
      const rawV2 = JSON.stringify(merged)
      window.localStorage.setItem(LOCAL_STORAGE_KEY_OVERRIDES_V2, rawV2)
      cachedV2Signature = `${rawV2}|`
      cachedV2Parsed = merged
    }
  } catch {
    // ignore
  }
  overrideListeners.forEach((fn) => fn())
}

function midpointDate(startDate: string, endDate: string): string {
  const s = new Date(startDate).getTime()
  const e = new Date(endDate).getTime()
  if (!Number.isFinite(s) || !Number.isFinite(e)) return startDate
  return new Date(Math.round((s + e) / 2)).toISOString().slice(0, 10)
}

export default function AllocationStrategyPage() {
  const queryClient = useQueryClient()
  const [allocationUi, setAllocationUi] = useAllocationUiStore()
  const activeTab = allocationUi.activeTab
  const setActiveTab = useCallback(
    (tab: string) => setAllocationUi({ activeTab: tab }),
    [setAllocationUi]
  )
  const refSubTab: WorkspaceSubTab = allocationUi.refSubTab
  const setRefSubTab = useCallback(
    (sub: WorkspaceSubTab) => setAllocationUi({ refSubTab: sub as StoreWorkspaceSubTab }),
    [setAllocationUi]
  )
  const saaSubTab: WorkspaceSubTab = allocationUi.saaSubTab
  const setSaaSubTab = useCallback(
    (sub: WorkspaceSubTab) => setAllocationUi({ saaSubTab: sub as StoreWorkspaceSubTab }),
    [setAllocationUi]
  )
  const taaSubTab: WorkspaceSubTab = allocationUi.taaSubTab
  const setTaaSubTab = useCallback(
    (sub: WorkspaceSubTab) => setAllocationUi({ taaSubTab: sub as StoreWorkspaceSubTab }),
    [setAllocationUi]
  )
  const matrixSubTab: WorkspaceSubTab = allocationUi.matrixSubTab
  const setMatrixSubTab = useCallback(
    (sub: WorkspaceSubTab) => setAllocationUi({ matrixSubTab: sub as StoreWorkspaceSubTab }),
    [setAllocationUi]
  )
  const unitMode = allocationUi.unitMode
  const setUnitMode = useCallback(
    (m: 'won' | 'man') => setAllocationUi({ unitMode: m }),
    [setAllocationUi]
  )
  const selectedSetIdsByDomain = allocationUi.selectedSetIdsByDomain as Partial<
    Record<ParameterDomain, number>
  >
  const setSelectedSetIdsByDomain = useCallback(
    (
      updater:
        | Partial<Record<ParameterDomain, number>>
        | ((
            prev: Partial<Record<ParameterDomain, number>>
          ) => Partial<Record<ParameterDomain, number>>)
    ) =>
      setAllocationUi((prev) => ({
        ...prev,
        selectedSetIdsByDomain:
          typeof updater === 'function'
            ? updater(prev.selectedSetIdsByDomain as Partial<Record<ParameterDomain, number>>)
            : updater,
      })),
    [setAllocationUi]
  )

  useRestoreScrollPosition(`/strategy/allocation::${activeTab}`)

  // Deep-link precedence: honor explicit ?tab= query param on mount/navigation
  useEffect(() => {
    if (typeof window === 'undefined') return
    const tabParam = new URLSearchParams(window.location.search).get('tab')
    if (tabParam && TABS.some((t) => t.id === tabParam)) {
      setAllocationUi({ activeTab: tabParam })
    }
  }, [setAllocationUi])

  const activeParamDomain: ParameterDomain =
    activeTab === 'ref'
      ? 'REF'
      : activeTab === 'saa'
      ? 'SAA'
      : activeTab === 'taa'
      ? 'TAA'
      : 'COMMON'

  const isViewingParams =
    (activeTab === 'ref' && refSubTab === 'params') ||
    (activeTab === 'saa' && saaSubTab === 'params') ||
    (activeTab === 'taa' && taaSubTab === 'params') ||
    (activeTab === 'matrix' && matrixSubTab === 'params')

  // 1. Queries
  const { data: summary } = useQuery({
    queryKey: ['latest-portfolio-summary'],
    queryFn: async () => (await getLatestPortfolioSummary()) as LatestPortfolioSummary,
  })

  const { data: allocationPolicies = [] } = useQuery({
    queryKey: ['allocation-policies'],
    queryFn: async () => await getAllocationPolicies(),
  })

  const { data: alloRows = [] } = useQuery({
    queryKey: ['allo-table-rows'],
    queryFn: async () => (await getAlloTableRows()) as Array<Record<string, unknown>>,
  })

  const { data: almConfig = null } = useQuery({
    queryKey: ['alm-config'],
    queryFn: async () => (await getAlmConfig()) as AlmConfigRow | null,
  })

  const { data: liabilitiesRes } = useQuery({
    queryKey: ['liabilities'],
    queryFn: async () => {
      const res = await fetch('/api/liabilities')
      if (!res.ok) throw new Error('부채 목록 조회 실패')
      return (await res.json()) as { liabilities: LiabilityWithSummary[] }
    },
  })
  const liabilities = useMemo(() => liabilitiesRes?.liabilities ?? [], [liabilitiesRes])

  const { data: cashflowSchedules = [] } = useQuery({
    queryKey: ['alm-cashflow-schedules'],
    queryFn: async () => (await getAlmCashflowSchedules()) as AlmCashflowScheduleRow[],
  })

  const { data: strategyTags = [] } = useQuery({
    queryKey: ['asset-strategy-tags'],
    queryFn: async () => (await getAssetStrategyTags()) as AssetStrategyTagRow[],
  })

  const { data: riskFactors = [] } = useQuery({
    queryKey: ['risk-factors'],
    queryFn: async () => (await getRiskFactors(false)) as RiskFactorRow[],
  })

  const { data: assetFactorWeights = [] } = useQuery({
    queryKey: ['asset-factor-weights'],
    queryFn: async () => (await getAssetFactorWeights()) as AssetFactorWeightRow[],
  })

  const { data: activeBundle = null, isLoading: isActiveBundleLoading } = useQuery({
    queryKey: ['active-parameter-bundle'],
    queryFn: async () => (await getActiveParameterBundle()) as AllocationParameterBundle | null,
  })

  const { data: parameterSets = [] } = useQuery({
    queryKey: ['parameter-sets'],
    queryFn: async () => (await getParameterSets()) as ParameterSetRow[],
  })

  const { data: bondMaturityMap = {} } = useQuery({
    queryKey: ['bond-maturity-map'],
    queryFn: async () => await getBondMaturityMap(),
  })

  const effectiveSelectedSetId = useMemo(() => {
    const manual = selectedSetIdsByDomain[activeParamDomain]
    if (manual) return manual
    const domainActive = activeBundle?.domainSets?.[activeParamDomain]?.id
    if (domainActive) return domainActive
    const firstOfDomain = parameterSets.find((s) => (s.domain || 'COMMON') === activeParamDomain)
    return firstOfDomain?.id ?? activeBundle?.set.id ?? parameterSets[0]?.id ?? null
  }, [selectedSetIdsByDomain, activeParamDomain, activeBundle, parameterSets])

  const handleSelectSetId = useCallback(
    (id: number, domain?: ParameterDomain) => {
      const dom = domain ?? activeParamDomain
      setSelectedSetIdsByDomain((prev) => ({ ...prev, [dom]: id }))
    },
    [activeParamDomain]
  )

  const { data: selectedDetail = null } = useQuery({
    queryKey: ['parameter-set-detail', effectiveSelectedSetId],
    queryFn: async () =>
      effectiveSelectedSetId !== null
        ? ((await getParameterSetDetail(effectiveSelectedSetId)) as {
            set: ParameterSetRow
            values: ParameterValueRow[]
          } | null)
        : null,
    enabled: effectiveSelectedSetId !== null,
  })

  useRegisterAgentPageContext({
    route: '/strategy/allocation',
    page_title: '배분전략',
    active_tab: activeTab,
    filters: { unit_mode: unitMode, selected_set_id: effectiveSelectedSetId },
  })

  const invalidateParameters = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['active-parameter-bundle'] }),
      queryClient.invalidateQueries({ queryKey: ['parameter-sets'] }),
      queryClient.invalidateQueries({ queryKey: ['parameter-set-detail'] }),
      queryClient.invalidateQueries({ queryKey: ['allocation-policies'] }),
    ])
  }, [queryClient])

  // 2. Derived portfolio amounts
  const accountAllo = useMemo(
    () => ((summary?.account_allocation || []) as unknown) as AccountAllocationLike[],
    [summary]
  )
  const holdings = useMemo(
    () => ((summary?.t_comm2 || []) as unknown) as HoldingLike[],
    [summary]
  )

  const currentTotalEval = useMemo(() => {
    const totalRow = accountAllo.find((r) => r.자산군 === '<합계>')
    return Number(totalRow?.합계) || 1
  }, [accountAllo])

  const { currentAmounts, currentWeights } = useMemo(() => {
    const amounts = createZeroWeights9()

    for (const major of MAJOR_9_ASSETS) {
      let amt = 0
      for (const sub of major.subRows) {
        const found = accountAllo.find(
          (r) =>
            r.자산군 === sub.자산군 &&
            r.세부자산군 === sub.세부자산군 &&
            r.세부자산군2 === sub.세부자산군2
        )
        if (found) {
          amt += Number(found.합계) || 0
        }
      }
      amounts[major.key] = amt
    }

    const weights = createZeroWeights9()
    for (const k of MAJOR_9_KEYS) {
      weights[k] = currentTotalEval > 0 ? Number(((amounts[k] / currentTotalEval) * 100).toFixed(2)) : 0
    }
    return { currentAmounts: amounts, currentWeights: weights }
  }, [accountAllo, currentTotalEval])

  const nonPensionAccounts = useMemo(
    () => activeBundle?.nonPensionMortgageAccounts ?? [],
    [activeBundle]
  )

  const satelliteSummary = useMemo(() => {
    const tagMap = new Map<string, AssetStrategyTagRow>()
    for (const t of strategyTags) tagMap.set(t.ticker_code, t)

    let satelliteAmt = 0
    let individualStockAmt = 0
    let maxSingleStockAmt = 0
    let maxSingleStockName = ''
    const clusterTotals: Record<string, number> = {}

    for (const h of holdings) {
      const code = h.종목코드
      if (!code) continue
      const val = Number(h.평가금액) || 0
      if (val <= 0) continue

      const tag = tagMap.get(code)
      const isSat =
        tag?.strategy_role === 'satellite' ||
        (!tag && h.자산군 === '주식' && h.세부자산군2 === '테마')
      if (isSat) satelliteAmt += val

      if (h.자산군 === '주식' && h.세부자산군2 === '종목') {
        individualStockAmt += val
        if (val > maxSingleStockAmt) {
          maxSingleStockAmt = val
          maxSingleStockName = h.상품명 || h.종목명 || code
        }
      }

      const cluster = tag?.factor_cluster
      if (cluster && cluster !== '현금/RP') {
        clusterTotals[cluster] = (clusterTotals[cluster] || 0) + val
      }
    }

    const lt =
      riskFactors.length > 0
        ? computeLookThroughFactorExposure({
            holdings,
            strategyTags,
            riskFactors,
            assetFactorWeights,
          })
        : null

    let maxClusterName = ''
    let maxClusterAmt = 0
    for (const [name, amt] of Object.entries(clusterTotals)) {
      if (amt > maxClusterAmt) {
        maxClusterAmt = amt
        maxClusterName = name
      }
    }

    const denom = Math.max(1, currentTotalEval)
    const fallbackMaxClusterPct = Number(((maxClusterAmt / denom) * 100).toFixed(2))
    return {
      satellitePct: Number(((satelliteAmt / denom) * 100).toFixed(2)),
      maxClusterName: lt?.maxFactorName ?? maxClusterName,
      maxClusterPct: lt?.maxFactorPct ?? fallbackMaxClusterPct,
      maxFactorName: lt?.maxFactorName ?? maxClusterName,
      maxFactorPct: lt?.maxFactorPct ?? fallbackMaxClusterPct,
      maxFactorCapPct: lt?.maxFactorCapPct ?? activeBundle?.guardrails.singleClusterMaxPct ?? 25,
      factorCapBreaches: lt?.factorCapBreaches ?? [],
      individualStockPct: Number(((individualStockAmt / denom) * 100).toFixed(2)),
      maxSingleStockName,
      maxSingleStockPct: Number(((maxSingleStockAmt / denom) * 100).toFixed(2)),
    }
  }, [holdings, strategyTags, riskFactors, assetFactorWeights, currentTotalEval, activeBundle])

  // 3. Period-Scoped Policy State (Date-resolved defaults + user draft overlays, zero useEffect setState)
  const [expectedInflow, setExpectedInflow] = useState<number>(0)
  const targetTotalEval = currentTotalEval + expectedInflow
  void targetTotalEval
  const todayStr = useMemo(() => new Date().toISOString().slice(0, 10), [])
  const currentYear = parseInt(todayStr.slice(0, 4), 10)
  const currentQuarter = Math.floor((parseInt(todayStr.slice(5, 7), 10) - 1) / 3) + 1

  const operationalSummary = useMemo(() => {
    if (!activeBundle) return null
    return resolveOperationalPoliciesAsOf(todayStr, {
      policies: allocationPolicies,
      almConfig,
      refPolicy: activeBundle.refPolicy,
      parameterSets,
    })
  }, [todayStr, allocationPolicies, almConfig, activeBundle, parameterSets])

  const dbPolicyDefaults = useMemo(() => {
    if (!activeBundle || !operationalSummary) return null
    const saaRow = operationalSummary.saa.policyId
      ? allocationPolicies.find((p) => p.id === operationalSummary.saa.policyId)
      : undefined
    const taaRow = operationalSummary.taa.policyId
      ? allocationPolicies.find((p) => p.id === operationalSummary.taa.policyId)
      : undefined

    const autoScore = activeBundle.taaRules.latestAutoScorecard
    const defaultScorecard: TaaScorecard4Axis = {
      regimeLabel: `${operationalSummary.taa.periodLabel} 스코어카드`,
      cycle: autoScore.cycle ?? 0,
      inflationRates: autoScore.inflationRates ?? 0,
      valuationFx: autoScore.valuationFx ?? 0,
      policyEvent: autoScore.policyEvent ?? 0,
      notes: '',
    }

    const defaultRefPreset = buildPeriodPreset('annual', currentYear)
    const defaultSaaPreset = buildPeriodPreset('annual', currentYear)
    const defaultTaaPreset = buildPeriodPreset('quarterly', currentYear, currentQuarter)
    const refRow = operationalSummary.ref.policyId
      ? allocationPolicies.find((p) => p.id === operationalSummary.ref.policyId)
      : undefined
    const defaultRefEqPct = refRow
      ? Number(
          (
            Number(refRow.weights_9?.선진국주식 || 0) +
            Number(refRow.weights_9?.신흥국주식 || 0)
          ).toFixed(2)
        )
      : deriveGlidePathEquityPct(almConfig, currentYear) ?? activeBundle.refPolicy.equityTotalPct

    return {
      refWeights: operationalSummary.ref.weights9,
      refSourceLabel: operationalSummary.ref.periodLabel,
      saaWeights: operationalSummary.saa.weights9,
      taaWeights: operationalSummary.taa.weights9,
      ltcmaInputs: saaRow?.ltcma_inputs || activeBundle.ltcma,
      scorecard: taaRow?.taa_scorecard || defaultScorecard,
      corridorRule: saaRow?.corridor_rule || activeBundle.corridorRule,
      refAppliedEquityPctDefault: defaultRefEqPct,
      refFormDefault: {
        id: refRow?.id ?? null,
        startDate: refRow?.start_date?.slice(0, 10) ?? defaultRefPreset.startDate,
        endDate: refRow?.end_date?.slice(0, 10) ?? defaultRefPreset.endDate,
        periodLabel: refRow?.period_label ?? defaultRefPreset.periodLabel,
        parameterSetId:
          refRow?.parameter_set_id ?? activeBundle.domainSets?.REF?.id ?? activeBundle.set.id,
        rationale: refRow?.rationale ?? '',
      } as PeriodFormState,
      saaFormDefault: {
        id: saaRow?.id ?? null,
        startDate: saaRow?.start_date?.slice(0, 10) ?? defaultSaaPreset.startDate,
        endDate: saaRow?.end_date?.slice(0, 10) ?? defaultSaaPreset.endDate,
        periodLabel: saaRow?.period_label ?? defaultSaaPreset.periodLabel,
        parameterSetId:
          saaRow?.parameter_set_id ?? activeBundle.domainSets?.SAA?.id ?? activeBundle.set.id,
        rationale: saaRow?.rationale ?? '',
      } as PeriodFormState,
      taaFormDefault: {
        id: taaRow?.id ?? null,
        startDate: taaRow?.start_date?.slice(0, 10) ?? defaultTaaPreset.startDate,
        endDate: taaRow?.end_date?.slice(0, 10) ?? defaultTaaPreset.endDate,
        periodLabel: taaRow?.period_label ?? defaultTaaPreset.periodLabel,
        parameterSetId:
          taaRow?.parameter_set_id ?? activeBundle.domainSets?.TAA?.id ?? activeBundle.set.id,
        rationale: taaRow?.rationale ?? '',
      } as PeriodFormState,
    }
  }, [allocationPolicies, almConfig, activeBundle, operationalSummary, currentYear, currentQuarter])

  const [refFormDraft, setRefFormDraft] = useState<PeriodFormState | null>(null)
  const [refEquityPctDraft, setRefEquityPctDraft] = useState<number | null>(null)
  const [saaFormDraft, setSaaFormDraft] = useState<PeriodFormState | null>(null)
  const [taaFormDraft, setTaaFormDraft] = useState<PeriodFormState | null>(null)
  const [saaDraft, setSaaDraft] = useState<Weights9 | null>(null)
  const [taaDraft, setTaaDraft] = useState<Weights9 | null>(null)
  const [ltcmaDraft, setLtcmaDraft] = useState<LtcmaModelInputs | null>(null)
  const [scorecardDraft, setScorecardDraft] = useState<TaaScorecard4Axis | null>(null)
  const [isSaving, setIsSaving] = useState(false)

  const refForm: PeriodFormState = refFormDraft ??
    dbPolicyDefaults?.refFormDefault ?? {
      id: null,
      startDate: `${currentYear}-01-01`,
      endDate: `${currentYear}-12-31`,
      periodLabel: `${currentYear}`,
      parameterSetId: null,
      rationale: '',
    }
  const saaForm: PeriodFormState = saaFormDraft ??
    dbPolicyDefaults?.saaFormDefault ?? {
      id: null,
      startDate: `${currentYear}-01-01`,
      endDate: `${currentYear}-12-31`,
      periodLabel: `${currentYear}`,
      parameterSetId: null,
      rationale: '',
    }
  const taaForm: PeriodFormState = taaFormDraft ??
    dbPolicyDefaults?.taaFormDefault ?? {
      id: null,
      startDate: `${currentYear}-01-01`,
      endDate: `${currentYear}-03-31`,
      periodLabel: `${currentYear}Q1`,
      parameterSetId: null,
      rationale: '',
    }

  // Context 1: Today operational period-bound parameter bundle (Top 4 boxes)
  const todayModelOverrides = useMemo(
    () => extractBoundModelOverrides(operationalSummary),
    [operationalSummary]
  )
  const { bundle: todayBoundBundle } = usePeriodBoundBundle(activeBundle, todayModelOverrides)
  const todayOperationalParams = todayBoundBundle ?? activeBundle

  // Context 2: Row 2 Quarter Comparison (DB-confirmed policies + bound models, decoupled from tab drafts)
  const currentQuarterKey: QuarterKey = useMemo(
    () => getQuarterFromDate(todayStr),
    [todayStr]
  )
  const selectedQuarterOverride = (allocationUi.selectedQuarterOverride as QuarterKey | null) ?? null
  const setSelectedQuarterOverride = useCallback(
    (q: QuarterKey | null) => setAllocationUi({ selectedQuarterOverride: q }),
    [setAllocationUi]
  )
  const selectedComparisonQuarter = selectedQuarterOverride ?? currentQuarterKey

  const availableComparisonYears = useMemo(() => {
    const yrs = new Set<number>([currentYear - 1, currentYear, currentYear + 1])
    for (const p of allocationPolicies) {
      const sy = parseInt((p.start_date || p.effective_date || '').slice(0, 4), 10)
      const ey = parseInt((p.end_date || p.start_date || p.effective_date || '').slice(0, 4), 10)
      if (Number.isFinite(sy)) {
        yrs.add(sy - 1)
        yrs.add(sy)
        yrs.add(sy + 1)
      }
      if (Number.isFinite(ey)) {
        yrs.add(ey)
        yrs.add(ey + 1)
      }
    }
    return Array.from(yrs).sort((a, b) => a - b)
  }, [allocationPolicies, currentYear])

  const quarterSummaryPre = useMemo(() => {
    if (!activeBundle) return null
    return resolvePoliciesForQuarter(
      selectedComparisonQuarter.year,
      selectedComparisonQuarter.quarter,
      {
        policies: allocationPolicies,
        almConfig,
        refPolicy: activeBundle.refPolicy,
        parameterSets,
      }
    )
  }, [selectedComparisonQuarter, allocationPolicies, almConfig, activeBundle, parameterSets])

  const quarterModelOverrides = useMemo(
    () => extractBoundModelOverrides(quarterSummaryPre),
    [quarterSummaryPre]
  )
  const { bundle: quarterBoundBundle, isFetching: isQuarterBundleFetching } =
    usePeriodBoundBundle(activeBundle, quarterModelOverrides)
  const quarterParams = quarterBoundBundle ?? activeBundle

  const quarterSummary = useMemo(() => {
    if (!quarterParams) return null
    return resolvePoliciesForQuarter(
      selectedComparisonQuarter.year,
      selectedComparisonQuarter.quarter,
      {
        policies: allocationPolicies,
        almConfig,
        refPolicy: quarterParams.refPolicy,
        parameterSets,
      }
    )
  }, [quarterParams, selectedComparisonQuarter, allocationPolicies, almConfig, parameterSets])

  const quarterLtcma = useMemo(() => {
    if (!quarterParams) return null
    const saaRow = quarterSummary?.saa.policyId
      ? allocationPolicies.find((p) => p.id === quarterSummary.saa.policyId)
      : undefined
    return saaRow?.ltcma_inputs ?? quarterParams.ltcma
  }, [quarterParams, quarterSummary, allocationPolicies])

  // Context 3: Tab 1 (Ref workspace) bound REF bundle
  const { bundle: refBoundBundle, isFetching: isRefBundleFetching } = usePeriodBoundBundle(
    activeBundle,
    { REF: refForm.parameterSetId }
  )
  const refWorkspaceParams = refBoundBundle ?? activeBundle
  const refAppliedEquityPct =
    refEquityPctDraft ??
    dbPolicyDefaults?.refAppliedEquityPctDefault ??
    refWorkspaceParams?.refPolicy.equityTotalPct ??
    60

  // Context 4: Tab 2 (SAA workspace) REF + SAA bound bundle
  const resolvedRefForSaaPre = useMemo(() => {
    if (!activeBundle) return null
    const mid = midpointDate(saaForm.startDate, saaForm.endDate)
    return resolvePolicyForDate(
      mid,
      'REF',
      {
        policies: allocationPolicies,
        almConfig,
        refPolicy: activeBundle.refPolicy,
        parameterSets,
      },
      'operational'
    )
  }, [activeBundle, saaForm.startDate, saaForm.endDate, allocationPolicies, almConfig, parameterSets])

  const { bundle: saaBoundBundle, isFetching: isSaaBundleFetching } = usePeriodBoundBundle(
    activeBundle,
    {
      REF: resolvedRefForSaaPre?.parameterSetId,
      SAA: saaForm.parameterSetId,
    }
  )
  const saaWorkspaceParams = saaBoundBundle ?? activeBundle

  const resolvedRefForSaaPeriod = useMemo(() => {
    if (!saaWorkspaceParams) return null
    const mid = midpointDate(saaForm.startDate, saaForm.endDate)
    return resolvePolicyForDate(
      mid,
      'REF',
      {
        policies: allocationPolicies,
        almConfig,
        refPolicy: saaWorkspaceParams.refPolicy,
        parameterSets,
      },
      'operational'
    )
  }, [saaWorkspaceParams, saaForm.startDate, saaForm.endDate, allocationPolicies, almConfig, parameterSets])

  // Context 5: Tab 3 (TAA workspace) REF + SAA + TAA bound bundle
  const resolvedRefForTaaPre = useMemo(() => {
    if (!activeBundle) return null
    const mid = midpointDate(taaForm.startDate, taaForm.endDate)
    return resolvePolicyForDate(
      mid,
      'REF',
      {
        policies: allocationPolicies,
        almConfig,
        refPolicy: activeBundle.refPolicy,
        parameterSets,
      },
      'operational'
    )
  }, [activeBundle, taaForm.startDate, taaForm.endDate, allocationPolicies, almConfig, parameterSets])

  const resolvedSaaForTaaPre = useMemo(() => {
    if (!activeBundle) return null
    const mid = midpointDate(taaForm.startDate, taaForm.endDate)
    return resolvePolicyForDate(
      mid,
      'SAA',
      {
        policies: allocationPolicies,
        almConfig,
        refPolicy: activeBundle.refPolicy,
        parameterSets,
      },
      'operational'
    )
  }, [activeBundle, taaForm.startDate, taaForm.endDate, allocationPolicies, almConfig, parameterSets])

  const { bundle: taaBoundBundle, isFetching: isTaaBundleFetching } = usePeriodBoundBundle(
    activeBundle,
    {
      REF: resolvedRefForTaaPre?.parameterSetId,
      SAA: resolvedSaaForTaaPre?.parameterSetId,
      TAA: taaForm.parameterSetId,
    }
  )
  const taaWorkspaceParams = taaBoundBundle ?? activeBundle

  const resolvedRefForTaaPeriod = useMemo(() => {
    if (!taaWorkspaceParams) return null
    const mid = midpointDate(taaForm.startDate, taaForm.endDate)
    return resolvePolicyForDate(
      mid,
      'REF',
      {
        policies: allocationPolicies,
        almConfig,
        refPolicy: taaWorkspaceParams.refPolicy,
        parameterSets,
      },
      'operational'
    )
  }, [taaWorkspaceParams, taaForm.startDate, taaForm.endDate, allocationPolicies, almConfig, parameterSets])

  const resolvedSaaForTaaPeriod = useMemo(() => {
    if (!taaWorkspaceParams) return null
    const mid = midpointDate(taaForm.startDate, taaForm.endDate)
    return resolvePolicyForDate(
      mid,
      'SAA',
      {
        policies: allocationPolicies,
        almConfig,
        refPolicy: taaWorkspaceParams.refPolicy,
        parameterSets,
      },
      'operational'
    )
  }, [taaWorkspaceParams, taaForm.startDate, taaForm.endDate, allocationPolicies, almConfig, parameterSets])

  const corridorRule: CorridorRule =
    dbPolicyDefaults?.corridorRule ?? { max_abs_pct: 0, min_abs_pct: 0, relative_ratio: 0 }
  const saaWeights = saaDraft ?? dbPolicyDefaults?.saaWeights ?? createZeroWeights9()
  const taaWeights = taaDraft ?? dbPolicyDefaults?.taaWeights ?? createZeroWeights9()
  const ltcmaInputs =
    ltcmaDraft ?? dbPolicyDefaults?.ltcmaInputs ?? saaWorkspaceParams?.ltcma ?? null
  const ltcmaInputsForTaa = useMemo(() => {
    if (!taaWorkspaceParams) return ltcmaInputs
    const matchedSaaRow = resolvedSaaForTaaPeriod?.policyId
      ? allocationPolicies.find((p) => p.id === resolvedSaaForTaaPeriod.policyId)
      : undefined
    return matchedSaaRow?.ltcma_inputs ?? taaWorkspaceParams.ltcma
  }, [taaWorkspaceParams, resolvedSaaForTaaPeriod, allocationPolicies, ltcmaInputs])

  const scorecard: TaaScorecard4Axis =
    scorecardDraft ??
    dbPolicyDefaults?.scorecard ?? {
      regimeLabel: '',
      cycle: 0,
      inflationRates: 0,
      valuationFx: 0,
      policyEvent: 0,
    }

  const refWeightsForSaa =
    resolvedRefForSaaPeriod?.weights9 ?? dbPolicyDefaults?.refWeights ?? createZeroWeights9()
  const refWeightsForTaa =
    resolvedRefForTaaPeriod?.weights9 ?? dbPolicyDefaults?.refWeights ?? createZeroWeights9()

  const taaBaselineSaaWeights =
    resolvedSaaForTaaPeriod?.policyId && resolvedSaaForTaaPeriod.policyId === saaForm.id
      ? saaWeights
      : resolvedSaaForTaaPeriod?.weights9 ?? saaWeights

  const setRefForm = useCallback(
    (next: PeriodFormState | ((prev: PeriodFormState) => PeriodFormState)) => {
      setRefFormDraft((prev) => {
        const base = prev ??
          dbPolicyDefaults?.refFormDefault ?? {
            id: null,
            startDate: `${currentYear}-01-01`,
            endDate: `${currentYear}-12-31`,
            periodLabel: `${currentYear}`,
            parameterSetId: null,
            rationale: '',
          }
        return typeof next === 'function' ? next(base) : next
      })
    },
    [dbPolicyDefaults, currentYear]
  )

  const setSaaForm = useCallback(
    (next: PeriodFormState | ((prev: PeriodFormState) => PeriodFormState)) => {
      setSaaFormDraft((prev) => {
        const base = prev ?? dbPolicyDefaults?.saaFormDefault ?? {
          id: null,
          startDate: `${currentYear}-01-01`,
          endDate: `${currentYear}-12-31`,
          periodLabel: `${currentYear}`,
          parameterSetId: null,
          rationale: '',
        }
        return typeof next === 'function' ? next(base) : next
      })
    },
    [dbPolicyDefaults, currentYear]
  )

  const setTaaForm = useCallback(
    (next: PeriodFormState | ((prev: PeriodFormState) => PeriodFormState)) => {
      setTaaFormDraft((prev) => {
        const base = prev ?? dbPolicyDefaults?.taaFormDefault ?? {
          id: null,
          startDate: `${currentYear}-01-01`,
          endDate: `${currentYear}-03-31`,
          periodLabel: `${currentYear}Q1`,
          parameterSetId: null,
          rationale: '',
        }
        return typeof next === 'function' ? next(base) : next
      })
    },
    [dbPolicyDefaults, currentYear]
  )

  const setSaaWeights = useCallback(
    (next: Weights9 | ((prev: Weights9) => Weights9)) => {
      setSaaDraft((prev) => {
        const base = prev ?? dbPolicyDefaults?.saaWeights ?? createZeroWeights9()
        return typeof next === 'function' ? next(base) : next
      })
    },
    [dbPolicyDefaults]
  )

  const setTaaWeights = useCallback(
    (next: Weights9 | ((prev: Weights9) => Weights9)) => {
      setTaaDraft((prev) => {
        const base = prev ?? dbPolicyDefaults?.taaWeights ?? createZeroWeights9()
        return typeof next === 'function' ? next(base) : next
      })
    },
    [dbPolicyDefaults]
  )

  const setLtcmaInputs = useCallback((next: LtcmaModelInputs) => {
    setLtcmaDraft(next)
  }, [])

  const setScorecard = useCallback(
    (next: TaaScorecard4Axis | ((prev: TaaScorecard4Axis) => TaaScorecard4Axis)) => {
      setScorecardDraft((prev) => {
        const base =
          prev ??
          dbPolicyDefaults?.scorecard ?? {
            regimeLabel: '',
            cycle: 0,
            inflationRates: 0,
            valuationFx: 0,
            policyEvent: 0,
          }
        return typeof next === 'function' ? next(base) : next
      })
    },
    [dbPolicyDefaults]
  )

  const bufferPolicy = useMemo(
    () => normalizeMaturityBufferPolicy(almConfig?.maturity_buffer_policy),
    [almConfig?.maturity_buffer_policy]
  )

  const maturityTracker = useMemo(
    () =>
      computeMaturityDebtTracker(
        accountAllo,
        liabilities,
        cashflowSchedules,
        nonPensionAccounts,
        todayStr,
        holdings,
        bufferPolicy,
        bondMaturityMap
      ),
    [accountAllo, liabilities, cashflowSchedules, nonPensionAccounts, todayStr, holdings, bufferPolicy, bondMaturityMap]
  )

  const krwBufferBreakdown = useMemo(
    () => ({
      totalBufferKrw: maturityTracker.currentBufferKrw,
      totalHtmBondKrw: maturityTracker.totalHtmBondKrw,
      totalCashKrw: maturityTracker.totalCashKrw,
    }),
    [maturityTracker]
  )
  const nonPensionDebtBufferKrw = maturityTracker.currentBufferKrw

  const targetBufferKrw = maturityTracker.targetFloorNowKrw
  const finalMaturityDebtKrw = maturityTracker.finalMaturityDebtKrw
  const mortgageFloorKrw = targetBufferKrw
  const nearestMaturityMonths = maturityTracker.hasMaturityDebt
    ? maturityTracker.monthsRemaining
    : null

  const carveOutInfo = useMemo(
    () =>
      computeCarveOutInvestmentAmounts(
        currentAmounts,
        krwBufferBreakdown,
        targetBufferKrw,
        bufferPolicy.carve_out_enabled,
        maturityTracker.hasMaturityDebt
          ? {
              totalMatchedKrw: maturityTracker.matchedTargetBufferKrw,
              htmMatchedKrw: maturityTracker.matchedTargetHtmKrw,
              cashMatchedKrw: maturityTracker.matchedTargetCashKrw,
            }
          : undefined
      ),
    [
      currentAmounts,
      krwBufferBreakdown,
      targetBufferKrw,
      bufferPolicy.carve_out_enabled,
      maturityTracker.hasMaturityDebt,
      maturityTracker.matchedTargetBufferKrw,
      maturityTracker.matchedTargetHtmKrw,
      maturityTracker.matchedTargetCashKrw,
    ]
  )

  const effectiveTotalEvalForStrategy = bufferPolicy.carve_out_enabled
    ? carveOutInfo.pureInvestmentAssetsActualKrw
    : currentTotalEval
  const effectiveAmountsForStrategy = bufferPolicy.carve_out_enabled
    ? carveOutInfo.currentAmountsInv
    : currentAmounts
  const effectiveWeightsForStrategy = bufferPolicy.carve_out_enabled
    ? carveOutInfo.currentWeightsInv
    : currentWeights

  const nonPensionDebtFloorPct = useMemo(
    () => Number(((targetBufferKrw / Math.max(1, currentTotalEval)) * 100).toFixed(2)),
    [targetBufferKrw, currentTotalEval]
  )
  const nonPensionBufferPct = useMemo(
    () => Number(((nonPensionDebtBufferKrw / Math.max(1, currentTotalEval)) * 100).toFixed(2)),
    [nonPensionDebtBufferKrw, currentTotalEval]
  )
  const minNonPensionDebtFloorPct = bufferPolicy.carve_out_enabled ? 0 : nonPensionDebtFloorPct

  const carveOutSummaryProps = useMemo(
    () => ({
      grossTotalEval: currentTotalEval,
      currentBufferKrw: nonPensionDebtBufferKrw,
      targetBufferKrw,
      carvedBufferKrw: carveOutInfo.carvedBufferKrw,
      finalMaturityDebtKrw,
      glideAlphaPct: maturityTracker.weightedGlideAlphaPct,
      nearestMaturityMonths,
      carveOutEnabled: bufferPolicy.carve_out_enabled,
      enforcePolicy: bufferPolicy.enforce_policy,
      nonPensionDebtFloorPct,
      nonPensionBufferPct,
      excludedHtmBonds: maturityTracker.excludedHtmBonds,
      totalExcludedHtmBondKrw: maturityTracker.totalExcludedHtmBondKrw,
    }),
    [
      currentTotalEval,
      nonPensionDebtBufferKrw,
      targetBufferKrw,
      carveOutInfo.carvedBufferKrw,
      finalMaturityDebtKrw,
      maturityTracker.weightedGlideAlphaPct,
      nearestMaturityMonths,
      bufferPolicy.carve_out_enabled,
      bufferPolicy.enforce_policy,
      nonPensionDebtFloorPct,
      nonPensionBufferPct,
      maturityTracker.excludedHtmBonds,
      maturityTracker.totalExcludedHtmBondKrw,
    ]
  )

  const handleSelectPolicyForEdit = useCallback(
    (pol: AllocationPolicyRow) => {
      if (pol.policy_type === 'SAA') {
        setSaaFormDraft({
          id: pol.id ?? null,
          startDate: (pol.start_date || pol.effective_date).slice(0, 10),
          endDate: (pol.end_date || pol.effective_date).slice(0, 10),
          periodLabel: pol.period_label || '',
          parameterSetId: pol.parameter_set_id ?? activeBundle?.domainSets?.SAA?.id ?? null,
          rationale: pol.rationale || '',
        })
        setSaaDraft(normalizeWeights9(pol.weights_9))
        setLtcmaDraft(pol.ltcma_inputs ?? null)
        setActiveTab('saa')
        setSaaSubTab('main')
        toast.info(`[${pol.period_label}] SAA 정책을 편집기에 불러왔습니다.`)
      } else if (pol.policy_type === 'TAA') {
        setTaaFormDraft({
          id: pol.id ?? null,
          startDate: (pol.start_date || pol.effective_date).slice(0, 10),
          endDate: (pol.end_date || pol.effective_date).slice(0, 10),
          periodLabel: pol.period_label || '',
          parameterSetId: pol.parameter_set_id ?? activeBundle?.domainSets?.TAA?.id ?? null,
          rationale: pol.rationale || '',
        })
        setTaaDraft(normalizeWeights9(pol.weights_9))
        setScorecardDraft(pol.taa_scorecard ?? null)
        setActiveTab('taa')
        setTaaSubTab('main')
        toast.info(`[${pol.period_label}] TAA 정책을 편집기에 불러왔습니다.`)
      } else {
        setRefFormDraft({
          id: pol.id ?? null,
          startDate: (pol.start_date || pol.effective_date).slice(0, 10),
          endDate: (pol.end_date || pol.effective_date).slice(0, 10),
          periodLabel: pol.period_label || '',
          parameterSetId: pol.parameter_set_id ?? activeBundle?.domainSets?.REF?.id ?? null,
          rationale: pol.rationale || '',
        })
        const eqPct = Number(
          (
            Number(pol.weights_9?.선진국주식 || 0) +
            Number(pol.weights_9?.신흥국주식 || 0)
          ).toFixed(2)
        )
        setRefEquityPctDraft(eqPct)
        setActiveTab('ref')
        setRefSubTab('main')
        toast.info(`[${pol.period_label}] Ref 기간 정책을 편집기에 불러왔습니다.`)
      }
    },
    [activeBundle]
  )

  const handleNewRefPeriod = useCallback(
    (presetYear = currentYear) => {
      const preset = buildPeriodPreset('annual', presetYear)
      const glideEq =
        deriveGlidePathEquityPct(almConfig, presetYear) ??
        refWorkspaceParams?.refPolicy.equityTotalPct ??
        60
      setRefFormDraft({
        id: null,
        startDate: preset.startDate,
        endDate: preset.endDate,
        periodLabel: preset.periodLabel,
        parameterSetId: activeBundle?.domainSets?.REF?.id ?? null,
        rationale: `${preset.periodLabel} 연간 1층 Ref 기준선`,
      })
      setRefEquityPctDraft(glideEq)
      toast.info(`${preset.periodLabel} 신규 Ref 기간 초안을 열었습니다.`)
    },
    [currentYear, almConfig, refWorkspaceParams, activeBundle]
  )

  const handleNewSaaPeriod = useCallback(
    (presetYear = currentYear + 1) => {
      const preset = buildPeriodPreset('annual', presetYear)
      setSaaFormDraft({
        id: null,
        startDate: preset.startDate,
        endDate: preset.endDate,
        periodLabel: preset.periodLabel,
        parameterSetId: activeBundle?.domainSets?.SAA?.id ?? null,
        rationale: `${preset.periodLabel} 연간 장기 SAA`,
      })
      setSaaDraft({ ...(operationalSummary?.saa.weights9 ?? saaWeights) })
      setLtcmaDraft(saaWorkspaceParams?.ltcma ?? null)
      toast.info(`${preset.periodLabel} 신규 SAA 기간 초안을 열었습니다.`)
    },
    [currentYear, activeBundle, operationalSummary, saaWeights, saaWorkspaceParams]
  )

  const handleNewTaaQuarter = useCallback(
    (year = currentYear, quarter = currentQuarter) => {
      const preset = buildPeriodPreset('quarterly', year, quarter)
      setTaaFormDraft({
        id: null,
        startDate: preset.startDate,
        endDate: preset.endDate,
        periodLabel: preset.periodLabel,
        parameterSetId: activeBundle?.domainSets?.TAA?.id ?? null,
        rationale: `${preset.periodLabel} 전술적 TAA`,
      })
      setTaaDraft({ ...(operationalSummary?.taa.weights9 ?? taaWeights) })
      setScorecardDraft({
        regimeLabel: `${preset.periodLabel} 매크로 스코어카드`,
        cycle: activeBundle?.taaRules.latestAutoScorecard.cycle ?? 0,
        inflationRates: activeBundle?.taaRules.latestAutoScorecard.inflationRates ?? 0,
        valuationFx: activeBundle?.taaRules.latestAutoScorecard.valuationFx ?? 0,
        policyEvent: activeBundle?.taaRules.latestAutoScorecard.policyEvent ?? 0,
        notes: '',
      })
      toast.info(`${preset.periodLabel} 신규 TAA 기간 초안을 열었습니다.`)
    },
    [currentYear, currentQuarter, activeBundle, operationalSummary, taaWeights]
  )

  const handleChangeSaaModel = useCallback(
    async (nextId: number | null) => {
      setSaaForm((prev) => ({ ...prev, parameterSetId: nextId }))
      if (!nextId) return
      try {
        const bundle = await getParameterBundleForModels({ SAA: nextId })
        if (bundle?.ltcma) {
          setLtcmaDraft(bundle.ltcma)
          const model = parameterSets.find((s) => s.id === nextId)
          toast.info(
            `${model ? formatModelCode(model) : `#${nextId}`} 모델의 세후 LTCMA를 반영했습니다.`
          )
        }
      } catch {
        // usePeriodBoundBundle still loads the bound bundle
      }
    },
    [setSaaForm, parameterSets]
  )

  const handleSaveRefPolicy = async () => {
    const paramsToUse = refWorkspaceParams ?? activeBundle
    if (!paramsToUse) {
      toast.error('활성화된 모델 파라미터 세트가 없어 저장할 수 없습니다.')
      return
    }
    const weights = buildRefWeightsFromPolicy({
      ...paramsToUse.refPolicy,
      equityTotalPct: refAppliedEquityPct,
    })
    const refSum = sumWeights9(weights)
    if (Math.abs(refSum - 100) > 0.05) {
      toast.error(`Ref 비중 합계(${refSum.toFixed(2)}%)가 100.00%여야 저장할 수 있습니다.`)
      return
    }
    setIsSaving(true)
    const toastId = 'save-ref-policy'
    toast.loading(`[${refForm.periodLabel}] Ref 기간 정책 저장 중...`, { id: toastId })
    try {
      const refSetId = refForm.parameterSetId ?? paramsToUse.domainSets.REF.id
      const saved = await upsertAllocationPolicy({
        id: refForm.id,
        policyType: 'REF',
        startDate: refForm.startDate,
        endDate: refForm.endDate,
        periodLabel: refForm.periodLabel,
        parameterSetId: refSetId,
        weights9: weights,
        corridorRule,
        betaEqMap: paramsToUse.betaEqMap,
        rationale: refForm.rationale,
        mirrorAlloTable: false,
      })
      toast.success(`[${saved.period_label}] Ref 정책이 저장되었습니다!`, { id: toastId })
      setRefFormDraft({
        id: saved.id ?? null,
        startDate: saved.start_date.slice(0, 10),
        endDate: saved.end_date.slice(0, 10),
        periodLabel: saved.period_label,
        parameterSetId: saved.parameter_set_id ?? null,
        rationale: saved.rationale ?? '',
      })
      setRefEquityPctDraft(null)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['allocation-policies'] }),
        queryClient.invalidateQueries({ queryKey: ['allo-table-rows'] }),
      ])
    } catch (err: unknown) {
      toast.error(`Ref 저장 오류: ${err instanceof Error ? err.message : '실패'}`, { id: toastId })
    } finally {
      setIsSaving(false)
    }
  }

  const handleSaveSaaPolicy = async () => {
    const paramsToUse = saaWorkspaceParams ?? activeBundle
    if (!paramsToUse) {
      toast.error('활성화된 모델 파라미터 세트가 없어 저장할 수 없습니다.')
      return
    }
    const normalizedSaaWeights = withResidualCashWeight9(saaWeights)
    if ((normalizedSaaWeights.현금성자산 ?? 0) < -1e-6) {
      toast.error(
        `현금성자산 잔여 비중(${(normalizedSaaWeights.현금성자산 ?? 0).toFixed(
          2
        )}%)이 0% 이상이어야 저장할 수 있습니다. (8대 자산 합계가 100%를 초과했습니다.)`
      )
      return
    }
    const saaSum = sumWeights9(normalizedSaaWeights)
    if (Math.abs(saaSum - 100) > 0.05) {
      toast.error(`SAA 비중 합계(${saaSum.toFixed(2)}%)가 100.00%여야 저장할 수 있습니다.`)
      return
    }
    if (bufferPolicy.enforce_policy === 'hard_block_save' && nonPensionDebtFloorPct > 0) {
      if (bufferPolicy.carve_out_enabled && maturityTracker.shortfallKrw > 0) {
        toast.error(
          `[저장 차단] 비연금 원화 만기부채 버퍼(${nonPensionBufferPct.toFixed(
            2
          )}%)가 워터폴 목표 하한(${nonPensionDebtFloorPct.toFixed(2)}%)에 ${Math.round(
            maturityTracker.shortfallKrw / 10_000
          ).toLocaleString()}만 원 미달하여 저장할 수 없습니다.`
        )
        return
      }
      if (
        !bufferPolicy.carve_out_enabled &&
        normalizedSaaWeights.만기보유채권 + normalizedSaaWeights.현금성자산 + 0.01 < nonPensionDebtFloorPct
      ) {
        toast.error(
          `[저장 차단] SAA 만기보유채권+현금성 합계(${(
            normalizedSaaWeights.만기보유채권 + normalizedSaaWeights.현금성자산
          ).toFixed(2)}%)가 만기부채 하한(${nonPensionDebtFloorPct.toFixed(2)}%)에 미달합니다.`
        )
        return
      }
    }
    setIsSaving(true)
    const toastId = 'save-saa-policy'
    toast.loading(`[${saaForm.periodLabel}] SAA 기간 정책 저장 중...`, { id: toastId })
    try {
      const saved = await upsertAllocationPolicy({
        id: saaForm.id,
        policyType: 'SAA',
        startDate: saaForm.startDate,
        endDate: saaForm.endDate,
        periodLabel: saaForm.periodLabel,
        parameterSetId: saaForm.parameterSetId ?? paramsToUse.domainSets.SAA.id,
        weights9: normalizedSaaWeights,
        corridorRule,
        betaEqMap: paramsToUse.betaEqMap,
        ltcmaInputs: ltcmaInputs ?? paramsToUse.ltcma,
        rationale: saaForm.rationale,
      })
      toast.success(`[${saved.period_label}] SAA 정책이 저장되었습니다!`, { id: toastId })
      setSaaFormDraft({
        id: saved.id ?? null,
        startDate: saved.start_date.slice(0, 10),
        endDate: saved.end_date.slice(0, 10),
        periodLabel: saved.period_label,
        parameterSetId: saved.parameter_set_id ?? null,
        rationale: saved.rationale ?? '',
      })
      setSaaDraft(null)
      setLtcmaDraft(null)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['allocation-policies'] }),
        queryClient.invalidateQueries({ queryKey: ['allo-table-rows'] }),
      ])
    } catch (err: unknown) {
      toast.error(`저장 오류: ${err instanceof Error ? err.message : '실패'}`, { id: toastId })
    } finally {
      setIsSaving(false)
    }
  }

  const handleSaveTaaPolicy = async () => {
    const paramsToUse = taaWorkspaceParams ?? activeBundle
    if (!paramsToUse) {
      toast.error('활성화된 모델 파라미터 세트가 없어 저장할 수 없습니다.')
      return
    }
    const normalizedTaaWeights = withResidualCashWeight9(taaWeights)
    if ((normalizedTaaWeights.현금성자산 ?? 0) < -1e-6) {
      toast.error(
        `현금성자산 잔여 비중(${(normalizedTaaWeights.현금성자산 ?? 0).toFixed(
          2
        )}%)이 0% 이상이어야 저장할 수 있습니다. (8대 자산 합계가 100%를 초과했습니다.)`
      )
      return
    }
    const taaSum = sumWeights9(normalizedTaaWeights)
    if (Math.abs(taaSum - 100) > 0.05) {
      toast.error(`TAA 비중 합계(${taaSum.toFixed(2)}%)가 100.00%여야 저장할 수 있습니다.`)
      return
    }
    if (bufferPolicy.enforce_policy === 'hard_block_save' && nonPensionDebtFloorPct > 0) {
      if (bufferPolicy.carve_out_enabled && maturityTracker.shortfallKrw > 0) {
        toast.error(
          `[저장 차단] 비연금 원화 만기부채 버퍼(${nonPensionBufferPct.toFixed(
            2
          )}%)가 워터폴 목표 하한(${nonPensionDebtFloorPct.toFixed(2)}%)에 ${Math.round(
            maturityTracker.shortfallKrw / 10_000
          ).toLocaleString()}만 원 미달하여 저장할 수 없습니다.`
        )
        return
      }
      if (
        !bufferPolicy.carve_out_enabled &&
        normalizedTaaWeights.만기보유채권 + normalizedTaaWeights.현금성자산 + 0.01 < nonPensionDebtFloorPct
      ) {
        toast.error(
          `[저장 차단] TAA 만기보유채권+현금성 합계(${(
            normalizedTaaWeights.만기보유채권 + normalizedTaaWeights.현금성자산
          ).toFixed(2)}%)가 만기부채 하한(${nonPensionDebtFloorPct.toFixed(2)}%)에 미달합니다.`
        )
        return
      }
    }
    setIsSaving(true)
    const toastId = 'save-taa-policy'
    toast.loading(`[${taaForm.periodLabel}] TAA 기간 정책 저장 중...`, { id: toastId })
    try {
      const saved = await upsertAllocationPolicy({
        id: taaForm.id,
        policyType: 'TAA',
        startDate: taaForm.startDate,
        endDate: taaForm.endDate,
        periodLabel: taaForm.periodLabel,
        parameterSetId: taaForm.parameterSetId ?? paramsToUse.domainSets.TAA.id,
        weights9: normalizedTaaWeights,
        corridorRule,
        betaEqMap: paramsToUse.betaEqMap,
        taaScorecard: scorecard,
        rationale: taaForm.rationale,
      })
      toast.success(`[${saved.period_label}] TAA 정책이 저장되었습니다!`, { id: toastId })
      setTaaFormDraft({
        id: saved.id ?? null,
        startDate: saved.start_date.slice(0, 10),
        endDate: saved.end_date.slice(0, 10),
        periodLabel: saved.period_label,
        parameterSetId: saved.parameter_set_id ?? null,
        rationale: saved.rationale ?? '',
      })
      setTaaDraft(null)
      setScorecardDraft(null)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['allocation-policies'] }),
        queryClient.invalidateQueries({ queryKey: ['allo-table-rows'] }),
      ])
    } catch (err: unknown) {
      toast.error(`저장 오류: ${err instanceof Error ? err.message : '실패'}`, { id: toastId })
    } finally {
      setIsSaving(false)
    }
  }

  const handleDeletePolicy = async (id: number) => {
    setIsSaving(true)
    try {
      await deleteAllocationPolicy(id)
      if (refFormDraft?.id === id) {
        setRefFormDraft(null)
        setRefEquityPctDraft(null)
      }
      if (saaFormDraft?.id === id) setSaaFormDraft(null)
      if (taaFormDraft?.id === id) setTaaFormDraft(null)
      toast.success('기간 정책을 삭제했습니다.')
      await queryClient.invalidateQueries({ queryKey: ['allocation-policies'] })
    } catch (err: unknown) {
      toast.error(`삭제 오류: ${err instanceof Error ? err.message : '실패'}`)
    } finally {
      setIsSaving(false)
    }
  }

  // Context 6: Matrix & Execution Summary (TAA-only + selectable TAA period, per-TAA overrides v2)
  const taaPoliciesSorted = useMemo(
    () =>
      allocationPolicies
        .filter((p) => p.policy_type === 'TAA')
        .sort((a, b) => (b.start_date || '').localeCompare(a.start_date || '')),
    [allocationPolicies]
  )
  const defaultOperationalTaaId =
    operationalSummary?.taa.policyId ?? taaPoliciesSorted[0]?.id ?? null
  const selectedExecutionTaaIdState = allocationUi.selectedExecutionTaaId
  const setSelectedExecutionTaaIdState = useCallback(
    (id: number | null) => setAllocationUi({ selectedExecutionTaaId: id }),
    [setAllocationUi]
  )
  const selectedExecutionTaaId = useMemo(() => {
    if (
      selectedExecutionTaaIdState !== null &&
      taaPoliciesSorted.some((p) => p.id === selectedExecutionTaaIdState)
    ) {
      return selectedExecutionTaaIdState
    }
    return defaultOperationalTaaId
  }, [selectedExecutionTaaIdState, taaPoliciesSorted, defaultOperationalTaaId])

  const selectedExecutionTaaPolicy = useMemo(
    () => taaPoliciesSorted.find((p) => p.id === selectedExecutionTaaId) ?? null,
    [taaPoliciesSorted, selectedExecutionTaaId]
  )
  const executionTaaKey =
    selectedExecutionTaaId !== null ? String(selectedExecutionTaaId) : 'fallback'
  const defaultExecutionTaaKey =
    defaultOperationalTaaId !== null ? String(defaultOperationalTaaId) : 'fallback'

  const resolvedRefForExecTaa = useMemo(() => {
    if (!activeBundle) return null
    const mid = selectedExecutionTaaPolicy
      ? midpointDate(
          selectedExecutionTaaPolicy.start_date || selectedExecutionTaaPolicy.effective_date,
          selectedExecutionTaaPolicy.end_date || selectedExecutionTaaPolicy.effective_date
        )
      : todayStr
    return resolvePolicyForDate(
      mid,
      'REF',
      {
        policies: allocationPolicies,
        almConfig,
        refPolicy: activeBundle.refPolicy,
        parameterSets,
      },
      'operational'
    )
  }, [
    activeBundle,
    selectedExecutionTaaPolicy,
    todayStr,
    allocationPolicies,
    almConfig,
    parameterSets,
  ])

  const { bundle: executionBoundBundle } = usePeriodBoundBundle(activeBundle, {
    REF: resolvedRefForExecTaa?.parameterSetId,
    TAA: selectedExecutionTaaPolicy?.parameter_set_id,
  })
  const executionParams = executionBoundBundle ?? activeBundle

  const executionTargetWeights = useMemo(
    () =>
      selectedExecutionTaaPolicy
        ? normalizeWeights9(selectedExecutionTaaPolicy.weights_9)
        : operationalSummary?.taa.weights9 ?? taaWeights,
    [selectedExecutionTaaPolicy, operationalSummary, taaWeights]
  )

  const [, setSolverMode] = useState<'no_sell' | 'tax_min_full'>('tax_min_full')
  const overridesByTaaMap = useSyncExternalStore(
    subscribeOverrides,
    getOverridesSnapshot,
    getOverridesServerSnapshot
  )
  const { data: executionPlans = [] } = useQuery({
    queryKey: ['rebalancing-execution-plans'],
    queryFn: async () => (await getRebalancingExecutionPlans()) as RebalancingExecutionPlanRow[],
  })
  const [isSavingPlan, setIsSavingPlan] = useState(false)
  const [simDraftsByTaa, setSimDraftsByTaa] = useState<Record<string, SimDraftState>>(() =>
    readSimDraftsMap()
  )

  const plansForSelectedTaa = useMemo(
    () =>
      executionPlans.filter(
        (p) => (p.taa_policy_id ?? null) === (selectedExecutionTaaId ?? null)
      ),
    [executionPlans, selectedExecutionTaaId]
  )
  const activeDbPlan = useMemo(
    () => plansForSelectedTaa.find((p) => p.is_active) ?? null,
    [plansForSelectedTaa]
  )

  const localDraftForTaa = simDraftsByTaa[executionTaaKey] ?? null

  const updateSimDraftForTaa = useCallback(
    (updater: (prev: SimDraftState) => SimDraftState) => {
      setSimDraftsByTaa((prevMap) => {
        const cur: SimDraftState = prevMap[executionTaaKey] ?? {
          basePlanId: activeDbPlan?.id ?? null,
          expectedInflow: activeDbPlan ? Number(activeDbPlan.expected_inflow_krw) || 0 : 0,
          solverMode: activeDbPlan?.solver_mode ?? 'tax_min_full',
          targetDeltaOverrides: (activeDbPlan?.target_delta_overrides ?? {}) as Partial<Record<Major9Key, number>>,
          cashTransferDeltas: (activeDbPlan?.pre_cash_transfer_deltas ?? {}) as Record<string, number>,
          matrixOverrides:
            (activeDbPlan?.matrix_overrides as Record<string, number>) ??
            (overridesByTaaMap[executionTaaKey] ?? EMPTY_OVERRIDES),
          updatedAt: new Date().toISOString(),
        }
        const nextDraft: SimDraftState = {
          ...updater(cur),
          updatedAt: new Date().toISOString(),
        }
        const nextMap = { ...prevMap, [executionTaaKey]: nextDraft }
        writeSimDraftsMap(nextMap)
        return nextMap
      })
    },
    [executionTaaKey, activeDbPlan, overridesByTaaMap]
  )

  const clearSimDraftForTaa = useCallback(
    (taaKey = executionTaaKey) => {
      setSimDraftsByTaa((prevMap) => {
        if (!prevMap[taaKey]) return prevMap
        const nextMap = { ...prevMap }
        delete nextMap[taaKey]
        writeSimDraftsMap(nextMap)
        return nextMap
      })
    },
    [executionTaaKey]
  )

  const effectiveExpectedInflow = localDraftForTaa
    ? localDraftForTaa.expectedInflow
    : activeDbPlan
    ? Number(activeDbPlan.expected_inflow_krw) || 0
    : 0
  const effectiveSolverMode: 'no_sell' | 'tax_min_full' = localDraftForTaa
    ? localDraftForTaa.solverMode
    : activeDbPlan?.solver_mode ?? 'tax_min_full'
  const targetDeltaOverrides: Partial<Record<Major9Key, number>> = useMemo(
    () =>
      localDraftForTaa
        ? localDraftForTaa.targetDeltaOverrides
        : ((activeDbPlan?.target_delta_overrides ?? {}) as Partial<Record<Major9Key, number>>),
    [localDraftForTaa, activeDbPlan]
  )
  const cashTransferDeltas: Record<string, number> = useMemo(
    () =>
      localDraftForTaa
        ? localDraftForTaa.cashTransferDeltas
        : ((activeDbPlan?.pre_cash_transfer_deltas ?? {}) as Record<string, number>),
    [localDraftForTaa, activeDbPlan]
  )

  const setExpectedInflowUnified = useCallback(
    (next: number | ((prev: number) => number)) => {
      const resolved =
        typeof next === 'function' ? next(effectiveExpectedInflow) : Number(next) || 0
      setExpectedInflow(resolved)
      updateSimDraftForTaa((prev) => ({ ...prev, expectedInflow: resolved }))
    },
    [effectiveExpectedInflow, updateSimDraftForTaa]
  )

  const setSolverModeUnified = useCallback(
    (m: 'no_sell' | 'tax_min_full') => {
      setSolverMode(m)
      updateSimDraftForTaa((prev) => ({ ...prev, solverMode: m }))
    },
    [updateSimDraftForTaa]
  )

  const matrixOverrides = useMemo(() => {
    if (localDraftForTaa) return localDraftForTaa.matrixOverrides
    if (activeDbPlan?.matrix_overrides) {
      return activeDbPlan.matrix_overrides as Record<string, number>
    }
    const direct = overridesByTaaMap[executionTaaKey]
    if (direct) return direct
    if (executionTaaKey === defaultExecutionTaaKey && overridesByTaaMap[LEGACY_V1_MIGRATION_SLOT]) {
      return overridesByTaaMap[LEGACY_V1_MIGRATION_SLOT]
    }
    return EMPTY_OVERRIDES
  }, [localDraftForTaa, activeDbPlan, overridesByTaaMap, executionTaaKey, defaultExecutionTaaKey])

  const hasUnsavedChanges = useMemo(() => {
    if (!localDraftForTaa) return false
    const curSig = normalizeSimSnapshot({
      expectedInflow: localDraftForTaa.expectedInflow,
      solverMode: localDraftForTaa.solverMode,
      targetDeltaOverrides: localDraftForTaa.targetDeltaOverrides,
      cashTransferDeltas: localDraftForTaa.cashTransferDeltas,
      matrixOverrides: localDraftForTaa.matrixOverrides,
    })
    if (activeDbPlan) {
      const dbSig = normalizeSimSnapshot({
        expectedInflow: Number(activeDbPlan.expected_inflow_krw) || 0,
        solverMode: activeDbPlan.solver_mode,
        targetDeltaOverrides: (activeDbPlan.target_delta_overrides ?? {}) as Partial<Record<Major9Key, number>>,
        cashTransferDeltas: (activeDbPlan.pre_cash_transfer_deltas ?? {}) as Record<string, number>,
        matrixOverrides: (activeDbPlan.matrix_overrides ?? {}) as Record<string, number>,
      })
      return curSig !== dbSig
    }
    const emptySig = normalizeSimSnapshot({
      expectedInflow: 0,
      solverMode: localDraftForTaa.solverMode,
      targetDeltaOverrides: {},
      cashTransferDeltas: {},
      matrixOverrides: {},
    })
    return curSig !== emptySig
  }, [localDraftForTaa, activeDbPlan])

  const effectiveTargetTotalEval = currentTotalEval + effectiveExpectedInflow

  const formulaTargetDeltas = useMemo(() => {
    const carveOutAmt = bufferPolicy.carve_out_enabled ? targetBufferKrw : 0
    const invTargetTotal = Math.max(0, effectiveTargetTotalEval - carveOutAmt)
    const useHtmCarveOut = (nearestMaturityMonths ?? 24) > 12
    const carveOutHtm = carveOutAmt > 0 && useHtmCarveOut ? carveOutAmt : 0
    const carveOutCash = carveOutAmt > 0 && !useHtmCarveOut ? carveOutAmt : 0
    const out = createZeroWeights9()
    for (const k of MAJOR_9_KEYS) {
      let targetAmt = invTargetTotal * ((executionTargetWeights[k] || 0) / 100)
      if (k === '만기보유채권') targetAmt += carveOutHtm
      if (k === '현금성자산') targetAmt += carveOutCash
      out[k] = Math.round(targetAmt - (currentAmounts[k] || 0))
    }
    return out
  }, [
    bufferPolicy.carve_out_enabled,
    targetBufferKrw,
    effectiveTargetTotalEval,
    nearestMaturityMonths,
    executionTargetWeights,
    currentAmounts,
  ])

  const effectiveTargetDeltas = useMemo(() => {
    const out = createZeroWeights9()
    let nonCashSum = 0
    for (const k of MAJOR_9_KEYS) {
      if (k === '현금성자산') continue
      const ov = targetDeltaOverrides[k]
      const v = ov !== undefined && Number.isFinite(ov) ? Math.round(ov) : formulaTargetDeltas[k]
      out[k] = v
      nonCashSum += v
    }
    out.현금성자산 = Math.round(effectiveExpectedInflow) - nonCashSum
    return out
  }, [targetDeltaOverrides, formulaTargetDeltas, effectiveExpectedInflow])

  const handleChangeTargetDeltaOverride = (key: Major9Key, val: number | null) => {
    updateSimDraftForTaa((prev) => {
      const next = { ...prev.targetDeltaOverrides }
      if (val === null || !Number.isFinite(val)) delete next[key]
      else next[key] = Math.round(val)
      return { ...prev, targetDeltaOverrides: next }
    })
  }

  const handleChangeCashTransferDelta = (acct: string, val: number) => {
    updateSimDraftForTaa((prev) => {
      const next = { ...prev.cashTransferDeltas }
      if (Math.round(val) === 0) delete next[acct]
      else next[acct] = Math.round(val)
      return { ...prev, cashTransferDeltas: next }
    })
  }

  const overrideCountByTaaKey = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const [k, map] of Object.entries(overridesByTaaMap)) {
      if (k === LEGACY_V1_MIGRATION_SLOT) {
        if (!counts[defaultExecutionTaaKey]) {
          counts[defaultExecutionTaaKey] = Object.keys(map || {}).length
        }
      } else {
        counts[k] = Object.keys(map || {}).length
      }
    }
    for (const p of executionPlans) {
      if (p.is_active) {
        const key = p.taa_policy_id !== null ? String(p.taa_policy_id) : 'fallback'
        if (!counts[key]) counts[key] = Object.keys(p.matrix_overrides || {}).length
      }
    }
    for (const [k, d] of Object.entries(simDraftsByTaa)) {
      counts[k] = Object.keys(d.matrixOverrides || {}).length
    }
    return counts
  }, [overridesByTaaMap, defaultExecutionTaaKey, executionPlans, simDraftsByTaa])

  const [lastSolverResultsByTaaKey, setLastSolverResultsByTaaKey] = useState<
    Record<string, AccountLocationResult>
  >({})
  const lastSolverResult = lastSolverResultsByTaaKey[executionTaaKey] ?? null

  const updateMatrixOverride = (key: string, val: number, currentVal: number) => {
    const next = { ...matrixOverrides }
    if (Math.round(val) === Math.round(currentVal)) delete next[key]
    else next[key] = val
    writeOverridesStorage(executionTaaKey, next, defaultExecutionTaaKey)
    updateSimDraftForTaa((prev) => ({ ...prev, matrixOverrides: next }))
  }

  const handleResetMatrix = () => {
    if (!confirm('선택된 TAA 기간의 작업 배정안을 현재 보유현황(0원 증감)으로 초기화하시겠습니까? (DB 저장본은 유지됩니다)')) {
      return
    }
    writeOverridesStorage(executionTaaKey, EMPTY_OVERRIDES, defaultExecutionTaaKey)
    updateSimDraftForTaa((prev) => ({
      ...prev,
      expectedInflow: 0,
      targetDeltaOverrides: {},
      cashTransferDeltas: {},
      matrixOverrides: {},
    }))
    setExpectedInflow(0)
    setLastSolverResultsByTaaKey((prev) => {
      const copy = { ...prev }
      delete copy[executionTaaKey]
      return copy
    })
    toast.success('작업 배정안이 현재 보유현황으로 초기화되었습니다.')
  }

  const handleSavePlan = async (opts: { asNew: boolean; planName: string; memo?: string }) => {
    setIsSavingPlan(true)
    try {
      const periodLabel =
        selectedExecutionTaaPolicy?.period_label ?? operationalSummary?.taa.periodLabel ?? 'TAA'
      const saved = await saveRebalancingExecutionPlan({
        id: opts.asNew ? null : activeDbPlan?.id ?? null,
        taaPolicyId: selectedExecutionTaaId ?? null,
        taaPeriodLabel: periodLabel,
        planName: opts.planName,
        memo: opts.memo ?? null,
        setActive: true,
        solverMode: effectiveSolverMode,
        expectedInflowKrw: Math.round(effectiveExpectedInflow),
        snapshotTotalEvalKrw: Math.round(currentTotalEval),
        targetDeltas9: effectiveTargetDeltas,
        targetDeltaOverrides,
        preCashTransferDeltas: cashTransferDeltas,
        matrixOverrides,
        solverSummaryJson: lastSolverResult
          ? {
              totalBuyKrw: lastSolverResult.totalBuyKrw,
              totalSellKrw: lastSolverResult.totalSellKrw,
              transferCount: lastSolverResult.transferPlan.length,
              unallocatedGapByMajor9: lastSolverResult.unallocatedGapByMajor9 ?? null,
            }
          : null,
      })
      clearSimDraftForTaa(executionTaaKey)
      writeOverridesStorage(executionTaaKey, EMPTY_OVERRIDES, defaultExecutionTaaKey)
      await queryClient.invalidateQueries({ queryKey: ['rebalancing-execution-plans'] })
      toast.success(`배정안 "${saved.plan_name}"이(가) DB에 저장 및 활성 지정되었습니다.`)
    } catch (err: unknown) {
      toast.error(`배정안 저장 오류: ${err instanceof Error ? err.message : '실패'}`)
    } finally {
      setIsSavingPlan(false)
    }
  }

  const handleLoadPlan = async (plan: RebalancingExecutionPlanRow) => {
    if (
      hasUnsavedChanges &&
      !confirm(`현재 미저장 변경사항을 버리고 "${plan.plan_name}" 배정안을 불러오시겠습니까?`)
    ) {
      return
    }
    setIsSavingPlan(true)
    try {
      await activateRebalancingExecutionPlan(plan.id)
      clearSimDraftForTaa(executionTaaKey)
      writeOverridesStorage(executionTaaKey, EMPTY_OVERRIDES, defaultExecutionTaaKey)
      setExpectedInflow(Number(plan.expected_inflow_krw) || 0)
      setSolverMode(plan.solver_mode)
      await queryClient.invalidateQueries({ queryKey: ['rebalancing-execution-plans'] })
      toast.success(`"${plan.plan_name}" 배정안을 불러와 활성화했습니다. (실행 요약 탭 동시 반영)`)
    } catch (err: unknown) {
      toast.error(`배정안 불러오기 오류: ${err instanceof Error ? err.message : '실패'}`)
    } finally {
      setIsSavingPlan(false)
    }
  }

  const handleRevertToDbPlan = () => {
    if (!activeDbPlan) return
    clearSimDraftForTaa(executionTaaKey)
    writeOverridesStorage(executionTaaKey, EMPTY_OVERRIDES, defaultExecutionTaaKey)
    setExpectedInflow(Number(activeDbPlan.expected_inflow_krw) || 0)
    setSolverMode(activeDbPlan.solver_mode)
    toast.success(`DB 저장본("${activeDbPlan.plan_name}")으로 원복했습니다.`)
  }

  const handleDeletePlan = async (planId: number) => {
    setIsSavingPlan(true)
    try {
      await deleteRebalancingExecutionPlan(planId)
      clearSimDraftForTaa(executionTaaKey)
      await queryClient.invalidateQueries({ queryKey: ['rebalancing-execution-plans'] })
      toast.success('저장된 배정안을 삭제했습니다.')
    } catch (err: unknown) {
      toast.error(`배정안 삭제 오류: ${err instanceof Error ? err.message : '실패'}`)
    } finally {
      setIsSavingPlan(false)
    }
  }

  const handleRunAutoSolve = () => {
    const paramsToUse = executionParams ?? activeBundle
    if (!paramsToUse) {
      toast.error('활성화된 모델 파라미터 세트가 없습니다. [1. Ref·공통] 또는 각 탭 파라미터를 확인하세요.')
      return
    }
    const result = solveAccountLocation({
      accountAllocation: accountAllo,
      holdings,
      targetWeights9: executionTargetWeights,
      targetDeltas9: effectiveTargetDeltas,
      preCashTransferDeltas: cashTransferDeltas,
      expectedInflowKrw: effectiveExpectedInflow,
      mode: effectiveSolverMode,
      mortgageFloorKrw,
      carveOutTargetKrw: bufferPolicy.carve_out_enabled ? targetBufferKrw : 0,
      nearestMaturityMonths,
      nearestMaturityDate: maturityTracker.nearestMaturityDate,
      maxDebtMaturityDate: maturityTracker.farthestMaturityDate,
      nonPensionKrwBufferBeforeKrw: nonPensionDebtBufferKrw,
      bondMaturityMap,
      eligibleHtmByAccountSub: maturityTracker.eligibleHtmByAccountSub,
      ineligibleHtmByAccountSub: maturityTracker.ineligibleHtmByAccountSub,
      strategyTags,
      params: paramsToUse,
    })

    writeOverridesStorage(executionTaaKey, result.matrixOverrides, defaultExecutionTaaKey)
    updateSimDraftForTaa((prev) => ({
      ...prev,
      matrixOverrides: result.matrixOverrides,
    }))
    setLastSolverResultsByTaaKey((prev) => ({ ...prev, [executionTaaKey]: result }))
    toast.success(
      `[${selectedExecutionTaaPolicy?.period_label ?? operationalSummary?.taa.periodLabel ?? 'TAA'}] ${
        effectiveSolverMode === 'no_sell' ? '무매도 단방향' : '절세 우선'
      } 5단계 자동배정 초안 생성 완료 (매수 ${Math.round(
        result.totalBuyKrw / 10_000
      ).toLocaleString()}만 / 매도 ${Math.round(
        result.totalSellKrw / 10_000
      ).toLocaleString()}만 · 미저장)`
    )
  }

  const executionTaaSelectorProps: ExecutionTaaSelectorProps = useMemo(() => {
    const modelMap = new Map<number, ParameterSetRow>()
    for (const s of parameterSets) modelMap.set(s.id, s)
    const pSetId = selectedExecutionTaaPolicy?.parameter_set_id ?? null
    const boundModel = pSetId ? modelMap.get(pSetId) : undefined
    const label =
      selectedExecutionTaaPolicy?.period_label ??
      operationalSummary?.taa.periodLabel ??
      'TAA'
    const range = selectedExecutionTaaPolicy
      ? `${(selectedExecutionTaaPolicy.start_date || selectedExecutionTaaPolicy.effective_date).slice(0, 10)} ~ ${(selectedExecutionTaaPolicy.end_date || selectedExecutionTaaPolicy.effective_date).slice(0, 10)}`
      : operationalSummary
      ? `${operationalSummary.taa.startDate} ~ ${operationalSummary.taa.endDate}`
      : '-'
    const modelLabel = boundModel
      ? formatModelCode(boundModel)
      : operationalSummary?.taa.modelLabel ?? null
    const betaPct = executionParams
      ? computeEquityEqBeta(executionTargetWeights, executionParams.betaEqMap)
      : 0

    return {
      taaPolicies: taaPoliciesSorted,
      parameterSets,
      selectedTaaId: selectedExecutionTaaId,
      defaultOperationalTaaId,
      selectedTaaLabel: label,
      selectedTaaPeriodRange: range,
      selectedTaaModelLabel: modelLabel,
      selectedTaaBetaEqPct: betaPct,
      isFallbackTaa: !selectedExecutionTaaPolicy,
      overrideCount: Object.keys(matrixOverrides).length,
      overrideCountByTaaKey,
      activePlanBadge: {
        planId: activeDbPlan?.id ?? null,
        planName: activeDbPlan?.plan_name ?? null,
        isSaved: Boolean(activeDbPlan) && !hasUnsavedChanges,
        hasUnsavedChanges,
        updatedAtLabel: formatPlanTimestamp(activeDbPlan?.updated_at),
        snapshotTotalEvalKrw: activeDbPlan ? Number(activeDbPlan.snapshot_total_eval_krw) : null,
        currentTotalEvalKrw: currentTotalEval,
      },
      onSelectTaaId: (id) => setSelectedExecutionTaaIdState(id),
    }
  }, [
    taaPoliciesSorted,
    parameterSets,
    selectedExecutionTaaId,
    defaultOperationalTaaId,
    selectedExecutionTaaPolicy,
    operationalSummary,
    executionParams,
    executionTargetWeights,
    matrixOverrides,
    overrideCountByTaaKey,
    activeDbPlan,
    hasUnsavedChanges,
    currentTotalEval,
  ])

  const executionAccountCount = useMemo(() => {
    const touched = new Set<string>()
    for (const key of Object.keys(matrixOverrides)) {
      const parts = key.split('_')
      const acct = parts[parts.length - 1]
      if (acct) touched.add(acct)
    }
    return touched.size
  }, [matrixOverrides])

  return (
    <div className="space-y-6">
      {/* Row 1: 최상단 3개(또는 2개) 박스 — 앱 실행일(todayStr) 기준 현 상태 */}
      {todayOperationalParams && operationalSummary && (
        <AlmTpaBanner
          currentTotalEval={currentTotalEval}
          almConfig={almConfig}
          liabilities={liabilities}
          nonPensionDebtBufferKrw={nonPensionDebtBufferKrw}
          targetBufferKrw={targetBufferKrw}
          carvedBufferKrw={carveOutInfo.carvedBufferKrw}
          finalMaturityDebtKrw={finalMaturityDebtKrw}
          glideAlphaPct={maturityTracker.weightedGlideAlphaPct}
          carveOutEnabled={bufferPolicy.carve_out_enabled}
          excludedHtmBonds={maturityTracker.excludedHtmBonds}
          totalExcludedHtmBondKrw={maturityTracker.totalExcludedHtmBondKrw}
          satelliteSummary={satelliteSummary}
          unitMode={unitMode}
          activeParams={todayOperationalParams}
        />
      )}

      {/* Row 2: 독립 분기 선택 기반 1층 Ref & 계층별 TPA 리스크 프로필 비교 (DB 확정 전용) */}
      {quarterParams && quarterSummary && quarterLtcma && (
        <PinnedRefAndRiskProfileSection
          currentWeights={effectiveWeightsForStrategy}
          selectedQuarter={selectedComparisonQuarter}
          currentQuarter={currentQuarterKey}
          onSelectQuarter={(nextQ) => setSelectedQuarterOverride(nextQ)}
          availableYears={availableComparisonYears}
          quarterSummary={quarterSummary}
          quarterBundle={quarterParams}
          quarterLtcma={quarterLtcma}
          isFetchingBoundParams={isQuarterBundleFetching}
        />
      )}

      {/* 오늘 날짜 기준 미등록 기간 (Ref / SAA / TAA) 경고 배너 */}
      {!isViewingParams &&
        operationalSummary &&
        (operationalSummary.hasUnregisteredRef ||
          operationalSummary.hasUnregisteredSaa ||
          operationalSummary.hasUnregisteredTaa) && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-amber-950/40 border border-amber-500/40 text-xs text-amber-200">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>
                오늘({todayStr}) 기준{' '}
                {[
                  operationalSummary.hasUnregisteredRef ? `${currentYear}년 Ref` : null,
                  operationalSummary.hasUnregisteredSaa ? `${currentYear}년 SAA` : null,
                  operationalSummary.hasUnregisteredTaa
                    ? `${currentYear}Q${currentQuarter} TAA`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}{' '}
                정책이 미등록 상태라 자동 파생/직전 기간 폴백을 적용 중입니다.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {operationalSummary.hasUnregisteredRef && (
                <button
                  onClick={() => {
                    handleNewRefPeriod(currentYear)
                    setActiveTab('ref')
                    setRefSubTab('main')
                  }}
                  className="px-3 py-1 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold cursor-pointer"
                >
                  {currentYear} Ref 생성
                </button>
              )}
              {operationalSummary.hasUnregisteredSaa && (
                <button
                  onClick={() => {
                    handleNewSaaPeriod(currentYear)
                    setActiveTab('saa')
                    setSaaSubTab('main')
                  }}
                  className="px-3 py-1 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold cursor-pointer"
                >
                  직전 복사 → {currentYear} SAA 생성
                </button>
              )}
              {operationalSummary.hasUnregisteredTaa && (
                <button
                  onClick={() => {
                    handleNewTaaQuarter(currentYear, currentQuarter)
                    setActiveTab('taa')
                    setTaaSubTab('main')
                  }}
                  className="px-3 py-1 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
                >
                  직전 복사 → {currentYear}Q{currentQuarter} TAA 생성
                </button>
              )}
            </div>
          </div>
        )}

      {/* 글로벌 5-탭 네비게이션 & 단위 토글 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-900/90 p-3 sm:p-4 rounded-2xl border border-slate-800 shadow-md">
        <Tabs tabs={TABS} activeTab={activeTab} onChange={setActiveTab} wrap />

        <div className="flex items-center gap-3 shrink-0 self-end sm:self-auto">
          {Object.keys(matrixOverrides).length > 0 && (
            <span className="text-xs px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-400 font-semibold border border-emerald-500/30 flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              배분 조정 {Object.keys(matrixOverrides).length}건
            </span>
          )}

          <div className="flex items-center bg-slate-950 p-1 rounded-xl border border-slate-800 text-xs">
            <button
              onClick={() => setUnitMode('man')}
              className={`px-3 py-1.5 rounded-lg font-medium transition ${
                unitMode === 'man'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              만원 단위
            </button>
            <button
              onClick={() => setUnitMode('won')}
              className={`px-3 py-1.5 rounded-lg font-medium transition ${
                unitMode === 'won'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              원 단위
            </button>
          </div>
        </div>
      </div>

      {/* Active 파라미터 부재 가드 (Zero Silent Fallback) */}
      {!isViewingParams && !isActiveBundleLoading && (!activeBundle || !dbPolicyDefaults) && (
        <Card className="border-rose-500/40 bg-rose-950/20">
          <CardBody className="p-6 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-sm font-bold text-rose-300 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4" /> 활성화된 모델 파라미터 세트(active)가 없습니다.
              </div>
              <p className="text-xs text-slate-300">
                모든 금융 변수와 정책 파라미터는 DB에서 동적으로 로드되며 하드코딩 폴백을 사용하지 않습니다. [1. Ref·공통] 또는 각 탭의 파라미터 하위탭에서 세트를 승인해 주세요.
              </p>
            </div>
            <button
              onClick={() => {
                setActiveTab('ref')
                setRefSubTab('params')
              }}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
            >
              1. Ref 파라미터로 이동
            </button>
          </CardBody>
        </Card>
      )}

      {/* 탭 1: 1층 Ref 기준선 (하위탭: Ref 파라미터 / Ref 기준 포트폴리오) */}
      {activeTab === 'ref' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {[
              { id: 'params' as const, label: 'Ref 파라미터' },
              { id: 'main' as const, label: 'Ref 기준 포트폴리오' },
            ].map((sub) => (
              <button
                key={sub.id}
                type="button"
                onClick={() => setRefSubTab(sub.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                  refSubTab === sub.id
                    ? 'bg-emerald-600/20 border-emerald-500/40 text-emerald-300'
                    : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {sub.label}
              </button>
            ))}
          </div>

          {refSubTab === 'params' && (
            <ParameterManagerTab
              parameterSets={parameterSets}
              selectedSetId={effectiveSelectedSetId}
              setSelectedSetId={handleSelectSetId}
              selectedDetail={selectedDetail}
              activeBundle={activeBundle}
              almConfig={almConfig}
              onInvalidateParameters={invalidateParameters}
              fixedDomain="REF"
            />
          )}

          {refSubTab === 'main' && refWorkspaceParams && dbPolicyDefaults && (
            <RefPortfolioTab
              allocationPolicies={allocationPolicies}
              parameterSets={parameterSets}
              almConfig={almConfig}
              refForm={refForm}
              setRefForm={setRefForm}
              appliedEquityPct={refAppliedEquityPct}
              setAppliedEquityPct={(next) => setRefEquityPctDraft(next)}
              activeParams={refWorkspaceParams}
              onSelectPolicyForEdit={handleSelectPolicyForEdit}
              onNewRefPeriod={handleNewRefPeriod}
              onSaveRefPolicy={handleSaveRefPolicy}
              onDeletePolicy={handleDeletePolicy}
              onChangeRefModel={(nextId) =>
                setRefForm((prev) => ({ ...prev, parameterSetId: nextId }))
              }
              onGoToParameters={() => setRefSubTab('params')}
              isSaving={isSaving}
              isFetchingBoundParams={isRefBundleFetching}
            />
          )}
        </div>
      )}

      {/* 탭 2: 2층 SAA 최적화 (하위탭: SAA 파라미터 / SAA 최적화) */}
      {activeTab === 'saa' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {[
              { id: 'params' as const, label: 'SAA 파라미터' },
              { id: 'main' as const, label: 'SAA 최적화' },
            ].map((sub) => (
              <button
                key={sub.id}
                type="button"
                onClick={() => setSaaSubTab(sub.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                  saaSubTab === sub.id
                    ? 'bg-emerald-600/20 border-emerald-500/40 text-emerald-300'
                    : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {sub.label}
              </button>
            ))}
          </div>

          {saaSubTab === 'params' && (
            <ParameterManagerTab
              parameterSets={parameterSets}
              selectedSetId={effectiveSelectedSetId}
              setSelectedSetId={handleSelectSetId}
              selectedDetail={selectedDetail}
              activeBundle={activeBundle}
              almConfig={almConfig}
              onInvalidateParameters={invalidateParameters}
              fixedDomain="SAA"
            />
          )}

          {saaSubTab === 'main' && saaWorkspaceParams && dbPolicyDefaults && ltcmaInputs && (
            <SaaDesignerTab
              currentTotalEval={effectiveTotalEvalForStrategy}
              currentAmounts={effectiveAmountsForStrategy}
              currentWeights={effectiveWeightsForStrategy}
              carveOutSummary={carveOutSummaryProps}
              refWeights={refWeightsForSaa}
              matchedRefLabel={resolvedRefForSaaPeriod?.periodLabel}
              saaWeights={saaWeights}
              setSaaWeights={setSaaWeights}
              ltcmaInputs={ltcmaInputs}
              setLtcmaInputs={setLtcmaInputs}
              corridorRule={corridorRule}
              minNonPensionDebtFloorPct={minNonPensionDebtFloorPct}
              satelliteMetrics={{
                satelliteWeightPct: satelliteSummary.satellitePct,
                maxSingleClusterPct: satelliteSummary.maxClusterPct,
                factorCapBreaches: satelliteSummary.factorCapBreaches,
                totalIndividualStockPct: satelliteSummary.individualStockPct,
                maxSingleStockPct: satelliteSummary.maxSingleStockPct,
              }}
              allocationPolicies={allocationPolicies}
              parameterSets={parameterSets}
              almConfig={almConfig}
              saaForm={saaForm}
              setSaaForm={setSaaForm}
              onSelectPolicyForEdit={handleSelectPolicyForEdit}
              onNewSaaPeriod={handleNewSaaPeriod}
              onSaveSaaPolicy={handleSaveSaaPolicy}
              onDeletePolicy={handleDeletePolicy}
              onChangeSaaModel={handleChangeSaaModel}
              alloRows={alloRows}
              unitMode={unitMode}
              isSaving={isSaving}
              activeParams={saaWorkspaceParams}
              onGoToParameters={() => setSaaSubTab('params')}
              isFetchingBoundParams={isSaaBundleFetching}
            />
          )}
        </div>
      )}

      {/* 탭 3: 3층 TAA 틸트 (하위탭: TAA 파라미터 / TAA 스코어카드) */}
      {activeTab === 'taa' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {[
              { id: 'params' as const, label: 'TAA 파라미터' },
              { id: 'main' as const, label: 'TAA 스코어카드' },
            ].map((sub) => (
              <button
                key={sub.id}
                type="button"
                onClick={() => setTaaSubTab(sub.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                  taaSubTab === sub.id
                    ? 'bg-emerald-600/20 border-emerald-500/40 text-emerald-300'
                    : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {sub.label}
              </button>
            ))}
          </div>

          {taaSubTab === 'params' && (
            <ParameterManagerTab
              parameterSets={parameterSets}
              selectedSetId={effectiveSelectedSetId}
              setSelectedSetId={handleSelectSetId}
              selectedDetail={selectedDetail}
              activeBundle={activeBundle}
              almConfig={almConfig}
              onInvalidateParameters={invalidateParameters}
              fixedDomain="TAA"
            />
          )}

          {taaSubTab === 'main' && taaWorkspaceParams && dbPolicyDefaults && ltcmaInputsForTaa && (
            <TaaScorecardTab
              currentTotalEval={effectiveTotalEvalForStrategy}
              currentAmounts={effectiveAmountsForStrategy}
              currentWeights={effectiveWeightsForStrategy}
              carveOutSummary={carveOutSummaryProps}
              refWeights={refWeightsForTaa}
              matchedRefLabel={resolvedRefForTaaPeriod?.periodLabel}
              saaWeights={taaBaselineSaaWeights}
              matchedSaaLabel={resolvedSaaForTaaPeriod?.periodLabel ?? 'SAA'}
              taaWeights={taaWeights}
              setTaaWeights={setTaaWeights}
              scorecard={scorecard}
              setScorecard={setScorecard}
              corridorRule={corridorRule}
              ltcmaInputs={ltcmaInputsForTaa}
              minNonPensionDebtFloorPct={minNonPensionDebtFloorPct}
              allocationPolicies={allocationPolicies}
              parameterSets={parameterSets}
              taaForm={taaForm}
              setTaaForm={setTaaForm}
              onSelectPolicyForEdit={handleSelectPolicyForEdit}
              onNewTaaQuarter={handleNewTaaQuarter}
              onSaveTaaPolicy={handleSaveTaaPolicy}
              onDeletePolicy={handleDeletePolicy}
              unitMode={unitMode}
              onResetFromDb={() => {
                setRefFormDraft(null)
                setRefEquityPctDraft(null)
                setSaaFormDraft(null)
                setTaaFormDraft(null)
                setSaaDraft(null)
                setTaaDraft(null)
                setLtcmaDraft(null)
                setScorecardDraft(null)
                toast.success('DB에 저장된 현행 기간 정책 비중으로 복원했습니다.')
              }}
              isSaving={isSaving}
              activeParams={taaWorkspaceParams}
              isFetchingBoundParams={isTaaBundleFetching}
            />
          )}
        </div>
      )}

      {/* 탭 4: 4층 계좌 배정·실행 (하위탭: 공통·실행 파라미터 / 계좌 배정 매트릭스) */}
      {activeTab === 'matrix' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {[
              { id: 'params' as const, label: '공통·실행 파라미터' },
              { id: 'main' as const, label: '계좌 배정 매트릭스' },
            ].map((sub) => (
              <button
                key={sub.id}
                type="button"
                onClick={() => setMatrixSubTab(sub.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                  matrixSubTab === sub.id
                    ? 'bg-emerald-600/20 border-emerald-500/40 text-emerald-300'
                    : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {sub.label}
              </button>
            ))}
          </div>

          {matrixSubTab === 'params' && (
            <ParameterManagerTab
              parameterSets={parameterSets}
              selectedSetId={effectiveSelectedSetId}
              setSelectedSetId={handleSelectSetId}
              selectedDetail={selectedDetail}
              activeBundle={activeBundle}
              almConfig={almConfig}
              onInvalidateParameters={invalidateParameters}
              fixedDomain="COMMON"
            />
          )}

          {matrixSubTab === 'main' && executionParams && (
            <AccountMatrixTab
              accountAllo={accountAllo}
              currentTotalEval={currentTotalEval}
              targetTotalEval={effectiveTargetTotalEval}
              expectedInflow={effectiveExpectedInflow}
              setExpectedInflow={setExpectedInflowUnified}
              cashflowSchedules={cashflowSchedules}
              currentAmounts={currentAmounts}
              taaWeights={executionTargetWeights}
              executionTaaSelector={executionTaaSelectorProps}
              matrixOverrides={matrixOverrides}
              updateMatrixOverride={updateMatrixOverride}
              onResetMatrix={handleResetMatrix}
              solverMode={effectiveSolverMode}
              setSolverMode={setSolverModeUnified}
              onRunAutoSolve={handleRunAutoSolve}
              lastSolverResult={lastSolverResult}
              executionCount={executionAccountCount}
              onGoExecution={() => setActiveTab('execution')}
              targetDeltaOverrides={targetDeltaOverrides}
              onChangeTargetDeltaOverride={handleChangeTargetDeltaOverride}
              cashTransferDeltas={cashTransferDeltas}
              onChangeCashTransferDelta={handleChangeCashTransferDelta}
              plansForSelectedTaa={plansForSelectedTaa}
              activeDbPlan={activeDbPlan}
              hasUnsavedChanges={hasUnsavedChanges}
              isSavingPlan={isSavingPlan}
              onSavePlan={handleSavePlan}
              onLoadPlan={handleLoadPlan}
              onRevertToDbPlan={handleRevertToDbPlan}
              onDeletePlan={handleDeletePlan}
              maturityFloorKrw={mortgageFloorKrw}
              carveOutTargetKrw={bufferPolicy.carve_out_enabled ? targetBufferKrw : 0}
              finalMaturityDebtKrw={finalMaturityDebtKrw}
              glideAlphaPct={maturityTracker.weightedGlideAlphaPct}
              nearestMaturityMonths={nearestMaturityMonths}
              nonPensionKrwBufferBeforeKrw={nonPensionDebtBufferKrw}
              eligibleHtmByAccountSub={maturityTracker.eligibleHtmByAccountSub}
              ineligibleHtmByAccountSub={maturityTracker.ineligibleHtmByAccountSub}
              unitMode={unitMode}
              activeParams={executionParams}
            />
          )}
        </div>
      )}

      {/* 탭 5: 허브 이체 & 매매 실행 요약 */}
      {activeTab === 'execution' && executionParams && (
        <ExecutionSummaryTab
          accountAllo={accountAllo}
          holdings={holdings}
          strategyTags={strategyTags}
          riskFactors={riskFactors}
          assetFactorWeights={assetFactorWeights}
          executionTaaSelector={executionTaaSelectorProps}
          matrixOverrides={matrixOverrides}
          expectedInflow={effectiveExpectedInflow}
          lastSolverResult={lastSolverResult}
          onBackToMatrix={() => {
            setActiveTab('matrix')
            setMatrixSubTab('main')
          }}
          unitMode={unitMode}
          activeParams={executionParams}
        />
      )}
    </div>
  )
}
