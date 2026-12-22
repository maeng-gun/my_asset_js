'use client'

import { useSyncExternalStore, useMemo } from 'react'
import { format, subMonths } from 'date-fns'

export type TradeType = '투자자산' | '연금자산'

export interface TradingFormState {
  tradeType: TradeType
  account: string
  currency: string
  tradeDate: string
  selectedTicker: string
  fxRate?: number | string
  autoLinkWonCash?: boolean
  buyQ: number
  buyAmt: number
  buyCash: number
  sellQ: number
  sellPrincipal: number
  sellAmt: number
  dividend: number
  cashIn: number
  inOut: number
  limitCount: number
  selectedRowId: number | null
}

export interface TradingFiltersState {
  totalStartDate: string
  totalEndDate: string
  selAssetClass: string
  selAssetClass1: string
  selAssetClass2: string
  selAccount: string
  selProductName: string
}

export interface AssetSettingsFormState {
  tradeType: TradeType
  isEditing: boolean
  editId: number | null
  account: string
  ticker: string
  assName: string
  commName: string
  assClass: string
  assClass1: string
  assClass2: string
  assCur: string
  evalPrice: number
  maturityDate: string
}

export interface LiabilityUiState {
  filterLiabilityId: string
  editLiabilityId: number | null
  liabTitle: string
  liabLender: string
  liabMaturityDate: string
  liabNote: string
  editTxId: number | null
  txLiabilityId: number | ''
  txDate: string
  txType: 'drawdown' | 'repayment' | 'interest' | string
  txAmount: number
  txNote: string
}

export interface FactorWeightDraftState {
  factor_code: string
  weight_pct: number
  rationale: string
}

export interface AssetTagUiState {
  scdExpanded: boolean
  tagTicker: string
  tagAssetName: string
  strategyRole: 'core' | 'satellite' | 'cash'
  factorCluster: string
  economicCurrency: string
  isPensionSafeOverride: boolean
  equityBetaOverride: string
  factorDrafts: FactorWeightDraftState[]
}

export interface DashboardUiState {
  scheduleTab: 'all' | 'inflow' | 'maturity'
}

export interface LiquidityScheduleFormState {
  id?: number
  schedule_name: string
  flow_type: 'inflow' | 'outflow'
  category: string
  account: string
  target_bucket: 'general' | 'pension' | 'debt'
  amount_krw: number
  recurrence: 'monthly' | 'quarterly' | 'yearly' | 'one_off'
  start_date: string
  end_date: string
  day_of_month: number
  is_active: boolean
  memo: string
}

export interface LiquidityUiState {
  activeTab: 'overview' | 'schedule' | 'accounts' | string
  horizonMonths: 12 | 24 | 36
  projectionMode: 'net' | 'gross'
  pessRatePct: number
  baseRatePct: number
  optRatePct: number
  accountUnitMode: 'won' | 'man'
  schedFilter: 'all' | 'recurring' | 'one_off' | 'active'
  showRepaidLiabilities: boolean
  schedForm: LiquidityScheduleFormState
}

export type WorkspaceSubTab = 'params' | 'main'

export interface AllocationUiState {
  activeTab: 'ref' | 'saa' | 'taa' | 'matrix' | 'execution' | string
  refSubTab: WorkspaceSubTab
  saaSubTab: WorkspaceSubTab
  taaSubTab: WorkspaceSubTab
  matrixSubTab: WorkspaceSubTab
  unitMode: 'won' | 'man'
  selectedSetIdsByDomain: Record<string, number | null>
  selectedQuarterOverride: { year: number; quarter: 1 | 2 | 3 | 4 } | null
  selectedExecutionTaaId: number | null
  matrixViewMode: 'combined' | 'deltaOnly'
  step4Open: boolean
  paramSubTab: 'ref' | 'saa' | 'taa' | 'common'
  showLtcmaEditor: boolean
}

export interface ProfitUiState {
  activeTab: string
  startDate: string
  endDate: string
}

export interface InvestmentUiState {
  activeTab: 'attribution' | 'xray' | 'performance' | 'search' | string
  selectedAsset: string
  perfStartDate: string
  perfEndDate: string
  attrStartDate: string
  attrEndDate: string
  segmentViewMode: 'linked' | 'standalone'
  xraySubTab: 'xray' | 'params'
  xrayRoleFilter: 'all' | 'core' | 'satellite' | 'cash' | 'untagged' | 'unmapped'
  xraySelectedFactorCode: string | null
  riskParamSetId: number | null
  searchTicker: string
  searchBm: string
  activeSearchTicker: string
  searchStartDate: string
  searchEndDate: string
  activeSearchStartDate: string
  activeSearchEndDate: string
}

export interface GuideUiState {
  activeTab: 'directory' | 'ips' | 'principles' | string
}

export interface CompareUiState {
  filterDiffOnly: boolean
  selectedCurrency: '전체' | '원화' | '외화'
}

export interface AgentUiState {
  isOpen: boolean
  drawerWidth: number
  activeSessionId: string | null
}

export type TradingTab = 'history' | 'asset' | 'group' | 'total' | 'aggregate' | 'assets' | 'liability' | string
export type HoldingsTab = 'allocation' | 'commodity1' | 'commodity2' | 'commodity3' | 'foreign' | string

export interface NavigationState {
  tradingForm: TradingFormState
  tradingFilters: TradingFiltersState
  tradingTab: TradingTab
  assetSettingsForm: AssetSettingsFormState
  assetSettingsOnlyHeld: boolean
  liabilityUi: LiabilityUiState
  assetTagUi: AssetTagUiState
  holdingsTab: HoldingsTab
  dashboardUi: DashboardUiState
  liquidityUi: LiquidityUiState
  allocationUi: AllocationUiState
  profitUi: ProfitUiState
  investmentUi: InvestmentUiState
  guideUi: GuideUiState
  compareUi: CompareUiState
  agentUi: AgentUiState
  scrollPositions: Record<string, number>
}

const todayIso = () => format(new Date(), 'yyyy-MM-dd')
const ytdStartIso = () => `${new Date().getFullYear() - 1}-12-31`
const thisYearJan1Iso = () => `${new Date().getFullYear()}-01-01`
const fiveYearsAgoJan1Iso = () => `${new Date().getFullYear() - 5}-01-01`

export const DEFAULT_TRADING_FORM: TradingFormState = {
  tradeType: '투자자산',
  account: '한투',
  currency: '원화',
  tradeDate: todayIso(),
  selectedTicker: '',
  fxRate: '',
  autoLinkWonCash: false,
  buyQ: 0,
  buyAmt: 0,
  buyCash: 0,
  sellQ: 0,
  sellPrincipal: 0,
  sellAmt: 0,
  dividend: 0,
  cashIn: 0,
  inOut: 0,
  limitCount: 30,
  selectedRowId: null,
}

export const DEFAULT_TRADING_FILTERS: TradingFiltersState = {
  totalStartDate: format(subMonths(new Date(), 6), 'yyyy-MM-dd'),
  totalEndDate: todayIso(),
  selAssetClass: '전체',
  selAssetClass1: '전체',
  selAssetClass2: '전체',
  selAccount: '전체',
  selProductName: '전체',
}

export const DEFAULT_ASSET_SETTINGS_FORM: AssetSettingsFormState = {
  tradeType: '투자자산',
  isEditing: false,
  editId: null,
  account: '',
  ticker: '',
  assName: '',
  commName: '',
  assClass: '',
  assClass1: '',
  assClass2: '',
  assCur: '',
  evalPrice: 0,
  maturityDate: todayIso(),
}

export const DEFAULT_LIABILITY_UI: LiabilityUiState = {
  filterLiabilityId: 'ALL',
  editLiabilityId: null,
  liabTitle: '',
  liabLender: '',
  liabMaturityDate: '',
  liabNote: '',
  editTxId: null,
  txLiabilityId: '',
  txDate: todayIso(),
  txType: 'drawdown',
  txAmount: 0,
  txNote: '',
}

export const DEFAULT_ASSET_TAG_UI: AssetTagUiState = {
  scdExpanded: false,
  tagTicker: '',
  tagAssetName: '',
  strategyRole: 'core',
  factorCluster: '',
  economicCurrency: 'KRW',
  isPensionSafeOverride: false,
  equityBetaOverride: '',
  factorDrafts: [],
}

export const DEFAULT_DASHBOARD_UI: DashboardUiState = {
  scheduleTab: 'all',
}

export const DEFAULT_LIQUIDITY_SCHED_FORM: LiquidityScheduleFormState = {
  schedule_name: '',
  flow_type: 'inflow',
  category: '급여/저축',
  account: '한투',
  target_bucket: 'general',
  amount_krw: 0,
  recurrence: 'monthly',
  start_date: todayIso(),
  end_date: '',
  day_of_month: 25,
  is_active: true,
  memo: '',
}

export const DEFAULT_LIQUIDITY_UI: LiquidityUiState = {
  activeTab: 'overview',
  horizonMonths: 12,
  projectionMode: 'net',
  pessRatePct: 4.0,
  baseRatePct: 6.5,
  optRatePct: 8.5,
  accountUnitMode: 'man',
  schedFilter: 'all',
  showRepaidLiabilities: false,
  schedForm: DEFAULT_LIQUIDITY_SCHED_FORM,
}

export const DEFAULT_ALLOCATION_UI: AllocationUiState = {
  activeTab: 'taa',
  refSubTab: 'main',
  saaSubTab: 'main',
  taaSubTab: 'main',
  matrixSubTab: 'main',
  unitMode: 'man',
  selectedSetIdsByDomain: {},
  selectedQuarterOverride: null,
  selectedExecutionTaaId: null,
  matrixViewMode: 'combined',
  step4Open: true,
  paramSubTab: 'saa',
  showLtcmaEditor: false,
}

export const DEFAULT_PROFIT_UI: ProfitUiState = {
  activeTab: 'total',
  startDate: ytdStartIso(),
  endDate: todayIso(),
}

export const DEFAULT_INVESTMENT_UI: InvestmentUiState = {
  activeTab: 'attribution',
  selectedAsset: '전체',
  perfStartDate: thisYearJan1Iso(),
  perfEndDate: todayIso(),
  attrStartDate: ytdStartIso(),
  attrEndDate: todayIso(),
  segmentViewMode: 'linked',
  xraySubTab: 'xray',
  xrayRoleFilter: 'all',
  xraySelectedFactorCode: null,
  riskParamSetId: null,
  searchTicker: '',
  searchBm: '226490.KS',
  activeSearchTicker: '',
  searchStartDate: fiveYearsAgoJan1Iso(),
  searchEndDate: todayIso(),
  activeSearchStartDate: fiveYearsAgoJan1Iso(),
  activeSearchEndDate: todayIso(),
}

export const DEFAULT_GUIDE_UI: GuideUiState = {
  activeTab: 'directory',
}

export const DEFAULT_COMPARE_UI: CompareUiState = {
  filterDiffOnly: false,
  selectedCurrency: '전체',
}

export const DEFAULT_AGENT_UI: AgentUiState = {
  isOpen: false,
  drawerWidth: 460,
  activeSessionId: null,
}

export const DEFAULT_ASSET_SETTINGS_ONLY_HELD = true
export const DEFAULT_TRADING_TAB: TradingTab = 'history'
export const DEFAULT_HOLDINGS_TAB: HoldingsTab = 'allocation'

export const DEFAULT_NAVIGATION_STATE: NavigationState = {
  tradingForm: DEFAULT_TRADING_FORM,
  tradingFilters: DEFAULT_TRADING_FILTERS,
  tradingTab: DEFAULT_TRADING_TAB,
  assetSettingsForm: DEFAULT_ASSET_SETTINGS_FORM,
  assetSettingsOnlyHeld: DEFAULT_ASSET_SETTINGS_ONLY_HELD,
  liabilityUi: DEFAULT_LIABILITY_UI,
  assetTagUi: DEFAULT_ASSET_TAG_UI,
  holdingsTab: DEFAULT_HOLDINGS_TAB,
  dashboardUi: DEFAULT_DASHBOARD_UI,
  liquidityUi: DEFAULT_LIQUIDITY_UI,
  allocationUi: DEFAULT_ALLOCATION_UI,
  profitUi: DEFAULT_PROFIT_UI,
  investmentUi: DEFAULT_INVESTMENT_UI,
  guideUi: DEFAULT_GUIDE_UI,
  compareUi: DEFAULT_COMPARE_UI,
  agentUi: DEFAULT_AGENT_UI,
  scrollPositions: {},
}

const STORAGE_KEY = 'my_asset_navigation_state'

function loadFromSessionStorage(): NavigationState {
  if (typeof window === 'undefined') {
    return DEFAULT_NAVIGATION_STATE
  }
  try {
    const raw = window.sessionStorage?.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_NAVIGATION_STATE
    const parsed = JSON.parse(raw)
    return {
      tradingForm: { ...DEFAULT_TRADING_FORM, ...(parsed.tradingForm || {}) },
      tradingFilters: { ...DEFAULT_TRADING_FILTERS, ...(parsed.tradingFilters || {}) },
      tradingTab: parsed.tradingTab ?? DEFAULT_TRADING_TAB,
      assetSettingsForm: { ...DEFAULT_ASSET_SETTINGS_FORM, ...(parsed.assetSettingsForm || {}) },
      assetSettingsOnlyHeld:
        typeof parsed.assetSettingsOnlyHeld === 'boolean'
          ? parsed.assetSettingsOnlyHeld
          : DEFAULT_ASSET_SETTINGS_ONLY_HELD,
      liabilityUi: { ...DEFAULT_LIABILITY_UI, ...(parsed.liabilityUi || {}) },
      assetTagUi: {
        ...DEFAULT_ASSET_TAG_UI,
        ...(parsed.assetTagUi || {}),
        factorDrafts: Array.isArray(parsed.assetTagUi?.factorDrafts)
          ? parsed.assetTagUi.factorDrafts
          : DEFAULT_ASSET_TAG_UI.factorDrafts,
      },
      holdingsTab: parsed.holdingsTab ?? DEFAULT_HOLDINGS_TAB,
      dashboardUi: { ...DEFAULT_DASHBOARD_UI, ...(parsed.dashboardUi || {}) },
      liquidityUi: {
        ...DEFAULT_LIQUIDITY_UI,
        ...(parsed.liquidityUi || {}),
        schedForm: {
          ...DEFAULT_LIQUIDITY_SCHED_FORM,
          ...(parsed.liquidityUi?.schedForm || {}),
        },
      },
      allocationUi: {
        ...DEFAULT_ALLOCATION_UI,
        ...(parsed.allocationUi || {}),
        selectedSetIdsByDomain:
          parsed.allocationUi?.selectedSetIdsByDomain &&
          typeof parsed.allocationUi.selectedSetIdsByDomain === 'object'
            ? parsed.allocationUi.selectedSetIdsByDomain
            : {},
        selectedQuarterOverride:
          parsed.allocationUi?.selectedQuarterOverride &&
          typeof parsed.allocationUi.selectedQuarterOverride === 'object' &&
          typeof parsed.allocationUi.selectedQuarterOverride.year === 'number' &&
          [1, 2, 3, 4].includes(parsed.allocationUi.selectedQuarterOverride.quarter)
            ? parsed.allocationUi.selectedQuarterOverride
            : null,
      },
      profitUi: { ...DEFAULT_PROFIT_UI, ...(parsed.profitUi || {}) },
      investmentUi: { ...DEFAULT_INVESTMENT_UI, ...(parsed.investmentUi || {}) },
      guideUi: { ...DEFAULT_GUIDE_UI, ...(parsed.guideUi || {}) },
      compareUi: { ...DEFAULT_COMPARE_UI, ...(parsed.compareUi || {}) },
      agentUi: { ...DEFAULT_AGENT_UI, ...(parsed.agentUi || {}) },
      scrollPositions:
        parsed.scrollPositions && typeof parsed.scrollPositions === 'object'
          ? parsed.scrollPositions
          : {},
    }
  } catch {
    return DEFAULT_NAVIGATION_STATE
  }
}

function saveToSessionStorage(state: NavigationState) {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage?.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Ignore storage quota or access errors
  }
}

let currentState: NavigationState = loadFromSessionStorage()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function notify() {
  listeners.forEach((listener) => {
    try {
      listener()
    } catch (e) {
      console.error(e)
    }
  })
}

function updateSlice<K extends keyof NavigationState>(
  key: K,
  updater: Partial<NavigationState[K]> | ((prev: NavigationState[K]) => NavigationState[K])
) {
  const prev = currentState[key]
  const next =
    typeof updater === 'function'
      ? updater(prev)
      : typeof prev === 'object' && prev !== null && !Array.isArray(prev)
      ? { ...prev, ...updater }
      : (updater as NavigationState[K])
  currentState = {
    ...currentState,
    [key]: next,
  }
  saveToSessionStorage(currentState)
  notify()
}

export function setNavigationState(
  updater: Partial<NavigationState> | ((prev: NavigationState) => NavigationState)
) {
  const next = typeof updater === 'function' ? updater(currentState) : { ...currentState, ...updater }
  currentState = next
  saveToSessionStorage(currentState)
  notify()
}

export function setTradingForm(
  updater: Partial<TradingFormState> | ((prev: TradingFormState) => TradingFormState)
) {
  updateSlice('tradingForm', updater)
}

export function resetTradingForm(preserveContext: boolean = true) {
  const keepContext = typeof preserveContext === 'boolean' ? preserveContext : true
  setTradingForm((prev) => {
    const nextCurrency = keepContext && prev.currency ? prev.currency : DEFAULT_TRADING_FORM.currency
    return {
      ...DEFAULT_TRADING_FORM,
      tradeType: keepContext && prev.tradeType ? prev.tradeType : DEFAULT_TRADING_FORM.tradeType,
      account: keepContext && prev.account ? prev.account : DEFAULT_TRADING_FORM.account,
      currency: nextCurrency,
      tradeDate: keepContext && prev.tradeDate ? prev.tradeDate : todayIso(),
      fxRate: keepContext ? (nextCurrency === '원화' ? 1 : '') : DEFAULT_TRADING_FORM.fxRate,
      selectedRowId: null,
    }
  })
}

export function setTradingFilters(
  updater: Partial<TradingFiltersState> | ((prev: TradingFiltersState) => TradingFiltersState)
) {
  updateSlice('tradingFilters', updater)
}

export function resetTradingFilters() {
  setTradingFilters(DEFAULT_TRADING_FILTERS)
}

export function setTradingTab(tab: TradingTab) {
  if (currentState.tradingTab === tab) return
  currentState = { ...currentState, tradingTab: tab }
  saveToSessionStorage(currentState)
  notify()
}

export function setAssetSettingsForm(
  updater: Partial<AssetSettingsFormState> | ((prev: AssetSettingsFormState) => AssetSettingsFormState)
) {
  updateSlice('assetSettingsForm', updater)
}

export function resetAssetSettingsForm(keepTradeType = true) {
  setAssetSettingsForm((prev) => ({
    ...DEFAULT_ASSET_SETTINGS_FORM,
    tradeType: keepTradeType ? prev.tradeType : '투자자산',
    maturityDate: todayIso(),
    editId: null,
    isEditing: false,
  }))
}

export function setAssetSettingsOnlyHeld(updater: boolean | ((prev: boolean) => boolean)) {
  const nextVal =
    typeof updater === 'function' ? updater(currentState.assetSettingsOnlyHeld) : updater
  if (currentState.assetSettingsOnlyHeld === nextVal) return
  currentState = { ...currentState, assetSettingsOnlyHeld: nextVal }
  saveToSessionStorage(currentState)
  notify()
}

export function setLiabilityUi(
  updater: Partial<LiabilityUiState> | ((prev: LiabilityUiState) => LiabilityUiState)
) {
  updateSlice('liabilityUi', updater)
}

export function setAssetTagUi(
  updater: Partial<AssetTagUiState> | ((prev: AssetTagUiState) => AssetTagUiState)
) {
  updateSlice('assetTagUi', updater)
}

export function setHoldingsTab(tab: HoldingsTab) {
  if (currentState.holdingsTab === tab) return
  currentState = { ...currentState, holdingsTab: tab }
  saveToSessionStorage(currentState)
  notify()
}

export function setDashboardUi(
  updater: Partial<DashboardUiState> | ((prev: DashboardUiState) => DashboardUiState)
) {
  updateSlice('dashboardUi', updater)
}

export function setLiquidityUi(
  updater: Partial<LiquidityUiState> | ((prev: LiquidityUiState) => LiquidityUiState)
) {
  updateSlice('liquidityUi', updater)
}

export function setAllocationUi(
  updater: Partial<AllocationUiState> | ((prev: AllocationUiState) => AllocationUiState)
) {
  updateSlice('allocationUi', updater)
}

export function setProfitUi(
  updater: Partial<ProfitUiState> | ((prev: ProfitUiState) => ProfitUiState)
) {
  updateSlice('profitUi', updater)
}

export function setInvestmentUi(
  updater: Partial<InvestmentUiState> | ((prev: InvestmentUiState) => InvestmentUiState)
) {
  updateSlice('investmentUi', updater)
}

export function setGuideUi(
  updater: Partial<GuideUiState> | ((prev: GuideUiState) => GuideUiState)
) {
  updateSlice('guideUi', updater)
}

export function setGuideTab(tab: string) {
  if (currentState.guideUi.activeTab === tab) return
  setGuideUi({ activeTab: tab })
}

export function setCompareUi(
  updater: Partial<CompareUiState> | ((prev: CompareUiState) => CompareUiState)
) {
  updateSlice('compareUi', updater)
}

export function setAgentUi(
  updater: Partial<AgentUiState> | ((prev: AgentUiState) => AgentUiState)
) {
  updateSlice('agentUi', updater)
}

export function getAgentUiSnapshot(): AgentUiState {
  return currentState.agentUi
}

export function getScrollPosition(key: string): number {
  const val = currentState.scrollPositions?.[key]
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0
}

export function setScrollPosition(key: string, y: number) {
  const nextY = Math.max(0, Math.round(y))
  if (currentState.scrollPositions[key] === nextY) return
  currentState = {
    ...currentState,
    scrollPositions: {
      ...currentState.scrollPositions,
      [key]: nextY,
    },
  }
  saveToSessionStorage(currentState)
}

// Direct store objects (for headless / test inspection)
export const navigationStore = { getState: () => currentState, setState: setNavigationState, subscribe }
export const tradingFormStore = { getState: () => currentState.tradingForm, setState: setTradingForm, reset: resetTradingForm, subscribe }
export const tradingFiltersStore = { getState: () => currentState.tradingFilters, setState: setTradingFilters, reset: resetTradingFilters, subscribe }
export const tradingTabStore = { getState: () => currentState.tradingTab, setState: setTradingTab, subscribe }
export const assetSettingsStore = { getState: () => currentState.assetSettingsForm, setState: setAssetSettingsForm, reset: resetAssetSettingsForm, subscribe }
export const assetSettingsOnlyHeldStore = { getState: () => currentState.assetSettingsOnlyHeld, setState: setAssetSettingsOnlyHeld, subscribe }
export const holdingsTabStore = { getState: () => currentState.holdingsTab, setState: setHoldingsTab, subscribe }

// React Hooks backed by useSyncExternalStore (stable server snapshots)
export function useTradingFormStore() {
  const form = useSyncExternalStore(subscribe, () => currentState.tradingForm, () => DEFAULT_NAVIGATION_STATE.tradingForm)
  return useMemo(() => {
    const tuple = [form, setTradingForm] as const
    return Object.assign(tuple, { form, setForm: setTradingForm, setTradingForm, resetForm: resetTradingForm, resetTradingForm, ...form })
  }, [form])
}

export function useTradingFiltersStore() {
  const filters = useSyncExternalStore(subscribe, () => currentState.tradingFilters, () => DEFAULT_NAVIGATION_STATE.tradingFilters)
  return useMemo(() => {
    const tuple = [filters, setTradingFilters] as const
    return Object.assign(tuple, { filters, setFilters: setTradingFilters, setTradingFilters, resetFilters: resetTradingFilters, resetTradingFilters, ...filters })
  }, [filters])
}

export function useTradingTabStore() {
  const tab = useSyncExternalStore(subscribe, () => currentState.tradingTab, () => DEFAULT_NAVIGATION_STATE.tradingTab)
  return useMemo(() => {
    const tuple = [tab, setTradingTab] as const
    return Object.assign(tuple, { tradingTab: tab, setTradingTab, activeTab: tab, setActiveTab: setTradingTab })
  }, [tab])
}

export function useAssetSettingsStore() {
  const form = useSyncExternalStore(subscribe, () => currentState.assetSettingsForm, () => DEFAULT_NAVIGATION_STATE.assetSettingsForm)
  return useMemo(() => {
    const tuple = [form, setAssetSettingsForm] as const
    return Object.assign(tuple, { form, setForm: setAssetSettingsForm, setAssetSettingsForm, resetForm: resetAssetSettingsForm, resetAssetSettingsForm, ...form })
  }, [form])
}

export function useAssetSettingsOnlyHeldStore() {
  const onlyHeld = useSyncExternalStore(subscribe, () => currentState.assetSettingsOnlyHeld, () => DEFAULT_NAVIGATION_STATE.assetSettingsOnlyHeld)
  return useMemo(() => {
    const tuple = [onlyHeld, setAssetSettingsOnlyHeld] as const
    return Object.assign(tuple, { onlyHeld, setOnlyHeld: setAssetSettingsOnlyHeld })
  }, [onlyHeld])
}

export function useLiabilityUiStore() {
  const state = useSyncExternalStore(subscribe, () => currentState.liabilityUi, () => DEFAULT_NAVIGATION_STATE.liabilityUi)
  return useMemo(() => [state, setLiabilityUi] as const, [state])
}

export function useAssetTagUiStore() {
  const state = useSyncExternalStore(subscribe, () => currentState.assetTagUi, () => DEFAULT_NAVIGATION_STATE.assetTagUi)
  return useMemo(() => [state, setAssetTagUi] as const, [state])
}

export function useHoldingsTabStore() {
  const tab = useSyncExternalStore(subscribe, () => currentState.holdingsTab, () => DEFAULT_NAVIGATION_STATE.holdingsTab)
  return useMemo(() => {
    const tuple = [tab, setHoldingsTab] as const
    return Object.assign(tuple, { holdingsTab: tab, setHoldingsTab, activeTab: tab, setActiveTab: setHoldingsTab })
  }, [tab])
}

export function useDashboardUiStore() {
  const state = useSyncExternalStore(subscribe, () => currentState.dashboardUi, () => DEFAULT_NAVIGATION_STATE.dashboardUi)
  return useMemo(() => [state, setDashboardUi] as const, [state])
}

export function useLiquidityUiStore() {
  const state = useSyncExternalStore(subscribe, () => currentState.liquidityUi, () => DEFAULT_NAVIGATION_STATE.liquidityUi)
  return useMemo(() => [state, setLiquidityUi] as const, [state])
}

export function useAllocationUiStore() {
  const state = useSyncExternalStore(subscribe, () => currentState.allocationUi, () => DEFAULT_NAVIGATION_STATE.allocationUi)
  return useMemo(() => [state, setAllocationUi] as const, [state])
}

export function useProfitUiStore() {
  const state = useSyncExternalStore(subscribe, () => currentState.profitUi, () => DEFAULT_NAVIGATION_STATE.profitUi)
  return useMemo(() => [state, setProfitUi] as const, [state])
}

export function useInvestmentUiStore() {
  const state = useSyncExternalStore(subscribe, () => currentState.investmentUi, () => DEFAULT_NAVIGATION_STATE.investmentUi)
  return useMemo(() => [state, setInvestmentUi] as const, [state])
}

export function useGuideUiStore() {
  const state = useSyncExternalStore(subscribe, () => currentState.guideUi, () => DEFAULT_NAVIGATION_STATE.guideUi)
  return useMemo(() => [state, setGuideUi] as const, [state])
}

export function useGuideTabStore() {
  const tab = useSyncExternalStore(subscribe, () => currentState.guideUi.activeTab, () => DEFAULT_NAVIGATION_STATE.guideUi.activeTab)
  return useMemo(() => [tab, setGuideTab] as const, [tab])
}

export function useCompareUiStore() {
  const state = useSyncExternalStore(subscribe, () => currentState.compareUi, () => DEFAULT_NAVIGATION_STATE.compareUi)
  return useMemo(() => [state, setCompareUi] as const, [state])
}

export function useNavigationStore() {
  const state = useSyncExternalStore(subscribe, () => currentState, () => DEFAULT_NAVIGATION_STATE)
  return useMemo(
    () => ({
      state,
      setNavigationState,
      tradingForm: state.tradingForm,
      setTradingForm,
      resetTradingForm,
      tradingFilters: state.tradingFilters,
      setTradingFilters,
      resetTradingFilters,
      tradingTab: state.tradingTab,
      setTradingTab,
      assetSettingsForm: state.assetSettingsForm,
      setAssetSettingsForm,
      resetAssetSettingsForm,
      assetSettingsOnlyHeld: state.assetSettingsOnlyHeld,
      setAssetSettingsOnlyHeld,
      holdingsTab: state.holdingsTab,
      setHoldingsTab,
    }),
    [state]
  )
}
