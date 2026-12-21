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
  computeEquityEqBeta,
  createZeroWeights9,
  isPensionSafeName,
} from './alm-tpa-types'
import {
  type EligibleHtmBondLot,
  computeCarveOutHoldingInvAmounts,
} from './alm-projection'
import type { AllocationParameterBundle } from './parameter-types'
import type { ResolvedPolicyPoint } from './policy-resolver'
import { evaluateTpaRiskMetrics } from './saa-taa-optimizer'

export type AttributionRebalanceMode = 'period_buy_and_hold' | 'daily_constant_mix'

export interface DailyPolicyTimeline {
  ref: ResolvedPolicyPoint[]
  saa: ResolvedPolicyPoint[]
  taa: ResolvedPolicyPoint[]
}

export interface WarmUpDriftWeights {
  refInitialWeights: Weights9
  saaInitialWeights: Weights9
  taaInitialWeights: Weights9
}

export interface FiveStageAttributionInput {
  dates: string[]
  bmDailyReturns: Record<Major9Key, number[]>
  myPfDailyReturns: number[]
  actualDailyWeights: Weights9[]
  refWeights: Weights9
  saaWeights: Weights9
  taaWeights: Weights9
  dailyPolicyTimeline?: DailyPolicyTimeline
  warmUpDrift?: WarmUpDriftWeights
  rebalanceMode?: AttributionRebalanceMode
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

export interface PolicyAttributionSegment {
  segmentIndex: number
  startDate: string
  endDate: string
  tradingDays: number
  refLabel: string
  saaLabel: string
  taaLabel: string
  refModelLabel: string | null
  saaModelLabel: string | null
  taaModelLabel: string | null
  refSource: ResolvedPolicyPoint['source']
  saaSource: ResolvedPolicyPoint['source']
  taaSource: ResolvedPolicyPoint['source']
  standalone: FiveStageBreakdown
  linked: {
    refReturnPct: number
    saaEffectPct: number
    taaEffectPct: number
    driftEffectPct: number
    selectionExecutionEffectPct: number
    myPfReturnPct: number
  }
}

export interface PolicyTransitionMarker {
  date: string
  tier: 'REF' | 'SAA' | 'TAA' | 'MULTI'
  label: string
}

export interface FiveStageAttributionResult {
  breakdown: FiveStageBreakdown
  series: FiveStageSeriesPoint[]
  segments: PolicyAttributionSegment[]
  policyTransitions: PolicyTransitionMarker[]
  rebalanceMode: AttributionRebalanceMode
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

function driftWeightsOneDay(
  weightsPct: Weights9,
  bmDailyReturns: Record<Major9Key, number[]>,
  idx: number
): Weights9 {
  const portRet = dotWeightsReturn(weightsPct, bmDailyReturns, idx)
  const denom = 1 + portRet
  if (denom <= 1e-8) return { ...weightsPct }
  const next = createZeroWeights9()
  let sum = 0
  for (const k of MAJOR_9_KEYS) {
    const w = Number(weightsPct[k]) || 0
    const ret = bmDailyReturns[k]?.[idx] ?? 0
    const drifted = (w * (1 + ret)) / denom
    next[k] = drifted
    sum += drifted
  }
  if (sum > 0 && Math.abs(sum - 100) > 1e-9) {
    const scale = 100 / sum
    for (const k of MAJOR_9_KEYS) next[k] *= scale
  }
  return next
}

/**
 * Simulate floating Buy-and-Hold weights from resetDate up to and including queryStartDate
 * so mid-period attribution queries enter with exact drifted benchmark weights.
 */
export function simulateWarmUpDriftedWeights(
  targetWeights: Weights9,
  bmDates: string[],
  bmDailyReturns: Record<Major9Key, number[]>,
  resetDate: string,
  queryStartDate: string
): Weights9 {
  let w: Weights9 = { ...targetWeights }
  if (!bmDates || bmDates.length === 0) return w
  const idx0 = bmDates.findIndex((d) => d >= resetDate)
  if (idx0 < 0) return w
  for (let i = idx0 + 1; i < bmDates.length; i++) {
    if (bmDates[i] > queryStartDate) break
    w = driftWeightsOneDay(w, bmDailyReturns, i)
  }
  return w
}

function carinoCoefficient(rA: number, rB: number): number {
  const diff = rB - rA
  if (Math.abs(diff) < 1e-10) {
    return 1 / Math.max(1e-8, 1 + rA)
  }
  const num = Math.log(Math.max(1e-8, 1 + rB)) - Math.log(Math.max(1e-8, 1 + rA))
  return num / diff
}

function linkCarinoEffects(
  segReturns: Array<{ rA: number; rB: number }>,
  totalRa: number,
  totalRb: number,
  targetTotalEffectPct: number
): number[] {
  if (segReturns.length === 0) return []
  const K = carinoCoefficient(totalRa, totalRb)
  const raw = segReturns.map(({ rA, rB }) => {
    const kp = carinoCoefficient(rA, rB)
    const val = K !== 0 ? (kp / K) * (rB - rA) * 100 : 0
    return Number(val.toFixed(2))
  })
  const sum = Number(raw.reduce((a, b) => a + b, 0).toFixed(2))
  const residual = Number((targetTotalEffectPct - sum).toFixed(2))
  if (Math.abs(residual) > 0) {
    let bestIdx = 0
    let bestAbs = -1
    for (let i = 0; i < raw.length; i++) {
      const ab = Math.abs(raw[i])
      if (ab > bestAbs) {
        bestAbs = ab
        bestIdx = i
      }
    }
    raw[bestIdx] = Number((raw[bestIdx] + residual).toFixed(2))
  }
  return raw
}

function makeStaticTimeline(
  dates: string[],
  refWeights: Weights9,
  saaWeights: Weights9,
  taaWeights: Weights9
): DailyPolicyTimeline {
  const start = dates[0] || ''
  const end = dates[dates.length - 1] || ''
  const makePt = (
    policyType: 'REF' | 'SAA' | 'TAA',
    weights9: Weights9,
    periodLabel: string
  ): ResolvedPolicyPoint => ({
    policyType,
    weights9,
    policyId: null,
    periodLabel,
    startDate: start,
    endDate: end,
    parameterSetId: null,
    modelLabel: null,
    source: 'explicit',
  })
  return {
    ref: dates.map(() => makePt('REF', refWeights, '1층 Ref')),
    saa: dates.map(() => makePt('SAA', saaWeights, '2층 SAA')),
    taa: dates.map(() => makePt('TAA', taaWeights, '3층 TAA')),
  }
}

function segmentSignature(pt: ResolvedPolicyPoint): string {
  return `${pt.policyId ?? 'null'}|${pt.periodLabel}|${pt.source}`
}

export function computeFiveStageAttribution(
  input: FiveStageAttributionInput
): FiveStageAttributionResult {
  const n = input.dates.length
  const mode: AttributionRebalanceMode =
    input.rebalanceMode ?? (input.dailyPolicyTimeline ? 'period_buy_and_hold' : 'daily_constant_mix')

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
      segments: [],
      policyTransitions: [],
      rebalanceMode: mode,
    }
  }

  const timeline =
    input.dailyPolicyTimeline ??
    makeStaticTimeline(input.dates, input.refWeights, input.saaWeights, input.taaWeights)

  let refWealth = 1
  let saaWealth = 1
  let taaWealth = 1
  let actWbmWealth = 1
  let myPfWealth = 1

  let curRefW: Weights9 = input.warmUpDrift
    ? { ...input.warmUpDrift.refInitialWeights }
    : { ...timeline.ref[0].weights9 }
  let curSaaW: Weights9 = input.warmUpDrift
    ? { ...input.warmUpDrift.saaInitialWeights }
    : { ...timeline.saa[0].weights9 }
  let curTaaW: Weights9 = input.warmUpDrift
    ? { ...input.warmUpDrift.taaInitialWeights }
    : { ...timeline.taa[0].weights9 }

  const series: FiveStageSeriesPoint[] = []
  const policyTransitions: PolicyTransitionMarker[] = []

  // Per-segment wealth accumulators
  interface SegmentAccumulator {
    startDate: string
    endDate: string
    tradingDays: number
    refPt: ResolvedPolicyPoint
    saaPt: ResolvedPolicyPoint
    taaPt: ResolvedPolicyPoint
    refWealth: number
    saaWealth: number
    taaWealth: number
    actWbmWealth: number
    myPfWealth: number
  }
  const segAccs: SegmentAccumulator[] = []

  const getComboSig = (idx: number) =>
    `${segmentSignature(timeline.ref[idx])}##${segmentSignature(timeline.saa[idx])}##${segmentSignature(
      timeline.taa[idx]
    )}`

  let currentSeg: SegmentAccumulator = {
    startDate: input.dates[0],
    endDate: input.dates[0],
    tradingDays: 1,
    refPt: timeline.ref[0],
    saaPt: timeline.saa[0],
    taaPt: timeline.taa[0],
    refWealth: 1,
    saaWealth: 1,
    taaWealth: 1,
    actWbmWealth: 1,
    myPfWealth: 1,
  }
  let prevComboSig = getComboSig(0)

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

    const dPrev = input.dates[i - 1]
    const dCurr = input.dates[i]
    const yearChanged = dCurr.slice(0, 4) !== dPrev.slice(0, 4)

    const refChanged =
      segmentSignature(timeline.ref[i]) !== segmentSignature(timeline.ref[i - 1])
    const saaChanged =
      segmentSignature(timeline.saa[i]) !== segmentSignature(timeline.saa[i - 1])
    const taaChanged =
      segmentSignature(timeline.taa[i]) !== segmentSignature(timeline.taa[i - 1])

    const comboSig = getComboSig(i)
    if (comboSig !== prevComboSig) {
      segAccs.push(currentSeg)
      currentSeg = {
        startDate: dCurr,
        endDate: dCurr,
        tradingDays: 0,
        refPt: timeline.ref[i],
        saaPt: timeline.saa[i],
        taaPt: timeline.taa[i],
        refWealth: 1,
        saaWealth: 1,
        taaWealth: 1,
        actWbmWealth: 1,
        myPfWealth: 1,
      }
      prevComboSig = comboSig

      const changedTiers: Array<'REF' | 'SAA' | 'TAA'> = []
      if (refChanged) changedTiers.push('REF')
      if (saaChanged) changedTiers.push('SAA')
      if (taaChanged) changedTiers.push('TAA')
      const tier: PolicyTransitionMarker['tier'] =
        changedTiers.length > 1 ? 'MULTI' : changedTiers[0] || 'TAA'
      const labelParts: string[] = []
      if (refChanged) labelParts.push(`Ref:${timeline.ref[i].periodLabel}`)
      if (saaChanged) labelParts.push(`SAA:${timeline.saa[i].periodLabel}`)
      if (taaChanged) labelParts.push(`TAA:${timeline.taa[i].periodLabel}`)
      policyTransitions.push({
        date: dCurr,
        tier,
        label: labelParts.join(' · '),
      })
    }

    if (mode === 'daily_constant_mix') {
      curRefW = timeline.ref[i].weights9
      curSaaW = timeline.saa[i].weights9
      curTaaW = timeline.taa[i].weights9
    } else {
      // Pension-fund standard Period Buy-and-Hold:
      // REF & SAA reset on policy change OR Jan 1 (new year); TAA resets on policy start/change.
      if (yearChanged || refChanged) {
        curRefW = { ...timeline.ref[i].weights9 }
      }
      if (yearChanged || saaChanged) {
        curSaaW = { ...timeline.saa[i].weights9 }
      }
      if (taaChanged || (timeline.taa[i].source === 'saa_neutral' && yearChanged)) {
        curTaaW = { ...timeline.taa[i].weights9 }
      }
    }

    const rRef = dotWeightsReturn(curRefW, input.bmDailyReturns, i)
    const rSaa = dotWeightsReturn(curSaaW, input.bmDailyReturns, i)
    const rTaa = dotWeightsReturn(curTaaW, input.bmDailyReturns, i)
    // Use lagged actual weight w_{t-1} for ActW x BM to eliminate look-ahead bias
    const laggedActW = input.actualDailyWeights[i - 1] ?? curTaaW
    const rActWbm = dotWeightsReturn(laggedActW, input.bmDailyReturns, i)
    const rMyPf = input.myPfDailyReturns[i] ?? 0

    refWealth *= 1 + rRef
    saaWealth *= 1 + rSaa
    taaWealth *= 1 + rTaa
    actWbmWealth *= 1 + rActWbm
    myPfWealth *= 1 + rMyPf

    currentSeg.endDate = dCurr
    currentSeg.tradingDays += 1
    currentSeg.refWealth *= 1 + rRef
    currentSeg.saaWealth *= 1 + rSaa
    currentSeg.taaWealth *= 1 + rTaa
    currentSeg.actWbmWealth *= 1 + rActWbm
    currentSeg.myPfWealth *= 1 + rMyPf

    if (mode === 'period_buy_and_hold') {
      curRefW = driftWeightsOneDay(curRefW, input.bmDailyReturns, i)
      curSaaW = driftWeightsOneDay(curSaaW, input.bmDailyReturns, i)
      curTaaW = driftWeightsOneDay(curTaaW, input.bmDailyReturns, i)
    }

    series.push({
      date: dCurr,
      refCumPct: Number(((refWealth - 1) * 100).toFixed(2)),
      saaCumPct: Number(((saaWealth - 1) * 100).toFixed(2)),
      taaCumPct: Number(((taaWealth - 1) * 100).toFixed(2)),
      actWbmCumPct: Number(((actWbmWealth - 1) * 100).toFixed(2)),
      myPfCumPct: Number(((myPfWealth - 1) * 100).toFixed(2)),
    })
  }
  segAccs.push(currentSeg)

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

  const totalR_ref = refWealth - 1
  const totalR_saa = saaWealth - 1
  const totalR_taa = taaWealth - 1
  const totalR_act = actWbmWealth - 1
  const totalR_mypf = myPfWealth - 1

  const linkedRefList = linkCarinoEffects(
    segAccs.map((s) => ({ rA: 0, rB: s.refWealth - 1 })),
    0,
    totalR_ref,
    refReturnPct
  )
  const linkedSaaList = linkCarinoEffects(
    segAccs.map((s) => ({ rA: s.refWealth - 1, rB: s.saaWealth - 1 })),
    totalR_ref,
    totalR_saa,
    saaEffectPct
  )
  const linkedTaaList = linkCarinoEffects(
    segAccs.map((s) => ({ rA: s.saaWealth - 1, rB: s.taaWealth - 1 })),
    totalR_saa,
    totalR_taa,
    taaEffectPct
  )
  const linkedDriftList = linkCarinoEffects(
    segAccs.map((s) => ({ rA: s.taaWealth - 1, rB: s.actWbmWealth - 1 })),
    totalR_taa,
    totalR_act,
    driftEffectPct
  )
  const linkedSelList = linkCarinoEffects(
    segAccs.map((s) => ({ rA: s.actWbmWealth - 1, rB: s.myPfWealth - 1 })),
    totalR_act,
    totalR_mypf,
    selectionExecutionEffectPct
  )
  const linkedMyPfList = linkCarinoEffects(
    segAccs.map((s) => ({ rA: 0, rB: s.myPfWealth - 1 })),
    0,
    totalR_mypf,
    myPfReturnPct
  )

  const segments: PolicyAttributionSegment[] = segAccs.map((s, idx) => {
    const segRefRet = Number(((s.refWealth - 1) * 100).toFixed(2))
    const segSaaRet = Number(((s.saaWealth - 1) * 100).toFixed(2))
    const segTaaRet = Number(((s.taaWealth - 1) * 100).toFixed(2))
    const segActRet = Number(((s.actWbmWealth - 1) * 100).toFixed(2))
    const segMyPfRet = Number(((s.myPfWealth - 1) * 100).toFixed(2))
    const segSaaEff = Number((segSaaRet - segRefRet).toFixed(2))
    const segTaaEff = Number((segTaaRet - segSaaRet).toFixed(2))
    const segDriftEff = Number((segActRet - segTaaRet).toFixed(2))
    const segSelEff = Number(
      (segMyPfRet - (segRefRet + segSaaEff + segTaaEff + segDriftEff)).toFixed(2)
    )

    return {
      segmentIndex: idx + 1,
      startDate: s.startDate,
      endDate: s.endDate,
      tradingDays: s.tradingDays,
      refLabel: s.refPt.periodLabel,
      saaLabel: s.saaPt.periodLabel,
      taaLabel: s.taaPt.periodLabel,
      refModelLabel: s.refPt.modelLabel,
      saaModelLabel: s.saaPt.modelLabel,
      taaModelLabel: s.taaPt.modelLabel,
      refSource: s.refPt.source,
      saaSource: s.saaPt.source,
      taaSource: s.taaPt.source,
      standalone: {
        refReturnPct: segRefRet,
        saaEffectPct: segSaaEff,
        taaEffectPct: segTaaEff,
        driftEffectPct: segDriftEff,
        selectionExecutionEffectPct: segSelEff,
        saaReturnPct: segSaaRet,
        taaReturnPct: segTaaRet,
        actWbmReturnPct: segActRet,
        myPfReturnPct: segMyPfRet,
        excessVsRefPct: Number((segMyPfRet - segRefRet).toFixed(2)),
      },
      linked: {
        refReturnPct: linkedRefList[idx] ?? 0,
        saaEffectPct: linkedSaaList[idx] ?? 0,
        taaEffectPct: linkedTaaList[idx] ?? 0,
        driftEffectPct: linkedDriftList[idx] ?? 0,
        selectionExecutionEffectPct: linkedSelList[idx] ?? 0,
        myPfReturnPct: linkedMyPfList[idx] ?? 0,
      },
    }
  })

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
    segments,
    policyTransitions,
    rebalanceMode: mode,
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
  bmBetaEq: number
  hasBetaOverride: boolean
  hasSignificantBetaDiff: boolean
  evalKrw: number
  weightPct: number
  returnPct: number
}

export interface EquityBetaStageItem {
  stageKey: 'ref' | 'saa' | 'taa' | 'current_bm' | 'current_actual'
  label: string
  betaEqPct: number
  deltaVsRefPctp: number
  deltaVsTaaPctp: number
}

export interface AssetClassBetaComparisonItem {
  major9: Major9Key
  weightPct: number
  bmBetaEq: number
  actualWeightedBetaEq: number
  betaDiff: number
  contribBmPct: number
  contribActualPct: number
  overrideCount: number
  holdingCount: number
  hasSignificantDiff: boolean
}

export interface EquityBetaComparisonSummary {
  refBetaEqPct: number
  saaBetaEqPct: number
  taaBetaEqPct: number
  currentBmBetaEqPct: number
  actualHoldingsBetaEqPct: number
  overrideVsBmGapPctp: number
  actualVsTargetGapPctp: number
  taaTolerancePct: number
  isActualBandBreached: boolean
  overrideCoverageCount: number
  totalHoldingCount: number
  overrideWeightPct: number
  significantDiffCount: number
  stages: EquityBetaStageItem[]
  assetClasses: AssetClassBetaComparisonItem[]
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
  carveOutApplied: boolean
  carvedBufferKrw: number
  pureInvestmentAssetsKrw: number
  betaComparison: EquityBetaComparisonSummary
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

export interface XRayCarveOutInput {
  enabled: boolean
  carvedBufferKrw: number
  deductedHtmKrw: number
  deductedCashKrw: number
  currentWeightsInv: Weights9
  pureInvestmentAssetsKrw: number
  eligibleHtmLots?: EligibleHtmBondLot[]
  nonPensionMortgageAccounts?: string[]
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
  carveOut?: XRayCarveOutInput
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

  const carveOut = input.carveOut
  const carveOutApplied = Boolean(
    carveOut &&
      carveOut.enabled &&
      carveOut.carvedBufferKrw > 0 &&
      carveOut.pureInvestmentAssetsKrw > 0
  )

  const holdingInvMap = carveOutApplied
    ? computeCarveOutHoldingInvAmounts({
        holdings: validHoldings,
        eligibleHtmLots: carveOut!.eligibleHtmLots,
        nonPensionMortgageAccounts:
          carveOut!.nonPensionMortgageAccounts ?? params.nonPensionMortgageAccounts,
        deductedHtmKrw: carveOut!.deductedHtmKrw,
        deductedCashKrw: carveOut!.deductedCashKrw,
      })
    : null

  const betaDenom =
    carveOutApplied && holdingInvMap && holdingInvMap.pureInvestmentAssetsKrw > 0
      ? holdingInvMap.pureInvestmentAssetsKrw
      : denom

  const clusterSums: Record<string, number> = {}
  const currencySums: Record<string, number> = {}
  const items: CoreSatelliteHoldingItem[] = []
  const invEvalByItem = new Map<CoreSatelliteHoldingItem, number>()

  for (let hIdx = 0; hIdx < validHoldings.length; hIdx++) {
    const h = validHoldings[hIdx]
    const evalKrw = Number(h.평가금액) || 0
    const invEval = holdingInvMap ? holdingInvMap.invEvalKrw[hIdx] ?? evalKrw : evalKrw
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

    const bmBetaEq = Number(params.betaEqMap[major9] ?? 0)
    const hasBetaOverride =
      tag?.equity_beta_override !== null && tag?.equity_beta_override !== undefined
    const effectiveBetaEq = hasBetaOverride
      ? Number(tag!.equity_beta_override)
      : bmBetaEq
    const hasSignificantBetaDiff =
      hasBetaOverride && Math.abs(effectiveBetaEq - bmBetaEq) >= 0.05

    const ltHolding = lookThrough?.holdingBreakdowns.get(h.종목코드)

    const item: CoreSatelliteHoldingItem = {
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
      bmBetaEq,
      hasBetaOverride,
      hasSignificantBetaDiff,
      evalKrw: Math.round(evalKrw),
      weightPct,
      returnPct: Number((Number(h.평가수익률) || 0).toFixed(2)),
    }
    items.push(item)
    invEvalByItem.set(item, invEval)
  }

  for (const k of MAJOR_9_KEYS) {
    currentWeights9[k] = Number(currentWeights9[k].toFixed(2))
  }
  const effectiveWeights9: Weights9 = carveOutApplied
    ? { ...carveOut!.currentWeightsInv }
    : currentWeights9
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
  const saaW = input.saaWeights ?? effectiveWeights9
  const taaW = input.taaWeights ?? effectiveWeights9
  const targetBeta = computeEquityEqBeta(refW, params.betaEqMap)
  const saaBeta = computeEquityEqBeta(saaW, params.betaEqMap)
  const taaBeta = computeEquityEqBeta(taaW, params.betaEqMap)
  const currentBmBeta = computeEquityEqBeta(effectiveWeights9, params.betaEqMap)

  // Realized holdings-weighted β_eq (with asset_strategy_tags.equity_beta_override applied, A_inv carve-out when enabled)
  let actualBetaSum = 0
  let overrideEvalKrw = 0
  let overrideCoverageCount = 0
  let significantDiffCount = 0
  const byMajorEval = new Map<Major9Key, number>()
  const byMajorBetaEval = new Map<Major9Key, number>()
  const byMajorCount = new Map<Major9Key, number>()
  const byMajorOverrideCount = new Map<Major9Key, number>()

  for (const it of items) {
    const betaEval = invEvalByItem.get(it) ?? it.evalKrw
    actualBetaSum += (betaEval / betaDenom) * 100 * it.effectiveBetaEq
    if (it.hasBetaOverride) {
      overrideCoverageCount++
      overrideEvalKrw += betaEval
    }
    if (it.hasSignificantBetaDiff) {
      significantDiffCount++
    }
    byMajorEval.set(it.major9, (byMajorEval.get(it.major9) ?? 0) + betaEval)
    byMajorBetaEval.set(
      it.major9,
      (byMajorBetaEval.get(it.major9) ?? 0) + betaEval * it.effectiveBetaEq
    )
    byMajorCount.set(it.major9, (byMajorCount.get(it.major9) ?? 0) + 1)
    if (it.hasBetaOverride) {
      byMajorOverrideCount.set(it.major9, (byMajorOverrideCount.get(it.major9) ?? 0) + 1)
    }
  }

  const actualHoldingsBetaEqPct = Number(actualBetaSum.toFixed(2))
  const overrideVsBmGapPctp = Number((actualHoldingsBetaEqPct - currentBmBeta).toFixed(2))
  const actualVsTargetGapPctp = Number((actualHoldingsBetaEqPct - targetBeta).toFixed(2))
  const taaTolerancePct = Number(params.guardrails.taaBetaTolPct ?? 5)
  const isActualBandBreached = Math.abs(actualHoldingsBetaEqPct - targetBeta) > taaTolerancePct + 1e-6

  const betaStages: EquityBetaStageItem[] = [
    {
      stageKey: 'ref',
      label: 'Ref BM',
      betaEqPct: targetBeta,
      deltaVsRefPctp: 0,
      deltaVsTaaPctp: Number((targetBeta - taaBeta).toFixed(2)),
    },
    {
      stageKey: 'saa',
      label: 'SAA 목표',
      betaEqPct: saaBeta,
      deltaVsRefPctp: Number((saaBeta - targetBeta).toFixed(2)),
      deltaVsTaaPctp: Number((saaBeta - taaBeta).toFixed(2)),
    },
    {
      stageKey: 'taa',
      label: 'TAA 목표',
      betaEqPct: taaBeta,
      deltaVsRefPctp: Number((taaBeta - targetBeta).toFixed(2)),
      deltaVsTaaPctp: 0,
    },
    {
      stageKey: 'current_bm',
      label: '현재 (비중×BM)',
      betaEqPct: currentBmBeta,
      deltaVsRefPctp: Number((currentBmBeta - targetBeta).toFixed(2)),
      deltaVsTaaPctp: Number((currentBmBeta - taaBeta).toFixed(2)),
    },
    {
      stageKey: 'current_actual',
      label: '현재 (실제 상품가중)',
      betaEqPct: actualHoldingsBetaEqPct,
      deltaVsRefPctp: actualVsTargetGapPctp,
      deltaVsTaaPctp: Number((actualHoldingsBetaEqPct - taaBeta).toFixed(2)),
    },
  ]

  const assetClassesBeta: AssetClassBetaComparisonItem[] = MAJOR_9_KEYS.map((k) => {
    const evalSum = byMajorEval.get(k) ?? 0
    const weightPct = Number((effectiveWeights9[k] ?? 0).toFixed(2))
    const bmBetaEq = Number(params.betaEqMap[k] ?? 0)
    const actualWeightedBetaEq =
      evalSum > 0 ? Number(((byMajorBetaEval.get(k) ?? 0) / evalSum).toFixed(2)) : bmBetaEq
    const betaDiff = Number((actualWeightedBetaEq - bmBetaEq).toFixed(2))
    const contribBmPct = Number((weightPct * bmBetaEq).toFixed(2))
    const contribActualPct = Number((weightPct * actualWeightedBetaEq).toFixed(2))
    return {
      major9: k,
      weightPct,
      bmBetaEq,
      actualWeightedBetaEq,
      betaDiff,
      contribBmPct,
      contribActualPct,
      overrideCount: byMajorOverrideCount.get(k) ?? 0,
      holdingCount: byMajorCount.get(k) ?? 0,
      hasSignificantDiff: Math.abs(betaDiff) >= 0.05,
    }
  })

  const betaComparison: EquityBetaComparisonSummary = {
    refBetaEqPct: targetBeta,
    saaBetaEqPct: saaBeta,
    taaBetaEqPct: taaBeta,
    currentBmBetaEqPct: currentBmBeta,
    actualHoldingsBetaEqPct,
    overrideVsBmGapPctp,
    actualVsTargetGapPctp,
    taaTolerancePct,
    isActualBandBreached,
    overrideCoverageCount,
    totalHoldingCount: items.length,
    overrideWeightPct: Number(((overrideEvalKrw / betaDenom) * 100).toFixed(2)),
    significantDiffCount,
    stages: betaStages,
    assetClasses: assetClassesBeta,
  }

  const currentRiskMetrics = evaluateTpaRiskMetrics(effectiveWeights9, refW, params, {
    satelliteWeightPct: satellitePct,
    maxSingleClusterPct: maxClusterPct,
    factorCapBreaches: lookThrough ? lookThrough.factorCapBreaches : undefined,
    totalIndividualStockPct: individualStockTotalPct,
    maxSingleStockPct,
  })

  if (isActualBandBreached) {
    currentRiskMetrics.alerts.push({
      level: 'warning',
      code: 'ACTUAL_BETA_EQ_BAND_BREACH',
      message: `실제 상품가중 β_eq(${actualHoldingsBetaEqPct.toFixed(2)}%)가 목표 Ref β_eq(${targetBeta.toFixed(
        2
      )}%) 허용밴드(±${taaTolerancePct.toFixed(1)}%p)를 ${
        actualVsTargetGapPctp >= 0 ? '+' : ''
      }${actualVsTargetGapPctp.toFixed(2)}%p 벗어났습니다. (비중×BM 기준: ${currentBmBeta.toFixed(2)}%)`,
    })
  }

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
    currentWeights9: effectiveWeights9,
    carveOutApplied,
    carvedBufferKrw: carveOutApplied ? Math.round(carveOut!.carvedBufferKrw) : 0,
    pureInvestmentAssetsKrw: carveOutApplied
      ? Math.round(carveOut!.pureInvestmentAssetsKrw)
      : Math.round(totalEvalKrw),
    betaComparison,
    riskComparison: {
      current: currentRiskMetrics,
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
