import {
  AssetCorridorStatus,
  CorridorRule,
  FactorCapBreach,
  LtcmaModelInputs,
  MAJOR_9_KEYS,
  Major9Key,
  MaturityBufferEnforcePolicy,
  TaaScorecard4Axis,
  TpaRiskAlert,
  TpaRiskMetrics,
  Weights9,
  computeEquityEqBeta,
  normalizeWeights9,
} from './alm-tpa-types'
import type { AllocationParameterBundle } from './parameter-types'

// ---------------------------------------------------------------------------
// Pure TypeScript Linear Algebra Utilities (9x9)
// ---------------------------------------------------------------------------

export function buildCovarianceMatrix9(
  ltcma: LtcmaModelInputs,
  corrMatrix: number[][]
): number[][] {
  const n = MAJOR_9_KEYS.length
  const vols = MAJOR_9_KEYS.map((k) => {
    const asset = ltcma.assets[k]
    if (!asset || typeof asset.volatilityPct !== 'number') {
      throw new Error(`Missing LTCMA volatilityPct for ${k}`)
    }
    return asset.volatilityPct / 100
  })
  const rawCov: number[][] = Array.from({ length: n }, () => Array(n).fill(0))

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const c = i === j ? 1.0 : corrMatrix[i]?.[j] ?? 0
      rawCov[i][j] = vols[i] * vols[j] * c
    }
  }

  // Constant-correlation / diagonal shrinkage toward diagonal target
  const lambda = Math.max(0, Math.min(1, ltcma.shrinkageLambda))
  const shrunk: number[][] = Array.from({ length: n }, () => Array(n).fill(0))
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const diagTarget = i === j ? rawCov[i][i] : 0
      shrunk[i][j] = (1 - lambda) * rawCov[i][j] + lambda * diagTarget
    }
  }
  return shrunk
}

export function matVecMul(A: number[][], x: number[]): number[] {
  return A.map((row) => row.reduce((sum, val, j) => sum + val * x[j], 0))
}

export function matMul(A: number[][], B: number[][]): number[][] {
  const rows = A.length
  const cols = B[0].length
  const inner = B.length
  const out: number[][] = Array.from({ length: rows }, () => Array(cols).fill(0))
  for (let i = 0; i < rows; i++) {
    for (let k = 0; k < inner; k++) {
      const aik = A[i][k]
      if (aik === 0) continue
      for (let j = 0; j < cols; j++) {
        out[i][j] += aik * B[k][j]
      }
    }
  }
  return out
}

export function matTranspose(A: number[][]): number[][] {
  const rows = A.length
  const cols = A[0].length
  const out: number[][] = Array.from({ length: cols }, () => Array(rows).fill(0))
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      out[j][i] = A[i][j]
    }
  }
  return out
}

export function matInvert(M: number[][]): number[][] {
  const n = M.length
  const aug: number[][] = M.map((row, i) => [
    ...row.map((v) => v),
    ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  ])

  for (let col = 0; col < n; col++) {
    let pivotRow = col
    let maxAbs = Math.abs(aug[col][col])
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(aug[r][col])
      if (val > maxAbs) {
        maxAbs = val
        pivotRow = r
      }
    }
    if (maxAbs < 1e-12) {
      // Regularize tiny diagonal to preserve numerical stability
      aug[col][col] += 1e-9
    } else if (pivotRow !== col) {
      const tmp = aug[col]
      aug[col] = aug[pivotRow]
      aug[pivotRow] = tmp
    }

    const pivot = aug[col][col]
    for (let j = 0; j < 2 * n; j++) {
      aug[col][j] /= pivot
    }
    for (let r = 0; r < n; r++) {
      if (r === col) continue
      const factor = aug[r][col]
      if (factor === 0) continue
      for (let j = 0; j < 2 * n; j++) {
        aug[r][j] -= factor * aug[col][j]
      }
    }
  }

  return aug.map((row) => row.slice(n))
}

export function quadForm(x: number[], M: number[][]): number {
  const Mx = matVecMul(M, x)
  return x.reduce((sum, xi, i) => sum + xi * Mx[i], 0)
}

function weightsToArray(w: Weights9): number[] {
  return MAJOR_9_KEYS.map((k) => (Number(w[k]) || 0) / 100)
}

function arrayToWeights(arr: number[]): Weights9 {
  const out = normalizeWeights9({})
  MAJOR_9_KEYS.forEach((k, idx) => {
    out[k] = Number((arr[idx] * 100).toFixed(2))
  })
  return out
}

// ---------------------------------------------------------------------------
// Proportional Corridor Band
// ---------------------------------------------------------------------------

export function computeProportionalCorridor(
  targetWeightPct: number,
  rule: CorridorRule
): number {
  const w = Math.max(0, Number(targetWeightPct) || 0)
  const rel = w * rule.relative_ratio
  const bounded = Math.max(rule.min_abs_pct, rel)
  return Number(Math.min(rule.max_abs_pct, bounded).toFixed(2))
}

export function evaluateCorridors(
  currentWeights: Weights9,
  targetWeights: Weights9,
  rule: CorridorRule
): AssetCorridorStatus[] {
  return MAJOR_9_KEYS.map((key) => {
    const currentPct = Number((currentWeights[key] ?? 0).toFixed(2))
    const targetPct = Number((targetWeights[key] ?? 0).toFixed(2))
    const diffPct = Number((currentPct - targetPct).toFixed(2))
    const bandPct = computeProportionalCorridor(targetPct, rule)
    const lowerBoundPct = Number(Math.max(0, targetPct - bandPct).toFixed(2))
    const upperBoundPct = Number(Math.min(100, targetPct + bandPct).toFixed(2))
    const absDiff = Math.abs(diffPct)
    const status: AssetCorridorStatus['status'] =
      absDiff > bandPct * 1.25 ? 'CRITICAL' : absDiff > bandPct ? 'WARNING' : 'OK'

    return {
      key,
      currentPct,
      targetPct,
      diffPct,
      bandPct,
      lowerBoundPct,
      upperBoundPct,
      status,
    }
  })
}

// ---------------------------------------------------------------------------
// 1st-Layer TPA Risk Guardrail Risk & Attribution Metrics
// ---------------------------------------------------------------------------

export interface TpaEvalOptions {
  ltcmaOverride?: LtcmaModelInputs
  riskFreeRatePct?: number
  targetBetaEqPct?: number
  betaTolerancePct?: number
  teWarnPct?: number
  rcRatioWarn?: number
  rcMinWeightPct?: number
  satelliteWeightPct?: number
  maxSingleClusterPct?: number
  factorCapBreaches?: FactorCapBreach[]
  totalIndividualStockPct?: number
  maxSingleStockPct?: number
  nonPensionDebtFloorPct?: number
  nonPensionBufferPct?: number
  enforcePolicy?: MaturityBufferEnforcePolicy
  carveOutEnabled?: boolean
}

export function evaluateTpaRiskMetrics(
  weights: Weights9,
  refWeights: Weights9,
  params: AllocationParameterBundle,
  options: TpaEvalOptions = {}
): TpaRiskMetrics {
  const ltcma = options.ltcmaOverride ?? params.ltcma
  const cov = buildCovarianceMatrix9(ltcma, params.corrMatrix)
  const w = weightsToArray(weights)
  const wRef = weightsToArray(refWeights)
  const diff = w.map((wi, i) => wi - wRef[i])

  const expReturns = MAJOR_9_KEYS.map((k) => {
    const asset = ltcma.assets[k]
    if (!asset || typeof asset.expectedReturnPct !== 'number') {
      throw new Error(`Missing LTCMA expectedReturnPct for ${k}`)
    }
    return asset.expectedReturnPct / 100
  })
  const expectedReturn = w.reduce((acc, wi, i) => acc + wi * expReturns[i], 0)
  const variance = Math.max(0, quadForm(w, cov))
  const volatility = Math.sqrt(variance)
  const teVar = Math.max(0, quadForm(diff, cov))
  const trackingError = Math.sqrt(teVar)

  const rf = (options.riskFreeRatePct ?? params.rates.riskFreeRatePct) / 100
  const sharpeEstimate = volatility > 1e-6 ? (expectedReturn - rf) / volatility : 0

  const sigmaW = matVecMul(cov, w)
  const riskContributionsPct = {} as Record<Major9Key, number>
  const rcToWeightRatio = {} as Record<Major9Key, number>

  MAJOR_9_KEYS.forEach((k, i) => {
    const rc = variance > 1e-10 ? (w[i] * sigmaW[i]) / variance : 0
    const rcPct = Number((rc * 100).toFixed(2))
    riskContributionsPct[k] = rcPct
    const capPct = w[i] * 100
    rcToWeightRatio[k] = capPct >= 1.0 ? Number((rcPct / capPct).toFixed(2)) : 0
  })

  const equityEqBetaPct = computeEquityEqBeta(weights, params.betaEqMap)
  const alerts: TpaRiskAlert[] = []

  const targetBeta = options.targetBetaEqPct ?? computeEquityEqBeta(refWeights, params.betaEqMap)
  const nominalEqPct = params.refPolicy.equityTotalPct
  const betaTol = options.betaTolerancePct ?? params.guardrails.taaBetaTolPct
  if (Math.abs(equityEqBetaPct - targetBeta) > betaTol) {
    alerts.push({
      level: 'critical',
      code: 'BETA_EQ_BAND_BREACH',
      message: `주식등가 펀딩비율(${equityEqBetaPct.toFixed(2)}%)이 목표 범위(${(
        targetBeta - betaTol
      ).toFixed(1)}% ~ ${(targetBeta + betaTol).toFixed(1)}%)를 이탈했습니다.`,
    })
  }

  const teWarn = options.teWarnPct ?? params.guardrails.teWarnPct
  const tePct = Number((trackingError * 100).toFixed(2))
  if (tePct > teWarn) {
    alerts.push({
      level: 'warning',
      code: 'TRACKING_ERROR_HIGH',
      message: `레퍼런스(${nominalEqPct.toFixed(0)}:${(100 - nominalEqPct).toFixed(0)}) 대비 사전 추적오차 TE(${tePct.toFixed(2)}%)가 경보 상한(${teWarn.toFixed(1)}%)을 초과했습니다.`,
    })
  }

  const rcWarn = options.rcRatioWarn ?? params.guardrails.rcRatioWarn
  const rcMinWeight = options.rcMinWeightPct ?? params.guardrails.rcMinWeightPct
  for (const k of MAJOR_9_KEYS) {
    const ratio = rcToWeightRatio[k]
    if (ratio > rcWarn && (weights[k] ?? 0) >= rcMinWeight) {
      alerts.push({
        level: 'warning',
        code: `RC_CONCENTRATION_${k}`,
        message: `${k}의 리스크 기여도/자본비중 비율(${ratio.toFixed(2)}배)이 경보 기준(${rcWarn}배)을 초과했습니다.`,
      })
    }
  }

  const satMax = params.guardrails.satelliteMaxPct
  if (options.satelliteWeightPct !== undefined && options.satelliteWeightPct > satMax) {
    alerts.push({
      level: 'critical',
      code: 'SATELLITE_HARDCAP_BREACH',
      message: `실질 Satellite 비중(${options.satelliteWeightPct.toFixed(2)}%)이 하드캡 상한(${satMax.toFixed(1)}%)을 초과했습니다.`,
    })
  }
  if (options.factorCapBreaches !== undefined) {
    for (const breach of options.factorCapBreaches) {
      alerts.push({
        level: 'warning',
        code: `FACTOR_CAP_BREACH_${breach.factorCode}`,
        message: `[Look-Through] ${breach.displayName} 실질 노출(${breach.weightPct.toFixed(2)}%)이 개별 상한(${breach.capPct.toFixed(1)}%)을 ${breach.excessPct.toFixed(2)}%p 초과했습니다.`,
      })
    }
  } else {
    const clusterMax = params.guardrails.singleClusterMaxPct
    if (options.maxSingleClusterPct !== undefined && options.maxSingleClusterPct > clusterMax) {
      alerts.push({
        level: 'warning',
        code: 'SINGLE_CLUSTER_HARDCAP_BREACH',
        message: `단일 팩터/테마 클러스터 비중(${options.maxSingleClusterPct.toFixed(2)}%)이 상한(${clusterMax.toFixed(1)}%)을 초과했습니다.`,
      })
    }
  }
  const indTotalMax = params.guardrails.individualStockTotalMaxPct
  if (options.totalIndividualStockPct !== undefined && options.totalIndividualStockPct > indTotalMax) {
    alerts.push({
      level: 'warning',
      code: 'INDIVIDUAL_STOCK_TOTAL_CAP',
      message: `개별 주식 합산 비중(${options.totalIndividualStockPct.toFixed(2)}%)이 상한(${indTotalMax.toFixed(1)}%)을 초과했습니다.`,
    })
  }
  const singleStockMax = params.guardrails.singleStockMaxPct
  if (options.maxSingleStockPct !== undefined && options.maxSingleStockPct > singleStockMax) {
    alerts.push({
      level: 'warning',
      code: 'SINGLE_STOCK_HARDCAP',
      message: `단일 개별 종목 비중(${options.maxSingleStockPct.toFixed(2)}%)이 상한(${singleStockMax.toFixed(1)}%)을 초과했습니다.`,
    })
  }

  const enforcePolicy = options.enforcePolicy ?? 'warn_allow_save'
  const debtFloorPct = options.nonPensionDebtFloorPct ?? 0
  if (enforcePolicy !== 'off' && debtFloorPct > 0) {
    if (options.carveOutEnabled) {
      if (
        options.nonPensionBufferPct !== undefined &&
        options.nonPensionBufferPct + 0.01 < debtFloorPct
      ) {
        alerts.push({
          level: enforcePolicy === 'hard_block_save' ? 'critical' : 'warning',
          code: 'MATURITY_DEBT_FLOOR_BREACH',
          message: `비연금 원화 만기부채 버퍼 비중(${options.nonPensionBufferPct.toFixed(
            2
          )}%)이 현시점 글라이드패스 목표 하한(${debtFloorPct.toFixed(2)}%)에 ${(
            debtFloorPct - options.nonPensionBufferPct
          ).toFixed(2)}%p 미달합니다.`,
        })
      }
    } else {
      const safeWeightPct = (weights.만기보유채권 ?? 0) + (weights.현금성자산 ?? 0)
      if (safeWeightPct + 0.01 < debtFloorPct) {
        alerts.push({
          level: enforcePolicy === 'hard_block_save' ? 'critical' : 'warning',
          code: 'MATURITY_DEBT_FLOOR_BREACH',
          message: `만기보유채권+현금성 합산 비중(${safeWeightPct.toFixed(
            2
          )}%)이 비연금 만기부채 하한(${debtFloorPct.toFixed(2)}%)에 ${(
            debtFloorPct - safeWeightPct
          ).toFixed(2)}%p 미달합니다.`,
        })
      }
    }
  }

  return {
    expectedReturnPct: Number((expectedReturn * 100).toFixed(2)),
    volatilityPct: Number((volatility * 100).toFixed(2)),
    equityEqBetaPct,
    trackingErrorPct: tePct,
    sharpeEstimate: Number(sharpeEstimate.toFixed(3)),
    riskContributionsPct,
    rcToWeightRatio,
    alerts,
  }
}

// ---------------------------------------------------------------------------
// 2nd-Layer A: Constrained Black-Litterman SAA Optimizer
// ---------------------------------------------------------------------------

export interface BlackLittermanOptions {
  ltcmaOverride?: LtcmaModelInputs
  refWeightsOverride?: Weights9
  minNonPensionDebtFloorPct?: number
  targetBetaEqPct?: number
  betaTolerancePct?: number
  maxIterations?: number
}

export interface BlackLittermanResult {
  rawOptimalWeights9: Weights9
  roundedWeights9: Weights9
  /** Total after-tax implied equilibrium return: (r_f + Pi_excess) in % */
  impliedReturnsPct: Record<Major9Key, number>
  /** Total after-tax posterior return: (r_f + mu_BL_excess) in % */
  posteriorReturnsPct: Record<Major9Key, number>
  /** Excess implied equilibrium return: Pi_excess = lambda * Sigma * w_ref in % */
  impliedExcessReturnsPct: Record<Major9Key, number>
  /** Excess posterior return: mu_BL_excess in % */
  posteriorExcessReturnsPct: Record<Major9Key, number>
  riskFreeRatePct: number
  riskMetrics: TpaRiskMetrics
  converged: boolean
}

function projectToFeasibleSet(
  wRaw: number[],
  lower: number[],
  upper: number[],
  betas: number[],
  minDebtFloor: number,
  targetBeta: number,
  betaTol: number
): number[] {
  const n = wRaw.length
  const w = [...wRaw]
  const htmIdx = MAJOR_9_KEYS.indexOf('만기보유채권')
  const cashIdx = MAJOR_9_KEYS.indexOf('현금성자산')

  // Alternating projections onto:
  // 1) Box [lower, upper]
  // 2) Debt floor: w[htm] + w[cash] >= minDebtFloor
  // 3) Beta band: targetBeta - betaTol <= sum(beta_i * w_i) <= targetBeta + betaTol
  // 4) Simplex sum(w_i) = 1
  for (let iter = 0; iter < 40; iter++) {
    // 1. Box bounds
    for (let i = 0; i < n; i++) {
      w[i] = Math.min(upper[i], Math.max(lower[i], w[i]))
    }

    // 2. Debt floor (HTM + Cash >= minDebtFloor)
    const debtSum = w[htmIdx] + w[cashIdx]
    if (debtSum < minDebtFloor) {
      const deficit = minDebtFloor - debtSum
      const addHtm = Math.min(upper[htmIdx] - w[htmIdx], deficit * 0.8)
      w[htmIdx] += addHtm
      const rem = deficit - addHtm
      const addCash = Math.min(upper[cashIdx] - w[cashIdx], rem)
      w[cashIdx] += addCash
    }

    // 3. Equity-equivalent beta band projection
    const curBeta = w.reduce((acc, wi, i) => acc + wi * betas[i], 0)
    const minBeta = targetBeta - betaTol
    const maxBeta = targetBeta + betaTol
    if (curBeta < minBeta || curBeta > maxBeta) {
      const desiredBeta = curBeta < minBeta ? minBeta : maxBeta
      const betaDiff = desiredBeta - curBeta
      const normSq = betas.reduce((acc, b) => acc + b * b, 0)
      if (normSq > 1e-8) {
        const step = betaDiff / normSq
        for (let i = 0; i < n; i++) {
          w[i] = Math.min(upper[i], Math.max(lower[i], w[i] + step * betas[i]))
        }
      }
    }

    // 4. Sum = 1 via bounded water-filling
    for (let s = 0; s < 12; s++) {
      const sum = w.reduce((a, b) => a + b, 0)
      const gap = 1.0 - sum
      if (Math.abs(gap) < 1e-7) break
      const adjustable = w
        .map((_, idx) => idx)
        .filter((idx) => (gap > 0 ? w[idx] < upper[idx] - 1e-9 : w[idx] > lower[idx] + 1e-9))
      if (adjustable.length === 0) break
      const delta = gap / adjustable.length
      for (const idx of adjustable) {
        w[idx] = Math.min(upper[idx], Math.max(lower[idx], w[idx] + delta))
      }
    }
  }

  // Final strict normalization
  const finalSum = w.reduce((a, b) => a + b, 0)
  if (finalSum > 0 && Math.abs(finalSum - 1.0) > 1e-6) {
    for (let i = 0; i < n; i++) w[i] /= finalSum
  }
  return w
}

function roundWeightsToHalfPct(
  rawWeights: Weights9,
  lowerPct: number[],
  upperPct: number[],
  minDebtFloorPct = 0
): Weights9 {
  const vals = MAJOR_9_KEYS.map((k, idx) => {
    const rounded = Math.round((rawWeights[k] ?? 0) * 2) / 2
    return Math.min(upperPct[idx], Math.max(lowerPct[idx], rounded))
  })

  // Adjust 0.5%p steps so total equals exactly 100.0%
  for (let iter = 0; iter < 100; iter++) {
    const sum = Number(vals.reduce((a, b) => a + b, 0).toFixed(2))
    const gap = Number((100.0 - sum).toFixed(2))
    if (Math.abs(gap) < 0.01) break

    const step = gap > 0 ? 0.5 : -0.5
    let bestIdx = -1
    let bestErr = -1

    for (let i = 0; i < vals.length; i++) {
      const cand = vals[i] + step
      if (cand < lowerPct[i] - 1e-6 || cand > upperPct[i] + 1e-6) continue
      const orig = rawWeights[MAJOR_9_KEYS[i]] ?? 0
      const improvement = Math.abs(vals[i] - orig) - Math.abs(cand - orig)
      if (bestIdx === -1 || improvement > bestErr) {
        bestErr = improvement
        bestIdx = i
      }
    }
    if (bestIdx === -1) break
    vals[bestIdx] = Number((vals[bestIdx] + step).toFixed(2))
  }

  // Guard: ensure rounding to 0.5%p never breaks minDebtFloorPct (HTM + Cash >= minDebtFloorPct)
  if (minDebtFloorPct > 0) {
    const htmIdx = MAJOR_9_KEYS.indexOf('만기보유채권')
    const cashIdx = MAJOR_9_KEYS.indexOf('현금성자산')
    for (let iter = 0; iter < 40; iter++) {
      const debtSum = Number((vals[htmIdx] + vals[cashIdx]).toFixed(2))
      if (debtSum + 1e-6 >= minDebtFloorPct) break

      const recIdx =
        vals[htmIdx] + 0.5 <= upperPct[htmIdx] + 1e-6
          ? htmIdx
          : vals[cashIdx] + 0.5 <= upperPct[cashIdx] + 1e-6
          ? cashIdx
          : -1
      if (recIdx === -1) break

      let donorIdx = -1
      let bestScore = -Infinity
      for (let i = 0; i < vals.length; i++) {
        if (i === htmIdx || i === cashIdx) continue
        if (vals[i] - 0.5 < lowerPct[i] - 1e-6) continue
        const score = vals[i] - (rawWeights[MAJOR_9_KEYS[i]] ?? 0)
        if (score > bestScore) {
          bestScore = score
          donorIdx = i
        }
      }
      if (donorIdx === -1) break
      vals[recIdx] = Number((vals[recIdx] + 0.5).toFixed(2))
      vals[donorIdx] = Number((vals[donorIdx] - 0.5).toFixed(2))
    }
  }

  const out = normalizeWeights9({})
  MAJOR_9_KEYS.forEach((k, idx) => {
    out[k] = Number(vals[idx].toFixed(2))
  })
  return out
}

export function computeBlackLittermanSAA(
  params: AllocationParameterBundle,
  options: BlackLittermanOptions = {}
): BlackLittermanResult {
  const ltcma = options.ltcmaOverride ?? params.ltcma
  const refWeights = options.refWeightsOverride ?? params.refWeights
  const minDebtFloor = (options.minNonPensionDebtFloorPct ?? 0) / 100
  const targetBetaPct = options.targetBetaEqPct ?? computeEquityEqBeta(refWeights, params.betaEqMap)
  const betaTolPct = options.betaTolerancePct ?? params.guardrails.saaBetaTolPct
  const targetBeta = targetBetaPct / 100
  const betaTol = betaTolPct / 100
  const maxIter = options.maxIterations ?? 400

  const n = MAJOR_9_KEYS.length
  const cov = buildCovarianceMatrix9(ltcma, params.corrMatrix)
  const wRef = weightsToArray(refWeights)
  const lambda = ltcma.riskAversion
  const tau = ltcma.tau
  const rfPct = params.rates.riskFreeRatePct
  const rf = rfPct / 100

  // 1. Implied equilibrium EXCESS returns: Pi_e = lambda * Sigma * w_ref
  const piExcess = matVecMul(cov, wRef).map((v) => lambda * v)

  // Blend prior excess Pi_e with LTCMA excess view vector Q_e = Q_total - r_f
  // using diagonal Omega proportional to view uncertainty (Idzorek-style confidence)
  const tauSigma = cov.map((row) => row.map((v) => tau * v))
  const tauSigmaInv = matInvert(tauSigma)

  // P = Identity (9 absolute asset excess views)
  const omegaInv: number[][] = Array.from({ length: n }, () => Array(n).fill(0))
  const qExcessVec: number[] = MAJOR_9_KEYS.map((k, idx) => {
    const asset = ltcma.assets[k]
    const viewTotalRet = (asset?.blViewReturnPct ?? asset?.expectedReturnPct ?? 0) / 100
    const conf = Math.max(0.1, Math.min(0.95, asset?.viewConfidence ?? 0.6))
    // Higher confidence -> smaller Omega -> larger Omega^-1
    const baseVar = Math.max(1e-5, tau * cov[idx][idx])
    const omegaVar = baseVar * ((1 - conf) / conf)
    omegaInv[idx][idx] = 1 / omegaVar
    return viewTotalRet - rf
  })

  // Posterior excess mean:
  // mu_BL_e = (tauSigma^-1 + Omega^-1)^-1 * (tauSigma^-1 * Pi_e + Omega^-1 * Q_e)
  const precisionSum = tauSigmaInv.map((row, i) =>
    row.map((val, j) => val + omegaInv[i][j])
  )
  const posteriorCovPart = matInvert(precisionSum)
  const rhsPrior = matVecMul(tauSigmaInv, piExcess)
  const rhsView = matVecMul(omegaInv, qExcessVec)
  const rhsTotal = rhsPrior.map((v, i) => v + rhsView[i])
  const muBLExcess = matVecMul(posteriorCovPart, rhsTotal)

  // 2. Constrained excess-return utility maximization:
  // max_w (mu_BL_e^T w - 0.5 * lambda * w^T Sigma w)
  const lowerPct = MAJOR_9_KEYS.map((k) => ltcma.assets[k]?.minWeightPct ?? 0)
  const upperPct = MAJOR_9_KEYS.map((k) => ltcma.assets[k]?.maxWeightPct ?? 100)
  const lower = lowerPct.map((v) => v / 100)
  const upper = upperPct.map((v) => v / 100)
  const betas = MAJOR_9_KEYS.map((k) => params.betaEqMap[k])

  let w = projectToFeasibleSet(
    [...wRef],
    lower,
    upper,
    betas,
    minDebtFloor,
    targetBeta,
    betaTol
  )

  let converged = false
  const stepSize = 0.08
  for (let iter = 0; iter < maxIter; iter++) {
    const gradSigma = matVecMul(cov, w)
    const grad = muBLExcess.map((mu, i) => mu - lambda * gradSigma[i])
    const candidate = w.map((wi, i) => wi + stepSize * grad[i])
    const next = projectToFeasibleSet(
      candidate,
      lower,
      upper,
      betas,
      minDebtFloor,
      targetBeta,
      betaTol
    )

    const maxChange = next.reduce((mx, val, i) => Math.max(mx, Math.abs(val - w[i])), 0)
    w = next
    if (maxChange < 1e-6) {
      converged = true
      break
    }
  }

  const rawOptimalWeights9 = arrayToWeights(w)
  const roundedWeights9 = roundWeightsToHalfPct(
    rawOptimalWeights9,
    lowerPct,
    upperPct,
    minDebtFloor * 100
  )
  const riskMetrics = evaluateTpaRiskMetrics(roundedWeights9, refWeights, params, {
    ltcmaOverride: ltcma,
    targetBetaEqPct: targetBetaPct,
    betaTolerancePct: betaTolPct,
  })

  const impliedReturnsPct = {} as Record<Major9Key, number>
  const posteriorReturnsPct = {} as Record<Major9Key, number>
  const impliedExcessReturnsPct = {} as Record<Major9Key, number>
  const posteriorExcessReturnsPct = {} as Record<Major9Key, number>
  MAJOR_9_KEYS.forEach((k, idx) => {
    impliedExcessReturnsPct[k] = Number((piExcess[idx] * 100).toFixed(2))
    posteriorExcessReturnsPct[k] = Number((muBLExcess[idx] * 100).toFixed(2))
    impliedReturnsPct[k] = Number(((piExcess[idx] + rf) * 100).toFixed(2))
    posteriorReturnsPct[k] = Number(((muBLExcess[idx] + rf) * 100).toFixed(2))
  })

  return {
    rawOptimalWeights9,
    roundedWeights9,
    impliedReturnsPct,
    posteriorReturnsPct,
    impliedExcessReturnsPct,
    posteriorExcessReturnsPct,
    riskFreeRatePct: rfPct,
    riskMetrics,
    converged,
  }
}

// ---------------------------------------------------------------------------
// 2nd-Layer B: 4-Axis Scorecard TAA Engine
// ---------------------------------------------------------------------------

export interface TaaScorecardOptions {
  minNonPensionDebtFloorPct?: number
  refWeightsOverride?: Weights9
  targetBetaEqPct?: number
  betaTolerancePct?: number
  maxAssetTiltPct?: number
}

export interface TaaScorecardResult {
  weights9: Weights9
  tilts9: Weights9
  clippedAssets: Major9Key[]
  betaClipped: boolean
  riskMetrics: TpaRiskMetrics
}

export function computeTaaFromScorecard(
  saaWeights: Weights9,
  scorecard: TaaScorecard4Axis,
  params: AllocationParameterBundle,
  options: TaaScorecardOptions = {}
): TaaScorecardResult {
  const maxTilt = options.maxAssetTiltPct ?? params.guardrails.taaMaxAssetTiltPct
  const refWeights = options.refWeightsOverride ?? params.refWeights
  const refBeta = options.targetBetaEqPct ?? computeEquityEqBeta(refWeights, params.betaEqMap)
  const maxBetaDev = options.betaTolerancePct ?? params.guardrails.taaBetaTolPct
  const minDebtFloor = options.minNonPensionDebtFloorPct ?? 0
  const { axisSensitivity, axisWeights, tiltScaleMultiplier } = params.taaSensitivity

  const axes: [number, number, number, number] = [
    Math.max(-2, Math.min(2, Number(scorecard.cycle) || 0)),
    Math.max(-2, Math.min(2, Number(scorecard.inflationRates) || 0)),
    Math.max(-2, Math.min(2, Number(scorecard.valuationFx) || 0)),
    Math.max(-2, Math.min(2, Number(scorecard.policyEvent) || 0)),
  ]

  const isAllAxesZero = axes.every((v) => Math.abs(v) < 1e-9)
  const hasManual =
    scorecard.manualTilts &&
    Object.values(scorecard.manualTilts).some((v) => Math.abs(Number(v) || 0) > 1e-9)

  // Raw tilt computation
  const rawTilts = {} as Weights9
  const clippedAssets: Major9Key[] = []

  for (const k of MAJOR_9_KEYS) {
    const sens = axisSensitivity[k]
    const scoreTilt =
      (sens[0] * axes[0] * axisWeights[0] +
        sens[1] * axes[1] * axisWeights[1] +
        sens[2] * axes[2] * axisWeights[2] +
        sens[3] * axes[3] * axisWeights[3]) *
      tiltScaleMultiplier

    const manual = Number(scorecard.manualTilts?.[k] ?? 0)
    const combined = isAllAxesZero && !hasManual ? 0 : hasManual ? manual : scoreTilt

    // Enforce individual ±maxTilt guardrail and non-negativity
    const maxNeg = -(saaWeights[k] ?? 0)
    const clamped = Math.max(Math.max(-maxTilt, maxNeg), Math.min(maxTilt, combined))
    if (Math.abs(clamped - combined) > 0.05) {
      clippedAssets.push(k)
    }
    rawTilts[k] = Number(clamped.toFixed(2))
  }

  // Zero-sum rebalance tilts while respecting [max(-maxTilt, -saa), +maxTilt]
  const working = normalizeWeights9({})
  for (const k of MAJOR_9_KEYS) {
    working[k] = Math.max(0, (saaWeights[k] ?? 0) + rawTilts[k])
  }

  // Adjust sum to exactly 100.0%
  for (let iter = 0; iter < 30; iter++) {
    const sum = MAJOR_9_KEYS.reduce((a, k) => a + working[k], 0)
    const gap = 100.0 - sum
    if (Math.abs(gap) < 0.005) break

    const eligible = MAJOR_9_KEYS.filter((k) => {
      const upper = (saaWeights[k] ?? 0) + maxTilt
      const lower = Math.max(0, (saaWeights[k] ?? 0) - maxTilt)
      return gap > 0 ? working[k] < upper - 1e-4 : working[k] > lower + 1e-4
    })
    if (eligible.length === 0) break
    const step = gap / eligible.length
    for (const k of eligible) {
      const upper = (saaWeights[k] ?? 0) + maxTilt
      const lower = Math.max(0, (saaWeights[k] ?? 0) - maxTilt)
      working[k] = Math.min(upper, Math.max(lower, working[k] + step))
    }
  }

  // Enforce total equity-equivalent beta within [refBeta - maxBetaDev, refBeta + maxBetaDev]
  let betaClipped = false
  const minAllowedBeta = refBeta - maxBetaDev
  const maxAllowedBeta = refBeta + maxBetaDev

  for (let iter = 0; iter < 25; iter++) {
    const curBeta = computeEquityEqBeta(working, params.betaEqMap)
    if (curBeta >= minAllowedBeta - 0.01 && curBeta <= maxAllowedBeta + 0.01) break
    betaClipped = true

    const needLowerBeta = curBeta > maxAllowedBeta
    // Shift 0.5%p between high-beta equities and low-beta bonds/cash within ±maxTilt
    const eqOrder: Major9Key[] = ['선진국주식', '국내주식', '신흥국주식', '원자재']
    const bondOrder: Major9Key[] = ['만기보유채권', '현금성자산', '시장형채권']
    const donors = needLowerBeta ? eqOrder : bondOrder
    const receivers = needLowerBeta ? bondOrder : eqOrder

    let moved = false
    for (const d of donors) {
      const dLower = Math.max(0, (saaWeights[d] ?? 0) - maxTilt)
      if (working[d] - 0.5 < dLower - 1e-6) continue
      for (const r of receivers) {
        const rUpper = (saaWeights[r] ?? 0) + maxTilt
        if (working[r] + 0.5 > rUpper + 1e-6) continue
        working[d] -= 0.5
        working[r] += 0.5
        moved = true
        break
      }
      if (moved) break
    }
    if (!moved) break
  }

  // Enforce optional non-pension debt floor (만기보유채권 + 현금성자산 >= minDebtFloor)
  if (minDebtFloor > 0) {
    const debtSum = working.만기보유채권 + working.현금성자산
    if (debtSum < minDebtFloor) {
      let need = minDebtFloor - debtSum
      const htmHeadroom = Math.max(0, (saaWeights.만기보유채권 ?? 0) + maxTilt - working.만기보유채권)
      const addHtm = Math.min(htmHeadroom, need)
      if (addHtm > 0) {
        working.만기보유채권 += addHtm
        need -= addHtm
      }
      let addCash = 0
      if (need > 1e-6) {
        const cashHeadroom = Math.max(0, (saaWeights.현금성자산 ?? 0) + maxTilt - working.현금성자산)
        addCash = Math.min(cashHeadroom, need)
        if (addCash > 0) {
          working.현금성자산 += addCash
          need -= addCash
        }
      }
      let toDeduct = addHtm + addCash
      const donorOrder: Major9Key[] = [
        '선진국주식',
        '국내주식',
        '신흥국주식',
        '원자재',
        '귀금속',
        '인컴자산',
        '시장형채권',
      ]
      for (const donorKey of donorOrder) {
        if (toDeduct <= 1e-6) break
        const lowerBound = Math.max(0, (saaWeights[donorKey] ?? 0) - maxTilt)
        const avail = Math.max(0, working[donorKey] - lowerBound)
        const take = Math.min(avail, toDeduct)
        if (take > 0) {
          working[donorKey] -= take
          toDeduct -= take
        }
      }
      if (toDeduct > 1e-6) {
        for (const donorKey of donorOrder) {
          if (toDeduct <= 1e-6) break
          const avail = Math.max(0, working[donorKey])
          const take = Math.min(avail, toDeduct)
          if (take > 0) {
            working[donorKey] -= take
            toDeduct -= take
          }
        }
      }
    }
  }

  // Clean rounding to 0.5%p or 0.1%p
  const finalWeights = normalizeWeights9({})
  for (const k of MAJOR_9_KEYS) {
    finalWeights[k] = Number(working[k].toFixed(2))
  }
  const finalSum = MAJOR_9_KEYS.reduce((a, k) => a + finalWeights[k], 0)
  if (Math.abs(finalSum - 100.0) > 1e-4) {
    finalWeights.현금성자산 = Number((finalWeights.현금성자산 + (100.0 - finalSum)).toFixed(2))
  }

  const finalTilts = normalizeWeights9({})
  for (const k of MAJOR_9_KEYS) {
    finalTilts[k] = Number((finalWeights[k] - (saaWeights[k] ?? 0)).toFixed(2))
  }

  const riskMetrics = evaluateTpaRiskMetrics(
    finalWeights,
    refWeights,
    params,
    {
      targetBetaEqPct: refBeta,
      betaTolerancePct: maxBetaDev,
    }
  )

  return {
    weights9: finalWeights,
    tilts9: finalTilts,
    clippedAssets,
    betaClipped,
    riskMetrics,
  }
}
