import type { AllocationParameterBundle } from './parameter-types'

export const MAJOR_9_KEYS = [
  '선진국주식',
  '신흥국주식',
  '국내주식',
  '귀금속',
  '원자재',
  '인컴자산',
  '만기보유채권',
  '시장형채권',
  '현금성자산',
] as const

export type Major9Key = (typeof MAJOR_9_KEYS)[number]

export type Weights9 = Record<Major9Key, number>

export type Allo6ColKey =
  | '해외주식'
  | '국내주식'
  | '실물자산'
  | '인컴자산'
  | '만기보유채권'
  | '시장형채권'

export interface Allo6Input {
  국내주식: number
  해외주식: number
  만기보유채권: number
  시장형채권: number
  실물자산: number
  인컴자산: number
}

export interface LeafSubRowDef {
  자산군: string
  세부자산군: string
  세부자산군2: string
  name: string
}

export interface Major9AssetDef {
  key: Major9Key
  label: string
  shortLabel: string
  alloDbCol: Allo6ColKey | null
  color: string
  subRows: LeafSubRowDef[]
}

export const MAJOR_9_ASSETS: Major9AssetDef[] = [
  {
    key: '선진국주식',
    label: '1. 선진국주식',
    shortLabel: '선진국',
    alloDbCol: '해외주식',
    color: '#38bdf8',
    subRows: [
      { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', name: '선진국 인덱스' },
      { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '종목', name: '선진국 종목' },
      { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '테마', name: '선진국 테마' },
    ],
  },
  {
    key: '신흥국주식',
    label: '2. 신흥국주식',
    shortLabel: '신흥국',
    alloDbCol: '국내주식',
    color: '#10b981',
    subRows: [
      { 자산군: '주식', 세부자산군: '신흥국', 세부자산군2: '인덱스', name: '신흥국 인덱스' },
      { 자산군: '주식', 세부자산군: '신흥국', 세부자산군2: '테마', name: '신흥국 테마' },
      { 자산군: '주식', 세부자산군: '신흥국', 세부자산군2: '종목', name: '신흥국 종목' },
    ],
  },
  {
    key: '국내주식',
    label: '3. 국내주식',
    shortLabel: '국내주식',
    alloDbCol: '국내주식',
    color: '#34d399',
    subRows: [
      { 자산군: '주식', 세부자산군: '국내', 세부자산군2: '인덱스', name: '국내 인덱스' },
      { 자산군: '주식', 세부자산군: '국내', 세부자산군2: '종목', name: '국내 종목' },
      { 자산군: '주식', 세부자산군: '국내', 세부자산군2: '테마', name: '국내 테마' },
    ],
  },
  {
    key: '귀금속',
    label: '4. 귀금속 (금현물)',
    shortLabel: '귀금속',
    alloDbCol: '실물자산',
    color: '#fbbf24',
    subRows: [
      { 자산군: '대체자산', 세부자산군: '실물자산', 세부자산군2: '귀금속', name: '실물자산 귀금속' },
    ],
  },
  {
    key: '원자재',
    label: '5. 원자재',
    shortLabel: '원자재',
    alloDbCol: '실물자산',
    color: '#f97316',
    subRows: [
      { 자산군: '대체자산', 세부자산군: '실물자산', 세부자산군2: '원자재', name: '실물자산 원자재' },
    ],
  },
  {
    key: '인컴자산',
    label: '6. 인컴자산',
    shortLabel: '인컴자산',
    alloDbCol: '인컴자산',
    color: '#a78bfa',
    subRows: [
      { 자산군: '대체자산', 세부자산군: '인컴자산', 세부자산군2: '국내', name: '인컴자산 국내' },
      { 자산군: '대체자산', 세부자산군: '인컴자산', 세부자산군2: '해외', name: '인컴자산 해외' },
    ],
  },
  {
    key: '만기보유채권',
    label: '7. 만기보유채권',
    shortLabel: '만기채권',
    alloDbCol: '만기보유채권',
    color: '#818cf8',
    subRows: [
      { 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '안전자산', name: '만기보유 안전자산' },
      { 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '크레딧', name: '만기보유 크레딧' },
    ],
  },
  {
    key: '시장형채권',
    label: '8. 시장형채권',
    shortLabel: '시장채권',
    alloDbCol: '시장형채권',
    color: '#60a5fa',
    subRows: [
      { 자산군: '채권', 세부자산군: '시장형', 세부자산군2: '국내', name: '시장형 국내' },
      { 자산군: '채권', 세부자산군: '시장형', 세부자산군2: '해외', name: '시장형 해외' },
    ],
  },
  {
    key: '현금성자산',
    label: '9. 현금성자산',
    shortLabel: '현금성',
    alloDbCol: null,
    color: '#94a3b8',
    subRows: [
      { 자산군: '현금성', 세부자산군: '금융상품', 세부자산군2: '원화상품', name: '금융상품 원화상품' },
      { 자산군: '현금성', 세부자산군: '금융상품', 세부자산군2: '단기ETF', name: '금융상품 단기ETF' },
      { 자산군: '현금성', 세부자산군: '금융상품', 세부자산군2: '외화상품', name: '금융상품 외화상품' },
      { 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', name: '현금 원화' },
      { 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '외환', name: '현금 외환' },
    ],
  },
]

export type TaxWrapperType =
  | 'general'
  | 'gold_tax_free'
  | 'isa'
  | 'pension_savings'
  | 'dc'
  | 'irp'
  | 'child_general'

export interface AccountIpsRule {
  account: string
  owner: '본인' | '배우자' | '자녀'
  taxWrapper: TaxWrapperType
  isHub: boolean
  withdrawalAllowed: boolean
  allowNewContribution: boolean
  fundedFromHub?: string
  annualContributionCapKrw?: number | null
  remainingTotalContributionCapKrw?: number | null
  inflowHorizonYears?: number | null
  maturityYear?: number | null
  fxOnly: boolean
  allowForeignCurrency: boolean
  allowIndividualStock: boolean
  riskyAssetLimit: number | null
  allowedMajor9: Major9Key[]
  exclusiveMajor9?: Major9Key
  sellTaxPenalty: number
  priorityForHtm: number | null
  includeInMaturityDebtBuffer?: boolean
  role: string
}

export function isPensionSafeName(name: string): boolean {
  return /(TDF|채권혼합|TRF)/i.test(name)
}

export function createZeroWeights9(): Weights9 {
  return {
    선진국주식: 0,
    신흥국주식: 0,
    국내주식: 0,
    귀금속: 0,
    원자재: 0,
    인컴자산: 0,
    만기보유채권: 0,
    시장형채권: 0,
    현금성자산: 0,
  }
}

export function normalizeWeights9(raw: Partial<Record<string, number>>): Weights9 {
  const out = createZeroWeights9()
  for (const key of MAJOR_9_KEYS) {
    const val = Number(raw[key] ?? 0)
    out[key] = Number.isFinite(val) ? val : 0
  }
  return out
}

export function sumWeights9(weights: Weights9): number {
  return MAJOR_9_KEYS.reduce((acc, k) => acc + (Number(weights[k]) || 0), 0)
}

export function computeEquityEqBeta(
  weights: Weights9,
  betaEqMap: Record<Major9Key, number>
): number {
  let beta = 0
  for (const k of MAJOR_9_KEYS) {
    beta += (Number(weights[k]) || 0) * (Number(betaEqMap[k]) || 0)
  }
  return Number((Math.round((beta + 1e-9) * 100) / 100).toFixed(2))
}

export function aggregate9ToAllo6(weights: Weights9): Allo6Input {
  return {
    해외주식: Number((weights.선진국주식 || 0).toFixed(2)),
    국내주식: Number(((weights.국내주식 || 0) + (weights.신흥국주식 || 0)).toFixed(2)),
    실물자산: Number(((weights.귀금속 || 0) + (weights.원자재 || 0)).toFixed(2)),
    인컴자산: Number((weights.인컴자산 || 0).toFixed(2)),
    만기보유채권: Number((weights.만기보유채권 || 0).toFixed(2)),
    시장형채권: Number((weights.시장형채권 || 0).toFixed(2)),
  }
}

export function classifyLeafToMajor9(
  assetClass: string,
  subClass1: string,
  subClass2: string
): Major9Key {
  if (assetClass === '주식') {
    if (subClass1 === '선진국') return '선진국주식'
    if (subClass1 === '신흥국') return '신흥국주식'
    if (subClass1 === '국내') return '국내주식'
  }
  if (assetClass === '대체자산') {
    if (subClass1 === '실물자산') {
      return subClass2 === '귀금속' ? '귀금속' : '원자재'
    }
    if (subClass1 === '인컴자산') return '인컴자산'
  }
  if (assetClass === '채권') {
    if (subClass1 === '만기보유') return '만기보유채권'
    if (subClass1 === '시장형') return '시장형채권'
  }
  return '현금성자산'
}

export interface CorridorRule {
  max_abs_pct: number
  min_abs_pct: number
  relative_ratio: number
}

export interface AssetCorridorStatus {
  key: Major9Key
  currentPct: number
  targetPct: number
  diffPct: number
  bandPct: number
  lowerBoundPct: number
  upperBoundPct: number
  status: 'OK' | 'WARNING' | 'CRITICAL'
}

export interface LtcmaAssetInput {
  expectedReturnPct: number
  volatilityPct: number
  minWeightPct: number
  maxWeightPct: number
  blViewReturnPct: number
  viewConfidence: number
}

export interface LtcmaModelInputs {
  horizonYears: number
  riskAversion: number
  tau: number
  shrinkageLambda: number
  assets: Record<Major9Key, LtcmaAssetInput>
}

export interface TaaScorecard4Axis {
  regimeLabel?: string
  cycle: number
  inflationRates: number
  valuationFx: number
  policyEvent: number
  manualTilts?: Partial<Record<Major9Key, number>>
  notes?: string
  autoProposedScores?: {
    cycle: number | null
    inflationRates: number | null
    valuationFx: number | null
    policyEvent: number | null
    computedAt?: string | null
  }
}

export interface TaaGuardrails {
  maxAssetTiltPct?: number
  refBetaPct?: number
  maxBetaDeviationPct?: number
  minNonPensionDebtFloorPct?: number
}

export interface TpaRiskAlert {
  level: 'info' | 'warning' | 'critical'
  code: string
  message: string
}

export interface TpaRiskMetrics {
  expectedReturnPct: number
  volatilityPct: number
  equityEqBetaPct: number
  trackingErrorPct: number
  sharpeEstimate: number
  riskContributionsPct: Record<Major9Key, number>
  rcToWeightRatio: Record<Major9Key, number>
  alerts: TpaRiskAlert[]
}

export interface AlmLiability {
  id: string
  title: string
  principal_krw: number
  annual_rate_pct: number
  rate_type: 'fixed' | 'floating_deposit'
  start_date: string
  maturity_date: string | null
  repay_at_maturity: boolean
  non_pension_only: boolean
  note?: string
}

export interface AlmGlidePathStage {
  stage: string
  age_start: number
  age_end: number
  equity_ref_pct: number
  bond_ref_pct: number
  annual_step_pct: number
  note?: string
}

export interface AlmTaxOffsets {
  spouse_external_pension_insurance_krw?: number
  pension_tax_credit_limit_krw?: number
  note?: string
}

export interface AlmConfigRow {
  id: string
  birth_year: number
  accumulation_end_age: number
  pension_start_age: number
  max_tolerable_mdd_pct: number
  liabilities: AlmLiability[]
  glide_path: AlmGlidePathStage[]
  tax_offsets: AlmTaxOffsets
  updated_at?: string
}

export type AlmFlowType =
  | 'salary_saving'
  | 'employer_pension'
  | 'personal_pension'
  | 'debt_interest'
  | 'debt_principal'
  | 'child_handover'
  | 'other_inflow'
  | 'other_outflow'

export type AlmCadence = 'monthly' | 'annual' | 'annual_jan' | 'annual_dec' | 'one_off'

export interface ExpandedCashflowEvent {
  scheduleId: number
  title: string
  date: string
  account: string
  flowType: AlmFlowType
  cadence: AlmCadence
  amountKrw: number
}

export interface AlmCashflowScheduleRow {
  id?: number
  title: string
  account: string
  flow_type: AlmFlowType
  cadence: AlmCadence
  amount_krw: number
  growth_rate_pct: number
  start_date: string
  end_date: string | null
  is_active: boolean
  liability_id?: number | null
  note?: string | null
  created_at?: string
  updated_at?: string
}

export type LiabilityRateType = 'fixed' | 'floating_deposit' | 'floating_market'
export type LiabilityInterestCadence = 'annual' | 'monthly'
export type LiabilityTxType = 'drawdown' | 'repayment' | 'interest'

export interface LiabilityRow {
  id: number
  title: string
  lender: string | null
  maturity_date: string | null
  note: string | null
  annual_rate_pct: number
  rate_type: LiabilityRateType
  interest_cadence: LiabilityInterestCadence
  repay_at_maturity: boolean
  non_pension_only: boolean
  interest_account: string
  created_at?: string
  updated_at?: string
}

export interface LiabilityTransactionRow {
  id: number
  liability_id: number
  tx_date: string
  tx_type: LiabilityTxType
  amount_krw: number
  note: string | null
  created_at?: string
  updated_at?: string
}

export interface LiabilityWithSummary extends LiabilityRow {
  current_principal_krw: number
  total_drawdown_krw: number
  total_repayment_krw: number
  total_interest_paid_krw: number
  first_drawdown_date: string | null
  status: 'active' | 'repaid'
}

export interface AllocationPolicyRow {
  id?: number
  effective_date: string
  policy_type: 'REF' | 'SAA' | 'TAA'
  weights_9: Weights9
  corridor_rule: CorridorRule
  ltcma_inputs: LtcmaModelInputs | null
  taa_scorecard: TaaScorecard4Axis | null
  equity_eq_beta_pct: number | null
  rationale: string | null
  is_current: boolean
  parameter_set_id?: number | null
  created_at?: string
  updated_at?: string
}

export type StrategyRole = 'core' | 'satellite' | 'cash'

export interface AssetStrategyTagRow {
  ticker_code: string
  asset_name: string
  strategy_role: StrategyRole
  factor_cluster: string | null
  economic_currency: string | null
  is_pension_safe_override: boolean
  equity_beta_override: number | null
  updated_at?: string
}

export interface AccountAllocationLike {
  자산군: string
  세부자산군: string
  세부자산군2: string
  합계?: number
  비중?: number
  [account: string]: string | number | undefined
}

export interface HoldingLike {
  계좌: string
  종목코드: string
  종목명?: string
  상품명?: string
  자산군: string
  세부자산군: string
  세부자산군2: string
  통화?: string
  보유수량?: number
  장부금액?: number
  현재가?: number
  평가금액?: number
  평가수익률?: number
}

export interface TransferInstruction {
  fromAccount: string
  toAccount: string
  amountKrw: number
  reason: string
}

export interface AccountOrderHint {
  account: string
  major9: Major9Key
  rowKey: string
  rowLabel: string
  deltaKrw: number
  direction: 'BUY' | 'SELL'
  suggestedTicker?: string
  suggestedName?: string
  currentPriceKrw?: number
  estimatedShares?: number
  taxNote: string
}

export interface ConstraintViolation {
  severity: 'error' | 'warning' | 'info'
  account?: string
  code: string
  message: string
}

export interface AccountLocationSummary {
  account: string
  currentTotalKrw: number
  targetTotalKrw: number
  netFlowKrw: number
  internalBuyKrw: number
  internalSellKrw: number
  dcIrpRiskyRatioPct?: number
}

export interface AccountLocationRequest {
  accountAllocation: AccountAllocationLike[]
  holdings?: HoldingLike[]
  targetWeights9: Weights9
  expectedInflowKrw: number
  mode: 'no_sell' | 'tax_min_full'
  mortgageFloorKrw?: number
  strategyTags?: AssetStrategyTagRow[]
  params: AllocationParameterBundle
}

export interface AccountLocationResult {
  mode: 'no_sell' | 'tax_min_full'
  matrixOverrides: Record<string, number>
  accountDeltas9: Record<string, Weights9>
  transferPlan: TransferInstruction[]
  orderHints: AccountOrderHint[]
  accountSummaries: AccountLocationSummary[]
  violations: ConstraintViolation[]
  nonPensionDebtBufferBeforeKrw: number
  nonPensionDebtBufferAfterKrw: number
  totalBuyKrw: number
  totalSellKrw: number
  unallocatedGapByMajor9: Weights9
}

// ---------------------------------------------------------------------------
// Look-Through Multi-Risk Factor Decomposition (Part A)
// ---------------------------------------------------------------------------
export type FactorPillarCode =
  | 'tech_innovation'
  | 'cyclical_economy'
  | 'defensive_income'
  | 'inflation_commodities'
  | 'rates_credit_cash'

export const FACTOR_PILLAR_META: Record<
  FactorPillarCode,
  { code: FactorPillarCode; label: string; color: string; sortOrder: number }
> = {
  tech_innovation: {
    code: 'tech_innovation',
    label: '혁신·테크 성장',
    color: '#6366f1',
    sortOrder: 1,
  },
  cyclical_economy: {
    code: 'cyclical_economy',
    label: '경기민감·실물산업',
    color: '#f59e0b',
    sortOrder: 2,
  },
  defensive_income: {
    code: 'defensive_income',
    label: '방어·인컴',
    color: '#10b981',
    sortOrder: 3,
  },
  inflation_commodities: {
    code: 'inflation_commodities',
    label: '인플레이션·원자재',
    color: '#eab308',
    sortOrder: 4,
  },
  rates_credit_cash: {
    code: 'rates_credit_cash',
    label: '금리·크레딧·유동성',
    color: '#64748b',
    sortOrder: 5,
  },
}

export interface RiskFactorRow {
  factor_code: string
  display_name: string
  pillar_code: FactorPillarCode
  pillar_label: string
  cap_pct: number | null
  sort_order: number
  color_hex: string | null
  description: string | null
  is_active: boolean
  created_at?: string
  updated_at?: string
}

export interface AssetFactorWeightRow {
  id?: number
  ticker_code: string
  factor_code: string
  weight_pct: number
  rationale?: string | null
  source_type?: 'migration_seed' | 'manual' | 'agent_research' | 'preset'
  updated_at?: string
}

export interface FactorWeightDraft {
  factor_code: string
  weight_pct: number
  rationale?: string | null
}

export interface FactorCapBreach {
  factorCode: string
  displayName: string
  pillarCode: FactorPillarCode
  weightPct: number
  capPct: number
  excessPct: number
}

export interface StandardFactorPreset {
  id: string
  label: string
  description: string
  weights: FactorWeightDraft[]
}

export const STANDARD_FACTOR_PRESETS: StandardFactorPreset[] = [
  {
    id: 'sp500',
    label: 'S&P500 표준',
    description: '빅테크 25% + AI반도체 15% + 소비재 15% + 금융 15% + 바이오 12% + 산업재 10% + 전력 8%',
    weights: [
      { factor_code: 'bigtech_platform', weight_pct: 25 },
      { factor_code: 'ai_semiconductor', weight_pct: 15 },
      { factor_code: 'consumer_retail', weight_pct: 15 },
      { factor_code: 'financials_value', weight_pct: 15 },
      { factor_code: 'bio_healthcare', weight_pct: 12 },
      { factor_code: 'industrials_mfg', weight_pct: 10 },
      { factor_code: 'power_energy_infra', weight_pct: 8 },
    ],
  },
  {
    id: 'nasdaq100',
    label: '나스닥100 표준',
    description: '빅테크 40% + AI반도체 25% + 소비재 15% + 바이오 10% + 산업재 10%',
    weights: [
      { factor_code: 'bigtech_platform', weight_pct: 40 },
      { factor_code: 'ai_semiconductor', weight_pct: 25 },
      { factor_code: 'consumer_retail', weight_pct: 15 },
      { factor_code: 'bio_healthcare', weight_pct: 10 },
      { factor_code: 'industrials_mfg', weight_pct: 10 },
    ],
  },
  {
    id: 'kospi',
    label: '코스피 표준',
    description: 'AI반도체 35% + 산업재 25% + 금융 15% + 바이오 10% + 소비재 10% + 전력 5%',
    weights: [
      { factor_code: 'ai_semiconductor', weight_pct: 35 },
      { factor_code: 'industrials_mfg', weight_pct: 25 },
      { factor_code: 'financials_value', weight_pct: 15 },
      { factor_code: 'bio_healthcare', weight_pct: 10 },
      { factor_code: 'consumer_retail', weight_pct: 10 },
      { factor_code: 'power_energy_infra', weight_pct: 5 },
    ],
  },
  {
    id: 'tdf2050',
    label: 'TDF 2050 글라이드',
    description: '금리듀레이션 25% + 빅테크 20% + AI반도체 15% + 금융 15% + 소비재 10% + 바이오 10% + 산업재 5%',
    weights: [
      { factor_code: 'rates_duration', weight_pct: 25 },
      { factor_code: 'bigtech_platform', weight_pct: 20 },
      { factor_code: 'ai_semiconductor', weight_pct: 15 },
      { factor_code: 'financials_value', weight_pct: 15 },
      { factor_code: 'consumer_retail', weight_pct: 10 },
      { factor_code: 'bio_healthcare', weight_pct: 10 },
      { factor_code: 'industrials_mfg', weight_pct: 5 },
    ],
  },
  {
    id: 'kr_bond_credit',
    label: '국내 종합채권',
    description: '금리듀레이션 70% + 크레딧캐리 30%',
    weights: [
      { factor_code: 'rates_duration', weight_pct: 70 },
      { factor_code: 'credit_carry', weight_pct: 30 },
    ],
  },
  {
    id: 'cash_100',
    label: '현금성 100%',
    description: '현금·단기유동성 100%',
    weights: [{ factor_code: 'cash_liquidity', weight_pct: 100 }],
  },
]

export function validateMeceFactorWeights(weights: FactorWeightDraft[]): {
  valid: boolean
  totalPct: number
  error?: string
} {
  if (!weights || weights.length === 0) {
    return { valid: false, totalPct: 0, error: '최소 1개 이상의 리스크 팩터 비중이 필요합니다.' }
  }
  const seen = new Set<string>()
  let total = 0
  for (const w of weights) {
    const code = (w.factor_code || '').trim()
    if (!code) {
      return { valid: false, totalPct: total, error: '팩터 코드가 비어 있습니다.' }
    }
    if (seen.has(code)) {
      return { valid: false, totalPct: total, error: `중복된 팩터가 있습니다: ${code}` }
    }
    seen.add(code)
    const val = Number(w.weight_pct)
    if (!Number.isFinite(val) || val <= 0 || val > 100) {
      return { valid: false, totalPct: total, error: `비중은 0 초과 100 이하여야 합니다: ${code}` }
    }
    total += val
  }
  const roundedTotal = Number(total.toFixed(2))
  if (Math.abs(roundedTotal - 100) > 0.01) {
    return {
      valid: false,
      totalPct: roundedTotal,
      error: `팩터 비중 합계가 100.00%여야 합니다. (현재 ${roundedTotal.toFixed(2)}%)`,
    }
  }
  return { valid: true, totalPct: roundedTotal }
}

export function formatPrimaryFactorSummary(
  weights: FactorWeightDraft[],
  factorMap: Map<string, RiskFactorRow> | Record<string, RiskFactorRow>
): string {
  if (!weights || weights.length === 0) return '미분해'
  const sorted = [...weights].sort((a, b) => Number(b.weight_pct) - Number(a.weight_pct))
  const top = sorted[0]
  const meta = factorMap instanceof Map ? factorMap.get(top.factor_code) : factorMap[top.factor_code]
  const name = meta?.display_name || top.factor_code
  if (sorted.length === 1) return name
  return `${name} ${Math.round(Number(top.weight_pct))}% 외`
}

