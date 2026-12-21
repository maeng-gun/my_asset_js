import {
  AccountIpsRule,
  AlmConfigRow,
  CorridorRule,
  LtcmaAssetInput,
  LtcmaModelInputs,
  MAJOR_9_KEYS,
  Major9Key,
  Weights9,
  createZeroWeights9,
  resolveGlidePathEquityPct,
} from './alm-tpa-types'

export type ParameterDomain = 'COMMON' | 'REF' | 'SAA' | 'TAA'
export const ALL_PARAMETER_DOMAINS: readonly ParameterDomain[] = ['REF', 'SAA', 'TAA', 'COMMON'] as const

export const PARAMETER_DOMAIN_META: Record<
  ParameterDomain,
  { code: ParameterDomain; label: string; shortLabel: string; description: string }
> = {
  REF: {
    code: 'REF',
    label: '1. Ref·공통 파라미터',
    shortLabel: 'Ref·공통',
    description: '1층 기준선(글라이드패스·DM:EM·기준채권) · 금리 · β_eq · 9대 BM · 시장 추정규칙',
  },
  SAA: {
    code: 'SAA',
    label: '2. SAA 파라미터',
    shortLabel: 'SAA 모델',
    description: 'BL 전역 모수 · 9대 세후 LTCMA · 9×9 상관계수 · 2층 SAA/TPA 가드레일',
  },
  TAA: {
    code: 'TAA',
    label: '3. TAA 파라미터',
    shortLabel: 'TAA 모델',
    description: '3층 TAA 전술 한도 · Z-Score 윈도우 · 4축 거시지표 · 9대 자산군 민감도',
  },
  COMMON: {
    code: 'COMMON',
    label: '4. 공통·실행 파라미터',
    shortLabel: '실행 규칙',
    description: '4층 계좌배정·실행 규칙 · 비례 리밸런싱 밴드 · 11계좌 IPS 제약 · 절세 솔버',
  },
}

export type ParameterSetStatus = 'draft' | 'proposed' | 'active' | 'archived'
export type ParameterTriggerSource =
  | 'migration_seed'
  | 'auto_refresh'
  | 'agent_research'
  | 'manual_clone'

export type ParameterSourceType = 'auto' | 'manual' | 'agent_research' | 'derived'

export type ParameterGroup =
  | 'ltcma'
  | 'covariance'
  | 'beta_eq'
  | 'rates'
  | 'guardrails'
  | 'corridor'
  | 'taa_rules'
  | 'taa_sensitivity'
  | 'ref_policy'
  | 'account_ips'
  | 'solver'
  | 'benchmarks'
  | 'estimation_rules'

export const ALL_PARAMETER_GROUPS: readonly ParameterGroup[] = [
  'ltcma',
  'covariance',
  'beta_eq',
  'rates',
  'guardrails',
  'corridor',
  'taa_rules',
  'taa_sensitivity',
  'ref_policy',
  'account_ips',
  'solver',
  'benchmarks',
  'estimation_rules',
] as const

export interface RefreshSourceStatus {
  source: 'yahoo' | 'ecos' | 'fred' | 'glide_path'
  status: 'OK' | 'API_KEY_MISSING' | 'PARTIAL' | 'ERROR'
  message: string
  updatedKeys?: number
}

export interface ParameterSetRow {
  id: number
  domain?: ParameterDomain
  domain_version?: number
  version_label: string
  as_of_date: string
  status: ParameterSetStatus
  trigger_source: ParameterTriggerSource
  base_set_id: number | null
  notes: string | null
  refresh_report: {
    sources?: RefreshSourceStatus[]
    refreshedAt?: string
    summary?: string
  } | null
  approved_at: string | null
  created_at: string
  updated_at: string
}

export function formatModelCode(
  set: Pick<ParameterSetRow, 'id' | 'domain' | 'domain_version'> | null | undefined
): string {
  if (!set) return '-'
  if (set.domain && set.domain_version) {
    return `${set.domain} #${set.domain_version}`
  }
  return `#${set.id}`
}

export function getDomainForParam(group: ParameterGroup, key: string): ParameterDomain {
  if (
    group === 'ref_policy' ||
    group === 'rates' ||
    group === 'beta_eq' ||
    group === 'benchmarks' ||
    group === 'estimation_rules'
  ) {
    return 'REF'
  }
  if (group === 'ltcma' || group === 'covariance') return 'SAA'
  if (group === 'taa_rules' || group === 'taa_sensitivity') return 'TAA'
  if (group === 'guardrails') {
    return key === 'taa_beta_tol_pct' || key === 'taa_max_asset_tilt_pct' ? 'TAA' : 'SAA'
  }
  return 'COMMON'
}

export interface ParameterValueRow {
  id: number
  set_id: number
  param_group: ParameterGroup
  param_key: string
  asset_scope: string
  value_json: unknown
  auto_proposed_json: unknown | null
  source_type: ParameterSourceType
  calc_rule: string | null
  data_window: string | null
  source_ref: string | null
  updated_at: string
}

export interface ParameterProvenance {
  sourceType: ParameterSourceType
  calcRule: string | null
  dataWindow: string | null
  sourceRef: string | null
  updatedAt: string
  autoProposedJson: unknown | null
}

export type BmCurrency = 'AUTO' | 'KRW' | 'USD' | 'JPY' | 'EUR'

export interface BmAssetConfig {
  primaryTicker: string
  primaryCurrency: BmCurrency
  proxyTicker: string
  proxyCurrency: BmCurrency
  volMode: 'market' | 'htm_bond' | 'cash'
  htmVolScale?: number
  htmBetaCap?: number
}

export interface MarketEstimationConfig {
  windowYears: number
  frequency: 'weekly'
  volSampleWeight: number
  volEwmaWeight: number
  ewmaLambda: number
  ewmaWindowYears: number
  taxRateInterest: number
  cashVolFloorPct: number
  htmVolCapPct: number
  minPrimaryCoverageRatio: number
}

export interface TaaIndicatorRule {
  id: string
  label: string
  source: 'fred' | 'ecos' | 'yahoo'
  seriesId: string
  weight: number
  direction: 1 | -1
  windowYears: number
  transform: 'level' | 'yoy'
}

export interface TaaIndicatorDetail {
  axis: 'cycle' | 'inflationRates' | 'valuationFx' | 'policyEvent'
  id: string
  label: string
  source: 'fred' | 'ecos' | 'yahoo'
  seriesId: string
  status: 'OK' | 'API_KEY_MISSING' | 'ERROR'
  latestValue?: number | null
  mean10Y?: number | null
  std10Y?: number | null
  zScore?: number | null
  weightedContribution?: number | null
  message?: string
}

export interface LatestAutoScorecard {
  cycle: number | null
  inflationRates: number | null
  valuationFx: number | null
  policyEvent: number | null
  computedAt: string | null
  details: TaaIndicatorDetail[]
}

export interface GuardrailsConfig {
  saaBetaTolPct: number
  taaBetaTolPct: number
  taaMaxAssetTiltPct: number
  teWarnPct: number
  rcRatioWarn: number
  rcMinWeightPct: number
  satelliteMaxPct: number
  singleClusterMaxPct: number
  individualStockTotalMaxPct: number
  singleStockMaxPct: number
}

export interface RefPolicyConfig {
  equityTotalPct: number
  dmEmSplitRatio: {
    dm: number
    em: number
  }
  bondAssetKey: Major9Key
}

export const DEFAULT_ASSET_BUY_ORDER: readonly Major9Key[] = [
  '만기보유채권',
  '시장형채권',
  '선진국주식',
  '국내주식',
  '신흥국주식',
  '인컴자산',
  '귀금속',
  '원자재',
]

export function normalizeAssetBuyOrder(raw: unknown): Major9Key[] {
  const valid = new Set<string>(DEFAULT_ASSET_BUY_ORDER)
  const out: Major9Key[] = []
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const s = String(item ?? '').trim()
      if (valid.has(s) && !out.includes(s as Major9Key)) {
        out.push(s as Major9Key)
      }
    }
  }
  for (const k of DEFAULT_ASSET_BUY_ORDER) {
    if (!out.includes(k)) out.push(k)
  }
  return out
}

export interface AllocationParameterBundle {
  set: ParameterSetRow
  domainSets: Record<ParameterDomain, ParameterSetRow>
  rawValues: ParameterValueRow[]
  ltcma: LtcmaModelInputs
  corrMatrix: number[][]
  betaEqMap: Record<Major9Key, number>
  rates: {
    riskFreeRatePct: number
  }
  guardrails: GuardrailsConfig
  corridorRule: CorridorRule
  refPolicy: RefPolicyConfig
  refWeights: Weights9
  taaRules: {
    zScoreWindowYears: number
    axisIndicators: {
      cycle: TaaIndicatorRule[]
      inflationRates: TaaIndicatorRule[]
      valuationFx: TaaIndicatorRule[]
      policyEvent: TaaIndicatorRule[]
    }
    latestAutoScorecard: LatestAutoScorecard
  }
  taaSensitivity: {
    axisWeights: [number, number, number, number]
    tiltScaleMultiplier: number
    axisSensitivity: Record<Major9Key, [number, number, number, number]>
  }
  accountIpsRules: Record<string, AccountIpsRule>
  pensionAccounts: string[]
  nonPensionMortgageAccounts: string[]
  solver: {
    assetBuyOrder: Major9Key[]
    buyPriority: Record<Major9Key, string[]>
    hubCashReserveRatio: number
    pensionSafeCodes: string[]
    minRebalanceUnitKrw: number
  }
  benchmarks: Record<Major9Key, BmAssetConfig>
  estimationRules: MarketEstimationConfig
  provenanceMap: Record<string, ParameterProvenance>
}

export class MissingActiveParameterSetError extends Error {
  constructor(message = '활성(active) 모델 파라미터 세트가 설정되어 있지 않습니다.') {
    super(message)
    this.name = 'MissingActiveParameterSetError'
  }
}

export function makeProvenanceKey(
  group: ParameterGroup,
  key: string,
  scope = '_GLOBAL'
): string {
  return `${group}:${key}:${scope}`
}

/**
 * Derive current target equity reference (%) from alm_config.glide_path and birth_year.
 * Delegates to resolveGlidePathEquityPct SSOT.
 */
export function deriveGlidePathEquityPct(
  almConfig: AlmConfigRow | null | undefined,
  asOfYear = new Date().getFullYear()
): number | null {
  if (!almConfig) return null
  const birthYear = Number(almConfig.birth_year)
  if (!Number.isFinite(birthYear) || birthYear <= 1900) return null
  return resolveGlidePathEquityPct(asOfYear - birthYear, almConfig)
}

export function buildRefWeightsFromPolicy(refPolicy: RefPolicyConfig): Weights9 {
  const out = createZeroWeights9()
  const eqTotal = Math.max(0, Math.min(100, Number(refPolicy.equityTotalPct)))
  const dmRatio = Number(refPolicy.dmEmSplitRatio.dm)
  const emRatio = Number(refPolicy.dmEmSplitRatio.em)
  const ratioSum = dmRatio + emRatio
  const normDm = ratioSum > 0 ? dmRatio / ratioSum : 0
  const normEm = ratioSum > 0 ? emRatio / ratioSum : 0

  out.선진국주식 = Number((eqTotal * normDm).toFixed(2))
  out.신흥국주식 = Number((eqTotal * normEm).toFixed(2))
  out[refPolicy.bondAssetKey] = Number((100 - out.선진국주식 - out.신흥국주식).toFixed(2))
  return out
}

function isDomainSetMap(
  input: ParameterSetRow | Partial<Record<ParameterDomain, ParameterSetRow>>
): input is Partial<Record<ParameterDomain, ParameterSetRow>> {
  return !('version_label' in input)
}

export function hydrateParameterBundle(
  setOrDomainSets: ParameterSetRow | Partial<Record<ParameterDomain, ParameterSetRow>>,
  valueRows: ParameterValueRow[],
  almConfig?: AlmConfigRow | null,
  nonPensionAccountsOverride?: string[] | null
): AllocationParameterBundle {
  let domainSets: Record<ParameterDomain, ParameterSetRow>
  let setRow: ParameterSetRow

  if (isDomainSetMap(setOrDomainSets)) {
    const fallback =
      setOrDomainSets.COMMON ||
      setOrDomainSets.SAA ||
      setOrDomainSets.TAA ||
      setOrDomainSets.REF
    if (!fallback) {
      throw new Error('활성 파라미터 세트 정보가 비어 있습니다.')
    }
    domainSets = {
      COMMON: setOrDomainSets.COMMON ?? { ...fallback, domain: 'COMMON', domain_version: 1 },
      REF: setOrDomainSets.REF ?? { ...fallback, domain: 'REF', domain_version: 1 },
      SAA: setOrDomainSets.SAA ?? { ...fallback, domain: 'SAA', domain_version: 1 },
      TAA: setOrDomainSets.TAA ?? { ...fallback, domain: 'TAA', domain_version: 1 },
    }
    setRow = domainSets.COMMON
  } else {
    setRow = setOrDomainSets
    domainSets = {
      COMMON: setRow,
      REF: setRow,
      SAA: setRow,
      TAA: setRow,
    }
  }
  const byKey = new Map<string, ParameterValueRow>()
  const provenanceMap: Record<string, ParameterProvenance> = {}

  for (const r of valueRows) {
    const mapKey = makeProvenanceKey(r.param_group, r.param_key, r.asset_scope)
    byKey.set(mapKey, r)
    provenanceMap[mapKey] = {
      sourceType: r.source_type,
      calcRule: r.calc_rule,
      dataWindow: r.data_window,
      sourceRef: r.source_ref,
      updatedAt: r.updated_at,
      autoProposedJson: r.auto_proposed_json,
    }
  }

  const requireRow = (group: ParameterGroup, key: string, scope = '_GLOBAL'): ParameterValueRow => {
    const found = byKey.get(makeProvenanceKey(group, key, scope))
    if (!found) {
      throw new Error(
        `파라미터 세트(${setRow.version_label})에 필수 항목이 누락되었습니다: ${group}.${key}[${scope}]`
      )
    }
    return found
  }

  const requireNum = (group: ParameterGroup, key: string, scope = '_GLOBAL'): number => {
    const val = Number(requireRow(group, key, scope).value_json)
    if (!Number.isFinite(val)) {
      throw new Error(`유효하지 않은 숫자 파라미터: ${group}.${key}[${scope}]`)
    }
    return val
  }

  // 1. LTCMA
  const ltcmaAssets = {} as Record<Major9Key, LtcmaAssetInput>
  for (const k of MAJOR_9_KEYS) {
    ltcmaAssets[k] = {
      expectedReturnPct: requireNum('ltcma', 'expected_return_pct', k),
      volatilityPct: requireNum('ltcma', 'volatility_pct', k),
      blViewReturnPct: requireNum('ltcma', 'bl_view_return_pct', k),
      viewConfidence: requireNum('ltcma', 'view_confidence', k),
      minWeightPct: requireNum('ltcma', 'min_weight_pct', k),
      maxWeightPct: requireNum('ltcma', 'max_weight_pct', k),
    }
  }
  const ltcma: LtcmaModelInputs = {
    horizonYears: requireNum('ltcma', 'horizon_years'),
    riskAversion: requireNum('ltcma', 'risk_aversion'),
    tau: requireNum('ltcma', 'tau'),
    shrinkageLambda: requireNum('ltcma', 'shrinkage_lambda'),
    assets: ltcmaAssets,
  }

  // 2. Covariance (9x9 correlation matrix)
  const corrMatrix = requireRow('covariance', 'corr_matrix').value_json as number[][]
  if (!Array.isArray(corrMatrix) || corrMatrix.length !== MAJOR_9_KEYS.length) {
    throw new Error('9×9 상관계수 행렬(covariance.corr_matrix) 형식이 올바르지 않습니다.')
  }

  // 3. Beta eq
  const betaEqMap = {} as Record<Major9Key, number>
  for (const k of MAJOR_9_KEYS) {
    betaEqMap[k] = requireNum('beta_eq', 'beta_eq', k)
  }

  // 4. Rates
  const rates = {
    riskFreeRatePct: requireNum('rates', 'risk_free_rate_pct'),
  }

  // 5. Guardrails
  const guardrails: GuardrailsConfig = {
    saaBetaTolPct: requireNum('guardrails', 'saa_beta_tol_pct'),
    taaBetaTolPct: requireNum('guardrails', 'taa_beta_tol_pct'),
    taaMaxAssetTiltPct: requireNum('guardrails', 'taa_max_asset_tilt_pct'),
    teWarnPct: requireNum('guardrails', 'te_warn_pct'),
    rcRatioWarn: requireNum('guardrails', 'rc_ratio_warn'),
    rcMinWeightPct: requireNum('guardrails', 'rc_min_weight_pct'),
    satelliteMaxPct: requireNum('guardrails', 'satellite_max_pct'),
    singleClusterMaxPct: requireNum('guardrails', 'single_cluster_max_pct'),
    individualStockTotalMaxPct: requireNum('guardrails', 'individual_stock_total_max_pct'),
    singleStockMaxPct: requireNum('guardrails', 'single_stock_max_pct'),
  }

  // 6. Corridor
  const corridorRaw = requireRow('corridor', 'corridor_rule').value_json as CorridorRule
  const corridorRule: CorridorRule = {
    max_abs_pct: Number(corridorRaw.max_abs_pct),
    min_abs_pct: Number(corridorRaw.min_abs_pct),
    relative_ratio: Number(corridorRaw.relative_ratio),
  }

  // 7. Ref Policy (also honor glide_path if almConfig provided and ref_policy uses derived)
  const storedEqTotal = requireNum('ref_policy', 'equity_total_pct')
  const dmEmRaw = requireRow('ref_policy', 'dm_em_split_ratio').value_json as {
    dm: number
    em: number
  }
  const bondAssetKey = String(requireRow('ref_policy', 'bond_asset_key').value_json) as Major9Key
  const glideDerivedEq = deriveGlidePathEquityPct(almConfig)
  const refPolicy: RefPolicyConfig = {
    equityTotalPct: storedEqTotal,
    dmEmSplitRatio: {
      dm: Number(dmEmRaw.dm),
      em: Number(dmEmRaw.em),
    },
    bondAssetKey,
  }
  // Keep glideDerivedEq available on refPolicy only when stored matches or on refresh; active reads stored value
  void glideDerivedEq
  const refWeights = buildRefWeightsFromPolicy(refPolicy)

  // 8. TAA Rules (zScoreWindowYears falls back to legacy estimation_rules.zScoreWindowYears for archived sets)
  const estRawPre = requireRow('estimation_rules', 'market_estimation_config')
    .value_json as Partial<MarketEstimationConfig> & { zScoreWindowYears?: number }
  const zWindowRow = byKey.get(makeProvenanceKey('taa_rules', 'z_score_window_years', '_GLOBAL'))
  const zScoreWindowYears = Number(
    zWindowRow ? zWindowRow.value_json : estRawPre.zScoreWindowYears ?? 10
  )
  const taaRules = {
    zScoreWindowYears: Number.isFinite(zScoreWindowYears) && zScoreWindowYears > 0 ? zScoreWindowYears : 10,
    axisIndicators: {
      cycle: requireRow('taa_rules', 'axis_indicators', 'cycle').value_json as TaaIndicatorRule[],
      inflationRates: requireRow('taa_rules', 'axis_indicators', 'inflationRates')
        .value_json as TaaIndicatorRule[],
      valuationFx: requireRow('taa_rules', 'axis_indicators', 'valuationFx')
        .value_json as TaaIndicatorRule[],
      policyEvent: requireRow('taa_rules', 'axis_indicators', 'policyEvent')
        .value_json as TaaIndicatorRule[],
    },
    latestAutoScorecard: requireRow('taa_rules', 'latest_auto_scorecard')
      .value_json as LatestAutoScorecard,
  }

  // 9. TAA Sensitivity
  const axisWeightsRaw = requireRow('taa_sensitivity', 'axis_weights').value_json as number[]
  const tiltScaleMultiplier = requireNum('taa_sensitivity', 'tilt_scale_multiplier')
  const axisSensitivity = {} as Record<Major9Key, [number, number, number, number]>
  for (const k of MAJOR_9_KEYS) {
    const arr = requireRow('taa_sensitivity', 'axis_sensitivity', k).value_json as number[]
    axisSensitivity[k] = [Number(arr[0]), Number(arr[1]), Number(arr[2]), Number(arr[3])]
  }
  const taaSensitivity = {
    axisWeights: [
      Number(axisWeightsRaw[0]),
      Number(axisWeightsRaw[1]),
      Number(axisWeightsRaw[2]),
      Number(axisWeightsRaw[3]),
    ] as [number, number, number, number],
    tiltScaleMultiplier,
    axisSensitivity,
  }

  // 10. Account IPS Rules
  const accountIpsRows = valueRows.filter(
    (r) => r.param_group === 'account_ips' && r.param_key === 'account_rule'
  )
  if (accountIpsRows.length === 0) {
    throw new Error(`파라미터 세트(${setRow.version_label})에 account_ips 규칙이 없습니다.`)
  }
  const accountIpsRules: Record<string, AccountIpsRule> = {}
  const pensionAccounts: string[] = []
  const nonPensionMortgageAccounts: string[] = []

  for (const row of accountIpsRows) {
    const rule = row.value_json as AccountIpsRule
    accountIpsRules[rule.account] = rule
    if (
      rule.taxWrapper === 'pension_savings' ||
      rule.taxWrapper === 'dc' ||
      rule.taxWrapper === 'irp'
    ) {
      pensionAccounts.push(rule.account)
    }
    if (rule.includeInMaturityDebtBuffer) {
      nonPensionMortgageAccounts.push(rule.account)
    }
  }

  const hasNonPensionOverride =
    Array.isArray(nonPensionAccountsOverride) && nonPensionAccountsOverride.length > 0
  const resolvedNonPensionAccounts = hasNonPensionOverride
    ? Array.from(new Set(nonPensionAccountsOverride))
    : nonPensionMortgageAccounts

  if (hasNonPensionOverride) {
    const overrideSet = new Set(resolvedNonPensionAccounts)
    for (const acct of Object.keys(accountIpsRules)) {
      accountIpsRules[acct] = {
        ...accountIpsRules[acct],
        includeInMaturityDebtBuffer: overrideSet.has(acct),
      }
    }
  }

  // 11. Solver
  const rawAssetBuyOrder = byKey.get(makeProvenanceKey('solver', 'asset_buy_order', '_GLOBAL'))?.value_json
  const assetBuyOrder = normalizeAssetBuyOrder(rawAssetBuyOrder)
  const buyPriority = {} as Record<Major9Key, string[]>
  for (const k of MAJOR_9_KEYS) {
    buyPriority[k] = requireRow('solver', 'buy_priority', k).value_json as string[]
  }
  const solver = {
    assetBuyOrder,
    buyPriority,
    hubCashReserveRatio: requireNum('solver', 'hub_cash_reserve_ratio'),
    pensionSafeCodes: requireRow('solver', 'pension_safe_codes').value_json as string[],
    minRebalanceUnitKrw: requireNum('solver', 'min_rebalance_unit_krw'),
  }

  // 12. Benchmarks
  const benchmarks = {} as Record<Major9Key, BmAssetConfig>
  for (const k of MAJOR_9_KEYS) {
    const raw = requireRow('benchmarks', 'bm_config', k).value_json as BmAssetConfig
    benchmarks[k] = {
      primaryTicker: raw.primaryTicker,
      primaryCurrency: raw.primaryCurrency || 'AUTO',
      proxyTicker: raw.proxyTicker,
      proxyCurrency: raw.proxyCurrency || 'AUTO',
      volMode: raw.volMode || 'market',
      htmVolScale: raw.htmVolScale,
      htmBetaCap: raw.htmBetaCap,
    }
  }

  // 13. Estimation rules
  const estRaw = requireRow('estimation_rules', 'market_estimation_config')
    .value_json as MarketEstimationConfig
  const estimationRules: MarketEstimationConfig = {
    windowYears: Number(estRaw.windowYears),
    frequency: estRaw.frequency || 'weekly',
    volSampleWeight: Number(estRaw.volSampleWeight),
    volEwmaWeight: Number(estRaw.volEwmaWeight),
    ewmaLambda: Number(estRaw.ewmaLambda),
    ewmaWindowYears: Number(estRaw.ewmaWindowYears),
    taxRateInterest: Number(estRaw.taxRateInterest),
    cashVolFloorPct: Number(estRaw.cashVolFloorPct),
    htmVolCapPct: Number(estRaw.htmVolCapPct),
    minPrimaryCoverageRatio: Number(estRaw.minPrimaryCoverageRatio),
  }

  return {
    set: setRow,
    domainSets,
    rawValues: valueRows,
    ltcma,
    corrMatrix,
    betaEqMap,
    rates,
    guardrails,
    corridorRule,
    refPolicy,
    refWeights,
    taaRules,
    taaSensitivity,
    accountIpsRules,
    pensionAccounts,
    nonPensionMortgageAccounts: resolvedNonPensionAccounts,
    solver,
    benchmarks,
    estimationRules,
    provenanceMap,
  }
}
