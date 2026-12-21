import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildClassificationHistoryIndex,
  computeAssetMasterSyncDiff,
  isYearBoundaryDate,
  planHistoryIntervalUpsert,
  resolveAssetClassification,
  type AssetClassificationHistoryRow,
} from './classification-resolver'

const SEED_ROWS: AssetClassificationHistoryRow[] = [
  {
    id: 1,
    ticker_code: '402970',
    effective_from: '1900-01-01',
    effective_to: '2026-12-31',
    자산군: '주식',
    세부자산군: '선진국',
    세부자산군2: '테마',
  },
  {
    id: 2,
    ticker_code: '402970',
    effective_from: '2027-01-01',
    effective_to: null,
    자산군: '주식',
    세부자산군: '선진국',
    세부자산군2: '인덱스',
  },
]

test('resolveAssetClassification switches cleanly on 2027-01-01 and falls back for unknown ticker', () => {
  const index = buildClassificationHistoryIndex(SEED_ROWS)
  const fallback = { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '테마' }

  assert.deepEqual(
    resolveAssetClassification('402970', '2026-12-20', fallback, index),
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '테마' }
  )
  assert.deepEqual(
    resolveAssetClassification('402970', '2026-12-31', fallback, index),
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '테마' }
  )
  assert.deepEqual(
    resolveAssetClassification('402970', '2027-01-01', fallback, index),
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스' }
  )
  assert.deepEqual(
    resolveAssetClassification('360200', '2027-01-01', fallback, index),
    fallback
  )
})

test('computeAssetMasterSyncDiff returns 0 diffs before 2027 and diffs on 2027-01-01', () => {
  const index = buildClassificationHistoryIndex(SEED_ROWS)
  const assets = [
    { 행번호: 10, 계좌: '한투ISA', 종목코드: '402970', 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '테마' },
    { 행번호: 11, 계좌: '한투ISA', 종목코드: '360200', 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스' },
  ]
  assert.equal(computeAssetMasterSyncDiff(assets, index, '2026-12-20').length, 0)
  assert.equal(computeAssetMasterSyncDiff(assets, index, '2026-12-31').length, 0)

  const d2027 = computeAssetMasterSyncDiff(assets, index, '2027-01-01')
  assert.equal(d2027.length, 1)
  assert.equal(d2027[0].ticker_code, '402970')
  assert.equal(d2027[0].next.세부자산군2, '인덱스')
})

test('isYearBoundaryDate identifies YYYY-01-01 strictly', () => {
  assert.equal(isYearBoundaryDate('2027-01-01'), true)
  assert.equal(isYearBoundaryDate('2026-07-01'), false)
  assert.equal(isYearBoundaryDate('2026-12-31'), false)
})

test('planHistoryIntervalUpsert creates baseline, overwrites same date, and splits mid-year', () => {
  const fallback = { 자산군: '주식', 세부자산군: '국내', 세부자산군2: '테마' }
  const firstPlan = planHistoryIntervalUpsert(
    [],
    {
      ticker_code: '091170',
      effective_from: '2027-01-01',
      자산군: '주식',
      세부자산군: '국내',
      세부자산군2: '인덱스',
      reason: '연초 전환',
    },
    fallback
  )
  assert.equal(firstPlan.length, 2)
  assert.equal(firstPlan[0].effective_from, '1900-01-01')
  assert.equal(firstPlan[0].effective_to, '2026-12-31')
  assert.equal(firstPlan[0].세부자산군2, '테마')
  assert.equal(firstPlan[1].effective_from, '2027-01-01')
  assert.equal(firstPlan[1].effective_to, null)
  assert.equal(firstPlan[1].세부자산군2, '인덱스')

  const overwritePlan = planHistoryIntervalUpsert(
    SEED_ROWS,
    {
      ticker_code: '402970',
      effective_from: '2027-01-01',
      자산군: '주식',
      세부자산군: '선진국',
      세부자산군2: '인덱스',
      reason: '사유 갱신',
    },
    fallback
  )
  assert.equal(overwritePlan.length, 2)
  assert.equal(overwritePlan[1].reason, '사유 갱신')

  const midSplit = planHistoryIntervalUpsert(
    SEED_ROWS,
    {
      ticker_code: '402970',
      effective_from: '2026-07-01',
      자산군: '주식',
      세부자산군: '선진국',
      세부자산군2: '종목',
    },
    fallback
  )
  assert.equal(midSplit.length, 3)
  assert.equal(midSplit[0].effective_to, '2026-06-30')
  assert.equal(midSplit[1].effective_from, '2026-07-01')
  assert.equal(midSplit[1].effective_to, '2026-12-31')
  assert.equal(midSplit[2].effective_from, '2027-01-01')
  assert.equal(midSplit[2].effective_to, null)
})
