'use client'

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Card, CardHeader, CardBody } from '@/components/ui/card'
import {
  getTickers,
  getCategories,
  getGroups,
  getLatestPortfolioSummary,
  getActiveParameterBundle,
  addTicker,
  updateTicker,
  deleteTicker,
  getAssetStrategyTags,
  upsertAssetStrategyTag,
  deleteAssetStrategyTag,
  getRiskFactors,
  getAssetFactorWeights,
  replaceAssetFactorWeights,
} from '@/lib/actions/db'
import { formatKRW } from '@/lib/utils'
import { toast } from 'sonner'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  PlusCircle,
  Trash2,
  Check,
  X,
  Tags,
  History,
  ChevronDown,
  ChevronRight,
  Lock,
  Sparkles,
  MessageSquarePlus,
  ExternalLink,
  AlertTriangle,
  Filter,
} from 'lucide-react'
import { format } from 'date-fns'
import { ACCOUNT_ORDER, type LatestPortfolioSummary } from '@/lib/engine/types'
import { createAssetMasterOrderComparator } from '@/lib/engine/valuation'
import type { AllocationParameterBundle } from '@/lib/engine/parameter-types'
import {
  AssetClassificationHistoryRow,
  isYearBoundaryDate,
} from '@/lib/engine/classification-resolver'
import {
  AssetFactorWeightRow,
  AssetStrategyTagRow,
  FACTOR_PILLAR_META,
  FactorPillarCode,
  FactorWeightDraft,
  RiskFactorRow,
  STANDARD_FACTOR_PRESETS,
  StrategyRole,
  classifyLeafToMajor9,
  formatPrimaryFactorSummary,
  validateMeceFactorWeights,
} from '@/lib/engine/alm-tpa-types'
import {
  getAssetClassificationHistory,
  getTickerTradeCounts,
  scheduleAssetClassificationChange,
  deleteScheduledClassificationChange,
} from '@/lib/actions/db'
import {
  useAssetSettingsStore,
  useAssetSettingsOnlyHeldStore,
  useAssetTagUiStore,
  resetAssetSettingsForm,
} from '@/lib/stores/navigation-state'
import { useAgent } from '@/contexts/AgentContext'
import { useRegisterAgentPageContext } from '@/hooks/useRegisterAgentPageContext'
import type { AssetStrategyTagDraftPayload } from '@/lib/agent/types'

const STRATEGY_TAG_DRAFT_STORAGE_KEY = 'myasset_strategy_tag_draft_v1'
const STRATEGY_TAG_DRAFT_EVENT = 'myasset-strategy-tag-draft'

function getKstTodayStrLocal(): string {
  const now = new Date()
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000)
  return kst.toISOString().slice(0, 10)
}

function getNextYearJan1(todayStr: string): string {
  const y = Number(todayStr.slice(0, 4)) || new Date().getFullYear()
  return `${y + 1}-01-01`
}

function formatYyMm(dateStr: string): string {
  if (!dateStr || dateStr.length < 7) return dateStr
  return `${dateStr.slice(2, 4)}.${dateStr.slice(5, 7)}`
}

export default function AssetSettingsPage() {
  const queryClient = useQueryClient()
  const { isAgentAvailable, launchModule, prefillPrompt } = useAgent()
  const [form, setAssetSettingsForm] = useAssetSettingsStore()
  const [onlyHeld, setOnlyHeld] = useAssetSettingsOnlyHeldStore()
  const [tagUi, setTagUi] = useAssetTagUiStore()
  const todayStr = useMemo(() => getKstTodayStrLocal(), [])
  const scdCardRef = useRef<HTMLDivElement | null>(null)
  const {
    tradeType,
    isEditing,
    editId,
    account,
    ticker,
    assName,
    commName,
    assClass,
    assClass1,
    assClass2,
    assCur,
    evalPrice,
    maturityDate,
  } = form

  // SCD Type 2 분류 이력·예약 상태 (기본 접힘 · sessionStorage 유지)
  const scdExpanded = tagUi.scdExpanded
  const setScdExpanded = (v: boolean | ((prev: boolean) => boolean)) =>
    setTagUi((prev) => ({
      ...prev,
      scdExpanded: typeof v === 'function' ? v(prev.scdExpanded) : v,
    }))
  const [scdTicker, setScdTicker] = useState('')
  const [scdEffectiveFrom, setScdEffectiveFrom] = useState(() => getNextYearJan1(getKstTodayStrLocal()))
  const [scdClass, setScdClass] = useState('')
  const [scdClass1, setScdClass1] = useState('')
  const [scdClass2, setScdClass2] = useState('')
  const [scdReason, setScdReason] = useState('')
  const [scdConfirmMidYear, setScdConfirmMidYear] = useState(false)

  // 비파괴 보조 태그 편집 상태 (asset_strategy_tags · sessionStorage 유지)
  const tagTicker = tagUi.tagTicker
  const setTagTicker = (v: string) => setTagUi({ tagTicker: v })
  const tagAssetName = tagUi.tagAssetName
  const setTagAssetName = (v: string) => setTagUi({ tagAssetName: v })
  const strategyRole = tagUi.strategyRole as StrategyRole
  const setStrategyRole = (v: StrategyRole) => setTagUi({ strategyRole: v })
  const factorCluster = tagUi.factorCluster
  const setFactorCluster = (v: string) => setTagUi({ factorCluster: v })
  const economicCurrency = tagUi.economicCurrency
  const setEconomicCurrency = (v: string) => setTagUi({ economicCurrency: v })
  const isPensionSafeOverride = tagUi.isPensionSafeOverride
  const setIsPensionSafeOverride = (v: boolean) => setTagUi({ isPensionSafeOverride: v })
  const equityBetaOverride = tagUi.equityBetaOverride
  const setEquityBetaOverride = (v: string) => setTagUi({ equityBetaOverride: v })
  const [draftSourceType, setDraftSourceType] = useState<'manual' | 'agent_research'>('manual')
  const [draftBanner, setDraftBanner] = useState<{
    tickerCode: string
    summaryNote: string | null
    sources: string[]
  } | null>(null)

  const setAccount = (val: string) => setAssetSettingsForm({ account: val })
  const setTicker = (val: string) => setAssetSettingsForm({ ticker: val })
  const setAssName = (val: string) => setAssetSettingsForm({ assName: val })
  const setCommName = (val: string) => setAssetSettingsForm({ commName: val })
  const setAssClass = (val: string) => setAssetSettingsForm({ assClass: val })
  const setAssClass1 = (val: string) => setAssetSettingsForm({ assClass1: val })
  const setAssClass2 = (val: string) => setAssetSettingsForm({ assClass2: val })
  const setAssCur = (val: string) => setAssetSettingsForm({ assCur: val })
  const setEvalPrice = (val: number) => setAssetSettingsForm({ evalPrice: val })
  const setMaturityDate = (val: string) => setAssetSettingsForm({ maturityDate: val })

  const { data: tickersData } = useQuery({
    queryKey: ['tickers-list'],
    queryFn: async () => await getTickers(),
  })

  const { data: categories } = useQuery({
    queryKey: ['categories-list'],
    queryFn: async () => await getCategories(),
  })

  const { data: groups } = useQuery({
    queryKey: ['groups-list'],
    queryFn: async () => await getGroups(),
  })

  const {
    data: portfolioSummary,
    isLoading: isSummaryLoading,
    isError: isSummaryError,
  } = useQuery({
    queryKey: ['latest-portfolio-summary'],
    queryFn: async () => (await getLatestPortfolioSummary()) as LatestPortfolioSummary | null,
  })

  const { data: activeBundle } = useQuery({
    queryKey: ['active-parameter-bundle'],
    queryFn: async () => (await getActiveParameterBundle()) as AllocationParameterBundle | null,
  })

  const { data: strategyTags = [] } = useQuery({
    queryKey: ['asset-strategy-tags'],
    queryFn: async () => await getAssetStrategyTags(),
  })

  const { data: riskFactors = [] } = useQuery({
    queryKey: ['risk-factors'],
    queryFn: async () => (await getRiskFactors(false)) as RiskFactorRow[],
  })

  const { data: assetFactorWeights = [] } = useQuery({
    queryKey: ['asset-factor-weights'],
    queryFn: async () => (await getAssetFactorWeights()) as AssetFactorWeightRow[],
  })

  const { data: classificationHistory = [] } = useQuery({
    queryKey: ['asset-classification-history'],
    queryFn: async () => (await getAssetClassificationHistory()) as AssetClassificationHistoryRow[],
  })

  const { data: tradeCounts = {} } = useQuery({
    queryKey: ['ticker-trade-counts'],
    queryFn: async () => (await getTickerTradeCounts()) as Record<string, number>,
  })

  const [factorDrafts, setFactorDrafts] = useState<FactorWeightDraft[]>([])

  const historyByTicker = useMemo(() => {
    const map = new Map<string, AssetClassificationHistoryRow[]>()
    for (const row of classificationHistory) {
      const code = String(row.ticker_code || '').trim()
      if (!code) continue
      const list = map.get(code) ?? []
      list.push(row)
      map.set(code, list)
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.effective_from.localeCompare(b.effective_from))
    }
    return map
  }, [classificationHistory])

  const futureTransitionByTicker = useMemo(() => {
    const map = new Map<string, AssetClassificationHistoryRow>()
    for (const [code, rows] of historyByTicker.entries()) {
      const next = rows.find((r) => r.effective_from > todayStr)
      if (next) map.set(code, next)
    }
    return map
  }, [historyByTicker, todayStr])

  const totalScheduledCount = futureTransitionByTicker.size
  const selectedTickerTradeCount = (ticker && tradeCounts[ticker.trim()]) || 0
  const isClassificationLocked = isEditing && selectedTickerTradeCount > 0
  const scdTargetTicker = (scdTicker || ticker || tagTicker).trim()
  const scdTargetHistory = useMemo(
    () => (scdTargetTicker ? historyByTicker.get(scdTargetTicker) ?? [] : []),
    [historyByTicker, scdTargetTicker]
  )
  const scdTargetNextTransition = scdTargetTicker ? futureTransitionByTicker.get(scdTargetTicker) ?? null : null
  const scdTargetTradeCount = (scdTargetTicker && tradeCounts[scdTargetTicker]) || 0
  const scdNeedsMidYearConfirm =
    scdTargetTradeCount > 0 && Boolean(scdEffectiveFrom) && !isYearBoundaryDate(scdEffectiveFrom)

  const factorMetaMap = useMemo(
    () => new Map(riskFactors.map((rf) => [rf.factor_code, rf])),
    [riskFactors]
  )

  const weightsByTicker = useMemo(() => {
    const m = new Map<string, AssetFactorWeightRow[]>()
    for (const w of assetFactorWeights) {
      const list = m.get(w.ticker_code) ?? []
      list.push(w)
      m.set(w.ticker_code, list)
    }
    return m
  }, [assetFactorWeights])

  const factorsByPillar = useMemo(() => {
    const groups: Record<FactorPillarCode, RiskFactorRow[]> = {
      tech_innovation: [],
      cyclical_economy: [],
      defensive_income: [],
      inflation_commodities: [],
      rates_credit_cash: [],
    }
    for (const rf of riskFactors) {
      if (groups[rf.pillar_code]) groups[rf.pillar_code].push(rf)
    }
    return groups
  }, [riskFactors])

  const factorValidation = useMemo(() => validateMeceFactorWeights(factorDrafts), [factorDrafts])

  const tagMap = useMemo(() => {
    const map = new Map<string, AssetStrategyTagRow>()
    for (const tag of strategyTags) {
      map.set(tag.ticker_code, tag)
    }
    return map
  }, [strategyTags])

  const applyStrategyTagDraft = useCallback(
    (raw: AssetStrategyTagDraftPayload | null | undefined) => {
      if (!raw || !raw.ticker_code) return
      const code = String(raw.ticker_code).trim()
      setTagTicker(code)
      if (raw.asset_name) setTagAssetName(String(raw.asset_name))
      if (raw.strategy_role === 'core' || raw.strategy_role === 'satellite' || raw.strategy_role === 'cash') {
        setStrategyRole(raw.strategy_role)
      }
      if (raw.economic_currency) setEconomicCurrency(String(raw.economic_currency).toUpperCase())
      setIsPensionSafeOverride(Boolean(raw.is_pension_safe_override))
      setEquityBetaOverride(
        raw.equity_beta_override !== null && raw.equity_beta_override !== undefined
          ? String(raw.equity_beta_override)
          : ''
      )
      if (Array.isArray(raw.factor_weights) && raw.factor_weights.length > 0) {
        setFactorDrafts(
          raw.factor_weights.map((w) => ({
            factor_code: String(w.factor_code),
            weight_pct: Number(w.weight_pct),
            rationale: w.rationale ?? '',
          }))
        )
      }
      setDraftSourceType('agent_research')
      setDraftBanner({
        tickerCode: code,
        summaryNote: raw.summary_note ?? null,
        sources: Array.isArray(raw.research_sources) ? raw.research_sources : [],
      })
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(STRATEGY_TAG_DRAFT_STORAGE_KEY)
      }
    },
    []
  )

  useEffect(() => {
    if (typeof window === 'undefined') return
    const loadStoredDraft = () => {
      try {
        const stored = window.localStorage.getItem(STRATEGY_TAG_DRAFT_STORAGE_KEY)
        if (!stored) return
        const parsed = JSON.parse(stored) as AssetStrategyTagDraftPayload
        applyStrategyTagDraft(parsed)
      } catch {
        window.localStorage.removeItem(STRATEGY_TAG_DRAFT_STORAGE_KEY)
      }
    }
    loadStoredDraft()

    const handleEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<AssetStrategyTagDraftPayload>).detail
      if (detail) {
        applyStrategyTagDraft(detail)
      } else {
        loadStoredDraft()
      }
    }
    window.addEventListener(STRATEGY_TAG_DRAFT_EVENT, handleEvent)
    return () => window.removeEventListener(STRATEGY_TAG_DRAFT_EVENT, handleEvent)
  }, [applyStrategyTagDraft])

  const selectedTickerRecord = useMemo(() => {
    const code = (tagTicker || ticker).trim()
    if (!code || !tickersData) return null
    return (
      (tickersData as Array<Record<string, unknown>>).find(
        (t) => String(t.종목코드 || '').trim() === code && (!account || String(t.계좌 || '') === account)
      ) ||
      (tickersData as Array<Record<string, unknown>>).find(
        (t) => String(t.종목코드 || '').trim() === code
      ) ||
      null
    )
  }, [tagTicker, ticker, tickersData, account])

  const heldKeySet = useMemo(() => {
    const keys = new Set<string>()
    for (const h of portfolioSummary?.t_comm2 || []) {
      const code = String(h.종목코드 || '').trim()
      if (!code || (Number(h.평가금액) || 0) <= 0) continue
      const acct = String(h.계좌 || '').trim()
      keys.add(`${acct}__${code}`)
    }
    return keys
  }, [portfolioSummary])

  const accountFilteredTickers = useMemo(() => {
    const all = tickersData ? (tickersData as Array<Record<string, unknown>>) : []
    const acctFilter = account.trim()
    if (!acctFilter) return all
    return all.filter((t) => String(t.계좌 || '').trim() === acctFilter)
  }, [tickersData, account])

  const displayedTickers = useMemo(() => {
    let list = [...accountFilteredTickers]
    if (onlyHeld && portfolioSummary && !isSummaryError) {
      list = list.filter((t) =>
        heldKeySet.has(`${String(t.계좌 || '').trim()}__${String(t.종목코드 || '').trim()}`)
      )
    }
    const groupOrderSource =
      groups && groups.length > 0 ? groups : portfolioSummary?.account_allocation
    const comparator = createAssetMasterOrderComparator(groupOrderSource)
    list.sort((a, b) =>
      comparator(
        {
          자산군: String(a.자산군 || ''),
          세부자산군: String(a.세부자산군 || ''),
          세부자산군2: String(a.세부자산군2 || ''),
          통화: String(a.통화 || ''),
          계좌: String(a.계좌 || ''),
          상품명: String(a.상품명 || ''),
          종목명: String(a.종목명 || ''),
          행번호: Number(a.행번호) || 0,
        },
        {
          자산군: String(b.자산군 || ''),
          세부자산군: String(b.세부자산군 || ''),
          세부자산군2: String(b.세부자산군2 || ''),
          통화: String(b.통화 || ''),
          계좌: String(b.계좌 || ''),
          상품명: String(b.상품명 || ''),
          종목명: String(b.종목명 || ''),
          행번호: Number(b.행번호) || 0,
        }
      )
    )
    return list
  }, [accountFilteredTickers, onlyHeld, portfolioSummary, isSummaryError, heldKeySet, groups])

  useRegisterAgentPageContext({
    route: '/trading',
    page_title: '매매·종목 · 투자종목 관리',
    active_tab: 'asset',
    filters: {
      account: account || null,
      only_held: onlyHeld,
      selected_ticker: (tagTicker || ticker || '').trim() || null,
      total_scheduled_scd2: totalScheduledCount,
    },
    selected_rows: (tagTicker || ticker).trim()
      ? [
          {
            account: account || undefined,
            ticker: (tagTicker || ticker).trim(),
            name: tagAssetName || commName || assName || undefined,
            extra: {
              strategy_role: strategyRole,
              economic_currency: economicCurrency,
              equity_beta_override: equityBetaOverride ? Number(equityBetaOverride) : null,
              is_pension_safe_override: isPensionSafeOverride,
              factor_draft_count: factorDrafts.length,
              draft_source_type: draftSourceType,
              scheduled_transition: scdTargetNextTransition
                ? {
                    effective_from: scdTargetNextTransition.effective_from,
                    next_class: `${scdTargetNextTransition.자산군} > ${scdTargetNextTransition.세부자산군} > ${scdTargetNextTransition.세부자산군2}`,
                  }
                : null,
            },
          },
        ]
      : [],
  })

  const buildTagResearchPrompt = useCallback(() => {
    const code = tagTicker.trim()
    const name = (tagAssetName || commName || assName || code).trim()
    const ledgerLine = selectedTickerRecord
      ? `원장 분류: ${String(selectedTickerRecord.자산군 || '')} > ${String(selectedTickerRecord.세부자산군 || '')} > ${String(selectedTickerRecord.세부자산군2 || '')} | 통화: ${String(selectedTickerRecord.통화 || '')} | 계좌: ${String(selectedTickerRecord.계좌 || '')}`
      : '원장 미등록 종목(신규 리서치 대상)'
    const nextTrans = code ? futureTransitionByTicker.get(code) : undefined
    const scdLine = nextTrans
      ? `SCD2 전환 예약: ${nextTrans.effective_from}부터 ${nextTrans.자산군} > ${nextTrans.세부자산군} > ${nextTrans.세부자산군2} (사유: ${nextTrans.reason || '없음'})`
      : 'SCD2 전환 예약: 없음'
    const currentFactorsText =
      factorDrafts.length > 0
        ? factorDrafts
            .map((f) => `${f.factor_code} ${Number(f.weight_pct).toFixed(0)}%`)
            .join(', ')
        : '미분해'
    return [
      `[${name} (${code})] 종목을 product_research 스킬(cio_research_product)로 심층 리서치하고, 전략 보조 태그 및 15개 직교 리스크 팩터 MECE 100% 초안을 추천해 주세요.`,
      `- ${ledgerLine}`,
      `- ${scdLine}`,
      `- 현재 편집기 태그: strategy_role=${strategyRole}, economic_currency=${economicCurrency}, is_pension_safe_override=${isPensionSafeOverride}, equity_beta_override=${equityBetaOverride || '미입력'}, factor_weights=[${currentFactorsText}]`,
      `- 추종지수/보수/상위 구성비중/실질통화/KRW 월간·주간 OLS β_eq(active Ref DM:EM 합성주식 대비) 근거를 요약한 뒤, cio_build_tag_draft 도구로 편집기 원클릭 초안 버튼을 발행해 주세요.`,
    ].join('\n')
  }, [
    tagTicker,
    tagAssetName,
    commName,
    assName,
    selectedTickerRecord,
    futureTransitionByTicker,
    factorDrafts,
    strategyRole,
    economicCurrency,
    isPensionSafeOverride,
    equityBetaOverride,
  ])

  const scrollToScdCard = () => {
    setScdExpanded(true)
    setTimeout(() => {
      scdCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 60)
  }

  const resetForm = () => {
    resetAssetSettingsForm()
  }

  const handleEdit = (t: Record<string, unknown>) => {
    const tickerCode = String(t.종목코드 || '')
    const name = String(t.상품명 || t.종목명 || tickerCode)
    setAssetSettingsForm({
      isEditing: true,
      editId: Number(t.행번호),
      account: String(t.계좌 || ''),
      ticker: tickerCode,
      assName: String(t.종목명 || ''),
      commName: String(t.상품명 || ''),
      assClass: String(t.자산군 || ''),
      assClass1: String(t.세부자산군 || ''),
      assClass2: String(t.세부자산군2 || ''),
      assCur: String(t.통화 || ''),
      evalPrice: Number(t.평가금액) || 0,
      maturityDate: String(t.만기일 || format(new Date(), 'yyyy-MM-dd')),
    })

    // Card 2: SCD2 분류 이력·예약 바인딩
    setScdTicker(tickerCode)
    setScdClass(String(t.자산군 || ''))
    setScdClass1(String(t.세부자산군 || ''))
    setScdClass2(String(t.세부자산군2 || ''))
    setScdReason('')
    setScdConfirmMidYear(false)
    const existingNext = futureTransitionByTicker.get(tickerCode)
    if (existingNext) {
      setScdEffectiveFrom(existingNext.effective_from)
      setScdClass(existingNext.자산군)
      setScdClass1(existingNext.세부자산군)
      setScdClass2(existingNext.세부자산군2)
      setScdReason(existingNext.reason || '')
    } else {
      setScdEffectiveFrom(getNextYearJan1(todayStr))
    }

    // Card 3: 전략 보조 태그 바인딩
    setDraftSourceType('manual')
    setDraftBanner(null)
    const existingTag = tagMap.get(tickerCode)
    setTagTicker(tickerCode)
    setTagAssetName(existingTag?.asset_name || name)
    if (existingTag) {
      setStrategyRole(existingTag.strategy_role)
      setFactorCluster(existingTag.factor_cluster || '')
      setEconomicCurrency(existingTag.economic_currency || 'KRW')
      setIsPensionSafeOverride(Boolean(existingTag.is_pension_safe_override))
      setEquityBetaOverride(
        existingTag.equity_beta_override !== null && existingTag.equity_beta_override !== undefined
          ? String(existingTag.equity_beta_override)
          : ''
      )
    } else {
      const defaultRole: StrategyRole =
        t.자산군 === '현금성'
          ? 'cash'
          : t.세부자산군2 === '테마' || t.세부자산군2 === '종목' || t.세부자산군2 === '원자재'
          ? 'satellite'
          : 'core'
      setStrategyRole(defaultRole)
      setFactorCluster('')
      setEconomicCurrency(t.통화 === '달러' ? 'USD' : t.통화 === '엔화' ? 'JPY' : 'KRW')
      setIsPensionSafeOverride(false)
      setEquityBetaOverride('')
    }

    const existingWeights = weightsByTicker.get(tickerCode) ?? []
    if (existingWeights.length > 0) {
      setFactorDrafts(
        existingWeights.map((w) => ({
          factor_code: w.factor_code,
          weight_pct: Number(w.weight_pct),
          rationale: w.rationale ?? '',
        }))
      )
    } else if (t.자산군 === '현금성') {
      setFactorDrafts([{ factor_code: 'cash_liquidity', weight_pct: 100, rationale: '현금·단기유동성' }])
    } else {
      setFactorDrafts([])
    }
  }

  const saveMutation = useMutation({
    mutationFn: async () => {
      const record = {
        계좌: account,
        종목코드: ticker,
        종목명: assName,
        상품명: commName,
        자산군: assClass,
        세부자산군: assClass1,
        세부자산군2: assClass2,
        통화: assCur,
        평가금액: evalPrice,
        만기일: maturityDate,
      }
      if (isEditing && editId !== null) {
        await updateTicker(tradeType, editId, record)
      } else {
        await addTicker(tradeType, record)
      }
    },
    onSuccess: () => {
      toast.success(isEditing ? '수정되었습니다.' : '추가되었습니다.')
      queryClient.invalidateQueries({ queryKey: ['tickers-list'] })
      queryClient.invalidateQueries({ queryKey: ['asset-settings'] })
      queryClient.invalidateQueries({ queryKey: ['latest-portfolio-summary'] })
      queryClient.invalidateQueries({ queryKey: ['trade-history'] })
      queryClient.invalidateQueries({ queryKey: ['bond-maturity-map'] })
      queryClient.invalidateQueries({ queryKey: ['liquidity-analytics'] })
      resetForm()
    },
    onError: (err: Error) => {
      toast.error(`오류: ${err.message}`)
    },
  })

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => {
      await deleteTicker(tradeType, id)
    },
    onSuccess: () => {
      toast.success('삭제되었습니다.')
      queryClient.invalidateQueries({ queryKey: ['tickers-list'] })
      queryClient.invalidateQueries({ queryKey: ['asset-settings'] })
      queryClient.invalidateQueries({ queryKey: ['latest-portfolio-summary'] })
      queryClient.invalidateQueries({ queryKey: ['trade-history'] })
      queryClient.invalidateQueries({ queryKey: ['bond-maturity-map'] })
      queryClient.invalidateQueries({ queryKey: ['liquidity-analytics'] })
      resetForm()
    },
    onError: (err: Error) => {
      toast.error(`삭제 오류: ${err.message}`)
    },
  })

  // 비파괴 보조 태그 + Look-Through 팩터 비중 저장/삭제 (원장 재계산 미실행)
  const saveTagMutation = useMutation({
    mutationFn: async () => {
      if (!tagTicker.trim()) throw new Error('종목코드를 먼저 선택하거나 입력하세요.')
      if (factorDrafts.length > 0 && !factorValidation.valid) {
        throw new Error(factorValidation.error || '팩터 비중 합계가 100%여야 합니다.')
      }
      const parsedBeta = equityBetaOverride.trim() === '' ? null : Number(equityBetaOverride)
      const computedSummary =
        factorDrafts.length > 0
          ? formatPrimaryFactorSummary(factorDrafts, factorMetaMap)
          : factorCluster.trim() || null
      await upsertAssetStrategyTag({
        ticker_code: tagTicker.trim(),
        asset_name: tagAssetName.trim() || tagTicker.trim(),
        strategy_role: strategyRole,
        factor_cluster: computedSummary,
        economic_currency: economicCurrency.trim() || null,
        is_pension_safe_override: isPensionSafeOverride,
        equity_beta_override: Number.isFinite(parsedBeta) ? parsedBeta : null,
      })
      if (factorDrafts.length > 0) {
        await replaceAssetFactorWeights({
          tickerCode: tagTicker.trim(),
          weights: factorDrafts,
          sourceType: draftSourceType,
        })
      }
    },
    onSuccess: () => {
      toast.success(
        `[${tagTicker}] 전략 보조 태그 및 Look-Through 팩터 분해가 저장되었습니다.${
          draftSourceType === 'agent_research' ? ' (출처: CIO 리서치)' : ''
        }`
      )
      setDraftBanner(null)
      setDraftSourceType('manual')
      queryClient.invalidateQueries({ queryKey: ['asset-strategy-tags'] })
      queryClient.invalidateQueries({ queryKey: ['asset-factor-weights'] })
    },
    onError: (err: Error) => {
      toast.error(`보조 태그 저장 오류: ${err.message}`)
    },
  })

  const scheduleScdMutation = useMutation({
    mutationFn: async () => {
      if (!scdTargetTicker) throw new Error('분류 변경을 예약할 종목을 먼저 선택하세요.')
      if (!scdEffectiveFrom) throw new Error('적용 시작일을 입력하세요.')
      if (!scdClass || !scdClass1 || !scdClass2) {
        throw new Error('변경할 자산군 / 세부자산군 / 세부자산군2를 모두 선택하세요.')
      }
      await scheduleAssetClassificationChange({
        tickerCode: scdTargetTicker,
        effectiveFrom: scdEffectiveFrom,
        자산군: scdClass,
        세부자산군: scdClass1,
        세부자산군2: scdClass2,
        reason: scdReason.trim() || null,
        confirmMidYear: scdConfirmMidYear,
      })
    },
    onSuccess: () => {
      toast.success(`[${scdTargetTicker}] ${scdEffectiveFrom}부터 분류 변경이 예약되었습니다.`)
      setScdReason('')
      setScdConfirmMidYear(false)
      queryClient.invalidateQueries({ queryKey: ['asset-classification-history'] })
      queryClient.invalidateQueries({ queryKey: ['tickers-list'] })
    },
    onError: (err: Error) => {
      toast.error(`분류 예약 오류: ${err.message}`)
    },
  })

  const cancelScdMutation = useMutation({
    mutationFn: async (historyId: number) => {
      await deleteScheduledClassificationChange(historyId)
    },
    onSuccess: () => {
      toast.success('미래 분류 변경 예약이 취소되었습니다.')
      queryClient.invalidateQueries({ queryKey: ['asset-classification-history'] })
    },
    onError: (err: Error) => {
      toast.error(`예약 취소 오류: ${err.message}`)
    },
  })

  const deleteTagMutation = useMutation({
    mutationFn: async () => {
      if (!tagTicker.trim()) throw new Error('삭제할 종목코드가 없습니다.')
      await deleteAssetStrategyTag(tagTicker.trim())
    },
    onSuccess: () => {
      toast.success(`[${tagTicker}] 전략 보조 태그가 삭제되었습니다.`)
      queryClient.invalidateQueries({ queryKey: ['asset-strategy-tags'] })
      setFactorCluster('')
      setIsPensionSafeOverride(false)
      setEquityBetaOverride('')
    },
    onError: (err: Error) => {
      toast.error(`보조 태그 삭제 오류: ${err.message}`)
    },
  })

  const getCat = (key: string) =>
    (categories || [])
      .filter((c: Record<string, unknown>) => c.key === key)
      .map((c: Record<string, unknown>) => String(c.value))

  const accountOptions = useMemo(() => {
    const ass = (categories || [])
      .filter((c: Record<string, unknown>) => c.key === 'ass_account')
      .map((c: Record<string, unknown>) => String(c.value))
    const pen = (categories || [])
      .filter((c: Record<string, unknown>) => c.key === 'pen_account')
      .map((c: Record<string, unknown>) => String(c.value))
    const all = Array.from(new Set([...ass, ...pen]))
    return all.sort((a, b) => {
      const ia = ACCOUNT_ORDER.indexOf(a)
      const ib = ACCOUNT_ORDER.indexOf(b)
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib)
    })
  }, [categories])

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="투자종목 관리" subtitle="종목 추가/수정/삭제 (원장 마스터)" />
        <CardBody>
          <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-5 gap-3 mb-4">
            <div>
              <label className="text-xs text-slate-400 font-medium block mb-1">계좌</label>
              <select
                value={account}
                onChange={(e) => setAccount(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-100"
              >
                <option value="">선택</option>
                {accountOptions.map((opt: string) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs text-slate-400 font-medium block mb-1">종목코드</label>
              <input
                type="text"
                value={ticker}
                onChange={(e) => setTicker(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="text-xs text-slate-400 font-medium block mb-1">종목명</label>
              <input
                type="text"
                value={assName}
                onChange={(e) => setAssName(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="text-xs text-slate-400 font-medium block mb-1">상품명</label>
              <input
                type="text"
                value={commName}
                onChange={(e) => setCommName(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="text-xs text-slate-400 font-medium block mb-1">통화</label>
              <select
                value={assCur}
                onChange={(e) => setAssCur(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-100"
              >
                <option value="">선택</option>
                {getCat('ass_cur').map((opt: string) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-xs text-slate-400 font-medium flex items-center gap-1 mb-1">
                자산군
                {isClassificationLocked && <Lock className="w-3 h-3 text-amber-400" />}
              </label>
              <select
                value={assClass}
                disabled={isClassificationLocked}
                onChange={(e) => setAssClass(e.target.value)}
                className={`w-full px-2.5 py-1.5 bg-slate-950 border rounded-lg text-xs ${
                  isClassificationLocked
                    ? 'border-amber-500/30 text-slate-400 cursor-not-allowed'
                    : 'border-slate-800 text-slate-100'
                }`}
              >
                <option value="">선택</option>
                {getCat('ass_class').map((opt: string) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs text-slate-400 font-medium flex items-center gap-1 mb-1">
                세부자산군
                {isClassificationLocked && <Lock className="w-3 h-3 text-amber-400" />}
              </label>
              <select
                value={assClass1}
                disabled={isClassificationLocked}
                onChange={(e) => setAssClass1(e.target.value)}
                className={`w-full px-2.5 py-1.5 bg-slate-950 border rounded-lg text-xs ${
                  isClassificationLocked
                    ? 'border-amber-500/30 text-slate-400 cursor-not-allowed'
                    : 'border-slate-800 text-slate-100'
                }`}
              >
                <option value="">선택</option>
                {getCat('ass_class1').map((opt: string) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs text-slate-400 font-medium flex items-center gap-1 mb-1">
                세부자산군2
                {isClassificationLocked && <Lock className="w-3 h-3 text-amber-400" />}
              </label>
              <select
                value={assClass2}
                disabled={isClassificationLocked}
                onChange={(e) => setAssClass2(e.target.value)}
                className={`w-full px-2.5 py-1.5 bg-slate-950 border rounded-lg text-xs ${
                  isClassificationLocked
                    ? 'border-amber-500/30 text-slate-400 cursor-not-allowed'
                    : 'border-slate-800 text-slate-100'
                }`}
              >
                <option value="">선택</option>
                {getCat('ass_class2').map((opt: string) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-xs text-slate-400 font-medium block mb-1">평가금액</label>
              <input
                type="number"
                value={evalPrice}
                onChange={(e) => setEvalPrice(parseFloat(e.target.value) || 0)}
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-100 font-mono"
              />
            </div>
            <div>
              <label className="text-xs text-slate-400 font-medium block mb-1">만기일</label>
              <input
                type="date"
                value={maturityDate}
                onChange={(e) => setMaturityDate(e.target.value)}
                onClick={(e) =>
                  'showPicker' in HTMLInputElement.prototype &&
                  (e.target as HTMLInputElement).showPicker()
                }
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-100 cursor-pointer"
              />
            </div>
          </div>

          {isClassificationLocked && (
            <div className="mb-4 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/30 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-200">
              <div className="flex items-center gap-2">
                <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>
                  거래 이력({selectedTickerTradeCount}건)이 있는 종목의 원장 분류는 직접 수정할 수 없습니다. 아래{' '}
                  <strong>SCD Type 2 분류 이력·예약</strong>에서 적용일 기준으로 변경하세요.
                </span>
              </div>
              <button
                type="button"
                onClick={scrollToScdCard}
                className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 font-semibold text-[11px] transition"
              >
                분류 이력·예약 열기 ↓
              </button>
            </div>
          )}

          <div className="flex items-center justify-center gap-3 pt-4 border-t border-slate-800">
            {isEditing ? (
              <>
                <button
                  onClick={() => saveMutation.mutate()}
                  disabled={!ticker || saveMutation.isPending}
                  className="flex items-center gap-2 px-6 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition disabled:opacity-50"
                >
                  <Check className="w-4 h-4" /> 수정
                </button>
                <button
                  onClick={() => {
                    if (confirm('삭제하시겠습니까?')) deleteMutation.mutate(editId!)
                  }}
                  disabled={deleteMutation.isPending}
                  className="flex items-center gap-2 px-6 py-2 rounded-xl text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white transition disabled:opacity-50"
                >
                  <Trash2 className="w-4 h-4" /> 삭제
                </button>
                <button
                  onClick={resetForm}
                  className="flex items-center gap-2 px-6 py-2 rounded-xl text-xs font-semibold bg-slate-600 hover:bg-slate-500 text-white transition"
                >
                  <X className="w-4 h-4" /> 취소
                </button>
              </>
            ) : (
              <button
                onClick={() => saveMutation.mutate()}
                disabled={!ticker || saveMutation.isPending}
                className="flex items-center gap-2 px-6 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition disabled:opacity-50"
              >
                <PlusCircle className="w-4 h-4" /> 추가
              </button>
            )}
          </div>
        </CardBody>
      </Card>

      {/* Card 2: SCD Type 2 자산군 분류 이력 및 변경 예약 (기본 접힘 아코디언) */}
      <div ref={scdCardRef}>
        <Card className="border-amber-500/20">
          <button
            type="button"
            onClick={() => setScdExpanded((prev) => !prev)}
            className="w-full px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-slate-800/30 transition rounded-t-2xl"
          >
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              {scdExpanded ? (
                <ChevronDown className="w-4 h-4 text-amber-400 shrink-0" />
              ) : (
                <ChevronRight className="w-4 h-4 text-amber-400 shrink-0" />
              )}
              <History className="w-4 h-4 text-amber-400 shrink-0" />
              <span className="text-sm font-semibold text-amber-200">
                자산군 분류 이력 및 변경 예약 (SCD Type 2)
              </span>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                전체 예약 {totalScheduledCount}건
              </span>
              {scdTargetNextTransition && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  {scdTargetTicker}: → {scdTargetNextTransition.세부자산군2} ({formatYyMm(scdTargetNextTransition.effective_from)})
                </span>
              )}
            </div>
            <span className="text-[11px] text-slate-400">
              {scdExpanded ? '접기' : '펼쳐서 이력 조회 · 연도 전환 예약'}
            </span>
          </button>

          {scdExpanded && (
            <CardBody className="border-t border-slate-800/80 space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 text-slate-400">
                <span>
                  대상 종목:{' '}
                  <strong className="text-amber-300 font-mono">{scdTargetTicker || '하단 목록에서 종목을 선택하세요'}</strong>
                  {scdTargetTicker && (
                    <span className="ml-2 text-slate-500">
                      (거래이력 {scdTargetTradeCount}건 · 과거 구간은 소급 변경 없이 보존됩니다)
                    </span>
                  )}
                </span>
              </div>

              {/* 타임라인 */}
              <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3 space-y-2">
                <div className="font-semibold text-slate-300">분류 적용 타임라인</div>
                {scdTargetHistory.length === 0 ? (
                  <div className="text-slate-500 py-1">
                    {scdTargetTicker
                      ? '등록된 SCD2 이력이 없습니다. (현재 원장 마스터 분류가 전 기간에 적용됩니다)'
                      : '종목을 선택하면 적용 이력 및 미래 전환 예약이 표시됩니다.'}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {scdTargetHistory.map((row) => {
                      const isFuture = row.effective_from > todayStr
                      const isCurrent =
                        row.effective_from <= todayStr &&
                        (row.effective_to === null || row.effective_to >= todayStr)
                      return (
                        <div
                          key={row.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-slate-900/70 border border-slate-800/80"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                isFuture
                                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                  : isCurrent
                                  ? 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                                  : 'bg-slate-800 text-slate-400'
                              }`}
                            >
                              {isFuture ? '전환 예약' : isCurrent ? '현재 적용' : '과거 이력'}
                            </span>
                            <span className="font-mono text-slate-300">
                              {row.effective_from} ~ {row.effective_to || '계속'}
                            </span>
                            <span className="text-slate-100 font-medium">
                              {row.자산군} &gt; {row.세부자산군} &gt; {row.세부자산군2}
                            </span>
                            {row.reason && (
                              <span className="text-slate-400 text-[11px]">({row.reason})</span>
                            )}
                          </div>
                          {isFuture && (
                            <button
                              type="button"
                              onClick={() => {
                                if (confirm(`${row.effective_from} 전환 예약을 취소하시겠습니까?`)) {
                                  cancelScdMutation.mutate(row.id)
                                }
                              }}
                              disabled={cancelScdMutation.isPending}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-950/60 hover:bg-rose-900/60 text-rose-300 border border-rose-700/40 text-[11px] disabled:opacity-50"
                            >
                              <Trash2 className="w-3 h-3" /> 예약 취소
                            </button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* 변경 예약 폼 */}
              <div className="rounded-xl bg-slate-950/60 border border-slate-800 p-3 space-y-3">
                <div className="font-semibold text-amber-200">신규 분류 전환 예약</div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                  <div>
                    <label className="text-slate-400 block mb-1">적용 시작일</label>
                    <input
                      type="date"
                      value={scdEffectiveFrom}
                      onChange={(e) => {
                        setScdEffectiveFrom(e.target.value)
                        setScdConfirmMidYear(false)
                      }}
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 font-mono"
                    />
                  </div>
                  <div>
                    <label className="text-slate-400 block mb-1">변경 자산군</label>
                    <select
                      value={scdClass}
                      onChange={(e) => setScdClass(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                    >
                      <option value="">선택</option>
                      {getCat('ass_class').map((opt: string) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-slate-400 block mb-1">변경 세부자산군</label>
                    <select
                      value={scdClass1}
                      onChange={(e) => setScdClass1(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                    >
                      <option value="">선택</option>
                      {getCat('ass_class1').map((opt: string) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-slate-400 block mb-1">변경 세부자산군2</label>
                    <select
                      value={scdClass2}
                      onChange={(e) => setScdClass2(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                    >
                      <option value="">선택</option>
                      {getCat('ass_class2').map((opt: string) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-slate-400 block mb-1">변경 사유 (선택)</label>
                    <input
                      type="text"
                      value={scdReason}
                      onChange={(e) => setScdReason(e.target.value)}
                      placeholder="예: 연초 분류 체계 정비"
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                    />
                  </div>
                </div>

                {scdNeedsMidYearConfirm && (
                  <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 space-y-2 text-amber-200">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <span>
                        거래 이력이 있는 종목에 연초(<code>YYYY-01-01</code>)가 아닌 연중 전환일(<code>{scdEffectiveFrom}</code>)을 지정하면
                        자산군별 수익률 시계열에 1회성 단차가 발생할 수 있습니다.
                      </span>
                    </div>
                    <label className="flex items-center gap-2 cursor-pointer text-[11px] font-semibold">
                      <input
                        type="checkbox"
                        checked={scdConfirmMidYear}
                        onChange={(e) => setScdConfirmMidYear(e.target.checked)}
                        className="accent-amber-500"
                      />
                      <span>연중 분류 전환 영향을 확인했으며 그래도 예약을 저장합니다.</span>
                    </label>
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => scheduleScdMutation.mutate()}
                    disabled={
                      !scdTargetTicker ||
                      !scdEffectiveFrom ||
                      !scdClass ||
                      !scdClass1 ||
                      !scdClass2 ||
                      (scdNeedsMidYearConfirm && !scdConfirmMidYear) ||
                      scheduleScdMutation.isPending
                    }
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold disabled:opacity-50"
                  >
                    <History className="w-3.5 h-3.5" /> 분류 변경 예약 저장
                  </button>
                </div>
              </div>
            </CardBody>
          )}
        </Card>
      </div>

      {/* Card 3: 비파괴 전략 보조 태그 편집기 */}
      <Card className="border-sky-500/20">
        <CardHeader
          title={
            <span className="flex items-center gap-2 text-sky-300">
              <Tags className="w-4 h-4" />
              전략 보조 태그 (Core / Satellite · 원장 무손실)
            </span>
          }
          subtitle="원장 세부자산군2 및 return 테이블을 수정하지 않고 종목코드 기준 공유 태그로 Core/Satellite, 15개 직교 팩터, 연금 안전자산 특례를 관리합니다"
          action={
            isAgentAvailable ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!tagTicker.trim()}
                  onClick={() => {
                    const code = tagTicker.trim()
                    void launchModule({
                      moduleId: `product_research_${code}`,
                      title: `${code} 상품 리서치 · 전략태그 추천`,
                      prompt: buildTagResearchPrompt(),
                      includeScreenContext: true,
                    })
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-600/90 hover:bg-sky-500 text-white text-[11px] font-semibold disabled:opacity-40"
                >
                  <Sparkles className="w-3 h-3" /> 바로 질문
                </button>
                <button
                  type="button"
                  disabled={!tagTicker.trim()}
                  onClick={() => {
                    prefillPrompt(buildTagResearchPrompt())
                    toast.info('CIO 입력창에 종목 리서치 질문을 채웠습니다.')
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-200 border border-sky-500/30 text-[11px] font-semibold disabled:opacity-40"
                >
                  <MessageSquarePlus className="w-3 h-3" /> 입력창
                </button>
              </div>
            ) : undefined
          }
        />
        <CardBody>
          {draftBanner && (
            <div className="mb-4 px-3 py-2.5 rounded-xl bg-sky-500/10 border border-sky-500/40 text-xs text-sky-100 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-sky-200">
                  <Sparkles className="w-3.5 h-3.5 text-sky-400" />
                  <span>
                    [{draftBanner.tickerCode}] CIO 리서치 초안이 채워졌습니다 (DB 미저장 · 검토 후 [보조 태그 저장]을 누르세요)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setDraftBanner(null)}
                  className="text-slate-400 hover:text-slate-200"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {draftBanner.summaryNote && (
                <div className="text-[11px] text-slate-300">{draftBanner.summaryNote}</div>
              )}
              {draftBanner.sources.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <span className="text-[10px] text-slate-400">참고 출처:</span>
                  {draftBanner.sources.map((src, i) => (
                    <a
                      key={i}
                      href={src}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-0.5 text-[10px] text-sky-300 hover:underline truncate max-w-[260px]"
                    >
                      <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                      {src.replace(/^https?:\/\//, '')}
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 mb-4 text-xs">
            <div>
              <label className="text-slate-400 font-medium block mb-1">종목코드 (공유 키)</label>
              <input
                type="text"
                value={tagTicker}
                onChange={(e) => setTagTicker(e.target.value)}
                placeholder="예: 360200"
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-sky-300 font-mono"
              />
            </div>
            <div>
              <label className="text-slate-400 font-medium block mb-1">종목/상품명</label>
              <input
                type="text"
                value={tagAssetName}
                onChange={(e) => setTagAssetName(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-slate-100"
              />
            </div>
            <div>
              <label className="text-slate-400 font-medium block mb-1">전략 역할</label>
              <select
                value={strategyRole}
                onChange={(e) => {
                  setStrategyRole(e.target.value as StrategyRole)
                  setDraftSourceType('manual')
                }}
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-slate-100"
              >
                <option value="core">core (핵심)</option>
                <option value="satellite">satellite (위성 · ≤20%)</option>
                <option value="cash">cash (현금/RP)</option>
              </select>
            </div>
            <div>
              <label className="text-slate-400 font-medium block mb-1">대표 팩터 요약 (자동)</label>
              <input
                type="text"
                readOnly
                value={
                  factorDrafts.length > 0
                    ? formatPrimaryFactorSummary(factorDrafts, factorMetaMap)
                    : factorCluster || '미분해'
                }
                className="w-full px-2.5 py-1.5 bg-slate-900/70 border border-slate-800 rounded-lg text-slate-400 cursor-default"
              />
            </div>
            <div>
              <label className="text-slate-400 font-medium block mb-1">실질 통화</label>
              <select
                value={economicCurrency}
                onChange={(e) => {
                  setEconomicCurrency(e.target.value)
                  setDraftSourceType('manual')
                }}
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-slate-100"
              >
                <option value="KRW">KRW</option>
                <option value="USD">USD</option>
                <option value="JPY">JPY</option>
                <option value="EUR">EUR</option>
                <option value="VND">VND</option>
                <option value="HKD_CNY">HKD_CNY</option>
                <option value="HEDGED">HEDGED</option>
              </select>
            </div>
            <div>
              <label className="text-slate-400 font-medium block mb-1">β_eq 오버라이드</label>
              <input
                type="number"
                step={0.05}
                value={equityBetaOverride}
                onChange={(e) => {
                  setEquityBetaOverride(e.target.value)
                  setDraftSourceType('manual')
                }}
                placeholder="선택 (예: 0.70)"
                className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-slate-100 font-mono"
              />
            </div>
          </div>

          {/* Look-Through 다중 리스크 팩터 분해 편집기 (MECE 100%) */}
          <div className="mb-4 p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-sky-300">
                  Look-Through 다중 리스크 팩터 분해 (MECE 100%)
                </span>
                <span
                  className={`px-2 py-0.5 rounded font-mono text-[11px] font-bold ${
                    factorValidation.valid
                      ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-700/40'
                      : 'bg-amber-950/60 text-amber-300 border border-amber-700/40'
                  }`}
                >
                  합계 {factorValidation.totalPct.toFixed(1)}% / 100%
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {STANDARD_FACTOR_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    title={preset.description}
                    onClick={() => {
                      setDraftSourceType('manual')
                      setFactorDrafts(
                        preset.weights.map((w) => ({
                          factor_code: w.factor_code,
                          weight_pct: w.weight_pct,
                          rationale: preset.label,
                        }))
                      )
                    }}
                    className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px]"
                  >
                    {preset.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    const used = new Set(factorDrafts.map((d) => d.factor_code))
                    const nextFactor = riskFactors.find((rf) => !used.has(rf.factor_code))
                    if (!nextFactor) return
                    const rem = Math.max(0, Number((100 - factorValidation.totalPct).toFixed(2)))
                    setFactorDrafts((prev) => [
                      ...prev,
                      { factor_code: nextFactor.factor_code, weight_pct: rem || 10, rationale: '' },
                    ])
                  }}
                  className="px-2.5 py-1 rounded bg-sky-600/80 hover:bg-sky-500 text-white font-semibold text-[11px]"
                >
                  + 팩터 행 추가
                </button>
              </div>
            </div>

            {factorDrafts.length === 0 ? (
              <div className="text-slate-500 py-2">
                아직 분해된 팩터가 없습니다. 상단 프리셋을 선택하거나 &quot;+ 팩터 행 추가&quot;로 100%를 구성하세요.
              </div>
            ) : (
              <div className="space-y-2">
                {factorDrafts.map((row, idx) => (
                  <div key={`${row.factor_code}_${idx}`} className="flex flex-wrap items-center gap-2">
                    <select
                      value={row.factor_code}
                      onChange={(e) => {
                        setDraftSourceType('manual')
                        setFactorDrafts((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, factor_code: e.target.value } : item
                          )
                        )
                      }}
                      className="w-52 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100"
                    >
                      {(Object.keys(FACTOR_PILLAR_META) as FactorPillarCode[]).map((pCode) => (
                        <optgroup key={pCode} label={FACTOR_PILLAR_META[pCode].label}>
                          {factorsByPillar[pCode].map((rf) => (
                            <option key={rf.factor_code} value={rf.factor_code}>
                              {rf.display_name}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    <input
                      type="number"
                      step="5"
                      min="1"
                      max="100"
                      value={row.weight_pct}
                      onChange={(e) => {
                        setDraftSourceType('manual')
                        setFactorDrafts((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, weight_pct: parseFloat(e.target.value) || 0 } : item
                          )
                        )
                      }}
                      className="w-20 bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-right text-slate-100"
                    />
                    <span className="text-slate-400">%</span>
                    <input
                      type="text"
                      placeholder="분해 근거 메모 (선택)"
                      value={row.rationale ?? ''}
                      onChange={(e) =>
                        setFactorDrafts((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, rationale: e.target.value } : item
                          )
                        )
                      }
                      className="flex-1 min-w-[160px] bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-300"
                    />
                    {Math.abs(100 - factorValidation.totalPct) > 0.01 && (
                      <button
                        type="button"
                        onClick={() => {
                          const others = factorDrafts.reduce(
                            (acc, it, i) => (i === idx ? acc : acc + Number(it.weight_pct || 0)),
                            0
                          )
                          const fill = Math.max(0, Number((100 - others).toFixed(2)))
                          setFactorDrafts((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, weight_pct: fill } : item))
                          )
                        }}
                        className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-sky-300 text-[10px]"
                      >
                        잔여 채우기
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setFactorDrafts((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1 text-slate-500 hover:text-rose-400"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800">
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={isPensionSafeOverride}
                onChange={(e) => {
                  setIsPensionSafeOverride(e.target.checked)
                  setDraftSourceType('manual')
                }}
                className="accent-emerald-500 rounded"
              />
              <span>DC/IRP 70% 한도 산출 시 안전자산(적격 TDF/채권혼합) 특례 인정</span>
            </label>

            <div className="flex items-center gap-2">
              <button
                onClick={() => saveTagMutation.mutate()}
                disabled={!tagTicker || saveTagMutation.isPending}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" /> 보조 태그 저장
              </button>
              <button
                onClick={() => deleteTagMutation.mutate()}
                disabled={!tagTicker || deleteTagMutation.isPending}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-800 hover:bg-rose-900/60 text-slate-300 hover:text-rose-200 disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" /> 태그 초기화/삭제
              </button>
            </div>
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="등록된 투자종목 목록"
          action={
            <div className="flex flex-wrap items-center justify-end gap-2">
              {account && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-800 text-slate-200 border border-slate-700">
                  계좌: {account}
                </span>
              )}
              {onlyHeld && isSummaryError && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30">
                  보유현황 조회 실패 · 전체 표시
                </span>
              )}
              <span className="text-[11px] text-slate-400 font-mono">
                {onlyHeld && isSummaryLoading && !portfolioSummary
                  ? `로딩중 / 전체 ${accountFilteredTickers.length}건`
                  : `표시 ${displayedTickers.length}건 / 전체 ${accountFilteredTickers.length}건`}
              </span>
              <button
                type="button"
                aria-pressed={onlyHeld}
                onClick={() => setOnlyHeld((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                  onlyHeld
                    ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-600/30'
                    : 'bg-slate-800/80 text-slate-400 border border-slate-700 hover:bg-slate-800 hover:text-slate-200'
                }`}
              >
                <Filter className="w-3.5 h-3.5" />
                현재 보유중만
              </button>
            </div>
          }
        />
        <CardBody className="p-0 overflow-auto max-h-[calc(100vh-350px)]">
          <table className="w-full text-xs sm:text-sm text-left border-collapse">
            <thead className="sticky top-0 z-10">
              <tr className="bg-slate-900 text-slate-400 border-b border-slate-800 font-medium whitespace-nowrap">
                <th className="py-3 px-4 text-center">행번호</th>
                <th className="py-3 px-4">종목명</th>
                <th className="py-3 px-4">상품명</th>
                <th className="py-3 px-4">계좌</th>
                <th className="py-3 px-4">종목코드</th>
                <th className="py-3 px-4">전략역할</th>
                <th className="py-3 px-4">팩터 클러스터</th>
                <th className="py-3 px-4 text-right whitespace-nowrap">주식등가베타</th>
                <th className="py-3 px-4">자산군</th>
                <th className="py-3 px-4">세부자산군</th>
                <th className="py-3 px-4">세부자산군2</th>
                <th className="py-3 px-4">통화</th>
                <th className="py-3 px-4 text-right">평가금액</th>
                <th className="py-3 px-4 text-right">만기일</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {onlyHeld && isSummaryLoading && !portfolioSummary ? (
                <tr>
                  <td colSpan={14} className="py-10 text-center text-slate-400 text-xs">
                    최신 보유현황을 불러오는 중입니다...
                  </td>
                </tr>
              ) : displayedTickers.length === 0 ? (
                <tr>
                  <td colSpan={14} className="py-10 text-center text-slate-500 text-xs">
                    표시할 투자종목이 없습니다.
                  </td>
                </tr>
              ) : (
                displayedTickers.map((t) => {
                  const rowId = Number(t.행번호)
                  const tickerCode = String(t.종목코드 || '')
                  const tag = tagMap.get(tickerCode)
                  const isSelected = editId === rowId
                  const major9 = classifyLeafToMajor9(
                    String(t.자산군 || ''),
                    String(t.세부자산군 || ''),
                    String(t.세부자산군2 || '')
                  )
                  const bmBetaEq = activeBundle ? Number(activeBundle.betaEqMap[major9] ?? 0) : null
                  const rawOverride = tag?.equity_beta_override
                  const hasOverride =
                    rawOverride !== null &&
                    rawOverride !== undefined &&
                    Number.isFinite(Number(rawOverride))
                  const overrideVal = hasOverride ? Number(rawOverride) : null
                  return (
                    <tr
                      key={rowId}
                      onClick={() => handleEdit(t)}
                      className={`cursor-pointer transition ${
                        isSelected
                          ? 'bg-emerald-500/20 border-l-4 border-l-emerald-500'
                          : 'hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="py-2.5 px-4 text-center text-slate-500">{rowId}</td>
                      <td className="py-2.5 px-4 font-medium text-slate-100">{String(t.종목명 || '')}</td>
                      <td className="py-2.5 px-4 text-slate-300">{String(t.상품명 || '')}</td>
                      <td className="py-2.5 px-4 font-semibold text-slate-200">{String(t.계좌 || '')}</td>
                      <td className="py-2.5 px-4 font-mono text-emerald-400">{tickerCode}</td>
                      <td className="py-2.5 px-4">
                        {tag ? (
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                              tag.strategy_role === 'core'
                                ? 'bg-sky-950/60 text-sky-300 border border-sky-700/40'
                                : tag.strategy_role === 'satellite'
                                ? 'bg-purple-950/60 text-purple-300 border border-purple-700/40'
                                : 'bg-slate-800 text-slate-300'
                            }`}
                          >
                            {tag.strategy_role}
                          </span>
                        ) : (
                          <span className="text-slate-600 text-[10px]">미지정</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-slate-400 text-xs">
                        {(() => {
                          const ws = weightsByTicker.get(tickerCode) ?? []
                          if (ws.length === 0) {
                            return (
                              <span className="px-1.5 py-0.5 rounded bg-amber-950/60 text-amber-300 border border-amber-700/40 text-[10px]">
                                {tag?.factor_cluster ? `${tag.factor_cluster} (미분해)` : '미분해'}
                              </span>
                            )
                          }
                          return (
                            <div className="flex flex-wrap gap-1 max-w-[240px]">
                              {ws.slice(0, 2).map((w) => (
                                <span
                                  key={w.factor_code}
                                  className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 border border-slate-700 text-[10px]"
                                >
                                  {factorMetaMap.get(w.factor_code)?.display_name || w.factor_code}{' '}
                                  {Math.round(Number(w.weight_pct))}%
                                </span>
                              ))}
                              {ws.length > 2 && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-900 text-slate-400 text-[10px]">
                                  +{ws.length - 2}
                                </span>
                              )}
                            </div>
                          )
                        })()}
                      </td>
                      <td
                        className="py-2.5 px-4 text-right whitespace-nowrap"
                        title={
                          overrideVal !== null
                            ? bmBetaEq !== null
                              ? `오버라이드 ${overrideVal.toFixed(2)} (BM ${bmBetaEq.toFixed(2)}, Δ ${
                                  overrideVal - bmBetaEq >= 0 ? '+' : ''
                                }${(overrideVal - bmBetaEq).toFixed(2)})`
                              : `오버라이드 ${overrideVal.toFixed(2)}`
                            : bmBetaEq !== null
                            ? `자산군 BM 기본값 ${bmBetaEq.toFixed(2)} (${major9} · 오버라이드 미입력)`
                            : '파라미터 번들 미로드'
                        }
                      >
                        {overrideVal !== null ? (
                          <span className="font-mono font-semibold text-sky-300">
                            {overrideVal.toFixed(2)}
                          </span>
                        ) : bmBetaEq !== null ? (
                          <span className="inline-flex items-center justify-end gap-1 font-mono text-slate-400">
                            <span>{bmBetaEq.toFixed(2)}</span>
                            <span className="px-1 py-0.5 rounded bg-slate-800 text-slate-500 text-[9px] font-sans leading-none">
                              BM
                            </span>
                          </span>
                        ) : (
                          <span className="text-slate-600">-</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-slate-400">{String(t.자산군 || '')}</td>
                      <td className="py-2.5 px-4 text-slate-400">{String(t.세부자산군 || '')}</td>
                      <td className="py-2.5 px-4 text-slate-400">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span>{String(t.세부자산군2 || '')}</span>
                          {(() => {
                            const next = futureTransitionByTicker.get(tickerCode)
                            if (!next) return null
                            return (
                              <span
                                title={`${next.effective_from}부터 ${next.자산군} > ${next.세부자산군} > ${next.세부자산군2} 전환 예정`}
                                className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono text-[10px] whitespace-nowrap"
                              >
                                → {next.세부자산군2}({formatYyMm(next.effective_from)})
                              </span>
                            )
                          })()}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-slate-400">{String(t.통화 || '')}</td>
                      <td className="py-2.5 px-4 text-right font-mono">
                        {formatKRW(Number(t.평가금액) || 0)}
                      </td>
                      <td className="py-2.5 px-4 text-right">{String(t.만기일 || '')}</td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </CardBody>
      </Card>
    </div>
  )
}
