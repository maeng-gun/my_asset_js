/**
 * Pure SCD Type 2 effective-dated asset classification resolver.
 * Free of Next.js / server-only imports so it runs directly under Node `--experimental-strip-types`.
 */

export interface ClassificationTriple {
  자산군: string
  세부자산군: string
  세부자산군2: string
}

export interface AssetClassificationHistoryRow extends ClassificationTriple {
  id: number
  ticker_code: string
  effective_from: string // YYYY-MM-DD (inclusive)
  effective_to: string | null // YYYY-MM-DD (inclusive) or NULL for open-ended
  reason?: string | null
  created_at?: string
  updated_at?: string
}

export type ClassificationHistoryIndex = Map<string, AssetClassificationHistoryRow[]>

export interface AssetMasterLike extends ClassificationTriple {
  행번호?: number
  계좌?: string
  종목코드: string
}

export interface AssetMasterSyncDiffItem {
  행번호?: number
  계좌?: string
  ticker_code: string
  prev: ClassificationTriple
  next: ClassificationTriple
}

export interface HistoryIntervalUpsertInput extends ClassificationTriple {
  ticker_code: string
  effective_from: string // YYYY-MM-DD
  reason?: string | null
}

export interface PlannedHistoryRow extends ClassificationTriple {
  ticker_code: string
  effective_from: string
  effective_to: string | null
  reason: string | null
}

function normalizeDateStr(value: string): string {
  return String(value || '').trim().slice(0, 10)
}

export function isYearBoundaryDate(dateStr: string): boolean {
  const d = normalizeDateStr(dateStr)
  return /^\d{4}-01-01$/.test(d)
}

export function subtractOneDay(dateStr: string): string {
  const d = normalizeDateStr(dateStr)
  const parts = d.split('-').map(Number)
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error(`유효하지 않은 날짜 형식입니다: ${dateStr}`)
  }
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]))
  dt.setUTCDate(dt.getUTCDate() - 1)
  return dt.toISOString().slice(0, 10)
}

export function buildClassificationHistoryIndex(
  rows: AssetClassificationHistoryRow[]
): ClassificationHistoryIndex {
  const index: ClassificationHistoryIndex = new Map()
  for (const row of rows || []) {
    const code = String(row.ticker_code || '').trim()
    if (!code) continue
    const normalized: AssetClassificationHistoryRow = {
      ...row,
      ticker_code: code,
      effective_from: normalizeDateStr(row.effective_from),
      effective_to: row.effective_to ? normalizeDateStr(row.effective_to) : null,
      자산군: String(row.자산군 || '').trim(),
      세부자산군: String(row.세부자산군 || '').trim(),
      세부자산군2: String(row.세부자산군2 || '').trim(),
    }
    const list = index.get(code)
    if (list) {
      list.push(normalized)
    } else {
      index.set(code, [normalized])
    }
  }
  for (const list of index.values()) {
    list.sort((a, b) => a.effective_from.localeCompare(b.effective_from))
  }
  return index
}

export function resolveAssetClassification(
  tickerCode: string,
  asOfDate: string,
  fallback: ClassificationTriple,
  historyIndex?: ClassificationHistoryIndex | null
): ClassificationTriple {
  const safeFallback: ClassificationTriple = {
    자산군: fallback?.자산군 || '',
    세부자산군: fallback?.세부자산군 || '',
    세부자산군2: fallback?.세부자산군2 || '',
  }
  if (!historyIndex || historyIndex.size === 0) return safeFallback
  const code = String(tickerCode || '').trim()
  const rows = historyIndex.get(code)
  if (!rows || rows.length === 0) return safeFallback

  const d = normalizeDateStr(asOfDate)
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]
    if (r.effective_from <= d && (r.effective_to === null || d <= r.effective_to)) {
      return {
        자산군: r.자산군,
        세부자산군: r.세부자산군,
        세부자산군2: r.세부자산군2,
      }
    }
  }
  return safeFallback
}

export function computeAssetMasterSyncDiff(
  assets: AssetMasterLike[],
  historyIndex: ClassificationHistoryIndex,
  todayStr: string
): AssetMasterSyncDiffItem[] {
  const diffs: AssetMasterSyncDiffItem[] = []
  const d = normalizeDateStr(todayStr)
  for (const asset of assets || []) {
    const code = String(asset.종목코드 || '').trim()
    if (!code || !historyIndex.has(code)) continue
    const prev: ClassificationTriple = {
      자산군: String(asset.자산군 || '').trim(),
      세부자산군: String(asset.세부자산군 || '').trim(),
      세부자산군2: String(asset.세부자산군2 || '').trim(),
    }
    const next = resolveAssetClassification(code, d, prev, historyIndex)
    if (
      prev.자산군 !== next.자산군 ||
      prev.세부자산군 !== next.세부자산군 ||
      prev.세부자산군2 !== next.세부자산군2
    ) {
      diffs.push({
        행번호: asset.행번호,
        계좌: asset.계좌,
        ticker_code: code,
        prev,
        next,
      })
    }
  }
  return diffs
}

/**
 * Given existing SCD2 rows for a single ticker and a new scheduled change,
 * compute the normalized, non-overlapping interval set to upsert.
 * - If no existing rows exist, creates a baseline `1900-01-01 ~ (effective_from - 1)` from `fallbackMaster`.
 * - If an entry already exists at the same `effective_from`, replaces its classification & reason.
 * - Splits/closes the preceding interval so no overlap occurs.
 */
export function planHistoryIntervalUpsert(
  existingRows: AssetClassificationHistoryRow[],
  input: HistoryIntervalUpsertInput,
  fallbackMaster: ClassificationTriple
): PlannedHistoryRow[] {
  const code = String(input.ticker_code || '').trim()
  const effFrom = normalizeDateStr(input.effective_from)
  if (!code) throw new Error('종목코드가 비어 있습니다.')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effFrom)) {
    throw new Error(`적용 시작일 형식이 올바르지 않습니다 (YYYY-MM-DD): ${input.effective_from}`)
  }
  if (!input.자산군?.trim()) {
    throw new Error('자산군은 필수 입력 항목입니다.')
  }
  if (effFrom <= '1900-01-01') {
    throw new Error('적용 시작일은 1900-01-02 이후여야 합니다.')
  }

  const baseSorted: PlannedHistoryRow[] = (existingRows || [])
    .filter((r) => String(r.ticker_code || '').trim() === code)
    .map((r) => ({
      ticker_code: code,
      effective_from: normalizeDateStr(r.effective_from),
      effective_to: r.effective_to ? normalizeDateStr(r.effective_to) : null,
      자산군: String(r.자산군 || '').trim(),
      세부자산군: String(r.세부자산군 || '').trim(),
      세부자산군2: String(r.세부자산군2 || '').trim(),
      reason: r.reason ?? null,
    }))
    .sort((a, b) => a.effective_from.localeCompare(b.effective_from))

  const nextEntry: PlannedHistoryRow = {
    ticker_code: code,
    effective_from: effFrom,
    effective_to: null,
    자산군: input.자산군.trim(),
    세부자산군: String(input.세부자산군 || '').trim(),
    세부자산군2: String(input.세부자산군2 || '').trim(),
    reason: input.reason?.trim() || null,
  }

  let working: PlannedHistoryRow[]
  if (baseSorted.length === 0) {
    working = [
      {
        ticker_code: code,
        effective_from: '1900-01-01',
        effective_to: subtractOneDay(effFrom),
        자산군: String(fallbackMaster.자산군 || '').trim(),
        세부자산군: String(fallbackMaster.세부자산군 || '').trim(),
        세부자산군2: String(fallbackMaster.세부자산군2 || '').trim(),
        reason: '최초 분류 변경 예약 시 기존 원장 분류 기준선 자동 생성',
      },
      nextEntry,
    ]
  } else {
    const existingSameIdx = baseSorted.findIndex((r) => r.effective_from === effFrom)
    if (existingSameIdx >= 0) {
      working = baseSorted.map((r, i) =>
        i === existingSameIdx
          ? {
              ...r,
              자산군: nextEntry.자산군,
              세부자산군: nextEntry.세부자산군,
              세부자산군2: nextEntry.세부자산군2,
              reason: nextEntry.reason,
            }
          : { ...r }
      )
    } else {
      working = [...baseSorted.map((r) => ({ ...r })), nextEntry].sort((a, b) =>
        a.effective_from.localeCompare(b.effective_from)
      )
    }
  }

  // Normalize effective_to so intervals are contiguous and never overlap or invert
  for (let i = 0; i < working.length; i++) {
    if (i < working.length - 1) {
      const nextStart = working[i + 1].effective_from
      const endDate = subtractOneDay(nextStart)
      if (endDate < working[i].effective_from) {
        throw new Error(
          `분류 이력 기간이 역전되었습니다 (${working[i].effective_from} ~ ${endDate}).`
        )
      }
      working[i].effective_to = endDate
    } else {
      working[i].effective_to = null
    }
  }

  return working
}
