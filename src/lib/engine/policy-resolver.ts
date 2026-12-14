import {
  AllocationPolicyRow,
  AlmConfigRow,
  Weights9,
  normalizeWeights9,
  resolveGlidePathEquityPct,
} from './alm-tpa-types'
import {
  ParameterSetRow,
  RefPolicyConfig,
  buildRefWeightsFromPolicy,
  formatModelCode,
} from './parameter-types'

export type PolicyResolutionSource =
  | 'explicit'
  | 'glide_path'
  | 'backfill'
  | 'carry_forward'
  | 'saa_neutral'

export type PolicyResolutionMode = 'operational' | 'attribution'

export interface ResolvedPolicyPoint {
  policyType: 'REF' | 'SAA' | 'TAA'
  weights9: Weights9
  policyId: number | null
  periodLabel: string
  startDate: string
  endDate: string
  parameterSetId: number | null
  modelLabel: string | null
  source: PolicyResolutionSource
}

export interface PolicyResolveContext {
  policies: AllocationPolicyRow[]
  almConfig: AlmConfigRow | null
  refPolicy: RefPolicyConfig
  parameterSets?: ParameterSetRow[]
}

function getPolicyStart(p: AllocationPolicyRow): string {
  return (p.start_date || p.effective_date || '').slice(0, 10)
}

function getPolicyEnd(p: AllocationPolicyRow): string {
  return (p.end_date || p.start_date || p.effective_date || '').slice(0, 10)
}

function buildModelLabelMap(parameterSets?: ParameterSetRow[]): Map<number, string> {
  const map = new Map<number, string>()
  if (!parameterSets) return map
  for (const s of parameterSets) {
    map.set(s.id, formatModelCode(s))
  }
  return map
}

function resolveRefGlidePoint(
  dateStr: string,
  almConfig: AlmConfigRow | null,
  refPolicy: RefPolicyConfig,
  modelMap: Map<number, string>,
  parameterSets?: ParameterSetRow[]
): ResolvedPolicyPoint {
  const year = parseInt(dateStr.slice(0, 4), 10) || new Date().getFullYear()
  const birthYear = almConfig?.birth_year
  const age = birthYear ? year - birthYear : null
  const glideEq = age !== null ? resolveGlidePathEquityPct(age, almConfig) : null
  const eqPct = glideEq !== null ? glideEq : Number(refPolicy.equityTotalPct)
  const bondPct = Number((100 - eqPct).toFixed(2))
  const effectiveRefPolicy: RefPolicyConfig = {
    ...refPolicy,
    equityTotalPct: eqPct,
  }
  const activeRefSet = parameterSets?.find((s) => s.domain === 'REF' && s.status === 'active')
  const eqDisplay = Number.isInteger(eqPct) ? String(eqPct) : eqPct.toFixed(1)
  const bondDisplay = Number.isInteger(bondPct) ? String(bondPct) : bondPct.toFixed(1)

  return {
    policyType: 'REF',
    weights9: buildRefWeightsFromPolicy(effectiveRefPolicy),
    policyId: null,
    periodLabel: `${year} 글라이드(${eqDisplay}:${bondDisplay})`,
    startDate: `${year}-01-01`,
    endDate: `${year}-12-31`,
    parameterSetId: activeRefSet?.id ?? null,
    modelLabel: activeRefSet ? modelMap.get(activeRefSet.id) ?? formatModelCode(activeRefSet) : 'REF #1',
    source: 'glide_path',
  }
}

function rowToResolvedPoint(
  row: AllocationPolicyRow,
  policyType: 'REF' | 'SAA' | 'TAA',
  source: PolicyResolutionSource,
  modelMap: Map<number, string>,
  labelSuffix = ''
): ResolvedPolicyPoint {
  const sDate = getPolicyStart(row)
  const eDate = getPolicyEnd(row)
  const baseLabel = row.period_label || `${sDate}~${eDate}`
  const pSetId = row.parameter_set_id ?? null
  return {
    policyType,
    weights9: normalizeWeights9(row.weights_9),
    policyId: row.id ?? null,
    periodLabel: labelSuffix ? `${baseLabel} ${labelSuffix}` : baseLabel,
    startDate: sDate,
    endDate: eDate,
    parameterSetId: pSetId,
    modelLabel: pSetId !== null ? modelMap.get(pSetId) ?? `#${pSetId}` : null,
    source,
  }
}

export function resolvePolicyForDate(
  dateStr: string,
  policyType: 'REF' | 'SAA' | 'TAA',
  ctx: PolicyResolveContext,
  mode: PolicyResolutionMode = 'attribution'
): ResolvedPolicyPoint {
  const d = dateStr.slice(0, 10)
  const modelMap = buildModelLabelMap(ctx.parameterSets)
  const sorted = ctx.policies
    .filter((p) => p.policy_type === policyType)
    .sort((a, b) => getPolicyStart(a).localeCompare(getPolicyStart(b)))

  if (policyType === 'REF') {
    const exact = sorted.find((p) => d >= getPolicyStart(p) && d <= getPolicyEnd(p))
    if (exact) {
      return rowToResolvedPoint(exact, 'REF', 'explicit', modelMap)
    }
    return resolveRefGlidePoint(d, ctx.almConfig, ctx.refPolicy, modelMap, ctx.parameterSets)
  }

  if (policyType === 'SAA') {
    const exact = sorted.find((p) => d >= getPolicyStart(p) && d <= getPolicyEnd(p))
    if (exact) {
      return rowToResolvedPoint(exact, 'SAA', 'explicit', modelMap)
    }
    if (sorted.length > 0) {
      const earliest = sorted[0]
      if (d < getPolicyStart(earliest)) {
        return rowToResolvedPoint(earliest, 'SAA', 'backfill', modelMap, '(역추정)')
      }
      const priorList = sorted.filter((p) => getPolicyEnd(p) < d)
      if (priorList.length > 0) {
        const latestPrior = priorList[priorList.length - 1]
        return rowToResolvedPoint(latestPrior, 'SAA', 'carry_forward', modelMap, '(이어쓰기)')
      }
      return rowToResolvedPoint(earliest, 'SAA', 'carry_forward', modelMap)
    }
    const refFallback = resolveRefGlidePoint(d, ctx.almConfig, ctx.refPolicy, modelMap, ctx.parameterSets)
    return {
      ...refFallback,
      policyType: 'SAA',
      periodLabel: `${refFallback.periodLabel} (SAA 미등록·Ref 대체)`,
      source: 'carry_forward',
    }
  }

  // policyType === 'TAA'
  const exactTaa = sorted.find((p) => d >= getPolicyStart(p) && d <= getPolicyEnd(p))
  if (exactTaa) {
    return rowToResolvedPoint(exactTaa, 'TAA', 'explicit', modelMap)
  }

  if (sorted.length > 0 && d < getPolicyStart(sorted[0])) {
    return rowToResolvedPoint(sorted[0], 'TAA', 'backfill', modelMap, '(역추정)')
  }

  if (mode === 'operational' && sorted.length > 0) {
    const priorList = sorted.filter((p) => getPolicyEnd(p) < d)
    const target = priorList.length > 0 ? priorList[priorList.length - 1] : sorted[sorted.length - 1]
    return rowToResolvedPoint(target, 'TAA', 'carry_forward', modelMap, '(미등록·직전 이어쓰기)')
  }

  // Attribution mode gap or missing TAA: neutral = SAA of that date (0%p tilt)
  const saaAtDate = resolvePolicyForDate(d, 'SAA', ctx, mode)
  return {
    policyType: 'TAA',
    weights9: { ...saaAtDate.weights9 },
    policyId: null,
    periodLabel: `${saaAtDate.periodLabel} (TAA 미등록·중립)`,
    startDate: saaAtDate.startDate,
    endDate: saaAtDate.endDate,
    parameterSetId: saaAtDate.parameterSetId,
    modelLabel: saaAtDate.modelLabel,
    source: 'saa_neutral',
  }
}

export interface OperationalPoliciesSummary {
  asOfDate: string
  ref: ResolvedPolicyPoint
  saa: ResolvedPolicyPoint
  taa: ResolvedPolicyPoint
  hasUnregisteredSaa: boolean
  hasUnregisteredTaa: boolean
}

export function resolveOperationalPoliciesAsOf(
  asOfDateStr: string,
  ctx: PolicyResolveContext
): OperationalPoliciesSummary {
  const d = asOfDateStr.slice(0, 10)
  const ref = resolvePolicyForDate(d, 'REF', ctx, 'operational')
  const saa = resolvePolicyForDate(d, 'SAA', ctx, 'operational')
  const taa = resolvePolicyForDate(d, 'TAA', ctx, 'operational')
  return {
    asOfDate: d,
    ref,
    saa,
    taa,
    hasUnregisteredSaa: saa.source !== 'explicit',
    hasUnregisteredTaa: taa.source !== 'explicit',
  }
}

/**
 * Determine the latest portfolio-reset date strictly <= dateStr for Buy-and-Hold drift warm-up:
 * - REF: Jan 1 of dateStr's year or explicit REF policy start_date (whichever is later)
 * - SAA: Jan 1 of dateStr's year or SAA policy start_date (whichever is later)
 * - TAA: TAA policy start_date (or Jan 1 of dateStr's year if backfilled/neutral)
 */
export function getTierResetDateForQuery(
  dateStr: string,
  resolved: ResolvedPolicyPoint,
  policyType: 'REF' | 'SAA' | 'TAA'
): string {
  const yearStart = `${dateStr.slice(0, 4)}-01-01`
  if (policyType === 'REF' || policyType === 'SAA') {
    return resolved.startDate > yearStart ? resolved.startDate : yearStart
  }
  if (resolved.source === 'explicit') {
    return resolved.startDate
  }
  return resolved.startDate > yearStart ? resolved.startDate : yearStart
}
