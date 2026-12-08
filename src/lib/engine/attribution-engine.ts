import {
  AssetFactorWeightRow,
  AssetStrategyTagRow,
  FACTOR_PILLAR_META,
  FactorCapBreach,
  FactorPillarCode,
  HoldingLike,
  MAJOR_9_KEYS,
  Major9Key,
  RiskFactorRow,
  TpaRiskMetrics,
  Weights9,
  classifyLeafToMajor9,
  createZeroWeights9,
  isPensionSafeName,
} from './alm-tpa-types'
import type { AllocationParameterBundle } from './parameter-types'
import { evaluateTpaRiskMetrics } from './saa-taa-optimizer'

export interface FiveStageAttributionInput {
  dates: string[]
  bmDailyReturns: Record<Major9Key, number[]>
  myPfDailyReturns: number[]
  actualDailyWeights: Weights9[]
  refWeights: Weights9
  saaWeights: Weights9
  taaWeights: Weights9
}

export interface FiveStageBreakdown {
  refReturnPct: number
  saaEffectPct: number
  taaEffectPct: number
  driftEffectPct: number
  selectionExecutionEffectPct: number
  saaReturnPct: number
  taaReturnPct: number
  actWbmReturnPct: number
  myPfReturnPct: number
  excessVsRefPct: number
}

export interface FiveStageSeriesPoint {
  date: string
  refCumPct: number
  saaCumPct: number
  taaCumPct: number
  actWbmCumPct: number
  myPfCumPct: number
}

export interface FiveStageAttributionResult {
  breakdown: FiveStageBreakdown
  series: FiveStageSeriesPoint[]
}

function dotWeightsReturn(
  weightsPct: Weights9,
  bmDailyReturns: Record<Major9Key, number[]>,
  idx: number
): number {
  let r = 0
  for (const k of MAJOR_9_KEYS) {
    const w = (Number(weightsPct[k]) || 0) / 100
    const ret = bmDailyReturns[k]?.[idx] ?? 0
    r += w * ret
  }
  return r
}

export function computeFiveStageAttribution(
  input: FiveStageAttributionInput
): FiveStageAttributionResult {
  const n = input.dates.length
  if (n === 0) {
    return {
      breakdown: {
        refReturnPct: 0,
        saaEffectPct: 0,
        taaEffectPct: 0,
        driftEffectPct: 0,
        selectionExecutionEffectPct: 0,
        saaReturnPct: 0,
        taaReturnPct: 0,
        actWbmReturnPct: 0,
        myPfReturnPct: 0,
        excessVsRefPct: 0,
      },
      series: [],
    }
  }

  let refWealth = 1
  let saaWealth = 1
  let taaWealth = 1
  let actWbmWealth = 1
  let myPfWealth = 1

  const series: FiveStageSeriesPoint[] = []

  for (let i = 0; i < n; i++) {
    if (i === 0) {
      series.push({
        date: input.dates[i],
        refCumPct: 0,
        saaCumPct: 0,
        taaCumPct: 0,
        actWbmCumPct: 0,
        myPfCumPct: 0,
      })
      continue
    }

    const rRef = dotWeightsReturn(input.refWeights, input.bmDailyReturns, i)
    const rSaa = dotWeightsReturn(input.saaWeights, input.bmDailyReturns, i)
    const rTaa = dotWeightsReturn(input.taaWeights, input.bmDailyReturns, i)
    // Use lagged actual weight w_{t-1} for ActW x BM to eliminate look-ahead bias
    const laggedActW = input.actualDailyWeights[i - 1] ?? input.taaWeights
    const rActWbm = dotWeightsReturn(laggedActW, input.bmDailyReturns, i)
    const rMyPf = input.myPfDailyReturns[i] ?? 0

    refWealth *= 1 + rRef
    saaWealth *= 1 + rSaa
    taaWealth *= 1 + rTaa
    actWbmWealth *= 1 + rActWbm
    myPfWealth *= 1 + rMyPf

    series.push({
      date: input.dates[i],
      refCumPct: Number(((refWealth - 1) * 100).toFixed(2)),
      saaCumPct: Number(((saaWealth - 1) * 100).toFixed(2)),
      taaCumPct: Number(((taaWealth - 1) * 100).toFixed(2)),
      actWbmCumPct: Number(((actWbmWealth - 1) * 100).toFixed(2)),
      myPfCumPct: Number(((myPfWealth - 1) * 100).toFixed(2)),
    })
  }

  const refReturnPct = Number(((refWealth - 1) * 100).toFixed(2))
  const saaReturnPct = Number(((saaWealth - 1) * 100).toFixed(2))
  const taaReturnPct = Number(((taaWealth - 1) * 100).toFixed(2))
  const actWbmReturnPct = Number(((actWbmWealth - 1) * 100).toFixed(2))
  const myPfReturnPct = Number(((myPfWealth - 1) * 100).toFixed(2))

  const saaEffectPct = Number((saaReturnPct - refReturnPct).toFixed(2))
  const taaEffectPct = Number((taaReturnPct - saaReturnPct).toFixed(2))
  const driftEffectPct = Number((actWbmReturnPct - taaReturnPct).toFixed(2))
  // Compute residual so additive identity holds exactly even after 2-decimal rounding
  const selectionExecutionEffectPct = Number(
    (myPfReturnPct - (refReturnPct + saaEffectPct + taaEffectPct + driftEffectPct)).toFixed(2)
  )

  return {
    breakdown: {
      refReturnPct,
      saaEffectPct,
      taaEffectPct,
      driftEffectPct,
      selectionExecutionEffectPct,
      saaReturnPct,
      taaReturnPct,
      actWbmReturnPct,
      myPfReturnPct,
      excessVsRefPct: Number((myPfReturnPct - refReturnPct).toFixed(2)),
    },
    series,
  }
}

export interface HoldingFactorSlice {
  factorCode: string
  displayName: string
  pillarCode: FactorPillarCode | 'unmapped'
  weightPct: number
  colorHex: string | null
}

export interface CoreSatelliteHoldingItem {
  account: string
  tickerCode: string
  name: string
  major9: Major9Key
  strategyRole: 'core' | 'satellite' | 'cash'
  isUntagged: boolean
  isFactorUnmapped: boolean
  factorCluster: string
  factorBreakdown: HoldingFactorSlice[]
  economicCurrency: string
  isIndividualStock: boolean
  isPensionSafeOverride: boolean
  effectiveBetaEq: number
  evalKrw: number
  weightPct: number
  returnPct: number
}

export interface LookThroughFactorContributor {
  account: string
  tickerCode: string
  name: string
  holdingEvalKrw: number
  factorWeightPct: number
  contribKrw: number
  contribPortPct: number
}

export interface LookThroughFactorExposureItem {
  factorCode: string
  displayName: string
  pillarCode: FactorPillarCode | 'unmapped'
  pillarLabel: string
  capPct: number | null
  colorHex: string | null
  evalKrw: number
  weightPct: number
  breachesCap: boolean
  excessPct: number
  contributors: LookThroughFactorContributor[]
}

export interface LookThroughPillarExposureItem {
  pillarCode: FactorPillarCode | 'unmapped'
  pillarLabel: string
  color: string
  evalKrw: number
  weightPct: number
  factorCount: number
}

export interface LookThroughFactorSummary {
  totalEvalKrw: number
  factors: LookThroughFactorExposureItem[]
  pillars: LookThroughPillarExposureItem[]
  factorCapBreaches: FactorCapBreach[]
  unmappedFactorCount: number
  unmappedHoldingTickers: string[]
  maxFactorCode: string
  maxFactorName: string
  maxFactorPct: number
  maxFactorCapPct: number | null
  holdingBreakdowns: Map<string, { isUnmapped: boolean; slices: HoldingFactorSlice[] }>
}

export interface ClusterExposureItem {
  cluster: string
  evalKrw: number
  weightPct: number
  breachesCap: boolean
}

export interface CurrencyExposureItem {
  currency: string
  evalKrw: number
  weightPct: number
}

export interface CoreSatelliteXRayResult {
  totalEvalKrw: number
  coreKrw: number
  satelliteKrw: number
  cashKrw: number
  corePct: number
  satellitePct: number
  cashPct: number
  untaggedCount: number
  individualStockTotalPct: number
  maxSingleStockName: string
  maxSingleStockPct: number
  maxClusterName: string
  maxClusterPct: number
  unmappedFactorCount: number
  maxFactorName: string
  maxFactorPct: number
  maxFactorCapPct: number | null
  factorCapBreaches: FactorCapBreach[]
  lookThroughFactors: LookThroughFactorExposureItem[]
  factorPillars: LookThroughPillarExposureItem[]
  holdings: CoreSatelliteHoldingItem[]
  clusters: ClusterExposureItem[]
  currencies: CurrencyExposureItem[]
  currentWeights9: Weights9
  riskComparison: {
    current: TpaRiskMetrics
    ref: TpaRiskMetrics
    saa: TpaRiskMetrics
    taa: TpaRiskMetrics
  }
}

export function computeLookThroughFactorExposure(input: {
  holdings: HoldingLike[]
  strategyTags?: AssetStrategyTagRow[]
  riskFactors: RiskFactorRow[]
  assetFactorWeights: AssetFactorWeightRow[]
}): LookThroughFactorSummary {
  const validHoldings = input.holdings.filter(
    (h) => h.종목코드 && h.종목코드 !== '' && (Number(h.평가금액) || 0) > 0
  )
  const totalEvalKrw = validHoldings.reduce((acc, h) => acc + (Number(h.평가금액) || 0), 0)
  const denom = Math.max(1, totalEvalKrw)

  const tagMap = new Map<string, AssetStrategyTagRow>()
  for (const t of input.strategyTags ?? []) tagMap.set(t.ticker_code, t)

  const factorMetaMap = new Map<string, RiskFactorRow>()
  for (const rf of input.riskFactors) {
    factorMetaMap.set(rf.factor_code, rf)
  }

  const weightsByTicker = new Map<string, AssetFactorWeightRow[]>()
  for (const w of input.assetFactorWeights) {
    const list = weightsByTicker.get(w.ticker_code) ?? []
    list.push(w)
    weightsByTicker.set(w.ticker_code, list)
  }

  const factorEvalSums = new Map<string, number>()
  const factorContribs = new Map<string, LookThroughFactorContributor[]>()
  const holdingBreakdowns = new Map<string, { isUnmapped: boolean; slices: HoldingFactorSlice[] }>()
  const unmappedSet = new Set<string>()
  let unmappedEvalKrw = 0
  const unmappedContribs: LookThroughFactorContributor[] = []

  for (const h of validHoldings) {
    const evalKrw = Number(h.평가금액) || 0
    const name = h.상품명 || h.종목명 || h.종목코드
    const tag = tagMap.get(h.종목코드)
    const rawWeights = weightsByTicker.get(h.종목코드)

    let effectiveWeights: { factor_code: string; weight_pct: number }[] = []
    let isUnmapped = false

    if (rawWeights && rawWeights.length > 0) {
      effectiveWeights = rawWeights.map((w) => ({
        factor_code: w.factor_code,
        weight_pct: Number(w.weight_pct) || 0,
      }))
    } else if (h.자산군 === '현금성' || tag?.strategy_role === 'cash') {
      effectiveWeights = [{ factor_code: 'cash_liquidity', weight_pct: 100 }]
    } else {
      isUnmapped = true
      unmappedSet.add(h.종목코드)
    }

    if (isUnmapped) {
      unmappedEvalKrw += evalKrw
      unmappedContribs.push({
        account: h.계좌,
        tickerCode: h.종목코드,
        name,
        holdingEvalKrw: Math.round(evalKrw),
        factorWeightPct: 100,
        contribKrw: Math.round(evalKrw),
        contribPortPct: Number(((evalKrw / denom) * 100).toFixed(2)),
      })
      if (!holdingBreakdowns.has(h.종목코드)) {
        holdingBreakdowns.set(h.종목코드, {
          isUnmapped: true,
          slices: [
            {
              factorCode: 'UNMAPPED',
              displayName: '미분해(원천)',
              pillarCode: 'unmapped',
              weightPct: 100,
              colorHex: '#94a3b8',
            },
          ],
        })
      }
      continue
    }

    const slices: HoldingFactorSlice[] = []
    for (const ew of effectiveWeights) {
      const meta = factorMetaMap.get(ew.factor_code)
      const contribKrw = evalKrw * (ew.weight_pct / 100)
      factorEvalSums.set(ew.factor_code, (factorEvalSums.get(ew.factor_code) ?? 0) + contribKrw)
      const list = factorContribs.get(ew.factor_code) ?? []
      list.push({
        account: h.계좌,
        tickerCode: h.종목코드,
        name,
        holdingEvalKrw: Math.round(evalKrw),
        factorWeightPct: Number(ew.weight_pct.toFixed(2)),
        contribKrw: Math.round(contribKrw),
        contribPortPct: Number(((contribKrw / denom) * 100).toFixed(2)),
      })
      factorContribs.set(ew.factor_code, list)

      slices.push({
        factorCode: ew.factor_code,
        displayName: meta?.display_name ?? ew.factor_code,
        pillarCode: meta?.pillar_code ?? 'rates_credit_cash',
        weightPct: Number(ew.weight_pct.toFixed(2)),
        colorHex: meta?.color_hex ?? null,
      })
    }
    slices.sort((a, b) => b.weightPct - a.weightPct)
    if (!holdingBreakdowns.has(h.종목코드)) {
      holdingBreakdowns.set(h.종목코드, { isUnmapped: false, slices })
    }
  }

  const factors: LookThroughFactorExposureItem[] = []
  const factorCapBreaches: FactorCapBreach[] = []

  const sortedMeta = [...input.riskFactors]
    .filter((rf) => rf.is_active)
    .sort((a, b) => a.sort_order - b.sort_order)

  const seenFactorCodes = new Set<string>()
  for (const rf of sortedMeta) {
    seenFactorCodes.add(rf.factor_code)
    const evalKrw = factorEvalSums.get(rf.factor_code) ?? 0
    const weightPct = Number(((evalKrw / denom) * 100).toFixed(2))
    const capPct = rf.cap_pct !== null && rf.cap_pct !== undefined ? Number(rf.cap_pct) : null
    const breachesCap = capPct !== null && weightPct > capPct
    const excessPct = breachesCap && capPct !== null ? Number((weightPct - capPct).toFixed(2)) : 0

    if (breachesCap && capPct !== null) {
      factorCapBreaches.push({
        factorCode: rf.factor_code,
        displayName: rf.display_name,
        pillarCode: rf.pillar_code,
        weightPct,
        capPct,
        excessPct,
      })
    }

    const contributors = (factorContribs.get(rf.factor_code) ?? []).sort(
      (a, b) => b.contribKrw - a.contribKrw
    )

    factors.push({
      factorCode: rf.factor_code,
      displayName: rf.display_name,
      pillarCode: rf.pillar_code,
      pillarLabel: rf.pillar_label || FACTOR_PILLAR_META[rf.pillar_code]?.label || rf.pillar_code,
      capPct,
      colorHex: rf.color_hex || FACTOR_PILLAR_META[rf.pillar_code]?.color || '#64748b',
      evalKrw: Math.round(evalKrw),
      weightPct,
      breachesCap,
      excessPct,
      contributors,
    })
  }

  // Handle any weight referencing an inactive/extra factor code gracefully
  for (const [code, evalKrw] of factorEvalSums.entries()) {
    if (seenFactorCodes.has(code)) continue
    const rf = factorMetaMap.get(code)
    const weightPct = Number(((evalKrw / denom) * 100).toFixed(2))
    const contributors = (factorContribs.get(code) ?? []).sort((a, b) => b.contribKrw - a.contribKrw)
    factors.push({
      factorCode: code,
      displayName: rf?.display_name ?? code,
      pillarCode: rf?.pillar_code ?? 'rates_credit_cash',
      pillarLabel: rf?.pillar_label ?? '기타',
      capPct: rf?.cap_pct ?? null,
      colorHex: rf?.color_hex ?? '#94a3b8',
      evalKrw: Math.round(evalKrw),
      weightPct,
      breachesCap: false,
      excessPct: 0,
      contributors,
    })
  }

  if (unmappedEvalKrw > 0) {
    factors.push({
      factorCode: 'UNMAPPED',
      displayName: '미분해(신규종목)',
      pillarCode: 'unmapped',
      pillarLabel: '미분해',
      capPct: null,
      colorHex: '#cbd5e1',
      evalKrw: Math.round(unmappedEvalKrw),
      weightPct: Number(((unmappedEvalKrw / denom) * 100).toFixed(2)),
      breachesCap: false,
      excessPct: 0,
      contributors: unmappedContribs.sort((a, b) => b.contribKrw - a.contribKrw),
    })
  }

  // Pillar Rollup
  const pillarSums = new Map<FactorPillarCode | 'unmapped', { evalKrw: number; count: number }>()
  for (const f of factors) {
    const prev = pillarSums.get(f.pillarCode) ?? { evalKrw: 0, count: 0 }
    pillarSums.set(f.pillarCode, {
      evalKrw: prev.evalKrw + f.evalKrw,
      count: prev.count + (f.evalKrw > 0 ? 1 : 0),
    })
  }

  const pillars: LookThroughPillarExposureItem[] = (
    Object.values(FACTOR_PILLAR_META).sort((a, b) => a.sortOrder - b.sortOrder)
  ).map((meta) => {
    const sum = pillarSums.get(meta.code) ?? { evalKrw: 0, count: 0 }
    return {
      pillarCode: meta.code,
      pillarLabel: meta.label,
      color: meta.color,
      evalKrw: Math.round(sum.evalKrw),
      weightPct: Number(((sum.evalKrw / denom) * 100).toFixed(2)),
      factorCount: sum.count,
    }
  })

  if (unmappedEvalKrw > 0) {
    const sum = pillarSums.get('unmapped') ?? { evalKrw: 0, count: 1 }
    pillars.push({
      pillarCode: 'unmapped',
      pillarLabel: '미분해',
      color: '#cbd5e1',
      evalKrw: Math.round(sum.evalKrw),
      weightPct: Number(((sum.evalKrw / denom) * 100).toFixed(2)),
      factorCount: 1,
    })
  }

  factorCapBreaches.sort((a, b) => b.excessPct - a.excessPct)

  const cappedOrRiskFactors = factors
    .filter((f) => f.factorCode !== 'cash_liquidity' && f.factorCode !== 'UNMAPPED' && f.evalKrw > 0)
    .sort((a, b) => b.weightPct - a.weightPct)
  const topFactor = cappedOrRiskFactors[0] ?? factors.filter((f) => f.evalKrw > 0).sort((a, b) => b.weightPct - a.weightPct)[0]

  return {
    totalEvalKrw: Math.round(totalEvalKrw),
    factors,
    pillars,
    factorCapBreaches,
    unmappedFactorCount: unmappedSet.size,
    unmappedHoldingTickers: Array.from(unmappedSet),
    maxFactorCode: topFactor?.factorCode ?? '',
    maxFactorName: topFactor?.displayName ?? '-',
    maxFactorPct: topFactor?.weightPct ?? 0,
    maxFactorCapPct: topFactor?.capPct ?? null,
    holdingBreakdowns,
  }
}

export function computeCoreSatelliteXRay(input: {
  holdings: HoldingLike[]
  strategyTags: AssetStrategyTagRow[]
  riskFactors?: RiskFactorRow[]
  assetFactorWeights?: AssetFactorWeightRow[]
  params: AllocationParameterBundle
  refWeights?: Weights9
  saaWeights?: Weights9
  taaWeights?: Weights9
}): CoreSatelliteXRayResult {
  const { params } = input
  const safeCodeSet = new Set<string>(params.solver.pensionSafeCodes)
  const tagMap = new Map<string, AssetStrategyTagRow>()
  for (const t of input.strategyTags) tagMap.set(t.ticker_code, t)

  const hasLookThrough = Boolean(input.riskFactors && input.riskFactors.length > 0)
  const lookThrough = hasLookThrough
    ? computeLookThroughFactorExposure({
        holdings: input.holdings,
        strategyTags: input.strategyTags,
        riskFactors: input.riskFactors ?? [],
        assetFactorWeights: input.assetFactorWeights ?? [],
      })
    : null

  const validHoldings = input.holdings.filter(
    (h) => h.종목코드 && h.종목코드 !== '' && (Number(h.평가금액) || 0) > 0
  )
  const totalEvalKrw = validHoldings.reduce((acc, h) => acc + (Number(h.평가금액) || 0), 0)
  const denom = Math.max(1, totalEvalKrw)

  const currentWeights9 = createZeroWeights9()
  let coreKrw = 0
  let satelliteKrw = 0
  let cashKrw = 0
  let untaggedCount = 0
  let individualStockKrw = 0
  let maxSingleStockKrw = 0
  let maxSingleStockName = ''

  const clusterSums: Record<string, number> = {}
  const currencySums: Record<string, number> = {}
  const items: CoreSatelliteHoldingItem[] = []

  for (const h of validHoldings) {
    const evalKrw = Number(h.평가금액) || 0
    const weightPct = Number(((evalKrw / denom) * 100).toFixed(2))
    const major9 = classifyLeafToMajor9(h.자산군, h.세부자산군, h.세부자산군2)
    currentWeights9[major9] += (evalKrw / denom) * 100

    const tag = tagMap.get(h.종목코드)
    if (!tag) untaggedCount++

    const inferredRole: 'core' | 'satellite' | 'cash' =
      tag?.strategy_role ??
      (h.자산군 === '현금성'
        ? 'cash'
        : h.세부자산군2 === '테마' || h.세부자산군2 === '종목' || h.세부자산군2 === '원자재'
        ? 'satellite'
        : 'core')

    if (inferredRole === 'core') coreKrw += evalKrw
    else if (inferredRole === 'satellite') satelliteKrw += evalKrw
    else cashKrw += evalKrw

    const isIndividualStock = h.자산군 === '주식' && h.세부자산군2 === '종목'
    if (isIndividualStock) {
      individualStockKrw += evalKrw
      if (evalKrw > maxSingleStockKrw) {
        maxSingleStockKrw = evalKrw
        maxSingleStockName = h.상품명 || h.종목명 || h.종목코드
      }
    }

    const factorCluster = tag?.factor_cluster || (inferredRole === 'cash' ? '현금/RP' : major9)
    if (factorCluster !== '현금/RP') {
      clusterSums[factorCluster] = (clusterSums[factorCluster] || 0) + evalKrw
    }

    const economicCurrency =
      tag?.economic_currency ||
      (h.통화 === '달러' ? 'USD' : h.통화 === '엔화' ? 'JPY' : 'KRW')
    currencySums[economicCurrency] = (currencySums[economicCurrency] || 0) + evalKrw

    const isPensionSafeOverride =
      Boolean(tag?.is_pension_safe_override) ||
      safeCodeSet.has(h.종목코드) ||
      isPensionSafeName(h.상품명 || h.종목명 || '')

    const effectiveBetaEq =
      tag?.equity_beta_override !== null && tag?.equity_beta_override !== undefined
        ? Number(tag.equity_beta_override)
        : params.betaEqMap[major9]

    const ltHolding = lookThrough?.holdingBreakdowns.get(h.종목코드)

    items.push({
      account: h.계좌,
      tickerCode: h.종목코드,
      name: h.상품명 || h.종목명 || h.종목코드,
      major9,
      strategyRole: inferredRole,
      isUntagged: !tag,
      isFactorUnmapped: ltHolding ? ltHolding.isUnmapped : false,
      factorCluster,
      factorBreakdown: ltHolding ? ltHolding.slices : [],
      economicCurrency,
      isIndividualStock,
      isPensionSafeOverride,
      effectiveBetaEq,
      evalKrw: Math.round(evalKrw),
      weightPct,
      returnPct: Number((Number(h.평가수익률) || 0).toFixed(2)),
    })
  }

  for (const k of MAJOR_9_KEYS) {
    currentWeights9[k] = Number(currentWeights9[k].toFixed(2))
  }
  items.sort((a, b) => b.evalKrw - a.evalKrw)

  const clusterCap = params.guardrails.singleClusterMaxPct
  const clusters: ClusterExposureItem[] = Object.entries(clusterSums)
    .map(([cluster, evalKrw]) => {
      const weightPct = Number(((evalKrw / denom) * 100).toFixed(2))
      return {
        cluster,
        evalKrw: Math.round(evalKrw),
        weightPct,
        breachesCap: weightPct > clusterCap,
      }
    })
    .sort((a, b) => b.evalKrw - a.evalKrw)

  const currencies: CurrencyExposureItem[] = Object.entries(currencySums)
    .map(([currency, evalKrw]) => ({
      currency,
      evalKrw: Math.round(evalKrw),
      weightPct: Number(((evalKrw / denom) * 100).toFixed(2)),
    }))
    .sort((a, b) => b.evalKrw - a.evalKrw)

  const corePct = Number(((coreKrw / denom) * 100).toFixed(2))
  const satellitePct = Number(((satelliteKrw / denom) * 100).toFixed(2))
  const cashPct = Number(((cashKrw / denom) * 100).toFixed(2))
  const individualStockTotalPct = Number(((individualStockKrw / denom) * 100).toFixed(2))
  const maxSingleStockPct = Number(((maxSingleStockKrw / denom) * 100).toFixed(2))
  const maxClusterName = clusters[0]?.cluster || '-'
  const maxClusterPct = clusters[0]?.weightPct ?? 0

  const refW = input.refWeights ?? params.refWeights
  const saaW = input.saaWeights ?? currentWeights9
  const taaW = input.taaWeights ?? currentWeights9
  const targetBeta = params.refPolicy.equityTotalPct

  return {
    totalEvalKrw: Math.round(totalEvalKrw),
    coreKrw: Math.round(coreKrw),
    satelliteKrw: Math.round(satelliteKrw),
    cashKrw: Math.round(cashKrw),
    corePct,
    satellitePct,
    cashPct,
    untaggedCount,
    individualStockTotalPct,
    maxSingleStockName,
    maxSingleStockPct,
    maxClusterName,
    maxClusterPct,
    unmappedFactorCount: lookThrough?.unmappedFactorCount ?? 0,
    maxFactorName: lookThrough?.maxFactorName ?? maxClusterName,
    maxFactorPct: lookThrough?.maxFactorPct ?? maxClusterPct,
    maxFactorCapPct: lookThrough?.maxFactorCapPct ?? params.guardrails.singleClusterMaxPct,
    factorCapBreaches: lookThrough?.factorCapBreaches ?? [],
    lookThroughFactors: lookThrough?.factors ?? [],
    factorPillars: lookThrough?.pillars ?? [],
    holdings: items,
    clusters,
    currencies,
    currentWeights9,
    riskComparison: {
      current: evaluateTpaRiskMetrics(currentWeights9, refW, params, {
        satelliteWeightPct: satellitePct,
        maxSingleClusterPct: maxClusterPct,
        factorCapBreaches: lookThrough ? lookThrough.factorCapBreaches : undefined,
        totalIndividualStockPct: individualStockTotalPct,
        maxSingleStockPct,
      }),
      ref: evaluateTpaRiskMetrics(refW, refW, params),
      saa: evaluateTpaRiskMetrics(saaW, refW, params, {
        targetBetaEqPct: targetBeta,
        betaTolerancePct: params.guardrails.saaBetaTolPct,
      }),
      taa: evaluateTpaRiskMetrics(taaW, refW, params, {
        targetBetaEqPct: targetBeta,
        betaTolerancePct: params.guardrails.taaBetaTolPct,
      }),
    },
  }
}
