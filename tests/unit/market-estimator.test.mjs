import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

const fx = require('../../.tmp-test/fx-benchmark.js')
const est = require('../../.tmp-test/market-estimator.js')

test('resolveTickerCurrency infers USD/KRW/JPY cleanly and respects explicit overrides', () => {
  assert.equal(fx.resolveTickerCurrency('EEM', 'AUTO'), 'USD')
  assert.equal(fx.resolveTickerCurrency('VNQ', 'AUTO'), 'USD')
  assert.equal(fx.resolveTickerCurrency('ACWI', 'AUTO'), 'USD')
  assert.equal(fx.resolveTickerCurrency('360200.KS', 'AUTO'), 'KRW')
  assert.equal(fx.resolveTickerCurrency('KRW_CASH', 'AUTO'), 'KRW')
  assert.equal(fx.resolveTickerCurrency('1306.T', 'AUTO'), 'JPY')
  assert.equal(fx.resolveTickerCurrency('CUSTOM', 'AUTO', 'EUR'), 'EUR')
  assert.equal(fx.resolveTickerCurrency('EEM', 'KRW'), 'KRW')
})

test('convertSeriesToKrw applies forward-filled FX rates accurately and guards empty FX', () => {
  const local = [
    { date: '2026-01-02', px: 100 },
    { date: '2026-01-05', px: 105 },
  ]
  const usdKrw = [
    { date: '2026-01-01', px: 1400 },
    { date: '2026-01-05', px: 1450 },
  ]
  const krwConverted = fx.convertSeriesToKrw(local, usdKrw, 'USD')
  assert.deepEqual(krwConverted, [
    { date: '2026-01-02', px: 140_000 },
    { date: '2026-01-05', px: 152_250 },
  ])

  assert.deepEqual(fx.convertSeriesToKrw(local, [], 'KRW'), local)
  assert.throws(() => fx.convertSeriesToKrw(local, [], 'USD'), /환율\(USD→KRW\)/)
})

test('stitchKrwSeries stitches pre-listing gap using scaled proxy series', () => {
  const primary = [
    { date: '2026-02-01', px: 200 },
    { date: '2026-02-08', px: 210 },
  ]
  const proxy = [
    { date: '2026-01-01', px: 50 },
    { date: '2026-01-15', px: 55 },
    { date: '2026-02-01', px: 100 },
    { date: '2026-02-08', px: 105 },
  ]
  const stitched = fx.stitchKrwSeries(primary, proxy, '2026-01-01', 0.85)
  assert.equal(stitched.stitched, true)
  assert.equal(stitched.points.length, 4)
  assert.equal(stitched.points[0].px, 100) // scaled by 200/100 = 2

  const fullPrimary = fx.stitchKrwSeries(proxy, proxy, '2026-01-01', 0.85)
  assert.equal(fullPrimary.stitched, false)
  assert.equal(fullPrimary.points.length, 4)
})

test('buildWeeklyReturnsFromSeries and blended EWMA volatility produce consistent estimates', () => {
  const start = '2025-01-01'
  const end = '2026-01-01'
  const ptsA = []
  const ptsM = []
  for (let i = 0; i <= 55; i++) {
    const d = new Date(Date.UTC(2025, 0, 1 + i * 7)).toISOString().slice(0, 10)
    ptsA.push({ date: d, px: 100 * Math.pow(1.003, i) * (i % 2 === 0 ? 1.01 : 0.99) })
    ptsM.push({ date: d, px: 100 * Math.pow(1.002, i) * (i % 2 === 0 ? 1.01 : 0.99) })
  }
  const { returnsByKey } = est.buildWeeklyReturnsFromSeries({ A: ptsA, M: ptsM }, start, end)
  assert.ok(returnsByKey.A.length >= 50)
  const vol = est.computeBlendedWeeklyVolatility(returnsByKey.A, {
    volSampleWeight: 0.7,
    volEwmaWeight: 0.3,
    ewmaLambda: 0.94,
    ewmaWindowWeeks: 52,
  })
  assert.ok(vol > 5 && vol < 30, `Unexpected annualized vol: ${vol}`)
  const beta = est.computeOlsBeta(returnsByKey.A, returnsByKey.M)
  assert.ok(beta > 0.8 && beta < 1.3, `Unexpected OLS beta: ${beta}`)
})

test('computeLedoitWolfDiagonalShrinkage returns valid unit-diagonal correlation matrix and bounded lambda', () => {
  const col1 = []
  const col2 = []
  const col3 = []
  for (let i = 0; i < 60; i++) {
    const x = Math.sin(i * 0.4) * 0.02
    const y = Math.cos(i * 0.3) * 0.015
    col1.push(x)
    col2.push(0.8 * x + 0.2 * y)
    col3.push(-0.5 * x + 0.5 * y)
  }
  const { shrinkageLambda, corrMatrix } = est.computeLedoitWolfDiagonalShrinkage([col1, col2, col3])
  assert.ok(shrinkageLambda >= 0 && shrinkageLambda <= 1)
  assert.equal(corrMatrix.length, 3)
  for (let i = 0; i < 3; i++) {
    assert.equal(corrMatrix[i][i], 1)
    for (let j = 0; j < 3; j++) {
      assert.equal(corrMatrix[i][j], corrMatrix[j][i])
      assert.ok(corrMatrix[i][j] >= -1 && corrMatrix[i][j] <= 1)
    }
  }
  assert.ok(corrMatrix[0][1] > 0.5)
  assert.ok(corrMatrix[0][2] < 0)
})

test('computeZScoreAxisScore clips Z-score to [-2, +2] across indicators', () => {
  const points = []
  for (let i = 0; i < 120; i++) {
    const d = new Date(Date.UTC(2016, i, 1)).toISOString().slice(0, 10)
    points.push({ date: d, value: i === 119 ? 10 : (i % 5) - 2 })
  }
  const res = est.computeZScoreAxisScore(
    [
      {
        rule: {
          id: 'test_ind',
          label: 'Test Indicator',
          source: 'FRED',
          seriesId: 'CFNAI',
          transform: 'level',
          direction: 1,
          weight: 1.0,
        },
        points,
        status: 'OK',
      },
    ],
    'cycle'
  )
  assert.equal(res.score, 2)
  assert.equal(res.details.length, 1)
  assert.equal(res.details[0].status, 'OK')
})
