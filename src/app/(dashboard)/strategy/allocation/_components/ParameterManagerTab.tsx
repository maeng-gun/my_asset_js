'use client'

import { useMemo, useState } from 'react'
import { useAllocationUiStore } from '@/lib/stores/navigation-state'
import { Card, CardBody, CardHeader } from '@/components/ui/card'
import {
  AccountIpsRule,
  AlmConfigRow,
  CorridorRule,
  MAJOR_9_ASSETS,
  MAJOR_9_KEYS,
  Major9Key,
  computeEquityEqBeta,
  resolveGlidePathEquityPct,
} from '@/lib/engine/alm-tpa-types'
import {
  ALL_PARAMETER_DOMAINS,
  AllocationParameterBundle,
  BmAssetConfig,
  BmCurrency,
  DEFAULT_ASSET_BUY_ORDER,
  LatestAutoScorecard,
  MarketEstimationConfig,
  PARAMETER_DOMAIN_META,
  ParameterDomain,
  ParameterGroup,
  ParameterSetRow,
  ParameterSourceType,
  ParameterValueRow,
  RefreshSourceStatus,
  TaaIndicatorRule,
  buildRefWeightsFromPolicy,
  formatModelCode,
  getDomainForParam,
  makeProvenanceKey,
  normalizeAssetBuyOrder,
} from '@/lib/engine/parameter-types'
import { ALLOCATION_ACCOUNTS } from '@/lib/engine/types'
import {
  approveParameterSet,
  createManualProposedSet,
  deleteProposedParameterSet,
  updateParameterValues,
  ParameterValueUpdateItem,
} from '@/lib/actions/db'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  Info,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react'

export type ParameterSubTabKey = 'ref' | 'saa' | 'taa' | 'common'
type SubTabKey = ParameterSubTabKey

export function subTabToDomain(tab: ParameterSubTabKey): ParameterDomain {
  if (tab === 'ref') return 'REF'
  if (tab === 'saa') return 'SAA'
  if (tab === 'taa') return 'TAA'
  return 'COMMON'
}

interface ParameterManagerTabProps {
  parameterSets: ParameterSetRow[]
  selectedSetId: number | null
  setSelectedSetId: (id: number, domain?: ParameterDomain) => void
  selectedDetail: { set: ParameterSetRow; values: ParameterValueRow[] } | null
  activeBundle: AllocationParameterBundle | null
  almConfig?: AlmConfigRow | null
  onInvalidateParameters: () => Promise<void>
  subTab?: ParameterSubTabKey
  onSubTabChange?: (tab: ParameterSubTabKey) => void
  fixedDomain?: ParameterDomain
}

const SUB_TABS: Array<{ id: SubTabKey; domain: ParameterDomain; label: string; stepHint: string }> = [
  { id: 'ref', domain: 'REF', label: PARAMETER_DOMAIN_META.REF.label, stepHint: PARAMETER_DOMAIN_META.REF.description },
  { id: 'saa', domain: 'SAA', label: PARAMETER_DOMAIN_META.SAA.label, stepHint: PARAMETER_DOMAIN_META.SAA.description },
  { id: 'taa', domain: 'TAA', label: PARAMETER_DOMAIN_META.TAA.label, stepHint: PARAMETER_DOMAIN_META.TAA.description },
  { id: 'common', domain: 'COMMON', label: PARAMETER_DOMAIN_META.COMMON.label, stepHint: PARAMETER_DOMAIN_META.COMMON.description },
]

function getSubTabForParam(group: ParameterGroup, key: string): SubTabKey {
  const dom = getDomainForParam(group, key)
  if (dom === 'REF') return 'ref'
  if (dom === 'SAA') return 'saa'
  if (dom === 'TAA') return 'taa'
  return 'common'
}

const SOURCE_BADGE_CLASS: Record<ParameterSourceType, string> = {
  auto: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  manual: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  agent_research: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
  derived: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
}

const STATUS_BADGE_CLASS: Record<string, string> = {
  active: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  proposed: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  draft: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
  archived: 'bg-slate-700/40 text-slate-400 border-slate-600/40',
}

const CURRENCY_OPTIONS: BmCurrency[] = ['AUTO', 'KRW', 'USD', 'JPY', 'EUR']

function stableJson(v: unknown): string {
  return JSON.stringify(v)
}

function ProvenancePill({ row }: { row?: ParameterValueRow }) {
  if (!row) return null
  const badgeCls = SOURCE_BADGE_CLASS[row.source_type] || SOURCE_BADGE_CLASS.manual
  const tooltipLines = [
    `출처: ${row.source_type}`,
    row.calc_rule ? `산출 규칙: ${row.calc_rule}` : '',
    row.data_window ? `기준 윈도우: ${row.data_window}` : '',
    row.source_ref ? `원천: ${row.source_ref}` : '',
    row.auto_proposed_json !== null
      ? `자동 제안 원값: ${JSON.stringify(row.auto_proposed_json)}`
      : '',
  ]
    .filter(Boolean)
    .join('\n')

  return (
    <span
      title={tooltipLines}
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-mono cursor-help ${badgeCls}`}
    >
      {row.source_type}
      <Info className="w-2.5 h-2.5 opacity-80" />
    </span>
  )
}

export function ParameterManagerTab({
  parameterSets,
  selectedSetId,
  setSelectedSetId,
  selectedDetail,
  activeBundle,
  almConfig = null,
  onInvalidateParameters,
  subTab: controlledSubTab,
  onSubTabChange,
  fixedDomain,
}: ParameterManagerTabProps) {
  const [allocationUi, setAllocationUi] = useAllocationUiStore()
  const internalSubTab: SubTabKey = allocationUi.paramSubTab
  const setInternalSubTab = (tab: SubTabKey) => setAllocationUi({ paramSubTab: tab })
  const fixedSubTab: SubTabKey | undefined = fixedDomain
    ? fixedDomain === 'REF'
      ? 'ref'
      : fixedDomain === 'SAA'
      ? 'saa'
      : fixedDomain === 'TAA'
      ? 'taa'
      : 'common'
    : undefined
  const subTab = fixedSubTab ?? controlledSubTab ?? internalSubTab
  const setSubTab = onSubTabChange ?? setInternalSubTab
  const activeDomain = fixedDomain ?? subTabToDomain(subTab)
  const [draftsBySetId, setDraftsBySetId] = useState<
    Record<number, Record<string, ParameterValueUpdateItem>>
  >({})
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [isCloning, setIsCloning] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isApproving, setIsApproving] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [confirmApprove, setConfirmApprove] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [lastRefreshReport, setLastRefreshReport] = useState<RefreshSourceStatus[] | null>(null)
  const [listTextDrafts, setListTextDrafts] = useState<Record<string, string>>({})

  const domainSets = useMemo(
    () => parameterSets.filter((ps) => (ps.domain || 'COMMON') === activeDomain),
    [parameterSets, activeDomain]
  )
  const activeDomainSet = activeBundle?.domainSets?.[activeDomain] ?? null
  const currentSet = selectedDetail?.set ?? null
  const isEditable = currentSet?.status === 'proposed' || currentSet?.status === 'draft'
  const currentDrafts = useMemo(
    () => (currentSet ? draftsBySetId[currentSet.id] ?? {} : {}),
    [currentSet, draftsBySetId]
  )
  const pendingEditCount = Object.keys(currentDrafts).length

  const rowMap = useMemo(() => {
    const map = new Map<string, ParameterValueRow>()
    for (const r of selectedDetail?.values ?? []) {
      map.set(makeProvenanceKey(r.param_group, r.param_key, r.asset_scope), r)
    }
    return map
  }, [selectedDetail])

  const activeRowMap = useMemo(() => {
    const map = new Map<string, ParameterValueRow>()
    for (const r of activeBundle?.rawValues ?? []) {
      map.set(makeProvenanceKey(r.param_group, r.param_key, r.asset_scope), r)
    }
    return map
  }, [activeBundle])

  const getRow = (group: ParameterGroup, key: string, scope = '_GLOBAL') =>
    rowMap.get(makeProvenanceKey(group, key, scope))

  const getVal = <T,>(group: ParameterGroup, key: string, scope = '_GLOBAL'): T | undefined => {
    const pk = makeProvenanceKey(group, key, scope)
    if (pk in currentDrafts) return currentDrafts[pk].value_json as T
    return rowMap.get(pk)?.value_json as T | undefined
  }

  const getActiveVal = <T,>(group: ParameterGroup, key: string, scope = '_GLOBAL'): T | undefined =>
    activeRowMap.get(makeProvenanceKey(group, key, scope))?.value_json as T | undefined

  const isDiffFromActive = (group: ParameterGroup, key: string, scope = '_GLOBAL'): boolean => {
    if (!activeBundle || !currentSet || currentSet.id === activeDomainSet?.id) return false
    const pk = makeProvenanceKey(group, key, scope)
    const cur = getVal(group, key, scope)
    const act = activeRowMap.get(pk)?.value_json
    return stableJson(cur) !== stableJson(act)
  }

  const setVal = (
    group: ParameterGroup,
    key: string,
    scope: string,
    nextJson: unknown,
    sourceType?: ParameterSourceType
  ) => {
    if (!currentSet || !isEditable) return
    const pk = makeProvenanceKey(group, key, scope)
    const orig = rowMap.get(pk)
    const resolvedSource: ParameterSourceType =
      sourceType ??
      (orig?.auto_proposed_json !== null &&
      orig?.auto_proposed_json !== undefined &&
      stableJson(nextJson) === stableJson(orig.auto_proposed_json)
        ? 'auto'
        : 'manual')

    setDraftsBySetId((prev) => ({
      ...prev,
      [currentSet.id]: {
        ...(prev[currentSet.id] ?? {}),
        [pk]: {
          param_group: group,
          param_key: key,
          asset_scope: scope,
          value_json: nextJson,
          source_type: resolvedSource,
        },
      },
    }))
  }

  const { diffCountVsActive, subTabDiffCounts } = useMemo(() => {
    const emptyCounts: Record<SubTabKey, number> = {
      ref: 0,
      saa: 0,
      taa: 0,
      common: 0,
    }
    if (!activeBundle || !currentSet || currentSet.id === activeDomainSet?.id) {
      return { diffCountVsActive: 0, subTabDiffCounts: emptyCounts }
    }
    let count = 0
    const seenKeys = new Set<string>()
    for (const row of selectedDetail?.values ?? []) {
      const pk = makeProvenanceKey(row.param_group, row.param_key, row.asset_scope)
      seenKeys.add(pk)
      const val = pk in currentDrafts ? currentDrafts[pk].value_json : row.value_json
      const act = activeRowMap.get(pk)?.value_json
      if (stableJson(val) !== stableJson(act)) {
        count++
        const tab = getSubTabForParam(row.param_group, row.param_key)
        emptyCounts[tab]++
      }
    }
    for (const [pk, draft] of Object.entries(currentDrafts)) {
      if (seenKeys.has(pk)) continue
      const act = activeRowMap.get(pk)?.value_json
      if (stableJson(draft.value_json) !== stableJson(act)) {
        count++
        const tab = getSubTabForParam(draft.param_group, draft.param_key)
        emptyCounts[tab]++
      }
    }
    return { diffCountVsActive: count, subTabDiffCounts: emptyCounts }
  }, [activeBundle, currentSet, activeDomainSet, selectedDetail, currentDrafts, activeRowMap])

  const handleSaveDrafts = async (): Promise<boolean> => {
    if (!currentSet || !isEditable || pendingEditCount === 0) return true
    setIsSaving(true)
    try {
      await updateParameterValues(currentSet.id, Object.values(currentDrafts))
      setDraftsBySetId((prev) => {
        const next = { ...prev }
        delete next[currentSet.id]
        return next
      })
      setListTextDrafts({})
      await onInvalidateParameters()
      toast.success(`${pendingEditCount}개 파라미터 수정사항을 저장했습니다.`)
      return true
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '파라미터 저장 실패')
      return false
    } finally {
      setIsSaving(false)
    }
  }

  const handleMarketRefresh = async () => {
    const inPlaceTargetId = isEditable && currentSet ? currentSet.id : null
    setIsRefreshing(true)
    setConfirmApprove(false)
    setConfirmDelete(false)
    try {
      if (inPlaceTargetId !== null && pendingEditCount > 0) {
        const savedOk = await handleSaveDrafts()
        if (!savedOk) return
      }

      const resp = await fetch('/api/portfolio/parameters/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          inPlaceTargetId !== null
            ? { targetSetId: inPlaceTargetId, domain: activeDomain }
            : { domain: activeDomain }
        ),
      })
      const data = await resp.json()
      if (!resp.ok || !data.success) {
        throw new Error(data.error || '외부 시장변수 갱신 실패')
      }
      const sources = (data.refreshReport?.sources ?? data.sources ?? []) as RefreshSourceStatus[]
      setLastRefreshReport(sources)
      await onInvalidateParameters()
      const nextSetId = Number(data.proposedSetId ?? data.setId)
      if (Number.isFinite(nextSetId) && nextSetId > 0) {
        setSelectedSetId(nextSetId, activeDomain)
      }
      if (inPlaceTargetId !== null) {
        toast.success(
          `[${activeDomain}] 초안 기준 ${data.updatedKeys ?? 0}건을 재산출했습니다 (Active 대비 변경 ${data.diffCount ?? 0}건).`
        )
      } else {
        toast.success(
          `신규 제안 ${activeDomain} #${data.domainVersion ?? nextSetId} 생성 완료 (Active 대비 변경 ${data.diffCount ?? 0}건)`
        )
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '시장변수 자동 갱신 오류')
    } finally {
      setIsRefreshing(false)
    }
  }

  const handleManualClone = async () => {
    const baseId = currentSet?.id ?? activeDomainSet?.id
    if (!baseId) {
      toast.error(`복사할 ${activeDomain} 기준 파라미터 세트가 없습니다.`)
      return
    }
    setIsCloning(true)
    setConfirmApprove(false)
    setConfirmDelete(false)
    try {
      const today = new Date().toISOString().slice(0, 10)
      const baseCode = formatModelCode(currentSet ?? activeDomainSet)
      const newId = await createManualProposedSet(
        baseId,
        `${activeDomain} 수기 조정 초안 (${today}, ${baseCode} 기반)`,
        `${baseCode} (${currentSet?.version_label ?? 'active'}) 기반 ${activeDomain} 도메인 단독 편집`,
        activeDomain
      )
      await onInvalidateParameters()
      setSelectedSetId(newId, activeDomain)
      toast.success(`${activeDomain} 도메인 수기 편집 초안(#${newId})을 생성했습니다.`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '수기 초안 복사 실패')
    } finally {
      setIsCloning(false)
    }
  }

  const handleApproveSet = async () => {
    if (!currentSet || !isEditable) return
    setIsApproving(true)
    try {
      if (pendingEditCount > 0) {
        const ok = await handleSaveDrafts()
        if (!ok) return
      }
      await approveParameterSet(currentSet.id)
      setConfirmApprove(false)
      await onInvalidateParameters()
      toast.success(`파라미터 세트 '${currentSet.version_label}'이(가) Active로 승인 반영되었습니다.`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '승인 처리 실패')
    } finally {
      setIsApproving(false)
    }
  }

  const handleDeleteSet = async () => {
    if (!currentSet || !isEditable) return
    setIsDeleting(true)
    try {
      await deleteProposedParameterSet(currentSet.id)
      setDraftsBySetId((prev) => {
        const next = { ...prev }
        delete next[currentSet.id]
        return next
      })
      setConfirmDelete(false)
      await onInvalidateParameters()
      if (activeDomainSet?.id) {
        setSelectedSetId(activeDomainSet.id, activeDomain)
      }
      toast.success('제안 세트를 폐기했습니다.')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '제안 세트 폐기 실패')
    } finally {
      setIsDeleting(false)
    }
  }

  const corrMatrix = (getVal<number[][]>('covariance', 'corr_matrix') ?? []) as number[][]
  const corridorRule = getVal<CorridorRule>('corridor', 'corridor_rule')
  const dmEmRatio = getVal<{ dm: number; em: number }>('ref_policy', 'dm_em_split_ratio')
  const estRules = getVal<MarketEstimationConfig>('estimation_rules', 'market_estimation_config')
  const axisWeights = (getVal<number[]>('taa_sensitivity', 'axis_weights') ?? [0, 0, 0, 0]) as number[]
  const latestAutoScore = getVal<LatestAutoScorecard>('taa_rules', 'latest_auto_scorecard')
  const pensionSafeCodes = (getVal<string[]>('solver', 'pension_safe_codes') ?? []) as string[]

  const reportsToShow =
    lastRefreshReport && lastRefreshReport.length > 0
      ? lastRefreshReport
      : currentSet?.refresh_report?.sources ?? []

  return (
    <div className="space-y-6">
      {/* 상단 버전 & 외부 자동갱신 컨트롤 바 */}
      <Card className="border-slate-800 bg-slate-900/70">
        <CardBody className="p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400">
                <Database className="w-5 h-5" />
              </div>
              {fixedDomain ? (
                <div>
                  <div className="text-xs text-slate-400 font-medium">
                    {PARAMETER_DOMAIN_META[activeDomain].label}
                  </div>
                  {activeDomainSet ? (
                    <div className="flex flex-wrap items-center gap-1.5 mt-1">
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-mono border bg-emerald-500/25 text-emerald-200 border-emerald-400/50 font-bold">
                        {formatModelCode(activeDomainSet)} active
                      </span>
                    </div>
                  ) : (
                    <div className="text-sm font-bold text-rose-400 mt-0.5">
                      활성(active) 세트가 없습니다. 제안 세트를 선택해 승인하세요.
                    </div>
                  )}
                </div>
              ) : (
                <div>
                  <div className="text-xs text-slate-400 font-medium">
                    4도메인 독립 파라미터 모델 (현재 선택: {PARAMETER_DOMAIN_META[activeDomain].shortLabel})
                  </div>
                  {activeBundle ? (
                    <div className="flex flex-wrap items-center gap-1.5 mt-1">
                      {ALL_PARAMETER_DOMAINS.map((dom) => {
                        const dSet = activeBundle.domainSets?.[dom]
                        const isCur = dom === activeDomain
                        return (
                          <button
                            key={dom}
                            type="button"
                            onClick={() => {
                              setSubTab(
                                dom === 'REF'
                                  ? 'ref'
                                  : dom === 'SAA'
                                  ? 'saa'
                                  : dom === 'TAA'
                                  ? 'taa'
                                  : 'common'
                              )
                            }}
                            className={`px-2 py-0.5 rounded-full text-[11px] font-mono border transition cursor-pointer ${
                              isCur
                                ? 'bg-emerald-500/25 text-emerald-200 border-emerald-400/50 font-bold'
                                : 'bg-slate-950/60 text-slate-400 border-slate-800 hover:text-slate-200'
                            }`}
                          >
                            {formatModelCode(dSet)} active
                          </button>
                        )
                      })}
                      <span className="text-[11px] text-slate-400 font-mono ml-1">
                        · Ref {activeBundle.refPolicy.equityTotalPct}% (β_eq{' '}
                        {computeEquityEqBeta(activeBundle.refWeights, activeBundle.betaEqMap).toFixed(2)}%)
                      </span>
                    </div>
                  ) : (
                    <div className="text-sm font-bold text-rose-400 mt-0.5">
                      활성(active) 세트가 없습니다. 도메인별 제안 세트를 선택해 승인하세요.
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeDomain !== 'COMMON' && (
                <button
                  onClick={handleMarketRefresh}
                  disabled={isRefreshing || isSaving}
                  title={
                    isEditable && currentSet
                      ? '현재 초안의 Ref·BM·추정규칙 및 TAA 지표규칙을 자동 저장한 뒤 시장변수를 제자리 재산출합니다.'
                      : '현재 Active 세트를 기준으로 외부 시세를 조회해 새 Proposed 초안을 생성합니다.'
                  }
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white shadow-lg shadow-sky-950/40 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                  {isRefreshing
                    ? isEditable && currentSet
                      ? '현재 초안 기준 재산출 중...'
                      : '외부 데이터 추정 중...'
                    : isEditable && currentSet
                    ? '현재 초안 기준 재산출 (Yahoo·ECOS·FRED)'
                    : '시장변수 자동 갱신 (새 초안 생성)'}
                </button>
              )}

              <button
                onClick={handleManualClone}
                disabled={isCloning || domainSets.length === 0}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 disabled:opacity-50 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5 text-amber-400" />
                {activeDomain} 모델 초안 복사
              </button>
            </div>
          </div>

          {/* 버전 셀렉터 + Proposed 승인 바 */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-800/80">
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-xs text-slate-400 font-medium">
                {activeDomain} 모델 버전:
              </label>
              <select
                value={selectedSetId ?? ''}
                onChange={(e) => {
                  setSelectedSetId(Number(e.target.value), activeDomain)
                  setListTextDrafts({})
                  setConfirmApprove(false)
                  setConfirmDelete(false)
                }}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-1.5 text-xs text-slate-100 font-medium min-w-[280px]"
              >
                {domainSets.map((ps) => (
                  <option key={ps.id} value={ps.id}>
                    {formatModelCode(ps)} [{ps.status.toUpperCase()}] {ps.version_label} ({ps.as_of_date})
                  </option>
                ))}
              </select>

              {currentSet && (
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-mono border ${
                    STATUS_BADGE_CLASS[currentSet.status] || STATUS_BADGE_CLASS.archived
                  }`}
                >
                  {currentSet.status} · {currentSet.trigger_source}
                </span>
              )}

              {currentSet && activeDomainSet && currentSet.id !== activeDomainSet.id && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-amber-500/15 text-amber-300 border border-amber-500/30">
                  Active 대비 변경 {diffCountVsActive}개 항목
                </span>
              )}
            </div>

            {isEditable && currentSet ? (
              <div className="flex flex-wrap items-center gap-2">
                {pendingEditCount > 0 && (
                  <button
                    onClick={handleSaveDrafts}
                    disabled={isSaving}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-amber-600 hover:bg-amber-500 text-white disabled:opacity-50 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    변경사항 저장 ({pendingEditCount}건)
                  </button>
                )}

                {!confirmApprove ? (
                  <button
                    onClick={() => setConfirmApprove(true)}
                    disabled={isApproving}
                    className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg shadow-emerald-950/40 disabled:opacity-50 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" /> 승인하여 Active 반영
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5 bg-emerald-950/60 border border-emerald-500/40 rounded-xl px-2.5 py-1">
                    <span className="text-[11px] text-emerald-200">정말 Active로 전환할까요?</span>
                    <button
                      onClick={handleApproveSet}
                      disabled={isApproving}
                      className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer"
                    >
                      {isApproving ? '처리 중...' : '확정'}
                    </button>
                    <button
                      onClick={() => setConfirmApprove(false)}
                      className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[11px] cursor-pointer"
                    >
                      취소
                    </button>
                  </div>
                )}

                {!confirmDelete ? (
                  <button
                    onClick={() => setConfirmDelete(true)}
                    disabled={isDeleting}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs bg-rose-950/40 hover:bg-rose-900/50 text-rose-300 border border-rose-700/40 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> 제안 폐기
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5 bg-rose-950/60 border border-rose-500/40 rounded-xl px-2.5 py-1">
                    <button
                      onClick={handleDeleteSet}
                      disabled={isDeleting}
                      className="px-2 py-0.5 rounded bg-rose-600 text-white text-[11px] font-bold cursor-pointer"
                    >
                      폐기 확정
                    </button>
                    <button
                      onClick={() => setConfirmDelete(false)}
                      className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[11px] cursor-pointer"
                    >
                      취소
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-[11px] text-slate-400">
                읽기 전용 버전입니다. 수정하려면 <strong className="text-slate-200">[수기 초안 복사]</strong> 또는{' '}
                <strong className="text-sky-300">[시장변수 자동 갱신]</strong>을 실행하세요.
              </div>
            )}
          </div>

          {/* 외부 데이터 소스 상태 리포트 */}
          {reportsToShow.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-2">
              {reportsToShow.map((src) => (
                <div
                  key={src.source}
                  className={`p-2.5 rounded-xl border text-[11px] ${
                    src.status === 'OK'
                      ? 'bg-emerald-950/20 border-emerald-700/30 text-emerald-200'
                      : src.status === 'API_KEY_MISSING'
                      ? 'bg-amber-950/30 border-amber-700/40 text-amber-200'
                      : 'bg-rose-950/30 border-rose-700/40 text-rose-200'
                  }`}
                >
                  <div className="flex items-center justify-between font-bold font-mono uppercase">
                    <span>{src.source}</span>
                    <span>{src.status}</span>
                  </div>
                  <div className="mt-1 text-slate-300 truncate" title={src.message}>
                    {src.message}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardBody>
      </Card>

      {/* 4도메인 서브탭 네비게이션 (standalone 사용 시에만 표시) */}
      {!fixedDomain && (
        <div className="flex flex-wrap gap-2">
          {SUB_TABS.map((t) => {
            const diffCnt = subTabDiffCounts[t.id] ?? 0
            return (
              <button
                key={t.id}
                onClick={() => setSubTab(t.id)}
                title={t.stepHint}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                  subTab === t.id
                    ? 'bg-emerald-600/20 border-emerald-500/40 text-emerald-300'
                    : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                <span>{t.label}</span>
                {diffCnt > 0 && (
                  <span
                    title={`Active 대비 변경 ${diffCnt}건`}
                    className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-amber-500/25 text-amber-300 border border-amber-500/40 text-[10px] font-mono"
                  >
                    {diffCnt}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      )}

      {!selectedDetail ? (
        <Card>
          <CardBody className="p-8 text-center text-sm text-slate-400">
            조회할 {activeDomain} 파라미터 세트를 선택해 주세요.
          </CardBody>
        </Card>
      ) : (
        <>
          {/* SubTab 1: REF Domain (1층 레퍼런스 규칙 + 글라이드패스 연계) */}
          {subTab === 'ref' && (
            <div className="space-y-6">
              {almConfig && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-sky-950/30 border border-sky-700/40 text-xs text-sky-200">
                  <span>
                    글라이드패스(연령별 주식:채권 비율)는{' '}
                    <strong className="text-sky-300">[ALM · 유동성 &gt; 현금흐름 · ALM 설정]</strong>에서 관리되며, 현재 만{' '}
                    {new Date().getFullYear() - almConfig.birth_year}세 기준 자동 파생 주식 비중은{' '}
                    <strong className="font-mono text-emerald-300">
                      {resolveGlidePathEquityPct(new Date().getFullYear() - almConfig.birth_year, almConfig) ?? '-'}%
                    </strong>
                    입니다.
                  </span>
                </div>
              )}

              <Card>
                <CardHeader
                  title="1층 Ref 기준 포트폴리오 규칙 (ref_policy)"
                  subtitle="글라이드패스 기반 총 주식비중 + 선진/신흥 시가총액 분할 + 방어 기준 채권 자산군"
                />
                <CardBody className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  {(() => {
                    const eqRow = getRow('ref_policy', 'equity_total_pct')
                    const eqVal = Number(getVal<number>('ref_policy', 'equity_total_pct') ?? 0)
                    const eqAct = getActiveVal<number>('ref_policy', 'equity_total_pct')
                    const eqDiff = isDiffFromActive('ref_policy', 'equity_total_pct')
                    const dmEmRow = getRow('ref_policy', 'dm_em_split_ratio')
                    const dmEmAct = getActiveVal<{ dm: number; em: number }>(
                      'ref_policy',
                      'dm_em_split_ratio'
                    )
                    const dmEmDiff = isDiffFromActive('ref_policy', 'dm_em_split_ratio')
                    const bondRow = getRow('ref_policy', 'bond_asset_key')
                    const bondVal = String(getVal<string>('ref_policy', 'bond_asset_key') ?? '')
                    const bondAct = getActiveVal<string>('ref_policy', 'bond_asset_key')
                    const bondDiff = isDiffFromActive('ref_policy', 'bond_asset_key')

                    return (
                      <>
                        <div
                          className={`p-3 rounded-xl border ${
                            eqDiff
                              ? 'bg-amber-950/20 border-amber-500/40'
                              : 'bg-slate-950/60 border-slate-800'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 mb-1">
                            <span className="text-slate-400">기본 총 주식 비중(%)</span>
                            <ProvenancePill row={eqRow} />
                          </div>
                          <input
                            type="number"
                            step="0.5"
                            disabled={!isEditable}
                            value={eqVal}
                            onChange={(e) =>
                              setVal(
                                'ref_policy',
                                'equity_total_pct',
                                '_GLOBAL',
                                parseFloat(e.target.value) || 0
                              )
                            }
                            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono font-bold text-slate-100 disabled:opacity-60"
                          />
                          {eqDiff && eqAct !== undefined && (
                            <div className="text-[10px] text-amber-300 font-mono mt-1">
                              Active: {eqAct}
                            </div>
                          )}
                        </div>

                        <div
                          className={`p-3 rounded-xl border ${
                            dmEmDiff
                              ? 'bg-amber-950/20 border-amber-500/40'
                              : 'bg-slate-950/60 border-slate-800'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 mb-1">
                            <span className="text-slate-400">선진국 비중비</span>
                            <ProvenancePill row={dmEmRow} />
                          </div>
                          <input
                            type="number"
                            step="0.01"
                            disabled={!isEditable}
                            value={dmEmRatio?.dm ?? 0}
                            onChange={(e) =>
                              dmEmRatio &&
                              setVal('ref_policy', 'dm_em_split_ratio', '_GLOBAL', {
                                ...dmEmRatio,
                                dm: parseFloat(e.target.value) || 0,
                              })
                            }
                            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-slate-100 disabled:opacity-60"
                          />
                          {dmEmDiff && dmEmAct && (
                            <div className="text-[10px] text-amber-300 font-mono mt-1">
                              Active: {dmEmAct.dm}
                            </div>
                          )}
                        </div>

                        <div
                          className={`p-3 rounded-xl border ${
                            dmEmDiff
                              ? 'bg-amber-950/20 border-amber-500/40'
                              : 'bg-slate-950/60 border-slate-800'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 mb-1">
                            <span className="text-slate-400">신흥국 비중비</span>
                            <ProvenancePill row={dmEmRow} />
                          </div>
                          <input
                            type="number"
                            step="0.01"
                            disabled={!isEditable}
                            value={dmEmRatio?.em ?? 0}
                            onChange={(e) =>
                              dmEmRatio &&
                              setVal('ref_policy', 'dm_em_split_ratio', '_GLOBAL', {
                                ...dmEmRatio,
                                em: parseFloat(e.target.value) || 0,
                              })
                            }
                            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-slate-100 disabled:opacity-60"
                          />
                          {dmEmDiff && dmEmAct && (
                            <div className="text-[10px] text-amber-300 font-mono mt-1">
                              Active: {dmEmAct.em}
                            </div>
                          )}
                        </div>

                        <div
                          className={`p-3 rounded-xl border ${
                            bondDiff
                              ? 'bg-amber-950/20 border-amber-500/40'
                              : 'bg-slate-950/60 border-slate-800'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 mb-1">
                            <span className="text-slate-400">기준 채권 자산군</span>
                            <ProvenancePill row={bondRow} />
                          </div>
                          <select
                            disabled={!isEditable}
                            value={bondVal}
                            onChange={(e) =>
                              setVal('ref_policy', 'bond_asset_key', '_GLOBAL', e.target.value)
                            }
                            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 disabled:opacity-60"
                          >
                            {MAJOR_9_ASSETS.map((a) => (
                              <option key={a.key} value={a.key}>
                                {a.label}
                              </option>
                            ))}
                          </select>
                          {bondDiff && bondAct !== undefined && (
                            <div className="text-[10px] text-amber-300 font-mono mt-1">
                              Active: {bondAct}
                            </div>
                          )}
                        </div>
                      </>
                    )
                  })()}
                </CardBody>
              </Card>

              <Card>
                <CardHeader
                  title="무위험 금리 & 9대 자산군 주식등가 베타 (rates + beta_eq)"
                  subtitle="시장변수 자동갱신 시 ECOS CD91일물 세후 금리 및 Ref 합성주식(DM:EM) 대비 5Y 월간 OLS 회귀 β_eq가 자동 산출됩니다."
                />
                <CardBody className="space-y-4 text-xs">
                  <div className="flex flex-wrap items-end justify-between gap-4">
                    <div className="w-full max-w-xs">
                      {(() => {
                        const rRow = getRow('rates', 'risk_free_rate_pct')
                        const rVal = Number(getVal<number>('rates', 'risk_free_rate_pct') ?? 0)
                        const rAct = getActiveVal<number>('rates', 'risk_free_rate_pct')
                        const rDiff = isDiffFromActive('rates', 'risk_free_rate_pct')
                        return (
                          <div
                            className={`p-3 rounded-xl border ${
                              rDiff
                                ? 'bg-amber-950/20 border-amber-500/40'
                                : 'bg-slate-950/60 border-slate-800'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1 mb-1">
                              <span className="text-slate-400 font-medium">무위험수익률(%)</span>
                              <ProvenancePill row={rRow} />
                            </div>
                            <input
                              type="number"
                              step="0.01"
                              disabled={!isEditable}
                              value={rVal}
                              onChange={(e) =>
                                setVal('rates', 'risk_free_rate_pct', '_GLOBAL', parseFloat(e.target.value) || 0)
                              }
                              className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 font-mono font-bold text-slate-100 disabled:opacity-60"
                            />
                            {rDiff && rAct !== undefined && (
                              <div className="text-[10px] text-amber-300 font-mono mt-1">
                                Active: {rAct}
                              </div>
                            )}
                          </div>
                        )
                      })()}
                    </div>

                    {(() => {
                      const eqTotal = Number(getVal<number>('ref_policy', 'equity_total_pct') ?? 75)
                      const dmRaw = Number(dmEmRatio?.dm ?? 0.9)
                      const emRaw = Number(dmEmRatio?.em ?? 0.1)
                      const rSum = dmRaw + emRaw
                      const normDm = rSum > 0 ? dmRaw / rSum : 1
                      const normEm = rSum > 0 ? emRaw / rSum : 0
                      const bondKey = (String(getVal<string>('ref_policy', 'bond_asset_key') || '시장형채권') as Major9Key)
                      const betaDm = Number(getVal<number>('beta_eq', 'beta_eq', '선진국주식') ?? 0)
                      const betaEm = Number(getVal<number>('beta_eq', 'beta_eq', '신흥국주식') ?? 0)
                      const sleeveBeta = normDm * betaDm + normEm * betaEm
                      const betaMapDraft = Object.fromEntries(
                        MAJOR_9_KEYS.map((k) => [k, Number(getVal<number>('beta_eq', 'beta_eq', k) ?? 0)])
                      ) as Record<Major9Key, number>
                      const draftRefWeights = buildRefWeightsFromPolicy({
                        equityTotalPct: eqTotal,
                        dmEmSplitRatio: { dm: dmRaw, em: emRaw },
                        bondAssetKey: bondKey,
                      })
                      const refTotalBeta = computeEquityEqBeta(draftRefWeights, betaMapDraft)
                      const isConsistent = Math.abs(sleeveBeta - 1.0) <= 0.015
                      return (
                        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                          <span
                            className={`px-2.5 py-1.5 rounded-xl border ${
                              isConsistent
                                ? 'bg-emerald-950/40 text-emerald-300 border-emerald-700/40'
                                : 'bg-amber-950/40 text-amber-300 border-amber-600/40'
                            }`}
                          >
                            Ref 주식 슬리브 가중 β ({(normDm * 100).toFixed(1)}:{(normEm * 100).toFixed(1)}):{' '}
                            <strong>{sleeveBeta.toFixed(3)}</strong>{' '}
                            {isConsistent ? '· 정합 (1.00)' : '· 1.00 이탈 (재산출 권장)'}
                          </span>
                          <span className="px-2.5 py-1.5 rounded-xl bg-sky-950/40 text-sky-300 border border-sky-700/40">
                            Ref 전체 실측 β_eq (SAA·TAA 기준선): <strong>{refTotalBeta.toFixed(2)}%</strong>
                          </span>
                        </div>
                      )
                    })()}
                  </div>

                  <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-2.5">
                    {MAJOR_9_ASSETS.map((asset) => {
                      const k = asset.key
                      const bRow = getRow('beta_eq', 'beta_eq', k)
                      const bVal = Number(getVal<number>('beta_eq', 'beta_eq', k) ?? 0)
                      const bAct = getActiveVal<number>('beta_eq', 'beta_eq', k)
                      const bDiff = isDiffFromActive('beta_eq', 'beta_eq', k)
                      return (
                        <div
                          key={k}
                          className={`p-2.5 rounded-xl border ${
                            bDiff
                              ? 'bg-amber-950/20 border-amber-500/40'
                              : 'bg-slate-950/60 border-slate-800'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 mb-1">
                            <span className="text-[11px] text-slate-300 truncate">{asset.shortLabel}</span>
                            <ProvenancePill row={bRow} />
                          </div>
                          <input
                            type="number"
                            step="0.01"
                            disabled={!isEditable}
                            value={bVal}
                            onChange={(e) =>
                              setVal('beta_eq', 'beta_eq', k, parseFloat(e.target.value) || 0)
                            }
                            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-right text-slate-100 disabled:opacity-60"
                          />
                          {bDiff && bAct !== undefined && (
                            <div className="text-[10px] text-amber-300 font-mono mt-1">
                              Active: {bAct}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </CardBody>
              </Card>

              <Card>
                <CardHeader
                  title="9대 자산군 벤치마크(BM) 티커 & 자동 원화(KRW) 환산 설정"
                  subtitle="USD/JPY/EUR ETF(예: EEM, VNQ)로 변경해도 주간 변동성·월간 상관계수/β_eq·백테스트·성과귀속이 자동으로 KRW 환율(KRW=X)로 변환 계산됩니다."
                />
                <CardBody className="p-0 overflow-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 whitespace-nowrap">
                        <th className="py-2.5 px-3">자산군</th>
                        <th className="py-2.5 px-2">Primary Ticker</th>
                        <th className="py-2.5 px-2">Primary 통화</th>
                        <th className="py-2.5 px-2">Proxy Ticker (역사 보강)</th>
                        <th className="py-2.5 px-2">Proxy 통화</th>
                        <th className="py-2.5 px-2">변동성 모드</th>
                        <th className="py-2.5 px-2 text-right">HTM 스케일 / β캡</th>
                        <th className="py-2.5 px-3 text-center">출처</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {MAJOR_9_ASSETS.map((asset) => {
                        const k = asset.key
                        const cfg = getVal<BmAssetConfig>('benchmarks', 'bm_config', k)
                        const row = getRow('benchmarks', 'bm_config', k)
                        const diff = isDiffFromActive('benchmarks', 'bm_config', k)
                        if (!cfg) return null
                        return (
                          <tr
                            key={k}
                            className={diff ? 'bg-amber-950/20' : 'hover:bg-slate-800/30'}
                          >
                            <td className="py-2 px-3 font-semibold text-slate-200 whitespace-nowrap">
                              {asset.label}
                            </td>
                            <td className="py-1.5 px-2">
                              <input
                                type="text"
                                disabled={!isEditable}
                                value={cfg.primaryTicker}
                                onChange={(e) =>
                                  setVal('benchmarks', 'bm_config', k, {
                                    ...cfg,
                                    primaryTicker: e.target.value.trim(),
                                  })
                                }
                                className="w-28 bg-slate-950 border border-slate-700 rounded px-2 py-1 font-mono text-xs text-sky-300 disabled:opacity-60"
                              />
                            </td>
                            <td className="py-1.5 px-2">
                              <select
                                disabled={!isEditable}
                                value={cfg.primaryCurrency}
                                onChange={(e) =>
                                  setVal('benchmarks', 'bm_config', k, {
                                    ...cfg,
                                    primaryCurrency: e.target.value as BmCurrency,
                                  })
                                }
                                className="bg-slate-950 border border-slate-700 rounded px-2 py-1 font-mono text-xs text-slate-200 disabled:opacity-60"
                              >
                                {CURRENCY_OPTIONS.map((c) => (
                                  <option key={c} value={c}>
                                    {c}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="py-1.5 px-2">
                              <input
                                type="text"
                                disabled={!isEditable}
                                value={cfg.proxyTicker}
                                onChange={(e) =>
                                  setVal('benchmarks', 'bm_config', k, {
                                    ...cfg,
                                    proxyTicker: e.target.value.trim(),
                                  })
                                }
                                className="w-28 bg-slate-950 border border-slate-700 rounded px-2 py-1 font-mono text-xs text-slate-200 disabled:opacity-60"
                              />
                            </td>
                            <td className="py-1.5 px-2">
                              <select
                                disabled={!isEditable}
                                value={cfg.proxyCurrency}
                                onChange={(e) =>
                                  setVal('benchmarks', 'bm_config', k, {
                                    ...cfg,
                                    proxyCurrency: e.target.value as BmCurrency,
                                  })
                                }
                                className="bg-slate-950 border border-slate-700 rounded px-2 py-1 font-mono text-xs text-slate-200 disabled:opacity-60"
                              >
                                {CURRENCY_OPTIONS.map((c) => (
                                  <option key={c} value={c}>
                                    {c}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="py-1.5 px-2">
                              <select
                                disabled={!isEditable}
                                value={cfg.volMode}
                                onChange={(e) =>
                                  setVal('benchmarks', 'bm_config', k, {
                                    ...cfg,
                                    volMode: e.target.value as BmAssetConfig['volMode'],
                                  })
                                }
                                className="bg-slate-950 border border-slate-700 rounded px-2 py-1 font-mono text-xs text-slate-200 disabled:opacity-60"
                              >
                                <option value="market">market</option>
                                <option value="htm_bond">htm_bond</option>
                                <option value="cash">cash</option>
                              </select>
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono whitespace-nowrap">
                              {cfg.volMode === 'htm_bond' ? (
                                <div className="inline-flex items-center gap-1">
                                  <input
                                    type="number"
                                    step="0.05"
                                    disabled={!isEditable}
                                    title="HTM 변동성 축소 스케일 (htmVolScale)"
                                    value={cfg.htmVolScale ?? 0}
                                    onChange={(e) =>
                                      setVal('benchmarks', 'bm_config', k, {
                                        ...cfg,
                                        htmVolScale: parseFloat(e.target.value) || 0,
                                      })
                                    }
                                    className="w-14 bg-slate-950 border border-slate-700 rounded px-1.5 py-1 text-right text-slate-100 disabled:opacity-60"
                                  />
                                  <span className="text-slate-500">/</span>
                                  <input
                                    type="number"
                                    step="0.05"
                                    disabled={!isEditable}
                                    title="HTM β_eq 상한 (htmBetaCap)"
                                    value={cfg.htmBetaCap ?? 0}
                                    onChange={(e) =>
                                      setVal('benchmarks', 'bm_config', k, {
                                        ...cfg,
                                        htmBetaCap: parseFloat(e.target.value) || 0,
                                      })
                                    }
                                    className="w-14 bg-slate-950 border border-slate-700 rounded px-1.5 py-1 text-right text-slate-100 disabled:opacity-60"
                                  />
                                </div>
                              ) : (
                                <span className="text-slate-500">-</span>
                              )}
                            </td>
                            <td className="py-2 px-3 text-center">
                              <ProvenancePill row={row} />
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </CardBody>
              </Card>

              {estRules && (
                <Card>
                  <CardHeader
                    title="시장 추정 엔진 규칙 (estimation_rules.market_estimation_config)"
                    subtitle="외부 데이터 자동 갱신 시 변동성·상관·Ref 합성주식 베타·세율·커버리지 임계값 산출 공식"
                    action={
                      <ProvenancePill row={getRow('estimation_rules', 'market_estimation_config')} />
                    }
                  />
                  <CardBody className="space-y-5 text-xs">
                    <div className="space-y-2">
                      <div className="text-[11px] font-semibold text-slate-300">
                        ① 변동성 · 커버리지 규칙 (6개)
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                        {(
                          [
                            ['windowYears', '추정 윈도우(년)', '1'],
                            ['volSampleWeight', '5Y 표본 가중치', '0.05'],
                            ['volEwmaWeight', '1Y EWMA 가중치', '0.05'],
                            ['ewmaLambda', 'EWMA 감쇄(λ)', '0.01'],
                            ['ewmaWindowYears', 'EWMA 윈도우(년)', '0.5'],
                            ['minPrimaryCoverageRatio', '최소 커버리지 비율', '0.05'],
                          ] as const
                        ).map(([field, label, stepVal]) => {
                          const estDiff = isDiffFromActive(
                            'estimation_rules',
                            'market_estimation_config'
                          )
                          return (
                            <div
                              key={field}
                              className={`p-3 rounded-xl border ${
                                estDiff
                                  ? 'bg-amber-950/20 border-amber-500/40'
                                  : 'bg-slate-950/60 border-slate-800'
                              }`}
                            >
                              <div className="text-slate-400 mb-1">{label}</div>
                              <input
                                type="number"
                                step={stepVal}
                                disabled={!isEditable}
                                value={Number(estRules[field])}
                                onChange={(e) =>
                                  setVal('estimation_rules', 'market_estimation_config', '_GLOBAL', {
                                    ...estRules,
                                    [field]: parseFloat(e.target.value) || 0,
                                  })
                                }
                                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-slate-100 disabled:opacity-60"
                              />
                            </div>
                          )
                        })}
                      </div>
                    </div>

                    <div className="space-y-2 pt-3 border-t border-slate-800/70">
                      <div className="text-[11px] font-semibold text-slate-300">
                        ② 세율 · 채권/현금 변동성 경계 (3개)
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        {(
                          [
                            ['taxRateInterest', '이자소득 세율', '0.001'],
                            ['cashVolFloorPct', '현금성 변동성 하한(%)', '0.1'],
                            ['htmVolCapPct', '만기채 변동성 상한(%)', '0.1'],
                          ] as const
                        ).map(([field, label, stepVal]) => {
                          const estDiff = isDiffFromActive(
                            'estimation_rules',
                            'market_estimation_config'
                          )
                          return (
                            <div
                              key={field}
                              className={`p-3 rounded-xl border ${
                                estDiff
                                  ? 'bg-amber-950/20 border-amber-500/40'
                                  : 'bg-slate-950/60 border-slate-800'
                              }`}
                            >
                              <div className="text-slate-400 mb-1">{label}</div>
                              <input
                                type="number"
                                step={stepVal}
                                disabled={!isEditable}
                                value={Number(estRules[field])}
                                onChange={(e) =>
                                  setVal('estimation_rules', 'market_estimation_config', '_GLOBAL', {
                                    ...estRules,
                                    [field]: parseFloat(e.target.value) || 0,
                                  })
                                }
                                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-slate-100 disabled:opacity-60"
                              />
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  </CardBody>
                </Card>
              )}
            </div>
          )}

          {/* SubTab 2: SAA Domain (BL Global Params + LTCMA + 9x9 Correlation) */}
          {subTab === 'saa' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-sky-950/30 border border-sky-700/40 text-xs text-sky-200">
                <span>
                  전사 TPA 리스크 가드레일(TE·RC/W·위성·팩터 Cap)은{' '}
                  <strong className="text-sky-300">[성과 · 리스크 &gt; 리스크 X-Ray &gt; 리스크 파라미터 설정]</strong>
                  에서 통합 관리합니다.
                </span>
              </div>

              <Card>
                <CardHeader
                  title="SAA 전역 최적화 모수 · β_eq 한도 (ltcma + guardrails)"
                  subtitle="SAA 블랙리터만 균형/뷰 블렌딩 파라미터 및 SAA β_eq 허용 편차"
                />
                <CardBody className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                  {(
                    [
                      ['ltcma', 'horizon_years', '추정 시계(년)'],
                      ['ltcma', 'risk_aversion', '위험회피계수(λ)'],
                      ['ltcma', 'tau', 'BL Tau(τ)'],
                      ['ltcma', 'shrinkage_lambda', '수축계수(λ_cov)'],
                      ['guardrails', 'saa_beta_tol_pct', 'SAA β_eq 허용오차(±%p)'],
                    ] as const
                  ).map(([grp, key, label]) => {
                    const row = getRow(grp, key)
                    const val = Number(getVal<number>(grp, key) ?? 0)
                    const actVal = getActiveVal<number>(grp, key)
                    const diff = isDiffFromActive(grp, key)
                    return (
                      <div
                        key={`${grp}:${key}`}
                        className={`p-3 rounded-xl border ${
                          diff
                            ? 'bg-amber-950/20 border-amber-500/40'
                            : 'bg-slate-950/60 border-slate-800'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1 mb-1.5">
                          <span className="text-slate-400 font-medium">{label}</span>
                          <ProvenancePill row={row} />
                        </div>
                        <input
                          type="number"
                          step="0.01"
                          disabled={!isEditable}
                          value={val}
                          onChange={(e) => setVal(grp, key, '_GLOBAL', parseFloat(e.target.value) || 0)}
                          className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 font-mono font-bold text-slate-100 disabled:opacity-60"
                        />
                        {diff && actVal !== undefined && (
                          <div className="text-[10px] text-amber-300 font-mono mt-1">
                            Active: {actVal}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </CardBody>
              </Card>

              <Card>
                <CardHeader
                  title="9대 자산군 LTCMA 기대수익 · 변동성 · 제약범위"
                  subtitle="시장변수 자동갱신 시 변동성(5Y주간+EWMA) 및 만기채/현금 기대수익·현금 BL뷰가 자동 제안됩니다. (주식등가 β_eq는 4. 공통·실행 탭 참조)"
                />
                <CardBody className="p-0 overflow-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 whitespace-nowrap">
                        <th className="py-2.5 px-3">자산군</th>
                        <th className="py-2.5 px-2 text-right">기대수익(%)</th>
                        <th className="py-2.5 px-2 text-right">BL 뷰(%)</th>
                        <th className="py-2.5 px-2 text-right">연변동성(%)</th>
                        <th className="py-2.5 px-2 text-right">신뢰도</th>
                        <th className="py-2.5 px-2 text-right">하한(%)</th>
                        <th className="py-2.5 px-2 text-right">상한(%)</th>
                        <th className="py-2.5 px-2 text-right">참조 β_eq</th>
                        <th className="py-2.5 px-3 text-center">출처</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 font-mono whitespace-nowrap">
                      {MAJOR_9_ASSETS.map((asset) => {
                        const k = asset.key
                        const fields: Array<{
                          grp: ParameterGroup
                          key: string
                          step: string
                        }> = [
                          { grp: 'ltcma', key: 'expected_return_pct', step: '0.05' },
                          { grp: 'ltcma', key: 'bl_view_return_pct', step: '0.05' },
                          { grp: 'ltcma', key: 'volatility_pct', step: '0.1' },
                          { grp: 'ltcma', key: 'view_confidence', step: '0.05' },
                          { grp: 'ltcma', key: 'min_weight_pct', step: '0.5' },
                          { grp: 'ltcma', key: 'max_weight_pct', step: '0.5' },
                        ]
                        const volRow = getRow('ltcma', 'volatility_pct', k)
                        return (
                          <tr key={k} className="hover:bg-slate-800/30">
                            <td className="py-2 px-3 font-sans font-semibold text-slate-200">
                              <div className="flex items-center gap-2">
                                <span
                                  className="w-2 h-2 rounded-full"
                                  style={{ backgroundColor: asset.color }}
                                />
                                {asset.shortLabel}
                              </div>
                            </td>
                            {fields.map((f) => {
                              const v = Number(getVal<number>(f.grp, f.key, k) ?? 0)
                              const actV = getActiveVal<number>(f.grp, f.key, k)
                              const diff = isDiffFromActive(f.grp, f.key, k)
                              return (
                                <td key={f.key} className="py-1.5 px-1.5 text-right">
                                  <input
                                    type="number"
                                    step={f.step}
                                    disabled={!isEditable}
                                    value={v}
                                    onChange={(e) =>
                                      setVal(
                                        f.grp,
                                        f.key,
                                        k,
                                        parseFloat(e.target.value) || 0
                                      )
                                    }
                                    title={
                                      diff && actV !== undefined ? `Active: ${actV}` : undefined
                                    }
                                    className={`w-16 rounded px-1.5 py-1 text-right border text-xs ${
                                      diff
                                        ? 'bg-amber-950/30 border-amber-500/50 text-amber-200 font-bold'
                                        : 'bg-slate-950 border-slate-700 text-slate-100'
                                    } disabled:opacity-60`}
                                  />
                                </td>
                              )
                            })}
                            <td className="py-2 px-2 text-right text-slate-400">
                              {(activeBundle?.betaEqMap[k] ?? 0).toFixed(2)}
                            </td>
                            <td className="py-2 px-3 text-center">
                              <ProvenancePill row={volRow} />
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </CardBody>
              </Card>

              {/* 9x9 상관계수 행렬 */}
              <Card>
                <CardHeader
                  title="9×9 상관계수 행렬 (covariance.corr_matrix)"
                  subtitle="5년 월간 수익률 기반 Ledoit-Wolf 수축 상관계수 (KST-EST 시차 보정 · 대칭 자동 유지)"
                  action={<ProvenancePill row={getRow('covariance', 'corr_matrix')} />}
                />
                <CardBody className="p-0 overflow-auto">
                  <table className="w-full text-[11px] text-center border-collapse font-mono">
                    <thead>
                      <tr className="bg-slate-900 text-slate-400 border-b border-slate-800">
                        <th className="py-2 px-3 text-left">자산군</th>
                        {MAJOR_9_ASSETS.map((m) => (
                          <th key={m.key} className="py-2 px-1.5">
                            {m.shortLabel}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {MAJOR_9_ASSETS.map((rowAsset, i) => (
                        <tr key={rowAsset.key}>
                          <td className="py-1.5 px-3 text-left font-sans font-semibold text-slate-200 whitespace-nowrap">
                            {rowAsset.shortLabel}
                          </td>
                          {MAJOR_9_KEYS.map((colKey, j) => {
                            const val = Number(corrMatrix?.[i]?.[j] ?? (i === j ? 1 : 0))
                            return (
                              <td key={colKey} className="p-1">
                                <input
                                  type="number"
                                  step="0.01"
                                  min={-1}
                                  max={1}
                                  disabled={!isEditable || i === j}
                                  value={Number(val.toFixed(2))}
                                  onChange={(e) => {
                                    const num = Math.max(
                                      -1,
                                      Math.min(1, parseFloat(e.target.value) || 0)
                                    )
                                    const next = corrMatrix.map((row) => [...row])
                                    next[i][j] = Number(num.toFixed(4))
                                    next[j][i] = Number(num.toFixed(4))
                                    setVal('covariance', 'corr_matrix', '_GLOBAL', next)
                                  }}
                                  className={`w-14 text-center rounded py-1 border ${
                                    i === j
                                      ? 'bg-slate-900 border-slate-800 text-slate-500'
                                      : 'bg-slate-950 border-slate-700 text-slate-200'
                                  } disabled:opacity-60`}
                                />
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </CardBody>
              </Card>
            </div>
          )}

          {/* SubTab 4: TAA Limits, Axis Weights, Macro Rules, Sensitivity, Latest Scorecard */}
          {subTab === 'taa' && (
            <div className="space-y-6">
              <Card>
                <CardHeader
                  title="TAA 전술 한도 · Z-Score 윈도우 · 4축 가중치 · 틸트 스케일 (guardrails + taa_rules + taa_sensitivity)"
                  subtitle="SAA 대비 최대 허용 이탈 범위, Z-Score 산출 기간, 4축 전술 스코어 합산 가중치(합계 1.00 권장) 및 틸트 증폭 배수"
                />
                <CardBody className="space-y-5 text-xs">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {(
                      [
                        ['guardrails', 'taa_beta_tol_pct', 'TAA β_eq 허용오차(±%p)', '0.1'],
                        ['guardrails', 'taa_max_asset_tilt_pct', 'TAA 자산별 최대틸트(±%p)', '0.1'],
                        ['taa_rules', 'z_score_window_years', 'Z-Score 윈도우(년)', '1'],
                        ['taa_sensitivity', 'tilt_scale_multiplier', '틸트 스케일 배수', '0.1'],
                      ] as const
                    ).map(([grp, key, label, stepVal]) => {
                      const row = getRow(grp, key)
                      const val = Number(getVal<number>(grp, key) ?? 0)
                      const actVal = getActiveVal<number>(grp, key)
                      const diff = isDiffFromActive(grp, key)
                      return (
                        <div
                          key={`${grp}:${key}`}
                          className={`p-3 rounded-xl border ${
                            diff
                              ? 'bg-amber-950/20 border-amber-500/40'
                              : 'bg-slate-950/60 border-slate-800'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 mb-1">
                            <span className="text-slate-400">{label}</span>
                            <ProvenancePill row={row} />
                          </div>
                          <input
                            type="number"
                            step={stepVal}
                            disabled={!isEditable}
                            value={val}
                            onChange={(e) =>
                              setVal(grp, key, '_GLOBAL', parseFloat(e.target.value) || 0)
                            }
                            className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 font-mono font-bold text-slate-100 disabled:opacity-60"
                          />
                          {diff && actVal !== undefined && (
                            <div className="text-[10px] text-amber-300 font-mono mt-1">
                              Active: {actVal}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>

                  {(() => {
                    const axisWeightRow = getRow('taa_sensitivity', 'axis_weights')
                    const axisWeightAct = getActiveVal<number[]>('taa_sensitivity', 'axis_weights')
                    const axisWeightDiff = isDiffFromActive('taa_sensitivity', 'axis_weights')
                    const weightSum = axisWeights.reduce((acc, w) => acc + (Number(w) || 0), 0)
                    const sumValid = Math.abs(weightSum - 1) <= 0.01
                    return (
                      <div className="space-y-2 pt-3 border-t border-slate-800/70">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] font-semibold text-slate-300">
                              4축 스코어 가중치 (taa_sensitivity.axis_weights)
                            </span>
                            <ProvenancePill row={axisWeightRow} />
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-full font-mono text-[10px] border ${
                              sumValid
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                : 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                            }`}
                          >
                            합계: {weightSum.toFixed(2)} {sumValid ? '(정상)' : '(1.00 권장)'}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          {(
                            [
                              [0, '1축. 경기 사이클'],
                              [1, '2축. 물가 · 금리'],
                              [2, '3축. 밸류 · 환율'],
                              [3, '4축. 정책 · 이벤트'],
                            ] as const
                          ).map(([idx, axLabel]) => (
                            <div
                              key={idx}
                              className={`p-3 rounded-xl border ${
                                axisWeightDiff
                                  ? 'bg-amber-950/20 border-amber-500/40'
                                  : 'bg-slate-950/60 border-slate-800'
                              }`}
                            >
                              <div className="text-slate-400 mb-1">{axLabel}</div>
                              <input
                                type="number"
                                step="0.05"
                                min={0}
                                max={1}
                                disabled={!isEditable}
                                value={axisWeights[idx] ?? 0}
                                onChange={(e) => {
                                  const next = [...axisWeights]
                                  next[idx] = parseFloat(e.target.value) || 0
                                  setVal('taa_sensitivity', 'axis_weights', '_GLOBAL', next)
                                }}
                                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-slate-100 disabled:opacity-60"
                              />
                              {axisWeightDiff && axisWeightAct && (
                                <div className="text-[10px] text-amber-300 font-mono mt-1">
                                  Active: {axisWeightAct[idx]}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )
                  })()}
                </CardBody>
              </Card>

              <Card>
                <CardHeader
                  title="축별 매크로 지표 규칙 (taa_rules.axis_indicators)"
                  subtitle="FRED/ECOS/Yahoo 시리즈 ID, 변환방식(level/yoy), 가중치, 방향(+1/-1) 편집"
                />
                <CardBody className="space-y-4 text-xs">
                  {(
                    [
                      ['cycle', '1축. 경기 사이클'],
                      ['inflationRates', '2축. 물가 · 실질금리'],
                      ['valuationFx', '3축. 밸류에이션 · 환율'],
                      ['policyEvent', '4축. 정책 · 이벤트'],
                    ] as const
                  ).map(([axisKey, title]) => {
                    const rules = (getVal<TaaIndicatorRule[]>('taa_rules', 'axis_indicators', axisKey) ??
                      []) as TaaIndicatorRule[]
                    const axisRow = getRow('taa_rules', 'axis_indicators', axisKey)
                    const axisDiff = isDiffFromActive('taa_rules', 'axis_indicators', axisKey)
                    return (
                      <div key={axisKey} className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-200">{title}</span>
                          <ProvenancePill row={axisRow} />
                        </div>
                        {rules.length === 0 ? (
                          <div className="text-[11px] text-slate-500 px-3 py-2 rounded-lg bg-slate-950/60 border border-slate-800">
                            자동 매핑 시리즈 없음 (수기 점수 전용 축)
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            {rules.map((r, idx) => (
                              <div
                                key={r.id}
                                className={`grid grid-cols-12 gap-2 items-center p-2 rounded-xl border font-mono ${
                                  axisDiff
                                    ? 'bg-amber-950/20 border-amber-500/40'
                                    : 'bg-slate-950/60 border-slate-800'
                                }`}
                              >
                                <span
                                  className="col-span-12 sm:col-span-4 font-sans text-slate-200 truncate"
                                  title={r.label}
                                >
                                  {r.label}
                                </span>
                                <span className="col-span-3 sm:col-span-1 text-slate-400 uppercase text-[11px]">
                                  {r.source}
                                </span>
                                <input
                                  type="text"
                                  disabled={!isEditable}
                                  value={r.seriesId}
                                  title="외부 API 시리즈 ID"
                                  onChange={(e) => {
                                    const next = rules.map((item, j) =>
                                      j === idx ? { ...item, seriesId: e.target.value.trim() } : item
                                    )
                                    setVal('taa_rules', 'axis_indicators', axisKey, next)
                                  }}
                                  className="col-span-9 sm:col-span-3 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px] text-sky-300 disabled:opacity-60"
                                />
                                <select
                                  disabled={!isEditable}
                                  value={r.transform}
                                  title="변환 방식"
                                  onChange={(e) => {
                                    const next = rules.map((item, j) =>
                                      j === idx
                                        ? { ...item, transform: e.target.value as 'level' | 'yoy' }
                                        : item
                                    )
                                    setVal('taa_rules', 'axis_indicators', axisKey, next)
                                  }}
                                  className="col-span-4 sm:col-span-1 bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-[11px] text-slate-200 disabled:opacity-60"
                                >
                                  <option value="level">level</option>
                                  <option value="yoy">yoy</option>
                                </select>
                                <input
                                  type="number"
                                  step="0.05"
                                  disabled={!isEditable}
                                  value={r.weight}
                                  title="지표 가중치"
                                  onChange={(e) => {
                                    const next = rules.map((item, j) =>
                                      j === idx
                                        ? { ...item, weight: parseFloat(e.target.value) || 0 }
                                        : item
                                    )
                                    setVal('taa_rules', 'axis_indicators', axisKey, next)
                                  }}
                                  className="col-span-4 sm:col-span-2 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-right text-[11px] disabled:opacity-60"
                                />
                                <select
                                  disabled={!isEditable}
                                  value={r.direction}
                                  title="방향성 (+1 순방향 / -1 역방향)"
                                  onChange={(e) => {
                                    const dir = Number(e.target.value) >= 0 ? 1 : -1
                                    const next = rules.map((item, j) =>
                                      j === idx ? { ...item, direction: dir as 1 | -1 } : item
                                    )
                                    setVal('taa_rules', 'axis_indicators', axisKey, next)
                                  }}
                                  className="col-span-4 sm:col-span-1 bg-slate-900 border border-slate-700 rounded px-1 py-1 text-right text-[11px] text-slate-200 disabled:opacity-60"
                                >
                                  <option value={1}>+1</option>
                                  <option value={-1}>-1</option>
                                </select>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </CardBody>
              </Card>

              <Card>
                <CardHeader
                  title="자산군별 4축 민감도 행렬 (taa_sensitivity.axis_sensitivity)"
                  subtitle={`현재 적용 가중치 [${axisWeights.join(', ')}] · 틸트 스케일 ×${
                    getVal<number>('taa_sensitivity', 'tilt_scale_multiplier') ?? 0
                  }`}
                />
                <CardBody className="p-0 overflow-auto">
                  <table className="w-full text-xs font-mono border-collapse">
                    <thead>
                      <tr className="bg-slate-900 text-slate-400 border-b border-slate-800">
                        <th className="py-2 px-3 text-left font-sans">자산군</th>
                        <th className="py-2 px-2 text-right">경기(Cycle)</th>
                        <th className="py-2 px-2 text-right">물가·금리</th>
                        <th className="py-2 px-2 text-right">밸류·환율</th>
                        <th className="py-2 px-2 text-right">정책·이벤트</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {MAJOR_9_ASSETS.map((asset) => {
                        const sens = (getVal<number[]>(
                          'taa_sensitivity',
                          'axis_sensitivity',
                          asset.key
                        ) ?? [0, 0, 0, 0]) as number[]
                        const diff = isDiffFromActive(
                          'taa_sensitivity',
                          'axis_sensitivity',
                          asset.key
                        )
                        return (
                          <tr
                            key={asset.key}
                            className={diff ? 'bg-amber-950/20' : 'hover:bg-slate-800/30'}
                          >
                            <td className="py-1.5 px-3 font-sans font-semibold text-slate-200">
                              {asset.label}
                            </td>
                            {[0, 1, 2, 3].map((idx) => (
                              <td key={idx} className="py-1 px-2 text-right">
                                <input
                                  type="number"
                                  step="0.1"
                                  disabled={!isEditable}
                                  value={sens[idx] ?? 0}
                                  onChange={(e) => {
                                    const next = [...sens]
                                    next[idx] = parseFloat(e.target.value) || 0
                                    setVal('taa_sensitivity', 'axis_sensitivity', asset.key, next)
                                  }}
                                  className="w-16 bg-slate-950 border border-slate-700 rounded px-1.5 py-1 text-right disabled:opacity-60"
                                />
                              </td>
                            ))}
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </CardBody>
              </Card>

              {latestAutoScore && (
                <Card>
                  <CardHeader
                    title="최신 자동 산출 4축 TAA 스코어카드 (10Y Z-Score 결과)"
                    subtitle={`기준일: ${latestAutoScore.computedAt ?? '미실행'} — 탭 2 [TAA 확정]의 '자동 산출 제안값 불러오기' 원천`}
                    action={<ProvenancePill row={getRow('taa_rules', 'latest_auto_scorecard')} />}
                  />
                  <CardBody className="space-y-3 text-xs">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono">
                      {(
                        [
                          ['cycle', '1. 경기 사이클'],
                          ['inflationRates', '2. 물가 · 금리'],
                          ['valuationFx', '3. 밸류 · 환율'],
                          ['policyEvent', '4. 정책 · 수급'],
                        ] as const
                      ).map(([ax, label]) => (
                        <div key={ax} className="p-3 rounded-xl bg-slate-950/60 border border-slate-800">
                          <div className="font-sans text-slate-400 mb-1">{label}</div>
                          <div className="text-lg font-bold text-emerald-300">
                            {latestAutoScore[ax] !== null ? `${latestAutoScore[ax]}` : '수기'}
                          </div>
                        </div>
                      ))}
                    </div>
                    {latestAutoScore.details?.length > 0 && (
                      <div className="overflow-auto border border-slate-800 rounded-xl">
                        <table className="w-full text-[11px] font-mono">
                          <thead>
                            <tr className="bg-slate-900 text-slate-400 border-b border-slate-800">
                              <th className="py-2 px-3 text-left">지표</th>
                              <th className="py-2 px-2">출처/ID</th>
                              <th className="py-2 px-2">상태</th>
                              <th className="py-2 px-2 text-right">최신값</th>
                              <th className="py-2 px-2 text-right">Z-Score</th>
                              <th className="py-2 px-3 text-right">가중기여</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/60">
                            {latestAutoScore.details.map((d) => (
                              <tr key={`${d.axis}-${d.id}`}>
                                <td className="py-1.5 px-3 font-sans text-slate-200">{d.label}</td>
                                <td className="py-1.5 px-2 text-slate-400">
                                  {d.source}:{d.seriesId}
                                </td>
                                <td className="py-1.5 px-2 text-center">
                                  <span
                                    className={
                                      d.status === 'OK' ? 'text-emerald-400' : 'text-amber-400'
                                    }
                                  >
                                    {d.status}
                                  </span>
                                </td>
                                <td className="py-1.5 px-2 text-right">
                                  {d.latestValue?.toFixed(2) ?? '-'}
                                </td>
                                <td className="py-1.5 px-2 text-right">
                                  {d.zScore?.toFixed(2) ?? '-'}
                                </td>
                                <td className="py-1.5 px-3 text-right text-sky-300">
                                  {d.weightedContribution?.toFixed(3) ?? '-'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </CardBody>
                </Card>
              )}
            </div>
          )}

          {/* SubTab 4: Execution Domain (Corridor / 11-Account IPS / Solver) */}
          {subTab === 'common' && (
            <div className="space-y-6">
              {corridorRule && (
                <Card>
                  <CardHeader
                    title="비례형 리밸런싱 밴드 규칙 (corridor.corridor_rule)"
                    subtitle="Band = clamp(Target × relative_ratio, min_abs_pct, max_abs_pct)"
                    action={<ProvenancePill row={getRow('corridor', 'corridor_rule')} />}
                  />
                  <CardBody className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    {(() => {
                      const corAct = getActiveVal<CorridorRule>('corridor', 'corridor_rule')
                      const corDiff = isDiffFromActive('corridor', 'corridor_rule')
                      return (
                        [
                          ['relative_ratio', '상대비율 (0.25=25%)'],
                          ['min_abs_pct', '최소밴드 (%p)'],
                          ['max_abs_pct', '최대밴드 (%p)'],
                        ] as const
                      ).map(([field, label]) => (
                        <div
                          key={field}
                          className={`p-3 rounded-xl border ${
                            corDiff
                              ? 'bg-amber-950/20 border-amber-500/40'
                              : 'bg-slate-950/60 border-slate-800'
                          }`}
                        >
                          <div className="text-slate-400 mb-1">{label}</div>
                          <input
                            type="number"
                            step="0.05"
                            disabled={!isEditable}
                            value={corridorRule[field]}
                            onChange={(e) =>
                              setVal('corridor', 'corridor_rule', '_GLOBAL', {
                                ...corridorRule,
                                [field]: parseFloat(e.target.value) || 0,
                              })
                            }
                            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-slate-100 disabled:opacity-60"
                          />
                          {corDiff && corAct && (
                            <div className="text-[10px] text-amber-300 font-mono mt-1">
                              Active: {corAct[field]}
                            </div>
                          )}
                        </div>
                      ))
                    })()}
                  </CardBody>
                </Card>
              )}

              <Card>
                <CardHeader
                  title="11계좌별 IPS 규정 (account_ips.account_rule)"
                  subtitle="허용 자산군, 세율 페널티, 추가납입·인출 가능 여부, 위험자산 한도(70%) — 만기부채 버퍼 대상은 운용기록 > 구분항목 관리(비연금적격계좌)와 자동 연동됩니다"
                  action={
                    activeBundle && (
                      <span className="px-2.5 py-1 rounded-lg bg-emerald-950/50 border border-emerald-700/40 text-[11px] text-emerald-300">
                        비연금적격계좌 SSOT 연동: {activeBundle.nonPensionMortgageAccounts.join(' · ') || '없음'}
                      </span>
                    )
                  }
                />
                <CardBody className="p-0 overflow-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 whitespace-nowrap">
                        <th className="py-2.5 px-3">계좌</th>
                        <th className="py-2.5 px-2">명의 / Wrapper</th>
                        <th className="py-2.5 px-2 text-center">추가납입</th>
                        <th className="py-2.5 px-2 text-center">인출</th>
                        <th className="py-2.5 px-2 text-center">
                          <div>만기부채버퍼</div>
                          <div className="text-[9px] font-normal text-emerald-400">
                            구분항목 자동연동
                          </div>
                        </th>
                        <th className="py-2.5 px-2 text-right">위험자산한도</th>
                        <th className="py-2.5 px-2 text-right">매도세율</th>
                        <th className="py-2.5 px-3">허용 9대 자산군</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {(selectedDetail.values ?? [])
                        .filter(
                          (v) => v.param_group === 'account_ips' && v.param_key === 'account_rule'
                        )
                        .map((v) => {
                          const rule = getVal<AccountIpsRule>(
                            'account_ips',
                            'account_rule',
                            v.asset_scope
                          )
                          const diff = isDiffFromActive(
                            'account_ips',
                            'account_rule',
                            v.asset_scope
                          )
                          if (!rule) return null
                          return (
                            <tr
                              key={v.asset_scope}
                              className={diff ? 'bg-amber-950/20' : 'hover:bg-slate-800/30'}
                            >
                              <td className="py-2 px-3 font-semibold text-slate-200 whitespace-nowrap">
                                {rule.account}
                                {rule.isHub && (
                                  <span className="ml-1.5 px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 text-[10px]">
                                    HUB
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-2 text-slate-400 font-mono whitespace-nowrap">
                                {rule.owner} · {rule.taxWrapper}
                              </td>
                              <td className="py-2 px-2 text-center">
                                <input
                                  type="checkbox"
                                  disabled={!isEditable}
                                  checked={rule.allowNewContribution}
                                  onChange={(e) =>
                                    setVal('account_ips', 'account_rule', v.asset_scope, {
                                      ...rule,
                                      allowNewContribution: e.target.checked,
                                    })
                                  }
                                />
                              </td>
                              <td className="py-2 px-2 text-center">
                                <input
                                  type="checkbox"
                                  disabled={!isEditable}
                                  checked={rule.withdrawalAllowed}
                                  onChange={(e) =>
                                    setVal('account_ips', 'account_rule', v.asset_scope, {
                                      ...rule,
                                      withdrawalAllowed: e.target.checked,
                                    })
                                  }
                                />
                              </td>
                              <td className="py-2 px-2 text-center">
                                {(() => {
                                  const isLinked = activeBundle
                                    ? activeBundle.nonPensionMortgageAccounts.includes(rule.account)
                                    : Boolean(rule.includeInMaturityDebtBuffer)
                                  return (
                                    <span
                                      title="운용기록 > 구분항목 관리(비연금적격계좌)에서 자동 연동됩니다"
                                      className={`inline-block px-2 py-0.5 rounded text-[10px] font-semibold border ${
                                        isLinked
                                          ? 'bg-emerald-950/50 text-emerald-300 border-emerald-700/40'
                                          : 'bg-slate-900 text-slate-500 border-slate-800'
                                      }`}
                                    >
                                      {isLinked ? '연동(비연금적격)' : '제외'}
                                    </span>
                                  )
                                })()}
                              </td>
                              <td className="py-2 px-2 text-right font-mono">
                                {rule.riskyAssetLimit !== null
                                  ? `${(rule.riskyAssetLimit * 100).toFixed(0)}%`
                                  : '-'}
                              </td>
                              <td className="py-2 px-2 text-right font-mono">
                                {(rule.sellTaxPenalty * 100).toFixed(0)}%
                              </td>
                              <td className="py-2 px-3 text-[11px] text-slate-300">
                                {rule.allowedMajor9.join(', ')}
                              </td>
                            </tr>
                          )
                        })}
                    </tbody>
                  </table>
                </CardBody>
              </Card>

              <Card>
                <CardHeader
                  title="솔버 공통 설정 & 자산군별 계좌 매수 우선순위 (solver)"
                  subtitle="허브 현금 유보율, 최소 리밸런싱 단위, 연금 안전자산 코드, 9대 자산군 및 자산군별 계좌 매수 우선순위(순위칩 편집)"
                />
                <CardBody className="space-y-4 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {(() => {
                      const hubDiff = isDiffFromActive('solver', 'hub_cash_reserve_ratio')
                      const unitDiff = isDiffFromActive('solver', 'min_rebalance_unit_krw')
                      const safeDiff = isDiffFromActive('solver', 'pension_safe_codes')
                      const safeKey = 'solver:pension_safe_codes:_GLOBAL'
                      return (
                        <>
                          <div
                            className={`p-3 rounded-xl border ${
                              hubDiff
                                ? 'bg-amber-950/20 border-amber-500/40'
                                : 'bg-slate-950/60 border-slate-800'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1 mb-1">
                              <span className="text-slate-400">허브(한투) 현금 유보율</span>
                              <ProvenancePill row={getRow('solver', 'hub_cash_reserve_ratio')} />
                            </div>
                            <input
                              type="number"
                              step="0.05"
                              disabled={!isEditable}
                              value={Number(getVal<number>('solver', 'hub_cash_reserve_ratio') ?? 0)}
                              onChange={(e) =>
                                setVal(
                                  'solver',
                                  'hub_cash_reserve_ratio',
                                  '_GLOBAL',
                                  parseFloat(e.target.value) || 0
                                )
                              }
                              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-slate-100 disabled:opacity-60"
                            />
                          </div>

                          <div
                            className={`p-3 rounded-xl border ${
                              unitDiff
                                ? 'bg-amber-950/20 border-amber-500/40'
                                : 'bg-slate-950/60 border-slate-800'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1 mb-1">
                              <span className="text-slate-400">최소 리밸런싱 단위(원)</span>
                              <ProvenancePill row={getRow('solver', 'min_rebalance_unit_krw')} />
                            </div>
                            <input
                              type="number"
                              step="1000"
                              disabled={!isEditable}
                              value={Number(getVal<number>('solver', 'min_rebalance_unit_krw') ?? 0)}
                              onChange={(e) =>
                                setVal(
                                  'solver',
                                  'min_rebalance_unit_krw',
                                  '_GLOBAL',
                                  parseInt(e.target.value, 10) || 0
                                )
                              }
                              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-slate-100 disabled:opacity-60"
                            />
                          </div>

                          <div
                            className={`p-3 rounded-xl border ${
                              safeDiff
                                ? 'bg-amber-950/20 border-amber-500/40'
                                : 'bg-slate-950/60 border-slate-800'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1 mb-1">
                              <span className="text-slate-400">연금 안전자산 티커 코드 (쉼표 구분)</span>
                              <ProvenancePill row={getRow('solver', 'pension_safe_codes')} />
                            </div>
                            <input
                              type="text"
                              disabled={!isEditable}
                              value={listTextDrafts[safeKey] ?? pensionSafeCodes.join(', ')}
                              onChange={(e) => {
                                const raw = e.target.value
                                setListTextDrafts((prev) => ({ ...prev, [safeKey]: raw }))
                                setVal(
                                  'solver',
                                  'pension_safe_codes',
                                  '_GLOBAL',
                                  raw
                                    .split(',')
                                    .map((s) => s.trim())
                                    .filter(Boolean)
                                )
                              }}
                              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-slate-100 disabled:opacity-60"
                            />
                          </div>
                        </>
                      )
                    })()}
                  </div>

                  <div className="space-y-2.5 pt-3 border-t border-slate-800/70">
                    {(() => {
                      const rawBuyOrder = getVal<string[]>('solver', 'asset_buy_order')
                      const assetBuyOrder = normalizeAssetBuyOrder(rawBuyOrder)
                      const activeOrder = normalizeAssetBuyOrder(
                        getActiveVal<string[]>('solver', 'asset_buy_order')
                      )
                      const orderRow = getRow('solver', 'asset_buy_order')
                      const orderDiff =
                        Boolean(activeBundle && currentSet && currentSet.id !== activeDomainSet?.id) &&
                        stableJson(assetBuyOrder) !== stableJson(activeOrder)
                      const isDefaultOrder =
                        stableJson(assetBuyOrder) === stableJson(DEFAULT_ASSET_BUY_ORDER)

                      const moveAssetOrder = (idx: number, dir: -1 | 1) => {
                        const target = idx + dir
                        if (target < 0 || target >= assetBuyOrder.length) return
                        const next = [...assetBuyOrder]
                        const tmp = next[idx]
                        next[idx] = next[target]
                        next[target] = tmp
                        setVal('solver', 'asset_buy_order', '_GLOBAL', next, 'manual')
                      }

                      return (
                        <div
                          className={`p-3 rounded-xl border ${
                            orderDiff
                              ? 'bg-amber-950/20 border-amber-500/40'
                              : 'bg-slate-950/60 border-slate-800'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                            <div className="flex items-center gap-2">
                              <span className="text-[11px] font-semibold text-slate-200">
                                9대 자산군 계좌 매수 우선순위 (solver.asset_buy_order)
                              </span>
                              <ProvenancePill row={orderRow} />
                              {!orderRow && (
                                <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700">
                                  기본 순서 적용 중
                                </span>
                              )}
                            </div>
                            {isEditable && !isDefaultOrder && (
                              <button
                                type="button"
                                onClick={() =>
                                  setVal(
                                    'solver',
                                    'asset_buy_order',
                                    '_GLOBAL',
                                    [...DEFAULT_ASSET_BUY_ORDER],
                                    'manual'
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] border border-slate-700 cursor-pointer"
                              >
                                <RotateCcw className="w-2.5 h-2.5" />
                                기본 순서 복원
                              </button>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {assetBuyOrder.map((assetKey, idx) => {
                              const meta = MAJOR_9_ASSETS.find((m) => m.key === assetKey)
                              return (
                                <div
                                  key={assetKey}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900 border border-slate-700/80 text-[11px] text-slate-200"
                                >
                                  <span className="w-4 h-4 rounded-full bg-sky-500/20 text-sky-300 font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                                    {idx + 1}
                                  </span>
                                  <span
                                    className="w-2 h-2 rounded-full shrink-0"
                                    style={{ backgroundColor: meta?.color ?? '#64748b' }}
                                  />
                                  <span className="font-medium whitespace-nowrap">{assetKey}</span>
                                  {isEditable && (
                                    <span className="inline-flex items-center ml-0.5 border-l border-slate-700 pl-0.5">
                                      <button
                                        type="button"
                                        title="앞으로 이동"
                                        disabled={idx === 0}
                                        onClick={() => moveAssetOrder(idx, -1)}
                                        className="p-0.5 text-slate-400 hover:text-sky-300 disabled:opacity-25 cursor-pointer disabled:cursor-not-allowed"
                                      >
                                        <ChevronLeft className="w-3 h-3" />
                                      </button>
                                      <button
                                        type="button"
                                        title="뒤로 이동"
                                        disabled={idx === assetBuyOrder.length - 1}
                                        onClick={() => moveAssetOrder(idx, 1)}
                                        className="p-0.5 text-slate-400 hover:text-sky-300 disabled:opacity-25 cursor-pointer disabled:cursor-not-allowed"
                                      >
                                        <ChevronRight className="w-3 h-3" />
                                      </button>
                                    </span>
                                  )}
                                </div>
                              )
                            })}
                          </div>
                          <div className="mt-2 font-mono text-[10px] text-slate-400">
                            현금성자산 제외 8개 자산군 · ◀/▶ 버튼으로 매수 우선순위 재배치 ({assetBuyOrder.join(' → ')})
                          </div>
                        </div>
                      )
                    })()}
                  </div>

                  <div className="space-y-2 pt-3 border-t border-slate-800/70">
                    <div className="text-[11px] font-semibold text-slate-300">
                      자산군별 계좌 매수 우선순위 (solver.buy_priority)
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      {MAJOR_9_KEYS.map((k) => {
                        const list = (getVal<string[]>('solver', 'buy_priority', k) ?? []) as string[]
                        const row = getRow('solver', 'buy_priority', k)
                        const diff = isDiffFromActive('solver', 'buy_priority', k)
                        const missingAccounts = ALLOCATION_ACCOUNTS.filter(
                          (acct) => !list.includes(acct)
                        )
                        const moveAccount = (idx: number, dir: -1 | 1) => {
                          const target = idx + dir
                          if (target < 0 || target >= list.length) return
                          const next = [...list]
                          const tmp = next[idx]
                          next[idx] = next[target]
                          next[target] = tmp
                          setVal('solver', 'buy_priority', k, next, 'manual')
                        }
                        const removeAccount = (idx: number) => {
                          const next = list.filter((_, i) => i !== idx)
                          setVal('solver', 'buy_priority', k, next, 'manual')
                        }
                        const addAccount = (acct: string) => {
                          if (!acct || list.includes(acct)) return
                          setVal('solver', 'buy_priority', k, [...list, acct], 'manual')
                        }
                        const meta = MAJOR_9_ASSETS.find((m) => m.key === k)
                        return (
                          <div
                            key={k}
                            className={`p-3 rounded-xl border ${
                              diff
                                ? 'bg-amber-950/20 border-amber-500/40'
                                : 'bg-slate-950/60 border-slate-800'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1 mb-2">
                              <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
                                <span
                                  className="w-2 h-2 rounded-full shrink-0"
                                  style={{ backgroundColor: meta?.color ?? '#64748b' }}
                                />
                                {k}
                              </span>
                              <ProvenancePill row={row} />
                            </div>
                            <div className="flex flex-wrap gap-1.5 min-h-[28px]">
                              {list.length === 0 ? (
                                <span className="text-[10px] text-slate-500 italic">
                                  배정된 계좌 없음
                                </span>
                              ) : (
                                list.map((acct, idx) => (
                                  <div
                                    key={`${k}_${acct}`}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-slate-900 border border-slate-700/80 text-[10px] text-slate-200"
                                  >
                                    <span className="w-3.5 h-3.5 rounded-full bg-emerald-500/20 text-emerald-300 font-mono text-[9px] font-bold flex items-center justify-center shrink-0">
                                      {idx + 1}
                                    </span>
                                    <span className="font-medium whitespace-nowrap">{acct}</span>
                                    {isEditable && (
                                      <span className="inline-flex items-center border-l border-slate-700 pl-0.5">
                                        <button
                                          type="button"
                                          title="앞으로 이동"
                                          disabled={idx === 0}
                                          onClick={() => moveAccount(idx, -1)}
                                          className="p-0.5 text-slate-400 hover:text-sky-300 disabled:opacity-25 cursor-pointer disabled:cursor-not-allowed"
                                        >
                                          <ChevronLeft className="w-2.5 h-2.5" />
                                        </button>
                                        <button
                                          type="button"
                                          title="뒤로 이동"
                                          disabled={idx === list.length - 1}
                                          onClick={() => moveAccount(idx, 1)}
                                          className="p-0.5 text-slate-400 hover:text-sky-300 disabled:opacity-25 cursor-pointer disabled:cursor-not-allowed"
                                        >
                                          <ChevronRight className="w-2.5 h-2.5" />
                                        </button>
                                        <button
                                          type="button"
                                          title="목록에서 제거"
                                          onClick={() => removeAccount(idx)}
                                          className="p-0.5 text-slate-500 hover:text-rose-400 cursor-pointer"
                                        >
                                          <X className="w-2.5 h-2.5" />
                                        </button>
                                      </span>
                                    )}
                                  </div>
                                ))
                              )}
                            </div>
                            {isEditable && missingAccounts.length > 0 && (
                              <div className="mt-2">
                                <select
                                  value=""
                                  onChange={(e) => addAccount(e.target.value)}
                                  className="w-full bg-slate-900 border border-slate-700/80 rounded-md px-2 py-1 text-[10px] text-slate-300 focus:border-sky-500 outline-none"
                                >
                                  <option value="">+ 계좌 추가...</option>
                                  {missingAccounts.map((acct) => (
                                    <option key={acct} value={acct}>
                                      {acct}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}
                            {!isEditable && list.length > 0 && (
                              <div className="mt-1.5 font-mono text-[10px] text-slate-400 truncate">
                                {list.map((acct, i) => `${i + 1}. ${acct}`).join(' → ')}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                </CardBody>
              </Card>
            </div>
          )}
        </>
      )}

      {isEditable && pendingEditCount > 0 && (
        <div className="fixed bottom-4 right-6 z-40 flex items-center gap-3 px-4 py-2.5 rounded-2xl bg-amber-950/95 border border-amber-500/50 shadow-2xl text-xs text-amber-100">
          <AlertTriangle className="w-4 h-4 text-amber-400" />
          <span>저장되지 않은 파라미터 수정사항 {pendingEditCount}건</span>
          <button
            onClick={handleSaveDrafts}
            disabled={isSaving}
            className="flex items-center gap-1 px-3 py-1 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" /> 지금 저장
          </button>
        </div>
      )}

      {!isEditable && activeBundle && (
        <div className="flex items-center gap-2 text-[11px] text-slate-500">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
          현재 4도메인 Active 모델({ALL_PARAMETER_DOMAINS.map((d) => formatModelCode(activeBundle.domainSets?.[d])).join(' · ')})이 모든 엔진에 실시간 연결되어 있습니다.
        </div>
      )}
    </div>
  )
}
