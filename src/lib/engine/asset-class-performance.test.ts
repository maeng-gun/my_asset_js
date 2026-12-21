import assert from 'node:assert/strict'
import test from 'node:test'
import {
  INVESTMENT_ASSET_CLASSES,
  computeAssetClassPerformanceSeries,
} from './asset-class-performance'

test('INVESTMENT_ASSET_CLASSES has exact 9 classes in order', () => {
  assert.deepEqual([...INVESTMENT_ASSET_CLASSES], [
    '전체',
    '선진국',
    '국내',
    '신흥국',
    '귀금속',
    '원자재',
    '인컴자산',
    '만기보유채권',
    '시장형채권',
  ])
})

test('2026-02-11 domestic -> EM split adjustment removes one-day discontinuity', () => {
  const rows = [
    { 기준일: '2026-02-10', 자산군: '주식', 세부자산군: '국내', 세부자산군2: '', 평가금액: 100000000, 총손익: 2000000 },
    { 기준일: '2026-02-11', 자산군: '주식', 세부자산군: '국내', 세부자산군2: '', 평가금액: 87000000, 총손익: 2143834 },
    { 기준일: '2026-02-11', 자산군: '주식', 세부자산군: '신흥국', 세부자산군2: '', 평가금액: 13556880, 총손익: 356166 },
    { 기준일: '2026-02-12', 자산군: '주식', 세부자산군: '국내', 세부자산군2: '', 평가금액: 87870000, 총손익: 3013834 },
  ]
  const bm = new Map([
    ['2026-02-10', 100],
    ['2026-02-11', 100.5],
    ['2026-02-12', 101.5],
  ])
  const { series, meta } = computeAssetClassPerformanceSeries({
    assetKey: '국내',
    rows,
    uniqueDates: ['2026-02-10', '2026-02-11', '2026-02-12'],
    bmPriceMap: bm,
    requestedStartDate: '2026-01-01',
  })
  assert.equal(meta.splitAdjustmentApplied, true)
  assert.equal(series.length, 3)
  assert.equal(series[0].MyPF, 0)
  // (2143834 + 356166 - 2000000) / 100000000 = +0.50%
  assert.equal(series[1].MyPF, 0.5)
  // (3013834 - 2143834) / 87000000 = +1.00% -> 1.005 * 1.01 - 1 = +1.505% -> +1.51%
  assert.equal(series[2].MyPF, 1.51)
  assert.equal(series[1].BM, 0.5)
  assert.equal(series[2].BM, 1.5)
})

test('mid-year new asset class rebases both MyPF and BM to 0.00% at first holding date', () => {
  const rows = [
    { 기준일: '2026-04-27', 자산군: '대체자산', 세부자산군: '실물자산', 세부자산군2: '원자재', 평가금액: 0, 총손익: 0 },
    { 기준일: '2026-04-28', 자산군: '대체자산', 세부자산군: '실물자산', 세부자산군2: '원자재', 평가금액: 5000000, 총손익: 0 },
    { 기준일: '2026-04-29', 자산군: '대체자산', 세부자산군: '실물자산', 세부자산군2: '원자재', 평가금액: 5100000, 총손익: 100000 },
  ]
  const bm = new Map([
    ['2026-04-01', 80],
    ['2026-04-27', 95],
    ['2026-04-28', 100],
    ['2026-04-29', 103],
  ])
  const { series, meta } = computeAssetClassPerformanceSeries({
    assetKey: '원자재',
    rows,
    uniqueDates: ['2026-04-27', '2026-04-28', '2026-04-29'],
    bmPriceMap: bm,
    requestedStartDate: '2026-01-01',
  })
  assert.equal(meta.effectiveStartDate, '2026-04-28')
  assert.equal(meta.isTruncatedToFirstHolding, true)
  assert.equal(series.length, 2)
  assert.equal(series[0].기준일, '2026-04-28')
  assert.equal(series[0].MyPF, 0)
  assert.equal(series[0].BM, 0)
  assert.equal(series[1].MyPF, 2)
  assert.equal(series[1].BM, 3)
  assert.equal(meta.alphaPct, -1)
})
