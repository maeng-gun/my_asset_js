import { format, subYears } from 'date-fns'
import {
  calculateReturns,
  calculateCumulativeReturns,
  calculateCAGR,
  calculateAnnualizedVolatility,
  calculateSharpeRatio,
  calculateMDD,
} from './stats-helpers'
import {
  AllocationPolicyRow,
  AlmConfigRow,
  MAJOR_9_KEYS,
  Major9Key,
  Weights9,
  createZeroWeights9,
} from './alm-tpa-types'
import { AllocationParameterBundle } from './parameter-types'
import { resolveOperationalPoliciesAsOf } from './policy-resolver'
import { DatePricePoint, fetchKrwPriceSeries, stitchKrwSeries } from './fx-benchmark'

export interface AlloTableLikeRow {
  행번호?: number
  배분일자?: string
  구분?: string
  국내주식?: number
  해외주식?: number
  만기보유채권?: number
  시장형채권?: number
  실물자산?: number
  인컴자산?: number
}

export function selectLatestAlloRow(
  alloRows: AlloTableLikeRow[],
  strategyKeys: string[]
): AlloTableLikeRow | undefined {
  if (!alloRows || alloRows.length === 0) return undefined
  // Sort chronologically by 배분일자 then 행번호 ascending, then search from latest
  const sorted = [...alloRows].sort((a, b) => {
    const da = String(a.배분일자 || '')
    const db = String(b.배분일자 || '')
    if (da !== db) return da.localeCompare(db)
    return (Number(a.행번호) || 0) - (Number(b.행번호) || 0)
  })
  for (const key of strategyKeys) {
    const found = [...sorted].reverse().find((r) => r.구분 === key)
    if (found) return found
  }
  return undefined
}

export function allo6RowToWeights9(row: AlloTableLikeRow, referenceWeights?: Weights9): Weights9 {
  const out = createZeroWeights9()
  out.선진국주식 = Number(row.해외주식) || 0

  const domRef = Number(referenceWeights?.국내주식 ?? 0)
  const emRef = Number(referenceWeights?.신흥국주식 ?? 0)
  const eqPairSum = domRef + emRef
  const emShare = eqPairSum > 0 ? emRef / eqPairSum : Number(referenceWeights ? 0 : 0.5)
  const domAndEm = Number(row.국내주식) || 0
  out.국내주식 = Number((domAndEm * (1 - emShare)).toFixed(2))
  out.신흥국주식 = Number((domAndEm * emShare).toFixed(2))

  const goldRef = Number(referenceWeights?.귀금속 ?? 0)
  const comRef = Number(referenceWeights?.원자재 ?? 0)
  const realPairSum = goldRef + comRef
  const goldShare = realPairSum > 0 ? goldRef / realPairSum : 0.5
  const real = Number(row.실물자산) || 0
  out.귀금속 = Number((real * goldShare).toFixed(2))
  out.원자재 = Number((real * (1 - goldShare)).toFixed(2))

  out.인컴자산 = Number(row.인컴자산) || 0
  out.만기보유채권 = Number(row.만기보유채권) || 0
  out.시장형채권 = Number(row.시장형채권) || 0
  const used =
    out.선진국주식 +
    out.국내주식 +
    out.신흥국주식 +
    out.귀금속 +
    out.원자재 +
    out.인컴자산 +
    out.만기보유채권 +
    out.시장형채권
  out.현금성자산 = Math.max(0, Number((100 - used).toFixed(2)))
  return out
}

export async function runAllocationBacktest(
  alloRows: AlloTableLikeRow[],
  policies: AllocationPolicyRow[] = [],
  params: AllocationParameterBundle,
  almConfig: AlmConfigRow | null = null
) {
  const today = new Date()
  const todayStr = format(today, 'yyyy-MM-dd')
  const startDate = format(subYears(today, params.estimationRules.windowYears), 'yyyy-MM-dd')
  const endDate = todayStr

  let refWeights: Weights9 = params.refWeights
  let saaWeights: Weights9 = params.refWeights
  let taaWeights: Weights9 = params.refWeights

  if (policies.length > 0 || almConfig) {
    const resolved = resolveOperationalPoliciesAsOf(todayStr, {
      policies,
      almConfig,
      refPolicy: params.refPolicy,
    })
    refWeights = resolved.ref.weights9
    saaWeights =
      policies.some((p) => p.policy_type === 'SAA')
        ? resolved.saa.weights9
        : (() => {
            const latestSaaRow = selectLatestAlloRow(alloRows, ['SAA'])
            return latestSaaRow ? allo6RowToWeights9(latestSaaRow, refWeights) : refWeights
          })()
    taaWeights =
      policies.some((p) => p.policy_type === 'TAA')
        ? resolved.taa.weights9
        : (() => {
            const latestTaaRow = selectLatestAlloRow(alloRows, ['TAA', 'TAA2', 'TAA1'])
            return latestTaaRow ? allo6RowToWeights9(latestTaaRow, saaWeights) : saaWeights
          })()
  } else {
    const latestSaaRow = selectLatestAlloRow(alloRows, ['SAA'])
    const latestTaaRow = selectLatestAlloRow(alloRows, ['TAA', 'TAA2', 'TAA1'])
    saaWeights = latestSaaRow ? allo6RowToWeights9(latestSaaRow, refWeights) : refWeights
    taaWeights = latestTaaRow ? allo6RowToWeights9(latestTaaRow, saaWeights) : saaWeights
  }

  const tickerEntries = MAJOR_9_KEYS.filter((k) => k !== '현금성자산')
  const fxCache = new Map<string, DatePricePoint[]>()
  const fetched = await Promise.all(
    tickerEntries.map(async (k) => {
      const bmCfg = params.benchmarks[k]
      const [primaryRes, proxyRes] = await Promise.all([
        fetchKrwPriceSeries(bmCfg.primaryTicker, bmCfg.primaryCurrency, startDate, endDate, fxCache),
        bmCfg.proxyTicker && bmCfg.proxyTicker !== bmCfg.primaryTicker
          ? fetchKrwPriceSeries(bmCfg.proxyTicker, bmCfg.proxyCurrency, startDate, endDate, fxCache)
          : Promise.resolve({ ticker: '', currency: 'KRW' as const, points: [] as DatePricePoint[] }),
      ])
      const { points } = stitchKrwSeries(
        primaryRes.points,
        proxyRes.points,
        startDate,
        params.estimationRules.minPrimaryCoverageRatio
      )
      const map = new Map<string, number>()
      for (const pt of points) {
        if (pt.px > 0) map.set(pt.date, pt.px)
      }
      return [k, map] as const
    })
  )

  const priceMaps = new Map<Major9Key, Map<string, number>>(fetched)
  const coreBackboneDates = Array.from(
    new Set([
      ...(priceMaps.get('국내주식')?.keys() ?? []),
      ...(priceMaps.get('선진국주식')?.keys() ?? []),
    ])
  ).sort()

  const alignedDates = coreBackboneDates.filter(
    (d) => priceMaps.get('국내주식')?.has(d) && priceMaps.get('선진국주식')?.has(d)
  )

  if (alignedDates.length < 2) {
    throw new Error('Not enough overlapping data points for backtesting.')
  }

  // Build aligned price series with nearest-prior forward-fill and bond/equity proxy fallback for late-listed ETFs
  const dailyReturnsByAsset = {} as Record<Major9Key, number[]>
  for (const k of tickerEntries) {
    const map = priceMaps.get(k) ?? new Map<string, number>()
    const prices: number[] = []
    let lastPx = 0

    for (const d of alignedDates) {
      const exact = map.get(d)
      if (exact && exact > 0) {
        lastPx = exact
        prices.push(exact)
      } else if (lastPx > 0) {
        prices.push(lastPx)
      } else {
        const fallbackMap =
          k === '시장형채권'
            ? priceMaps.get('만기보유채권')
            : k === '신흥국주식'
            ? priceMaps.get('선진국주식')
            : priceMaps.get('만기보유채권')
        const fb = fallbackMap?.get(d) ?? 100
        prices.push(fb)
      }
    }
    dailyReturnsByAsset[k] = calculateReturns(prices)
  }

  const cashDailyRet = params.rates.riskFreeRatePct / 100 / 252
  dailyReturnsByAsset.현금성자산 = Array.from(
    { length: dailyReturnsByAsset.국내주식.length },
    () => cashDailyRet
  )

  const generateStrategyStats = (weights: Weights9, name: string) => {
    const len = dailyReturnsByAsset.국내주식.length
    const pfReturns: number[] = []
    for (let i = 0; i < len; i++) {
      let r = 0
      for (const k of MAJOR_9_KEYS) {
        r += ((weights[k] || 0) / 100) * (dailyReturnsByAsset[k][i] ?? 0)
      }
      pfReturns.push(r)
    }

    const pfCumReturns = calculateCumulativeReturns(pfReturns)
    const cagr = calculateCAGR(pfCumReturns[pfCumReturns.length - 1], alignedDates.length) * 100
    const vol = calculateAnnualizedVolatility(pfReturns) * 100
    const sharpe = calculateSharpeRatio(pfReturns, params.rates.riskFreeRatePct / 100)
    const mdd = calculateMDD(pfCumReturns, false) * 100

    return {
      전략명: name,
      가중치: weights,
      연환산수익률: Number(cagr.toFixed(2)),
      연환산변동성: Number(vol.toFixed(2)),
      Sharpe: Number(sharpe.toFixed(2)),
      MDD: Number(mdd.toFixed(2)),
    }
  }

  const refEqPct = Math.round(params.refPolicy.equityTotalPct)
  return [
    generateStrategyStats(refWeights, `1층 Ref (${refEqPct}:${100 - refEqPct} 레퍼런스)`),
    generateStrategyStats(saaWeights, '2층-A SAA (장기 전략적 배분)'),
    generateStrategyStats(taaWeights, '2층-B TAA (현행 전술적 배분)'),
  ]
}
