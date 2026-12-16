'use client'

import { useState, useMemo, useSyncExternalStore, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Tabs, TabItem } from '@/components/ui/tabs'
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
  RiskFactorRow,
  TaaScorecard4Axis,
  Weights9,
  buildPeriodPreset,
  createZeroWeights9,
  normalizeMaturityBufferPolicy,
  normalizeWeights9,
  sumWeights9,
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
} from '@/lib/engine/parameter-types'
import {
  resolveOperationalPoliciesAsOf,
  resolvePolicyForDate,
} from '@/lib/engine/policy-resolver'
import { solveAccountLocation } from '@/lib/engine/location-solver'
import { computeLookThroughFactorExposure } from '@/lib/engine/attribution-engine'
import { Card, CardBody } from '@/components/ui/card'
import { ParameterManagerTab } from './_components/ParameterManagerTab'
import { AlmTpaBanner } from './_components/AlmTpaBanner'
import { PinnedRefAndRiskProfileSection } from './_components/PinnedRefAndRiskProfileSection'
import { useRegisterAgentPageContext } from '@/hooks/useRegisterAgentPageContext'
import { PeriodFormState, SaaDesignerTab } from './_components/SaaDesignerTab'
import { TaaScorecardTab } from './_components/TaaScorecardTab'
import { AccountMatrixTab } from './_components/AccountMatrixTab'
import { ExecutionSummaryTab } from './_components/ExecutionSummaryTab'
import { AlertTriangle, CheckCircle2, Compass, Database, Grid, Sliders } from 'lucide-react'

const TABS: TabItem[] = [
  { id: 'ref', label: '1. Ref·공통', icon: Database },
  { id: 'saa', label: '2. SAA 최적화', icon: Compass },
  { id: 'taa', label: '3. TAA 틸트', icon: Sliders },
  { id: 'matrix', label: '4. 계좌 배정·실행', icon: Grid },
  { id: 'execution', label: '5. 실행 요약', icon: CheckCircle2 },
]

type WorkspaceSubTab = 'params' | 'main'

const LOCAL_STORAGE_KEY_OVERRIDES = 'myasset_rebalancing_matrix_overrides_v1'
const EMPTY_OVERRIDES: Record<string, number> = {}
let cachedOverridesRaw: string | null = null
let cachedOverridesParsed: Record<string, number> = EMPTY_OVERRIDES
const overrideListeners = new Set<() => void>()

function subscribeOverrides(listener: () => void) {
  overrideListeners.add(listener)
  const onStorage = (e: StorageEvent) => {
    if (e.key === LOCAL_STORAGE_KEY_OVERRIDES) listener()
  }
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)
  return () => {
    overrideListeners.delete(listener)
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
  }
}

function getOverridesSnapshot(): Record<string, number> {
  if (typeof window === 'undefined') return EMPTY_OVERRIDES
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY_OVERRIDES)
    if (raw === cachedOverridesRaw) return cachedOverridesParsed
    cachedOverridesRaw = raw
    cachedOverridesParsed = raw ? (JSON.parse(raw) as Record<string, number>) : EMPTY_OVERRIDES
    return cachedOverridesParsed
  } catch {
    return EMPTY_OVERRIDES
  }
}

function getOverridesServerSnapshot(): Record<string, number> {
  return EMPTY_OVERRIDES
}

function writeOverridesStorage(next: Record<string, number>) {
  if (typeof window === 'undefined') return
  try {
    if (Object.keys(next).length === 0) {
      window.localStorage.removeItem(LOCAL_STORAGE_KEY_OVERRIDES)
      cachedOverridesRaw = null
      cachedOverridesParsed = EMPTY_OVERRIDES
    } else {
      const raw = JSON.stringify(next)
      window.localStorage.setItem(LOCAL_STORAGE_KEY_OVERRIDES, raw)
      cachedOverridesRaw = raw
      cachedOverridesParsed = next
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
  const [activeTab, setActiveTab] = useState('taa')
  const [saaSubTab, setSaaSubTab] = useState<WorkspaceSubTab>('main')
  const [taaSubTab, setTaaSubTab] = useState<WorkspaceSubTab>('main')
  const [matrixSubTab, setMatrixSubTab] = useState<WorkspaceSubTab>('main')
  const [unitMode, setUnitMode] = useState<'won' | 'man'>('man')
  const [selectedSetIdsByDomain, setSelectedSetIdsByDomain] = useState<
    Partial<Record<ParameterDomain, number>>
  >({})

  const activeParamDomain: ParameterDomain =
    activeTab === 'ref'
      ? 'REF'
      : activeTab === 'saa'
      ? 'SAA'
      : activeTab === 'taa'
      ? 'TAA'
      : 'COMMON'

  const isViewingParams =
    activeTab === 'ref' ||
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
  const liabilities = liabilitiesRes?.liabilities ?? []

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

    const defaultSaaPreset = buildPeriodPreset('annual', currentYear)
    const defaultTaaPreset = buildPeriodPreset('quarterly', currentYear, currentQuarter)

    return {
      refWeights: operationalSummary.ref.weights9,
      refSourceLabel: operationalSummary.ref.periodLabel,
      saaWeights: operationalSummary.saa.weights9,
      taaWeights: operationalSummary.taa.weights9,
      ltcmaInputs: saaRow?.ltcma_inputs || activeBundle.ltcma,
      scorecard: taaRow?.taa_scorecard || defaultScorecard,
      corridorRule: saaRow?.corridor_rule || activeBundle.corridorRule,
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
  }, [allocationPolicies, activeBundle, operationalSummary, currentYear, currentQuarter])

  const [saaFormDraft, setSaaFormDraft] = useState<PeriodFormState | null>(null)
  const [taaFormDraft, setTaaFormDraft] = useState<PeriodFormState | null>(null)
  const [saaDraft, setSaaDraft] = useState<Weights9 | null>(null)
  const [taaDraft, setTaaDraft] = useState<Weights9 | null>(null)
  const [ltcmaDraft, setLtcmaDraft] = useState<LtcmaModelInputs | null>(null)
  const [scorecardDraft, setScorecardDraft] = useState<TaaScorecard4Axis | null>(null)
  const [isSaving, setIsSaving] = useState(false)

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

  // Load bound parameter model overrides when user edits a historical/future period bound to a specific SAA/TAA model
  const boundSaaId = saaForm.parameterSetId ?? undefined
  const boundTaaId = taaForm.parameterSetId ?? undefined
  const needsBoundBundle = Boolean(
    activeBundle &&
      ((boundSaaId && boundSaaId !== activeBundle.domainSets?.SAA?.id) ||
        (boundTaaId && boundTaaId !== activeBundle.domainSets?.TAA?.id))
  )

  const { data: boundBundle = null } = useQuery({
    queryKey: ['bound-parameter-bundle', boundSaaId ?? null, boundTaaId ?? null],
    queryFn: async () =>
      (await getParameterBundleForModels({
        SAA: boundSaaId,
        TAA: boundTaaId,
      })) as AllocationParameterBundle | null,
    enabled: needsBoundBundle,
  })

  const effectiveParams = (needsBoundBundle && boundBundle ? boundBundle : activeBundle) ?? activeBundle

  const corridorRule: CorridorRule =
    dbPolicyDefaults?.corridorRule ?? { max_abs_pct: 0, min_abs_pct: 0, relative_ratio: 0 }
  const saaWeights = saaDraft ?? dbPolicyDefaults?.saaWeights ?? createZeroWeights9()
  const taaWeights = taaDraft ?? dbPolicyDefaults?.taaWeights ?? createZeroWeights9()
  const ltcmaInputs = ltcmaDraft ?? dbPolicyDefaults?.ltcmaInputs ?? effectiveParams?.ltcma ?? null
  const scorecard: TaaScorecard4Axis =
    scorecardDraft ??
    dbPolicyDefaults?.scorecard ?? {
      regimeLabel: '',
      cycle: 0,
      inflationRates: 0,
      valuationFx: 0,
      policyEvent: 0,
    }

  // Resolve Ref matching selected SAA period midpoint
  const resolvedRefForSaaPeriod = useMemo(() => {
    if (!effectiveParams) return null
    const mid = midpointDate(saaForm.startDate, saaForm.endDate)
    return resolvePolicyForDate(
      mid,
      'REF',
      {
        policies: allocationPolicies,
        almConfig,
        refPolicy: effectiveParams.refPolicy,
        parameterSets,
      },
      'operational'
    )
  }, [effectiveParams, saaForm.startDate, saaForm.endDate, allocationPolicies, almConfig, parameterSets])

  const refWeights = resolvedRefForSaaPeriod?.weights9 ?? dbPolicyDefaults?.refWeights ?? createZeroWeights9()
  const refSourceLabel =
    resolvedRefForSaaPeriod?.periodLabel ?? dbPolicyDefaults?.refSourceLabel ?? '글라이드패스'

  // Resolve SAA matching selected TAA period midpoint
  const resolvedSaaForTaaPeriod = useMemo(() => {
    if (!effectiveParams) return null
    const mid = midpointDate(taaForm.startDate, taaForm.endDate)
    return resolvePolicyForDate(
      mid,
      'SAA',
      {
        policies: allocationPolicies,
        almConfig,
        refPolicy: effectiveParams.refPolicy,
        parameterSets,
      },
      'operational'
    )
  }, [effectiveParams, taaForm.startDate, taaForm.endDate, allocationPolicies, almConfig, parameterSets])

  const taaBaselineSaaWeights =
    resolvedSaaForTaaPeriod?.policyId && resolvedSaaForTaaPeriod.policyId === saaForm.id
      ? saaWeights
      : resolvedSaaForTaaPeriod?.weights9 ?? saaWeights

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
        toast.info(`[${pol.period_label}] Ref 기간 스냅샷 (표 확인·삭제 가능)`)
      }
    },
    [activeBundle]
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
      setLtcmaDraft(effectiveParams?.ltcma ?? null)
      toast.info(`${preset.periodLabel} 신규 SAA 기간 초안을 열었습니다.`)
    },
    [currentYear, activeBundle, operationalSummary, saaWeights, effectiveParams]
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

  const handleSaveSaaPolicy = async () => {
    if (!effectiveParams) {
      toast.error('활성화된 모델 파라미터 세트가 없어 저장할 수 없습니다.')
      return
    }
    const saaSum = sumWeights9(saaWeights)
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
        saaWeights.만기보유채권 + saaWeights.현금성자산 + 0.01 < nonPensionDebtFloorPct
      ) {
        toast.error(
          `[저장 차단] SAA 만기보유채권+현금성 합계(${(
            saaWeights.만기보유채권 + saaWeights.현금성자산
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
        parameterSetId: saaForm.parameterSetId ?? effectiveParams.domainSets.SAA.id,
        weights9: saaWeights,
        corridorRule,
        betaEqMap: effectiveParams.betaEqMap,
        ltcmaInputs: ltcmaInputs ?? effectiveParams.ltcma,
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
    if (!effectiveParams) {
      toast.error('활성화된 모델 파라미터 세트가 없어 저장할 수 없습니다.')
      return
    }
    const taaSum = sumWeights9(taaWeights)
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
        taaWeights.만기보유채권 + taaWeights.현금성자산 + 0.01 < nonPensionDebtFloorPct
      ) {
        toast.error(
          `[저장 차단] TAA 만기보유채권+현금성 합계(${(
            taaWeights.만기보유채권 + taaWeights.현금성자산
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
        parameterSetId: taaForm.parameterSetId ?? effectiveParams.domainSets.TAA.id,
        weights9: taaWeights,
        corridorRule,
        betaEqMap: effectiveParams.betaEqMap,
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

  const handleSaveRefOverride = async (form: PeriodFormState) => {
    if (!activeBundle) return
    setIsSaving(true)
    const toastId = 'save-ref-policy'
    toast.loading(`[${form.periodLabel}] Ref 기간 스냅샷 저장 중...`, { id: toastId })
    try {
      const refSetId = form.parameterSetId ?? activeBundle.domainSets.REF.id
      const refBundle =
        refSetId && refSetId !== activeBundle.domainSets.REF.id
          ? await getParameterBundleForModels({ REF: refSetId })
          : activeBundle
      const weights = buildRefWeightsFromPolicy((refBundle ?? activeBundle).refPolicy)
      await upsertAllocationPolicy({
        id: form.id,
        policyType: 'REF',
        startDate: form.startDate,
        endDate: form.endDate,
        periodLabel: form.periodLabel,
        parameterSetId: refSetId,
        weights9: weights,
        corridorRule,
        betaEqMap: activeBundle.betaEqMap,
        rationale: form.rationale,
        mirrorAlloTable: false,
      })
      toast.success(`[${form.periodLabel}] Ref 기간 스냅샷이 저장되었습니다.`, { id: toastId })
      await queryClient.invalidateQueries({ queryKey: ['allocation-policies'] })
    } catch (err: unknown) {
      toast.error(`Ref 저장 오류: ${err instanceof Error ? err.message : '실패'}`, { id: toastId })
    } finally {
      setIsSaving(false)
    }
  }

  const handleDeletePolicy = async (id: number) => {
    setIsSaving(true)
    try {
      await deleteAllocationPolicy(id)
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

  // 4. Matrix & Solver state
  const [matrixStrategy, setMatrixStrategy] = useState<'TAA' | 'SAA'>('TAA')
  const [solverMode, setSolverMode] = useState<'no_sell' | 'tax_min_full'>('tax_min_full')
  const matrixOverrides = useSyncExternalStore(
    subscribeOverrides,
    getOverridesSnapshot,
    getOverridesServerSnapshot
  )
  const [lastSolverResult, setLastSolverResult] = useState<AccountLocationResult | null>(null)

  const updateMatrixOverride = (key: string, val: number, currentVal: number) => {
    const next = { ...matrixOverrides }
    if (Math.round(val) === Math.round(currentVal)) delete next[key]
    else next[key] = val
    writeOverridesStorage(next)
  }

  const handleResetMatrix = () => {
    if (!confirm('모든 셀의 조정 내역을 지우고 현재 보유현황으로 초기화하시겠습니까?')) return
    writeOverridesStorage(EMPTY_OVERRIDES)
    setLastSolverResult(null)
    toast.success('매트릭스가 현재 보유현황으로 초기화되었습니다.')
  }

  const handleRunAutoSolve = () => {
    if (!activeBundle) {
      toast.error('활성화된 모델 파라미터 세트가 없습니다. [1. Ref·공통] 또는 각 탭 파라미터를 확인하세요.')
      return
    }
    const target9 =
      matrixStrategy === 'TAA'
        ? (operationalSummary?.taa.weights9 ?? taaWeights)
        : (operationalSummary?.saa.weights9 ?? saaWeights)
    const result = solveAccountLocation({
      accountAllocation: accountAllo,
      holdings,
      targetWeights9: target9,
      expectedInflowKrw: expectedInflow,
      mode: solverMode,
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
      params: activeBundle,
    })

    writeOverridesStorage(result.matrixOverrides)
    setLastSolverResult(result)
    toast.success(
      `${solverMode === 'no_sell' ? '무매도 단방향' : '절세 우선'} 자동배정 초안 생성 완료 (매수 ${Math.round(
        result.totalBuyKrw / 10_000
      ).toLocaleString()}만 / 매도 ${Math.round(
        result.totalSellKrw / 10_000
      ).toLocaleString()}만 · 이체 ${result.transferPlan.length}건)`
    )
  }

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
      {/* 상단 ALM · TPA 통합 거버넌스 배너 */}
      {activeBundle && (
        <AlmTpaBanner
          currentTotalEval={currentTotalEval}
          almConfig={almConfig}
          liabilities={liabilities}
          currentWeights={currentWeights}
          saaWeights={operationalSummary?.saa.weights9 ?? saaWeights}
          taaWeights={operationalSummary?.taa.weights9 ?? taaWeights}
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
          activeParams={activeBundle}
          activePeriodSummary={
            operationalSummary
              ? {
                  refLabel: operationalSummary.ref.periodLabel,
                  saaLabel: operationalSummary.saa.periodLabel,
                  taaLabel: operationalSummary.taa.periodLabel,
                }
              : undefined
          }
        />
      )}

      {/* 상단 고정 Ref 기준 포트폴리오 & 계층별 TPA 리스크 프로필 비교 */}
      {effectiveParams && ltcmaInputs && (
        <PinnedRefAndRiskProfileSection
          currentWeights={effectiveWeightsForStrategy}
          refWeights={refWeights}
          refSourceLabel={refSourceLabel}
          saaWeights={saaWeights}
          taaWeights={taaWeights}
          ltcmaInputs={ltcmaInputs}
          activeParams={effectiveParams}
          parameterSets={parameterSets}
          onSaveRefOverride={handleSaveRefOverride}
          isSaving={isSaving}
        />
      )}

      {/* 오늘 날짜 기준 미등록 기간 (Carry-forward) 경고 배너 */}
      {!isViewingParams &&
        operationalSummary &&
        (operationalSummary.hasUnregisteredSaa || operationalSummary.hasUnregisteredTaa) && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-amber-950/40 border border-amber-500/40 text-xs text-amber-200">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>
                오늘({todayStr}) 기준{' '}
                {operationalSummary.hasUnregisteredSaa ? `${currentYear}년 SAA ` : ''}
                {operationalSummary.hasUnregisteredSaa && operationalSummary.hasUnregisteredTaa ? '및 ' : ''}
                {operationalSummary.hasUnregisteredTaa ? `${currentYear}Q${currentQuarter} TAA ` : ''}
                정책이 미등록 상태라 직전 기간 정책을 이어쓰고 있습니다.
              </span>
            </div>
            <div className="flex items-center gap-2">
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
              onClick={() => setActiveTab('ref')}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
            >
              1. Ref·공통으로 이동
            </button>
          </CardBody>
        </Card>
      )}

      {/* 탭 1: 1층 Ref 기준 파라미터 (하위탭 없이 단독 표시) */}
      {activeTab === 'ref' && (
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

          {saaSubTab === 'main' && effectiveParams && dbPolicyDefaults && ltcmaInputs && (
            <SaaDesignerTab
              currentTotalEval={effectiveTotalEvalForStrategy}
              currentAmounts={effectiveAmountsForStrategy}
              currentWeights={effectiveWeightsForStrategy}
              carveOutSummary={carveOutSummaryProps}
              refWeights={refWeights}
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
              alloRows={alloRows}
              unitMode={unitMode}
              isSaving={isSaving}
              activeParams={effectiveParams}
              onGoToParameters={() => setSaaSubTab('params')}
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

          {taaSubTab === 'main' && effectiveParams && dbPolicyDefaults && ltcmaInputs && (
            <TaaScorecardTab
              currentTotalEval={effectiveTotalEvalForStrategy}
              currentAmounts={effectiveAmountsForStrategy}
              currentWeights={effectiveWeightsForStrategy}
              carveOutSummary={carveOutSummaryProps}
              refWeights={refWeights}
              saaWeights={taaBaselineSaaWeights}
              matchedSaaLabel={resolvedSaaForTaaPeriod?.periodLabel ?? 'SAA'}
              taaWeights={taaWeights}
              setTaaWeights={setTaaWeights}
              scorecard={scorecard}
              setScorecard={setScorecard}
              corridorRule={corridorRule}
              ltcmaInputs={ltcmaInputs}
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
                setSaaFormDraft(null)
                setTaaFormDraft(null)
                setSaaDraft(null)
                setTaaDraft(null)
                setLtcmaDraft(null)
                setScorecardDraft(null)
                toast.success('DB에 저장된 현행 기간 정책 비중으로 복원했습니다.')
              }}
              isSaving={isSaving}
              activeParams={effectiveParams}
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

          {matrixSubTab === 'main' && activeBundle && (
            <AccountMatrixTab
              accountAllo={accountAllo}
              currentTotalEval={currentTotalEval}
              targetTotalEval={targetTotalEval}
              expectedInflow={expectedInflow}
              setExpectedInflow={setExpectedInflow}
              cashflowSchedules={cashflowSchedules}
              currentAmounts={currentAmounts}
              saaWeights={operationalSummary?.saa.weights9 ?? saaWeights}
              taaWeights={operationalSummary?.taa.weights9 ?? taaWeights}
              matrixStrategy={matrixStrategy}
              setMatrixStrategy={setMatrixStrategy}
              matrixOverrides={matrixOverrides}
              updateMatrixOverride={updateMatrixOverride}
              onResetMatrix={handleResetMatrix}
              solverMode={solverMode}
              setSolverMode={setSolverMode}
              onRunAutoSolve={handleRunAutoSolve}
              lastSolverResult={lastSolverResult}
              executionCount={executionAccountCount}
              onGoExecution={() => setActiveTab('execution')}
              maturityFloorKrw={mortgageFloorKrw}
              carveOutTargetKrw={bufferPolicy.carve_out_enabled ? targetBufferKrw : 0}
              finalMaturityDebtKrw={finalMaturityDebtKrw}
              glideAlphaPct={maturityTracker.weightedGlideAlphaPct}
              nearestMaturityMonths={nearestMaturityMonths}
              nonPensionKrwBufferBeforeKrw={nonPensionDebtBufferKrw}
              eligibleHtmByAccountSub={maturityTracker.eligibleHtmByAccountSub}
              ineligibleHtmByAccountSub={maturityTracker.ineligibleHtmByAccountSub}
              unitMode={unitMode}
              activeParams={activeBundle}
            />
          )}
        </div>
      )}

      {/* 탭 5: 허브 이체 & 매매 실행 요약 */}
      {activeTab === 'execution' && activeBundle && (
        <ExecutionSummaryTab
          accountAllo={accountAllo}
          holdings={holdings}
          strategyTags={strategyTags}
          riskFactors={riskFactors}
          assetFactorWeights={assetFactorWeights}
          matrixOverrides={matrixOverrides}
          expectedInflow={expectedInflow}
          lastSolverResult={lastSolverResult}
          onBackToMatrix={() => {
            setActiveTab('matrix')
            setMatrixSubTab('main')
          }}
          unitMode={unitMode}
          activeParams={activeBundle}
        />
      )}
    </div>
  )
}
