import { format, subYears } from 'date-fns'
import { AlmConfigRow, MAJOR_9_KEYS } from './alm-tpa-types'
import {
  DatePricePoint,
  fetchKrwPriceSeries,
  fetchRawYahooSeries,
  stitchKrwSeries,
} from './fx-benchmark'
import {
  AllocationParameterBundle,
  LatestAutoScorecard,
  ParameterGroup,
  ParameterSourceType,
  RefreshSourceStatus,
  TaaIndicatorDetail,
  TaaIndicatorRule,
  deriveGlidePathEquityPct,
} from './parameter-types'

export interface ParameterRefreshPatch {
  param_group: ParameterGroup
  param_key: string
  asset_scope: string
  value_json: unknown
  auto_proposed_json: unknown | null
  source_type: ParameterSourceType
  calc_rule: string
  data_window: string
  source_ref: string
}

export interface MarketRefreshResult {
  patches: ParameterRefreshPatch[]
  sources: RefreshSourceStatus[]
  refreshedAt: string
  summary: string
}

export interface TimedValuePoint {
  date: string
  value: number
}

// ---------------------------------------------------------------------------
// Pure Mathematical Estimators (Exported for Unit Testing)
// ---------------------------------------------------------------------------

/**
 * Resample daily KRW price series onto a synchronized weekly grid (every 7 days ending at endDate)
 * using nearest-prior forward-fill (up to 14 days lookback), then return simple weekly returns.
 */
export function buildWeeklyReturnsFromSeries(
  seriesByKey: Record<string, DatePricePoint[]>,
  startDate: string,
  endDate: string
): { dates: string[]; returnsByKey: Record<string, number[]> } {
  const startMs = new Date(`${startDate}T00:00:00Z`).getTime()
  const endMs = new Date(`${endDate}T00:00:00Z`).getTime()
  const weekMs = 7 * 24 * 60 * 60 * 1000

  const gridDates: string[] = []
  for (let t = startMs; t <= endMs; t += weekMs) {
    gridDates.push(new Date(t).toISOString().slice(0, 10))
  }
  if (gridDates.length === 0 || gridDates[gridDates.length - 1] !== endDate) {
    gridDates.push(endDate)
  }

  const keys = Object.keys(seriesByKey)
  const priceGrid: Record<string, number[]> = {}
  for (const k of keys) {
    const pts = [...(seriesByKey[k] || [])].sort((a, b) => a.date.localeCompare(b.date))
    const pxArr: number[] = []
    let ptr = 0
    let lastPx = 0
    for (const d of gridDates) {
      while (ptr < pts.length && pts[ptr].date <= d) {
        lastPx = pts[ptr].px
        ptr++
      }
      pxArr.push(lastPx)
    }
    priceGrid[k] = pxArr
  }

  // Find first index where every non-empty key has a valid price > 0
  const activeKeys = keys.filter((k) => (seriesByKey[k] || []).length > 0)
  let firstValidIdx = 0
  for (let i = 0; i < gridDates.length; i++) {
    if (activeKeys.every((k) => priceGrid[k][i] > 0)) {
      firstValidIdx = i
      break
    }
  }

  const alignedDates = gridDates.slice(firstValidIdx)
  const returnsByKey: Record<string, number[]> = {}
  for (const k of keys) {
    const pxArr = priceGrid[k].slice(firstValidIdx)
    const rets: number[] = []
    for (let i = 1; i < pxArr.length; i++) {
      const p0 = pxArr[i - 1]
      const p1 = pxArr[i]
      rets.push(p0 > 0 && p1 > 0 ? (p1 - p0) / p0 : 0)
    }
    returnsByKey[k] = rets
  }

  return { dates: alignedDates.slice(1), returnsByKey }
}

/**
 * Resample daily KRW price series onto a synchronized calendar-month grid ending at endDate
 * using nearest-prior forward-fill, then return simple monthly returns.
 * Used for cross-timezone beta_eq and 9x9 correlation/Ledoit-Wolf estimation to avoid
 * KST-vs-EST non-synchronous trading attenuation bias present in weekly returns.
 */
export function buildMonthlyReturnsFromSeries(
  seriesByKey: Record<string, DatePricePoint[]>,
  startDate: string,
  endDate: string
): { dates: string[]; returnsByKey: Record<string, number[]> } {
  const [ey, em, ed] = endDate.slice(0, 10).split('-').map(Number)
  const rawGridDates: string[] = []
  for (let k = 0; k < 240; k++) {
    const targetMonthIdx = em - 1 - k
    const y = ey + Math.floor(targetMonthIdx / 12)
    const m = ((targetMonthIdx % 12) + 12) % 12
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
    const d = Math.min(ed, lastDay)
    const iso = `${String(y).padStart(4, '0')}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    if (iso < startDate) break
    rawGridDates.push(iso)
  }
  rawGridDates.reverse()

  const keys = Object.keys(seriesByKey)
  const activeKeys = keys.filter((k) => (seriesByKey[k] || []).length > 0)

  // Snap monthly targets to the nearest prior common trading day across all active series
  // so regional public holidays (e.g. Aug 15 KRX holiday, Chuseok, Good Friday) do not mix
  // stale forward-filled KRX closes with fresh US closes.
  let gridDates = rawGridDates
  if (activeKeys.length >= 2) {
    const dateSets = activeKeys.map((k) => new Set((seriesByKey[k] || []).map((p) => p.date)))
    const commonDates = Array.from(dateSets[0])
      .filter((d) => dateSets.every((st) => st.has(d)))
      .sort()
    if (commonDates.length >= 24) {
      const snapped: string[] = []
      let cPtr = 0
      let lastCommon = ''
      for (const target of rawGridDates) {
        while (cPtr < commonDates.length && commonDates[cPtr] <= target) {
          lastCommon = commonDates[cPtr]
          cPtr++
        }
        if (lastCommon && snapped[snapped.length - 1] !== lastCommon) {
          snapped.push(lastCommon)
        }
      }
      if (snapped.length >= 13) {
        gridDates = snapped
      }
    }
  }

  const priceGrid: Record<string, number[]> = {}
  for (const k of keys) {
    const pts = [...(seriesByKey[k] || [])].sort((a, b) => a.date.localeCompare(b.date))
    const pxArr: number[] = []
    let ptr = 0
    let lastPx = 0
    for (const d of gridDates) {
      while (ptr < pts.length && pts[ptr].date <= d) {
        lastPx = pts[ptr].px
        ptr++
      }
      pxArr.push(lastPx)
    }
    priceGrid[k] = pxArr
  }

  let firstValidIdx = 0
  for (let i = 0; i < gridDates.length; i++) {
    if (activeKeys.every((k) => priceGrid[k][i] > 0)) {
      firstValidIdx = i
      break
    }
  }

  const alignedDates = gridDates.slice(firstValidIdx)
  const returnsByKey: Record<string, number[]> = {}
  for (const k of keys) {
    const pxArr = priceGrid[k].slice(firstValidIdx)
    const rets: number[] = []
    for (let i = 1; i < pxArr.length; i++) {
      const p0 = pxArr[i - 1]
      const p1 = pxArr[i]
      rets.push(p0 > 0 && p1 > 0 ? (p1 - p0) / p0 : 0)
    }
    returnsByKey[k] = rets
  }

  return { dates: alignedDates.slice(1), returnsByKey }
}

/**
 * Blend 5Y sample annualized volatility (70%) and 1Y EWMA volatility (30%, lambda=0.94).
 */
export function computeBlendedWeeklyVolatility(
  weeklyRets: number[],
  opts: {
    volSampleWeight: number
    volEwmaWeight: number
    ewmaLambda: number
    ewmaWindowWeeks: number
  }
): number {
  if (weeklyRets.length < 4) return 0

  const mean = weeklyRets.reduce((a, b) => a + b, 0) / weeklyRets.length
  const sampleVar =
    weeklyRets.reduce((acc, r) => acc + (r - mean) ** 2, 0) / Math.max(1, weeklyRets.length - 1)
  const sampleVolAnnualPct = Math.sqrt(52 * sampleVar) * 100

  const ewmaSlice = weeklyRets.slice(-Math.max(4, opts.ewmaWindowWeeks))
  const sliceMean = ewmaSlice.reduce((a, b) => a + b, 0) / ewmaSlice.length
  let ewmaVar =
    ewmaSlice.reduce((acc, r) => acc + (r - sliceMean) ** 2, 0) / Math.max(1, ewmaSlice.length - 1)

  const lam = Math.max(0.5, Math.min(0.99, opts.ewmaLambda))
  for (const r of ewmaSlice) {
    ewmaVar = lam * ewmaVar + (1 - lam) * (r * r)
  }
  const ewmaVolAnnualPct = Math.sqrt(52 * Math.max(0, ewmaVar)) * 100

  const wSum = opts.volSampleWeight + opts.volEwmaWeight
  const wS = wSum > 0 ? opts.volSampleWeight / wSum : 0.7
  const wE = wSum > 0 ? opts.volEwmaWeight / wSum : 0.3
  return Number((wS * sampleVolAnnualPct + wE * ewmaVolAnnualPct).toFixed(2))
}

/**
 * Analytical Ledoit-Wolf (2004) optimal shrinkage intensity toward the diagonal covariance matrix
 * plus the sample correlation matrix.
 */
export function computeLedoitWolfDiagonalShrinkage(returnsMatrixByCol: number[][]): {
  shrinkageLambda: number
  corrMatrix: number[][]
} {
  const n = returnsMatrixByCol.length
  const t = n > 0 ? returnsMatrixByCol[0].length : 0
  if (n === 0 || t < 4) {
    return {
      shrinkageLambda: 0.25,
      corrMatrix: Array.from({ length: n }, (_, i) =>
        Array.from({ length: n }, (_, j) => (i === j ? 1.0 : 0.0))
      ),
    }
  }

  const means = returnsMatrixByCol.map((col) => col.reduce((a, b) => a + b, 0) / t)
  const centered = returnsMatrixByCol.map((col, i) => col.map((v) => v - means[i]))

  // Sample covariance S (MLE 1/T divisor for LW formula)
  const S: number[][] = Array.from({ length: n }, () => Array(n).fill(0))
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      let sum = 0
      for (let k = 0; k < t; k++) {
        sum += centered[i][k] * centered[j][k]
      }
      const val = sum / t
      S[i][j] = val
      S[j][i] = val
    }
  }

  // Sample correlation matrix
  const corrMatrix: number[][] = Array.from({ length: n }, () => Array(n).fill(0))
  for (let i = 0; i < n; i++) {
    corrMatrix[i][i] = 1.0
    for (let j = i + 1; j < n; j++) {
      const denom = Math.sqrt(Math.max(1e-16, S[i][i] * S[j][j]))
      const c = Math.max(-0.999, Math.min(0.999, S[i][j] / denom))
      const rounded = Number(c.toFixed(3))
      corrMatrix[i][j] = rounded
      corrMatrix[j][i] = rounded
    }
  }

  // Ledoit-Wolf diagonal target F = diag(S)
  let piHat = 0
  let rhoHat = 0
  let gammaHat = 0

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      let piIJ = 0
      for (let k = 0; k < t; k++) {
        const diff = centered[i][k] * centered[j][k] - S[i][j]
        piIJ += diff * diff
      }
      piIJ /= t
      piHat += piIJ
      if (i === j) {
        rhoHat += piIJ
      } else {
        gammaHat += S[i][j] * S[i][j]
      }
    }
  }

  if (gammaHat < 1e-14) {
    return { shrinkageLambda: 0.25, corrMatrix }
  }
  const kappa = (piHat - rhoHat) / gammaHat
  const delta = Math.max(0, Math.min(1, kappa / t))
  return {
    shrinkageLambda: Number(delta.toFixed(4)),
    corrMatrix,
  }
}

export function computeOlsBeta(assetRets: number[], marketRets: number[]): number {
  const len = Math.min(assetRets.length, marketRets.length)
  if (len < 4) return 0
  let meanA = 0
  let meanM = 0
  for (let i = 0; i < len; i++) {
    meanA += assetRets[i]
    meanM += marketRets[i]
  }
  meanA /= len
  meanM /= len

  let cov = 0
  let varM = 0
  for (let i = 0; i < len; i++) {
    const da = assetRets[i] - meanA
    const dm = marketRets[i] - meanM
    cov += da * dm
    varM += dm * dm
  }
  if (varM < 1e-14) return 0
  return Number((cov / varM).toFixed(2))
}

/**
 * Build Ref composite equity return series by combining DM and EM returns
 * according to ref_policy.dm_em_split_ratio so w_DM * beta_DM + w_EM * beta_EM == 1.00.
 */
export function buildRefEquityCompositeReturns(
  dmRets: number[],
  emRets: number[],
  dmEmSplitRatio: { dm: number; em: number }
): { returns: number[]; normDm: number; normEm: number } {
  const dmRaw = Math.max(0, Number(dmEmSplitRatio?.dm) || 0)
  const emRaw = Math.max(0, Number(dmEmSplitRatio?.em) || 0)
  const ratioSum = dmRaw + emRaw
  const normDm = ratioSum > 0 ? dmRaw / ratioSum : 1.0
  const normEm = ratioSum > 0 ? emRaw / ratioSum : 0.0
  const len = Math.min(dmRets.length, emRets.length)
  const returns: number[] = []
  for (let i = 0; i < len; i++) {
    returns.push(normDm * (dmRets[i] || 0) + normEm * (emRets[i] || 0))
  }
  return { returns, normDm, normEm }
}

export function applyIndicatorTransform(
  points: TimedValuePoint[],
  transform: 'level' | 'yoy'
): TimedValuePoint[] {
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date))
  if (transform === 'level') return sorted
  // YoY % for monthly series (look back ~12 observations)
  const out: TimedValuePoint[] = []
  for (let i = 12; i < sorted.length; i++) {
    const prev = sorted[i - 12].value
    const cur = sorted[i].value
    if (prev > 0) {
      out.push({ date: sorted[i].date, value: ((cur - prev) / prev) * 100 })
    }
  }
  return out
}

export function computeZScoreForSeries(
  points: TimedValuePoint[],
  direction: 1 | -1
): {
  latestValue: number
  mean: number
  std: number
  zScore: number
} | null {
  if (points.length < 6) return null
  const vals = points.map((p) => p.value)
  const latestValue = vals[vals.length - 1]
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length
  const variance =
    vals.reduce((acc, v) => acc + (v - mean) ** 2, 0) / Math.max(1, vals.length - 1)
  const std = Math.sqrt(variance)
  if (std < 1e-9) return null
  const zScore = direction * ((latestValue - mean) / std)
  return {
    latestValue: Number(latestValue.toFixed(4)),
    mean: Number(mean.toFixed(4)),
    std: Number(std.toFixed(4)),
    zScore: Number(zScore.toFixed(4)),
  }
}

export function computeZScoreAxisScore(
  items: Array<{
    rule: TaaIndicatorRule
    points: TimedValuePoint[]
    status: 'OK' | 'API_KEY_MISSING' | 'ERROR'
    message?: string
  }>,
  axis: 'cycle' | 'inflationRates' | 'valuationFx' | 'policyEvent'
): { score: number | null; details: TaaIndicatorDetail[] } {
  const details: TaaIndicatorDetail[] = []
  let weightedSum = 0
  let weightTotal = 0

  for (const item of items) {
    if (item.status !== 'OK') {
      details.push({
        axis,
        id: item.rule.id,
        label: item.rule.label,
        source: item.rule.source,
        seriesId: item.rule.seriesId,
        status: item.status,
        message: item.message,
      })
      continue
    }

    const transformed = applyIndicatorTransform(item.points, item.rule.transform)
    const stats = computeZScoreForSeries(transformed, item.rule.direction)
    if (!stats) {
      details.push({
        axis,
        id: item.rule.id,
        label: item.rule.label,
        source: item.rule.source,
        seriesId: item.rule.seriesId,
        status: 'ERROR',
        message: '관측치 부족으로 z-score 산출 불가',
      })
      continue
    }

    const contrib = stats.zScore * item.rule.weight
    weightedSum += contrib
    weightTotal += item.rule.weight
    details.push({
      axis,
      id: item.rule.id,
      label: item.rule.label,
      source: item.rule.source,
      seriesId: item.rule.seriesId,
      status: 'OK',
      latestValue: stats.latestValue,
      mean10Y: stats.mean,
      std10Y: stats.std,
      zScore: stats.zScore,
      weightedContribution: Number(contrib.toFixed(4)),
    })
  }

  if (weightTotal <= 0) {
    return { score: null, details }
  }

  const raw = weightedSum / weightTotal
  const clamped = Math.max(-2.0, Math.min(2.0, raw))
  const rounded = Number((Math.round(clamped * 2) / 2).toFixed(1))
  return { score: rounded, details }
}

// ---------------------------------------------------------------------------
// External API Fetchers (ECOS & FRED)
// ---------------------------------------------------------------------------

async function fetchEcosSeries(
  apiKey: string,
  seriesId: string,
  startDate: string,
  endDate: string
): Promise<TimedValuePoint[]> {
  const parts = seriesId.split('/').map((s) => s.trim())
  let statCode = parts[0] || ''
  let cycle = 'D'
  let itemCode = parts[1] || ''

  if (parts.length >= 3) {
    statCode = parts[0]
    cycle = parts[1]
    itemCode = parts[2]
  } else if (statCode.startsWith('901Y')) {
    cycle = 'M'
  }

  const fmtStart =
    cycle === 'M' ? startDate.slice(0, 7).replace('-', '') : startDate.replace(/-/g, '')
  const fmtEnd = cycle === 'M' ? endDate.slice(0, 7).replace('-', '') : endDate.replace(/-/g, '')

  const url = `https://ecos.bok.or.kr/api/StatisticSearch/${encodeURIComponent(
    apiKey
  )}/json/kr/1/5000/${encodeURIComponent(statCode)}/${cycle}/${fmtStart}/${fmtEnd}/${encodeURIComponent(
    itemCode
  )}`

  const res = await fetch(url, { signal: AbortSignal.timeout(12000), cache: 'no-store' })
  if (!res.ok) {
    throw new Error(`ECOS HTTP ${res.status}`)
  }
  const json = (await res.json()) as {
    StatisticSearch?: { row?: Array<{ TIME?: string; DATA_VALUE?: string }> }
    RESULT?: { CODE?: string; MESSAGE?: string }
  }
  if (json.RESULT && json.RESULT.CODE !== 'INFO-000') {
    throw new Error(`ECOS ${json.RESULT.CODE}: ${json.RESULT.MESSAGE}`)
  }
  const rows = json.StatisticSearch?.row || []
  const pts: TimedValuePoint[] = []
  for (const r of rows) {
    const t = String(r.TIME || '').trim()
    const v = Number(r.DATA_VALUE)
    if (!t || !Number.isFinite(v)) continue
    const date =
      t.length === 8
        ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}`
        : t.length === 6
        ? `${t.slice(0, 4)}-${t.slice(4, 6)}-01`
        : t
    pts.push({ date, value: v })
  }
  return pts.sort((a, b) => a.date.localeCompare(b.date))
}

async function fetchFredSeries(
  apiKey: string,
  seriesId: string,
  startDate: string,
  endDate: string
): Promise<TimedValuePoint[]> {
  const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${encodeURIComponent(
    seriesId
  )}&api_key=${encodeURIComponent(apiKey)}&file_type=json&observation_start=${startDate}&observation_end=${endDate}`

  const res = await fetch(url, { signal: AbortSignal.timeout(12000), cache: 'no-store' })
  if (!res.ok) {
    throw new Error(`FRED HTTP ${res.status}`)
  }
  const json = (await res.json()) as {
    observations?: Array<{ date?: string; value?: string }>
    error_message?: string
  }
  if (json.error_message) {
    throw new Error(`FRED: ${json.error_message}`)
  }
  const pts: TimedValuePoint[] = []
  for (const o of json.observations || []) {
    if (!o.date || !o.value || o.value === '.') continue
    const val = Number(o.value)
    if (Number.isFinite(val)) {
      pts.push({ date: o.date, value: val })
    }
  }
  return pts.sort((a, b) => a.date.localeCompare(b.date))
}

// ---------------------------------------------------------------------------
// Main Refresh Orchestrator
// ---------------------------------------------------------------------------

export async function runMarketParameterRefresh(
  activeBundle: AllocationParameterBundle,
  almConfig: AlmConfigRow | null,
  keys: { ecosApiKey?: string; fredApiKey?: string } = {
    ecosApiKey: process.env.ECOS_API_KEY,
    fredApiKey: process.env.FRED_API_KEY,
  }
): Promise<MarketRefreshResult> {
  const now = new Date()
  const todayStr = format(now, 'yyyy-MM-dd')
  const estCfg = activeBundle.estimationRules
  const zWindowYears = activeBundle.taaRules.zScoreWindowYears
  const marketStart = format(subYears(now, estCfg.windowYears), 'yyyy-MM-dd')
  const zStart = format(subYears(now, zWindowYears + 1), 'yyyy-MM-dd')
  const fxCache = new Map<string, DatePricePoint[]>()

  const patches: ParameterRefreshPatch[] = []
  const sources: RefreshSourceStatus[] = []

  // -------------------------------------------------------------------------
  // 1. Yahoo Finance: 5Y KRW Weekly Vol (+1Y EWMA), Monthly Corr/LW/Beta_eq
  // -------------------------------------------------------------------------
  let yahooUpdatedCount = 0
  try {
    const marketAssets = MAJOR_9_KEYS.filter(
      (k) => activeBundle.benchmarks[k].volMode !== 'cash'
    )
    const seriesByKey: Record<string, DatePricePoint[]> = {}
    const assetMetaNotes: Record<string, string> = {}

    const assetSeries = await Promise.all(
      marketAssets.map(async (k) => {
        const bm = activeBundle.benchmarks[k]
        const primary = await fetchKrwPriceSeries(
          bm.primaryTicker,
          bm.primaryCurrency,
          marketStart,
          todayStr,
          fxCache
        )
        const proxy =
          bm.proxyTicker && bm.proxyTicker !== bm.primaryTicker
            ? await fetchKrwPriceSeries(bm.proxyTicker, bm.proxyCurrency, marketStart, todayStr, fxCache)
            : { ticker: bm.proxyTicker, currency: primary.currency, points: [] as DatePricePoint[] }

        const stitched = stitchKrwSeries(
          primary.points,
          proxy.points,
          marketStart,
          estCfg.minPrimaryCoverageRatio
        )
        return { key: k, bm, primary, proxy, stitched }
      })
    )

    for (const item of assetSeries) {
      seriesByKey[item.key] = item.stitched.points
      const ccyTag = item.primary.currency !== 'KRW' ? `${item.primary.currency}→KRW` : 'KRW'
      assetMetaNotes[item.key] = item.stitched.stitched
        ? `${item.bm.primaryTicker}(${ccyTag})+${item.bm.proxyTicker} 백필`
        : `${item.bm.primaryTicker}(${ccyTag})`
    }

    const { dates: weeklyDates, returnsByKey: weeklyReturnsByKey } = buildWeeklyReturnsFromSeries(
      seriesByKey,
      marketStart,
      todayStr
    )
    const { dates: monthlyDates, returnsByKey: monthlyReturnsByKey } =
      buildMonthlyReturnsFromSeries(seriesByKey, marketStart, todayStr)
    const {
      returns: monthlyCompositeEqRets,
      normDm,
      normEm,
    } = buildRefEquityCompositeReturns(
      monthlyReturnsByKey['선진국주식'] || [],
      monthlyReturnsByKey['신흥국주식'] || [],
      activeBundle.refPolicy.dmEmSplitRatio
    )
    const dmPctLabel = Number((normDm * 100).toFixed(1)).toString()
    const emPctLabel = Number((normEm * 100).toFixed(1)).toString()
    const ewmaWindowWeeks = Math.round(estCfg.ewmaWindowYears * 52)
    const weeklyWindowLabel = `${weeklyDates[0] || marketStart} ~ ${weeklyDates[weeklyDates.length - 1] || todayStr} (${weeklyDates.length}주)`
    const monthlyWindowLabel = `${monthlyDates[0] || marketStart} ~ ${monthlyDates[monthlyDates.length - 1] || todayStr} (${monthlyDates.length}개월)`

    if (weeklyDates.length >= 26) {
      // Volatility (5Y weekly sample + 1Y EWMA) per market asset
      for (const k of marketAssets) {
        const bm = activeBundle.benchmarks[k]
        const weeklyRets = weeklyReturnsByKey[k] || []
        if (weeklyRets.length >= 26) {
          let volPct = computeBlendedWeeklyVolatility(weeklyRets, {
            volSampleWeight: estCfg.volSampleWeight,
            volEwmaWeight: estCfg.volEwmaWeight,
            ewmaLambda: estCfg.ewmaLambda,
            ewmaWindowWeeks,
          })

          if (bm.volMode === 'htm_bond') {
            const scale = bm.htmVolScale ?? 0.55
            volPct = Number(Math.min(estCfg.htmVolCapPct, volPct * scale).toFixed(2))
          }

          patches.push({
            param_group: 'ltcma',
            param_key: 'volatility_pct',
            asset_scope: k,
            value_json: volPct,
            auto_proposed_json: volPct,
            source_type: 'auto',
            calc_rule:
              bm.volMode === 'htm_bond'
                ? `만기보유 축소 변동성: min(${estCfg.htmVolCapPct}%, (5Y주간표본×${estCfg.volSampleWeight}+1Y EWMA×${estCfg.volEwmaWeight})×${bm.htmVolScale ?? 0.55})`
                : `5Y 주간표본(${estCfg.volSampleWeight * 100}%) + 1Y EWMA(λ=${estCfg.ewmaLambda}, ${estCfg.volEwmaWeight * 100}%)`,
            data_window: weeklyWindowLabel,
            source_ref: `Yahoo Finance: ${assetMetaNotes[k]}`,
          })
          yahooUpdatedCount++
        }

        // Cross-timezone OLS beta_eq (5Y monthly KRW returns vs Ref DM:EM composite equity)
        const monthlyRets = monthlyReturnsByKey[k] || []
        if (monthlyDates.length >= 12 && monthlyRets.length >= 12 && monthlyCompositeEqRets.length >= 12) {
          let beta = computeOlsBeta(monthlyRets, monthlyCompositeEqRets)
          if (bm.volMode === 'htm_bond') {
            const scale = bm.htmVolScale ?? 0.55
            const betaCap = bm.htmBetaCap ?? 0.2
            beta = Number(Math.max(0, Math.min(betaCap, beta * scale)).toFixed(2))
          }

          patches.push({
            param_group: 'beta_eq',
            param_key: 'beta_eq',
            asset_scope: k,
            value_json: beta,
            auto_proposed_json: beta,
            source_type: 'auto',
            calc_rule: `Ref 합성주식(선진 ${dmPctLabel}%+신흥 ${emPctLabel}%, KRW) 대비 ${estCfg.windowYears}Y 월간 OLS 회귀베타 (KST-EST 시차 보정)`,
            data_window: monthlyWindowLabel,
            source_ref: `Yahoo Finance: ${assetMetaNotes[k]} vs Ref합성(${assetMetaNotes['선진국주식'] ?? '선진국'}×${dmPctLabel}% + ${assetMetaNotes['신흥국주식'] ?? '신흥국'}×${emPctLabel}%)`,
          })
          yahooUpdatedCount++
        }
      }

      // Ledoit-Wolf shrinkage & 9x9 correlation matrix (5Y monthly KRW on 8 market assets, preserve cash row/col)
      if (monthlyDates.length >= 12) {
        const cols = marketAssets.map((k) => monthlyReturnsByKey[k] || [])
        const { shrinkageLambda, corrMatrix: marketCorr } = computeLedoitWolfDiagonalShrinkage(cols)

        const fullCorr: number[][] = activeBundle.corrMatrix.map((row) => [...row])
        marketAssets.forEach((ki, ii) => {
          const idxI = MAJOR_9_KEYS.indexOf(ki)
          marketAssets.forEach((kj, jj) => {
            const idxJ = MAJOR_9_KEYS.indexOf(kj)
            fullCorr[idxI][idxJ] = marketCorr[ii][jj]
          })
        })

        patches.push({
          param_group: 'ltcma',
          param_key: 'shrinkage_lambda',
          asset_scope: '_GLOBAL',
          value_json: shrinkageLambda,
          auto_proposed_json: shrinkageLambda,
          source_type: 'auto',
          calc_rule: 'Ledoit-Wolf(2004) 대각 타깃 최적 공분산 축소 계수 (5Y 월간 KRW 수익률)',
          data_window: monthlyWindowLabel,
          source_ref: 'Yahoo Finance 5Y 월간 KRW 수익률 행렬',
        })
        patches.push({
          param_group: 'covariance',
          param_key: 'corr_matrix',
          asset_scope: '_GLOBAL',
          value_json: fullCorr,
          auto_proposed_json: fullCorr,
          source_type: 'auto',
          calc_rule:
            '8개 시장자산 5Y 월간 KRW 표본 상관계수 (KST-EST 시차 보정 · 현금성 행/열 기존 정책 유지)',
          data_window: monthlyWindowLabel,
          source_ref: 'Yahoo Finance 9대 BM/프록시 (월간 정렬)',
        })
        yahooUpdatedCount += 2
      }

      sources.push({
        source: 'yahoo',
        status: 'OK',
        message: `${weeklyDates.length}주 변동성(EWMA) · ${monthlyDates.length}개월 상관/β_eq/Ledoit-Wolf 산출 완료`,
        updatedKeys: yahooUpdatedCount,
      })
    } else {
      sources.push({
        source: 'yahoo',
        status: 'ERROR',
        message: `공통 주간 관측치 부족(${weeklyDates.length}주)으로 시장변수 갱신 건너뜀`,
      })
    }
  } catch (err: unknown) {
    sources.push({
      source: 'yahoo',
      status: 'ERROR',
      message: err instanceof Error ? err.message : 'Yahoo Finance 조회 실패',
    })
  }

  // -------------------------------------------------------------------------
  // 2. ECOS API: CD91 -> risk_free_rate_pct & 현금성, KTB3Y/AA- -> 만기보유채권
  // -------------------------------------------------------------------------
  const ecosKey = (keys.ecosApiKey || '').trim()
  let ecosUpdatedCount = 0
  if (!ecosKey) {
    sources.push({
      source: 'ecos',
      status: 'API_KEY_MISSING',
      message: 'ECOS_API_KEY 미설정 — 금리 및 한국 거시지표 자동 갱신 건너뜀',
    })
  } else {
    try {
      const cdStart = format(subYears(now, estCfg.windowYears), 'yyyy-MM-dd')
      const rate1MStart = format(new Date(now.getTime() - 45 * 24 * 60 * 60 * 1000), 'yyyy-MM-dd')

      const [cdSeries, ktbSeries, corpAaSeries] = await Promise.all([
        fetchEcosSeries(ecosKey, '817Y002/D/010502000', cdStart, todayStr).catch(() => []),
        fetchEcosSeries(ecosKey, '817Y002/D/010200000', rate1MStart, todayStr).catch(() => []),
        fetchEcosSeries(ecosKey, '817Y002/D/010300000', rate1MStart, todayStr).catch(() => []),
      ])

      const taxFactor = 1 - estCfg.taxRateInterest
      if (cdSeries.length > 0) {
        const recentCd = cdSeries.slice(-20)
        const avgCd = recentCd.reduce((s, p) => s + p.value, 0) / recentCd.length
        const afterTaxRf = Number((avgCd * taxFactor).toFixed(2))

        patches.push({
          param_group: 'rates',
          param_key: 'risk_free_rate_pct',
          asset_scope: '_GLOBAL',
          value_json: afterTaxRf,
          auto_proposed_json: afterTaxRf,
          source_type: 'auto',
          calc_rule: `ECOS CD(91일) 최근 20영업일 평균(${avgCd.toFixed(2)}%) × (1 - ${estCfg.taxRateInterest})`,
          data_window: `${recentCd[0].date} ~ ${recentCd[recentCd.length - 1].date}`,
          source_ref: 'ECOS 817Y002/010502000',
        })
        patches.push({
          param_group: 'ltcma',
          param_key: 'expected_return_pct',
          asset_scope: '현금성자산',
          value_json: afterTaxRf,
          auto_proposed_json: afterTaxRf,
          source_type: 'auto',
          calc_rule: `세후 단기무위험수익률: CD91(${avgCd.toFixed(2)}%) × (1 - ${estCfg.taxRateInterest})`,
          data_window: `${recentCd[0].date} ~ ${recentCd[recentCd.length - 1].date}`,
          source_ref: 'ECOS 817Y002/010502000',
        })
        patches.push({
          param_group: 'ltcma',
          param_key: 'bl_view_return_pct',
          asset_scope: '현금성자산',
          value_json: afterTaxRf,
          auto_proposed_json: afterTaxRf,
          source_type: 'auto',
          calc_rule: `BL 무위험 현금 뷰 자동 동기화: CD91(${avgCd.toFixed(2)}%) × (1 - ${estCfg.taxRateInterest}) (초과수익 0%)`,
          data_window: `${recentCd[0].date} ~ ${recentCd[recentCd.length - 1].date}`,
          source_ref: 'ECOS 817Y002/010502000',
        })
        ecosUpdatedCount += 3

        // Cash volatility from 5Y CD91 annual rate dispersion (floored at cashVolFloorPct)
        if (cdSeries.length > 20) {
          const vals = cdSeries.map((p) => p.value)
          const mean = vals.reduce((a, b) => a + b, 0) / vals.length
          const sd = Math.sqrt(vals.reduce((a, v) => a + (v - mean) ** 2, 0) / (vals.length - 1))
          const cashVol = Number(Math.max(estCfg.cashVolFloorPct, Math.min(2.0, sd)).toFixed(2))
          patches.push({
            param_group: 'ltcma',
            param_key: 'volatility_pct',
            asset_scope: '현금성자산',
            value_json: cashVol,
            auto_proposed_json: cashVol,
            source_type: 'auto',
            calc_rule: `5Y CD91 금리 표준편차(하한 ${estCfg.cashVolFloorPct}%)`,
            data_window: `${cdSeries[0].date} ~ ${cdSeries[cdSeries.length - 1].date}`,
            source_ref: 'ECOS 817Y002/010502000',
          })
          ecosUpdatedCount++
        }
      }

      if (ktbSeries.length > 0 && corpAaSeries.length > 0) {
        const ktbAvg =
          ktbSeries.slice(-20).reduce((s, p) => s + p.value, 0) / Math.min(20, ktbSeries.length)
        const corpAvg =
          corpAaSeries.slice(-20).reduce((s, p) => s + p.value, 0) /
          Math.min(20, corpAaSeries.length)
        const htmAfterTax = Number((((ktbAvg + corpAvg) / 2) * taxFactor).toFixed(2))

        patches.push({
          param_group: 'ltcma',
          param_key: 'expected_return_pct',
          asset_scope: '만기보유채권',
          value_json: htmAfterTax,
          auto_proposed_json: htmAfterTax,
          source_type: 'auto',
          calc_rule: `(국고3년 ${ktbAvg.toFixed(2)}% + 회사채AA- ${corpAvg.toFixed(2)}%)/2 × (1 - ${estCfg.taxRateInterest})`,
          data_window: `${ktbSeries[0].date} ~ ${ktbSeries[ktbSeries.length - 1].date}`,
          source_ref: 'ECOS 817Y002 (010200000·010300000)',
        })
        ecosUpdatedCount++
      }

      sources.push({
        source: 'ecos',
        status: ecosUpdatedCount > 0 ? 'OK' : 'PARTIAL',
        message:
          ecosUpdatedCount > 0
            ? `CD91·국고3년·회사채AA- 조회 및 세후 무위험/만기채 수익률 산출 완료`
            : 'ECOS 시계열 응답이 비어 있어 기존값 유지',
        updatedKeys: ecosUpdatedCount,
      })
    } catch (err: unknown) {
      sources.push({
        source: 'ecos',
        status: 'ERROR',
        message: err instanceof Error ? err.message : 'ECOS 조회 실패',
      })
    }
  }

  // -------------------------------------------------------------------------
  // 3. 4-Axis TAA Z-Score (FRED + ECOS + Yahoo)
  // -------------------------------------------------------------------------
  const fredKey = (keys.fredApiKey || '').trim()
  const axes: Array<'cycle' | 'inflationRates' | 'valuationFx'> = [
    'cycle',
    'inflationRates',
    'valuationFx',
  ]
  const allTaaDetails: TaaIndicatorDetail[] = []
  const axisScores: Record<'cycle' | 'inflationRates' | 'valuationFx', number | null> = {
    cycle: null,
    inflationRates: null,
    valuationFx: null,
  }
  let fredOkCount = 0
  let fredTotalCount = 0

  for (const ax of axes) {
    const rules = activeBundle.taaRules.axisIndicators[ax] || []
    const loadedItems = await Promise.all(
      rules.map(async (rule) => {
        if (rule.source === 'fred') {
          fredTotalCount++
          if (!fredKey) {
            return {
              rule,
              points: [] as TimedValuePoint[],
              status: 'API_KEY_MISSING' as const,
              message: 'FRED_API_KEY 미설정',
            }
          }
          try {
            const pts = await fetchFredSeries(fredKey, rule.seriesId, zStart, todayStr)
            fredOkCount++
            return { rule, points: pts, status: 'OK' as const }
          } catch (e: unknown) {
            return {
              rule,
              points: [] as TimedValuePoint[],
              status: 'ERROR' as const,
              message: e instanceof Error ? e.message : 'FRED 오류',
            }
          }
        }
        if (rule.source === 'ecos') {
          if (!ecosKey) {
            return {
              rule,
              points: [] as TimedValuePoint[],
              status: 'API_KEY_MISSING' as const,
              message: 'ECOS_API_KEY 미설정',
            }
          }
          try {
            const pts = await fetchEcosSeries(ecosKey, rule.seriesId, zStart, todayStr)
            return { rule, points: pts, status: 'OK' as const }
          } catch (e: unknown) {
            return {
              rule,
              points: [] as TimedValuePoint[],
              status: 'ERROR' as const,
              message: e instanceof Error ? e.message : 'ECOS 오류',
            }
          }
        }
        // Yahoo indicator (e.g. KRW=X, ^VIX)
        try {
          const { points } = await fetchRawYahooSeries(rule.seriesId, zStart, todayStr)
          return {
            rule,
            points: points.map((p) => ({ date: p.date, value: p.px })),
            status: 'OK' as const,
          }
        } catch (e: unknown) {
          return {
            rule,
            points: [] as TimedValuePoint[],
            status: 'ERROR' as const,
            message: e instanceof Error ? e.message : 'Yahoo 오류',
          }
        }
      })
    )

    const { score, details } = computeZScoreAxisScore(loadedItems, ax)
    axisScores[ax] = score
    allTaaDetails.push(...details)
  }

  if (!fredKey) {
    sources.push({
      source: 'fred',
      status: 'API_KEY_MISSING',
      message: 'FRED_API_KEY 미설정 — 미국 거시/밸류 10Y z-score 제외됨',
    })
  } else {
    sources.push({
      source: 'fred',
      status: fredOkCount === fredTotalCount ? 'OK' : fredOkCount > 0 ? 'PARTIAL' : 'ERROR',
      message: `FRED 거시지표 ${fredOkCount}/${fredTotalCount}건 10Y z-score 산출 완료`,
      updatedKeys: fredOkCount > 0 ? 1 : 0,
    })
  }

  const latestAutoScorecard: LatestAutoScorecard = {
    cycle: axisScores.cycle,
    inflationRates: axisScores.inflationRates,
    valuationFx: axisScores.valuationFx,
    policyEvent: null,
    computedAt: now.toISOString(),
    details: allTaaDetails,
  }

  patches.push({
    param_group: 'taa_rules',
    param_key: 'latest_auto_scorecard',
    asset_scope: '_GLOBAL',
    value_json: latestAutoScorecard,
    auto_proposed_json: latestAutoScorecard,
    source_type: 'auto',
    calc_rule: `${zWindowYears}년 z-score 가중합 → [-2, +2] 클리핑 · 0.5 반올림 (정책축은 수기)`,
    data_window: `${zStart} ~ ${todayStr}`,
    source_ref: 'FRED · ECOS · Yahoo Finance',
  })

  // -------------------------------------------------------------------------
  // 4. Glide-Path Ref Derivation
  // -------------------------------------------------------------------------
  const glideEquity = deriveGlidePathEquityPct(almConfig, now.getFullYear())
  if (glideEquity !== null) {
    patches.push({
      param_group: 'ref_policy',
      param_key: 'equity_total_pct',
      asset_scope: '_GLOBAL',
      value_json: glideEquity,
      auto_proposed_json: glideEquity,
      source_type: 'derived',
      calc_rule: `alm_config.glide_path(${almConfig?.birth_year}년생 · 만 ${now.getFullYear() - (almConfig?.birth_year || 1984)}세) 자동 파생`,
      data_window: `${now.getFullYear()}년 기준`,
      source_ref: 'alm_config.glide_path',
    })
    sources.push({
      source: 'glide_path',
      status: 'OK',
      message: `만 ${now.getFullYear() - (almConfig?.birth_year || 1984)}세 기준 1층 Ref 주식비중 ${glideEquity}% 파생 (DM/EM 분할은 현행 비율 유지)`,
      updatedKeys: 1,
    })
  } else {
    sources.push({
      source: 'glide_path',
      status: 'PARTIAL',
      message: 'alm_config.glide_path 미설정으로 기존 Ref 주식비중 유지',
    })
  }

  return {
    patches,
    sources,
    refreshedAt: now.toISOString(),
    summary: `총 ${patches.length}개 파라미터 제안값 생성 (${sources
      .map((s) => `${s.source}:${s.status}`)
      .join(', ')})`,
  }
}
