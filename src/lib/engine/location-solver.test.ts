import assert from 'node:assert/strict'
import test from 'node:test'
import { createZeroWeights9, MAJOR_9_KEYS, type AccountIpsRule } from './alm-tpa-types'
import { DEFAULT_ASSET_BUY_ORDER } from './parameter-types'
import { solveAccountLocation } from './location-solver'

function makeIps(account: string, overrides: Partial<AccountIpsRule> = {}): AccountIpsRule {
  return {
    account,
    owner: '본인',
    taxWrapper: 'general',
    isHub: false,
    withdrawalAllowed: true,
    allowNewContribution: true,
    fxOnly: false,
    allowForeignCurrency: true,
    allowIndividualStock: true,
    riskyAssetLimit: null,
    allowedMajor9: [...MAJOR_9_KEYS],
    sellTaxPenalty: 0,
    priorityForHtm: null,
    role: 'test',
    ...overrides,
  }
}

function makeMockParams() {
  const accountIpsRules: Record<string, AccountIpsRule> = {
    한투연금저축: makeIps('한투연금저축', {
      taxWrapper: 'pension_savings',
      allowNewContribution: false,
      withdrawalAllowed: false,
    }),
    엔투저축연금: makeIps('엔투저축연금', { taxWrapper: 'pension_savings' }),
    미래DC: makeIps('미래DC', {
      taxWrapper: 'dc',
      riskyAssetLimit: 0.7,
      withdrawalAllowed: false,
      allowedMajor9: ['선진국주식', '국내주식', '신흥국주식', '시장형채권', '현금성자산'],
    }),
    엔투IRP: makeIps('엔투IRP', {
      taxWrapper: 'irp',
      riskyAssetLimit: 0.7,
      withdrawalAllowed: false,
      allowedMajor9: ['선진국주식', '국내주식', '시장형채권', '현금성자산'],
    }),
    농협IRP: makeIps('농협IRP', {
      taxWrapper: 'irp',
      riskyAssetLimit: 0.7,
      withdrawalAllowed: false,
      allowedMajor9: ['선진국주식', '국내주식', '시장형채권', '현금성자산'],
    }),
    엔투ISA: makeIps('엔투ISA', { taxWrapper: 'isa' }),
    한투ISA: makeIps('한투ISA', { taxWrapper: 'isa', allowNewContribution: false, withdrawalAllowed: false }),
    엔투하영: makeIps('엔투하영', { owner: '자녀', taxWrapper: 'child_general' }),
    불리오: makeIps('불리오', { fxOnly: true, sellTaxPenalty: 0.22 }),
    금현물: makeIps('금현물', {
      taxWrapper: 'gold_tax_free',
      exclusiveMajor9: '귀금속',
      allowedMajor9: ['귀금속', '현금성자산'],
    }),
    한투: makeIps('한투', { isHub: true }),
  }
  const buyPriority = Object.fromEntries(MAJOR_9_KEYS.map((k) => [k, ['한투', '미래DC', '엔투IRP', '금현물']]))
  return {
    accountIpsRules,
    nonPensionMortgageAccounts: ['한투'],
    solver: {
      assetBuyOrder: [...DEFAULT_ASSET_BUY_ORDER],
      buyPriority,
      hubCashReserveRatio: 0,
      pensionSafeCodes: [],
      minRebalanceUnitKrw: 100_000,
    },
  } as unknown as Parameters<typeof solveAccountLocation>[0]['params']
}

test('5-step (tax_min_full): buyPriority-first sorting, exact DC/IRP 70% partial buy, subRows[0] focus', () => {
  const accountAllocation = [
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 한투: 10_000_000 },
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '종목', 한투: 5_000_000 },
    { 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 한투: 2_000_000, 미래DC: 3_000_000 },
  ]
  const td = createZeroWeights9()
  td.선진국주식 = 4_000_000
  td.현금성자산 = -4_000_000

  // buyPriority is ['한투', '미래DC', ...] -> 한투 (prio 0, cash 2m) deploys before 미래DC (prio 1, cash 3m)
  const res = solveAccountLocation({
    accountAllocation,
    targetWeights9: createZeroWeights9(),
    targetDeltas9: td,
    preCashTransferDeltas: {},
    expectedInflowKrw: 0,
    mode: 'tax_min_full',
    params: makeMockParams(),
  })

  assert.equal(res.accountDeltas9.한투.선진국주식, 2_000_000)
  assert.equal(res.accountDeltas9.미래DC.선진국주식, 2_000_000)
  assert.equal(res.matrixOverrides['주식_선진국_종목_한투'], undefined)
  assert.equal(res.matrixOverrides['주식_선진국_인덱스_한투'], 12_000_000)
  assert.equal(res.unallocatedGapByMajor9?.선진국주식, 0)

  // When 미래DC has higher buyPriority, DC deploys first up to exact 70% cap (2.1m) and 한투 fills remainder (1.9m)
  const dcFirstParams = makeMockParams()
  dcFirstParams.solver.buyPriority.선진국주식 = ['미래DC', '한투']
  const resDcFirst = solveAccountLocation({
    accountAllocation,
    targetWeights9: createZeroWeights9(),
    targetDeltas9: td,
    preCashTransferDeltas: {},
    expectedInflowKrw: 0,
    mode: 'tax_min_full',
    params: dcFirstParams,
  })
  assert.equal(resDcFirst.accountDeltas9.미래DC.선진국주식, 2_100_000)
  assert.equal(resDcFirst.accountDeltas9.한투.선진국주식, 1_900_000)

  // Tie-break when accounts share priority (both unlisted -> rank 999): larger available cash goes first
  const tieParams = makeMockParams()
  tieParams.solver.buyPriority.선진국주식 = []
  const tieAlloc = [
    { 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 엔투저축연금: 1_000_000, 엔투ISA: 3_000_000 },
  ]
  const tdTie = createZeroWeights9()
  tdTie.선진국주식 = 2_500_000
  tdTie.현금성자산 = -2_500_000
  const resTie = solveAccountLocation({
    accountAllocation: tieAlloc,
    targetWeights9: createZeroWeights9(),
    targetDeltas9: tdTie,
    preCashTransferDeltas: {},
    expectedInflowKrw: 0,
    mode: 'tax_min_full',
    params: tieParams,
  })
  assert.equal(resTie.accountDeltas9.엔투ISA.선진국주식, 2_500_000)
  assert.equal(resTie.accountDeltas9.엔투저축연금.선진국주식, 0)
})

test('5-step (tax_min_full): caps sell at subRows[0] and leaves unallocated gap without auto hub sweep', () => {
  const accountAllocation = [
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 한투: 1_000_000 },
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '종목', 한투: 9_000_000 },
    { 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 한투: 500_000 },
  ]
  const td = createZeroWeights9()
  td.선진국주식 = -5_000_000
  td.국내주식 = 3_000_000
  td.현금성자산 = 2_000_000

  const res = solveAccountLocation({
    accountAllocation,
    targetWeights9: createZeroWeights9(),
    targetDeltas9: td,
    preCashTransferDeltas: {},
    expectedInflowKrw: 0,
    mode: 'tax_min_full',
    params: makeMockParams(),
  })

  assert.equal(res.accountDeltas9.한투.선진국주식, -1_000_000)
  assert.equal(res.matrixOverrides['주식_선진국_종목_한투'], undefined)
  assert.equal(res.unallocatedGapByMajor9?.선진국주식, -4_000_000)
  assert.equal(res.accountDeltas9.한투.국내주식, 1_500_000)
  assert.equal(res.unallocatedGapByMajor9?.국내주식, 1_500_000)
})

test('5-step (no_sell): respects preCashTransferDeltas and hub remainder without selling', () => {
  const accountAllocation = [
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 한투: 10_000_000 },
    { 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 한투: 1_000_000, 금현물: 0 },
  ]
  const td = createZeroWeights9()
  td.선진국주식 = -2_000_000 // Ignored in no_sell
  td.귀금속 = 3_000_000
  td.현금성자산 = 4_000_000

  const res = solveAccountLocation({
    accountAllocation,
    targetWeights9: createZeroWeights9(),
    targetDeltas9: td,
    preCashTransferDeltas: { 금현물: 3_000_000 },
    expectedInflowKrw: 5_000_000,
    mode: 'no_sell',
    params: makeMockParams(),
  })

  assert.equal(res.totalSellKrw, 0)
  assert.equal(res.accountDeltas9.금현물.귀금속, 3_000_000)
  // Hub receives balancing residual: 5m inflow - 3m pre-transfer = 2m
  assert.equal(res.accountDeltas9.한투.현금성자산, 2_000_000)
  assert.equal(res.unallocatedGapByMajor9?.귀금속, 0)
})

test('5-step: cash deduction takes primary cash row first then descending held subRows', () => {
  const accountAllocation = [
    { 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 한투: 1_000_000 },
    { 자산군: '현금성', 세부자산군: '금융상품', 세부자산군2: '단기ETF', 한투: 3_000_000 },
    { 자산군: '현금성', 세부자산군: '금융상품', 세부자산군2: '원화상품', 한투: 500_000 },
  ]
  const td = createZeroWeights9()
  td.국내주식 = 2_500_000
  td.현금성자산 = -2_500_000

  const res = solveAccountLocation({
    accountAllocation,
    targetWeights9: createZeroWeights9(),
    targetDeltas9: td,
    preCashTransferDeltas: {},
    expectedInflowKrw: 0,
    mode: 'no_sell',
    params: makeMockParams(),
  })

  // Primary 원화 (1m -> 0), then largest remaining 단기ETF (3m -> 1.5m), 원화상품 untouched
  assert.equal(res.matrixOverrides['현금성_현금_원화_한투'], 0)
  assert.equal(res.matrixOverrides['현금성_금융상품_단기ETF_한투'], 1_500_000)
  assert.equal(res.matrixOverrides['현금성_금융상품_원화상품_한투'], undefined)
})

test('legacy mode (no preCashTransferDeltas): still performs hub deployment', () => {
  const accountAllocation = [
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 한투: 5_000_000 },
    { 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 한투: 0, 금현물: 0 },
  ]
  const tw = createZeroWeights9()
  tw.선진국주식 = 50
  tw.귀금속 = 50

  const res = solveAccountLocation({
    accountAllocation,
    targetWeights9: tw,
    expectedInflowKrw: 5_000_000,
    mode: 'no_sell',
    params: makeMockParams(),
  })

  // Legacy mode routes expected inflow from hub to 금현물 automatically
  assert.equal(res.accountDeltas9.금현물.귀금속, 5_000_000)
})

test('custom solver.assetBuyOrder changes scarce cash deployment priority', () => {
  const accountAllocation = [
    { 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 한투: 3_000_000 },
  ]
  const td = createZeroWeights9()
  td.선진국주식 = 3_000_000
  td.시장형채권 = 3_000_000
  td.현금성자산 = -6_000_000

  // Default order: 시장형채권 before 선진국주식 -> 시장형채권 gets the 3M cash
  const resDefault = solveAccountLocation({
    accountAllocation,
    targetWeights9: createZeroWeights9(),
    targetDeltas9: td,
    preCashTransferDeltas: {},
    expectedInflowKrw: 0,
    mode: 'no_sell',
    params: makeMockParams(),
  })
  assert.equal(resDefault.accountDeltas9.한투.시장형채권, 3_000_000)
  assert.equal(resDefault.accountDeltas9.한투.선진국주식, 0)

  // Custom order: 선진국주식 before 시장형채권 -> 선진국주식 gets the 3M cash
  const customParams = makeMockParams()
  customParams.solver.assetBuyOrder = [
    '선진국주식',
    '시장형채권',
    '만기보유채권',
    '국내주식',
    '신흥국주식',
    '인컴자산',
    '귀금속',
    '원자재',
  ]
  const resCustom = solveAccountLocation({
    accountAllocation,
    targetWeights9: createZeroWeights9(),
    targetDeltas9: td,
    preCashTransferDeltas: {},
    expectedInflowKrw: 0,
    mode: 'no_sell',
    params: customParams,
  })
  assert.equal(resCustom.accountDeltas9.한투.선진국주식, 3_000_000)
  assert.equal(resCustom.accountDeltas9.한투.시장형채권, 0)
})

test('5-step (tax_min_full): deploys preCashTransferDeltas cash on top of current cash and preserves netFlow', () => {
  const accountAllocation = [
    { 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 농협IRP: 2_000_000, 엔투ISA: 500_000, 한투: 1_000_000 },
    { 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '안전자산', 한투: 5_000_000 },
  ]
  const td = createZeroWeights9()
  td.시장형채권 = 10_000_000
  td.만기보유채권 = -5_000_000
  td.현금성자산 = 5_000_000

  const params = makeMockParams()
  params.accountIpsRules.한투.allowedMajor9 = ['국내주식', '만기보유채권', '현금성자산']
  params.solver.buyPriority.시장형채권 = ['농협IRP', '엔투ISA']

  const res = solveAccountLocation({
    accountAllocation,
    targetWeights9: createZeroWeights9(),
    targetDeltas9: td,
    preCashTransferDeltas: { 농협IRP: 5_000_000, 엔투ISA: 3_000_000 },
    expectedInflowKrw: 10_000_000,
    mode: 'tax_min_full',
    params,
  })

  // 농협IRP: 2m current + 5m pre-transfer = 7m deployed into 시장형채권
  assert.equal(res.accountDeltas9.농협IRP.시장형채권, 7_000_000)
  assert.equal(res.accountDeltas9.농협IRP.현금성자산, -2_000_000)
  assert.equal(res.accountSummaries.find((s) => s.account === '농협IRP')?.netFlowKrw, 5_000_000)
  // 엔투ISA: 0.5m current + 3m pre-transfer = 3.5m -> capped at remaining 3m need
  assert.equal(res.accountDeltas9.엔투ISA.시장형채권, 3_000_000)
  assert.equal(res.accountDeltas9.엔투ISA.현금성자산, 0)
  assert.equal(res.accountSummaries.find((s) => s.account === '엔투ISA')?.netFlowKrw, 3_000_000)
  // 한투 hub receives balancing inflow: 10m - 5m - 3m = 2m (plus 5m HTM sell)
  assert.equal(res.accountSummaries.find((s) => s.account === '한투')?.netFlowKrw, 2_000_000)
  assert.equal(res.unallocatedGapByMajor9?.시장형채권, 0)
})
