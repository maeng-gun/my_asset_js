import {
  computeNonPensionBufferDeltaKrw,
  computeNonPensionKrwBufferFromHoldings,
  isKrwBufferEligibleSubRow,
} from './alm-projection'
export { isKrwBufferEligibleSubRow }
import {
  AccountIpsRule,
  AccountLocationRequest,
  AccountLocationResult,
  AccountLocationSummary,
  AccountOrderHint,
  ConstraintViolation,
  MAJOR_9_ASSETS,
  MAJOR_9_KEYS,
  Major9Key,
  TransferInstruction,
  Weights9,
  createZeroWeights9,
  isPensionSafeName,
} from './alm-tpa-types'
import { ALLOCATION_ACCOUNTS } from './types'

const KRW_CASH_SUBROW_TYPES = new Set(['원화상품', '단기ETF', '원화'])

const CANONICAL_SUBROW: Record<Major9Key, { 자산군: string; 세부자산군: string; 세부자산군2: string; label: string }> = {
  선진국주식: { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', label: '선진국 인덱스' },
  신흥국주식: { 자산군: '주식', 세부자산군: '신흥국', 세부자산군2: '인덱스', label: '신흥국 인덱스' },
  국내주식: { 자산군: '주식', 세부자산군: '국내', 세부자산군2: '인덱스', label: '국내 인덱스' },
  귀금속: { 자산군: '대체자산', 세부자산군: '실물자산', 세부자산군2: '귀금속', label: '실물자산 귀금속' },
  원자재: { 자산군: '대체자산', 세부자산군: '실물자산', 세부자산군2: '원자재', label: '실물자산 원자재' },
  인컴자산: { 자산군: '대체자산', 세부자산군: '인컴자산', 세부자산군2: '국내', label: '인컴자산 국내' },
  만기보유채권: { 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '안전자산', label: '만기보유 안전자산' },
  시장형채권: { 자산군: '채권', 세부자산군: '시장형', 세부자산군2: '국내', label: '시장형 국내' },
  현금성자산: { 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', label: '현금 원화' },
}

function roundKrw(val: number): number {
  return Math.round(val)
}

function getTaxNoteForAccount(
  acct: string,
  direction: 'BUY' | 'SELL',
  accountIpsRules: Record<string, AccountIpsRule>
): string {
  const rule = accountIpsRules[acct]
  if (!rule) return ''
  if (direction === 'SELL') {
    if (rule.sellTaxPenalty === 0) return '비과세/과세이연 계좌 내부 교체 (세금 0원)'
    if (rule.fxOnly) return '해외양도세 22% (250만 공제 후) 유의 — 최후 매도'
    return '일반계좌 매도 (배당소득/수수료 점검)'
  }
  if (rule.isHub) return '중앙 허브 직접 매수'
  if (rule.taxWrapper === 'gold_tax_free') return 'KRX 금현물 비과세 매수'
  if (rule.taxWrapper === 'isa' || rule.taxWrapper === 'dc' || rule.taxWrapper === 'irp' || rule.taxWrapper === 'pension_savings') {
    return '절세계좌 내 적격 상품 매수'
  }
  return rule.role
}

export function solveAccountLocation(req: AccountLocationRequest): AccountLocationResult {
  const {
    accountIpsRules,
    nonPensionMortgageAccounts,
    solver: {
      buyPriority,
      hubCashReserveRatio,
      pensionSafeCodes,
      minRebalanceUnitKrw,
    },
  } = req.params

  const accounts = [...ALLOCATION_ACCOUNTS]
  const holdings = req.holdings ?? []
  const mortgageFloor = req.mortgageFloorKrw ?? 0
  const safeCodeSet = new Set<string>(pensionSafeCodes)
  for (const tag of req.strategyTags ?? []) {
    if (tag.is_pension_safe_override) {
      safeCodeSet.add(tag.ticker_code)
    }
  }

  // 1. Build current 11x9 matrix and leaf lookup
  const curMatrix: Record<string, Weights9> = {}
  const leafLookup: Record<string, Record<string, Record<string, number>>> = {}

  for (const acct of accounts) {
    curMatrix[acct] = createZeroWeights9()
    leafLookup[acct] = {}
    for (const key of MAJOR_9_KEYS) {
      leafLookup[acct][key] = {}
    }
  }

  let currentTotalKrw = 0
  for (const major of MAJOR_9_ASSETS) {
    for (const sub of major.subRows) {
      const rowKey = `${sub.자산군}_${sub.세부자산군}_${sub.세부자산군2}`
      const found = req.accountAllocation.find(
        (r) =>
          r.자산군 === sub.자산군 &&
          r.세부자산군 === sub.세부자산군 &&
          r.세부자산군2 === sub.세부자산군2
      )
      for (const acct of accounts) {
        const val = Number(found?.[acct] ?? 0) || 0
        curMatrix[acct][major.key] += val
        leafLookup[acct][major.key][rowKey] = val
        currentTotalKrw += val
      }
    }
  }

  const targetTotalKrw = Math.max(0, currentTotalKrw + (Number(req.expectedInflowKrw) || 0))
  const carveOutTargetKrw = Math.max(0, roundKrw(req.carveOutTargetKrw ?? 0))
  const targetInvTotalKrw = Math.max(0, targetTotalKrw - carveOutTargetKrw)
  const useHtmCarveOut = (req.nearestMaturityMonths ?? 24) > 12
  const carveOutHtmKrw = carveOutTargetKrw > 0 && useHtmCarveOut ? carveOutTargetKrw : 0
  const carveOutCashKrw = carveOutTargetKrw > 0 && !useHtmCarveOut ? carveOutTargetKrw : 0

  const currentMacro: Weights9 = createZeroWeights9()
  for (const m of MAJOR_9_KEYS) {
    currentMacro[m] = accounts.reduce((acc, a) => acc + curMatrix[a][m], 0)
  }

  const targetMacro: Weights9 = createZeroWeights9()
  const macroGap: Weights9 = createZeroWeights9()
  if (req.targetDeltas9) {
    // Step A: Direct manual/formula targetDeltas9 overrides target weights calculation
    for (const m of MAJOR_9_KEYS) {
      macroGap[m] = roundKrw(Number(req.targetDeltas9[m] ?? 0))
      targetMacro[m] = currentMacro[m] + macroGap[m]
    }
  } else {
    for (const m of MAJOR_9_KEYS) {
      targetMacro[m] = roundKrw(targetInvTotalKrw * ((Number(req.targetWeights9[m]) || 0) / 100))
    }
    // Adjust rounding residual on 현금성자산 within pure investment total
    const targetSum = MAJOR_9_KEYS.reduce((a, m) => a + targetMacro[m], 0)
    const totalResidual = roundKrw(targetInvTotalKrw) - targetSum
    targetMacro.현금성자산 += totalResidual

    // Add LDI Carve-Out buffer to non-pension safe buckets
    targetMacro.만기보유채권 += carveOutHtmKrw
    targetMacro.현금성자산 += carveOutCashKrw

    for (const m of MAJOR_9_KEYS) {
      macroGap[m] = targetMacro[m] - currentMacro[m]
    }
  }

  // Calculate initial DC/IRP safe assets (시장형채권 + 현금성자산 + safe TDF overrides)
  const dcIrpSafeBaseline: Record<string, number> = {}
  const dcIrpAccounts = accounts.filter((a) => accountIpsRules[a]?.riskyAssetLimit !== null)
  for (const acct of dcIrpAccounts) {
    let safeTdf = 0
    for (const h of holdings) {
      if (h.계좌 !== acct || !h.종목코드) continue
      const isBondOrCash = h.자산군 === '채권' || h.자산군 === '현금성'
      if (!isBondOrCash && (safeCodeSet.has(h.종목코드) || isPensionSafeName(h.상품명 || h.종목명 || ''))) {
        safeTdf += Number(h.평가금액) || 0
      }
    }
    dcIrpSafeBaseline[acct] = safeTdf
  }

  // Working deltas: delta[acct][major9]
  const delta: Record<string, Weights9> = {}
  for (const acct of accounts) {
    delta[acct] = createZeroWeights9()
  }

  const projectedVal = (acct: string, m: Major9Key) => curMatrix[acct][m] + delta[acct][m]
  const projectedAcctTotal = (acct: string) =>
    MAJOR_9_KEYS.reduce((acc, m) => acc + projectedVal(acct, m), 0)

  const canBuyInAccount = (acct: string, m: Major9Key, addAmount: number): boolean => {
    const rule = accountIpsRules[acct]
    if (!rule) return false
    if (!rule.allowedMajor9.includes(m)) return false
    if (rule.exclusiveMajor9 && rule.exclusiveMajor9 !== m && m !== '현금성자산') return false
    if (m === '귀금속' && rule.exclusiveMajor9 !== '귀금속') return false

    // DC/IRP 70% risky asset cap check
    if (rule.riskyAssetLimit !== null && m !== '시장형채권' && m !== '현금성자산') {
      const nextTotal = projectedAcctTotal(acct) + addAmount
      const safeAssets =
        projectedVal(acct, '시장형채권') +
        projectedVal(acct, '현금성자산') +
        (dcIrpSafeBaseline[acct] ?? 0)
      const riskyAssets = Math.max(0, nextTotal - safeAssets)
      if (nextTotal > 0 && riskyAssets / nextTotal > rule.riskyAssetLimit + 0.001) {
        return false
      }
    }
    return true
  }

  // Track each account's net external cash flow
  // For closed/locked accounts (allowNewContribution===false or withdrawalAllowed===false in tax_min_full):
  // internal cash pool = curMatrix[acct]['현금성자산'] + internal sells
  const acctExternalFlow = (acct: string) =>
    MAJOR_9_KEYS.reduce((acc, m) => acc + delta[acct][m], 0)

  const hubAcct =
    Object.values(accountIpsRules).find((r) => r.isHub)?.account ?? '한투'

  const useFiveStep = Boolean(req.preCashTransferDeltas !== undefined)
  const primaryRowKeyOf = (m: Major9Key): string => {
    const def = MAJOR_9_ASSETS.find((a) => a.key === m)
    const sub = def?.subRows[0] ?? CANONICAL_SUBROW[m]
    return `${sub.자산군}_${sub.세부자산군}_${sub.세부자산군2}`
  }
  const maxRiskyBuyFromCash = (acct: string, m: Major9Key, availCash: number): number => {
    const rule = accountIpsRules[acct]
    if (!rule) return 0
    if (!rule.allowedMajor9.includes(m)) return 0
    if (rule.exclusiveMajor9 && rule.exclusiveMajor9 !== m && m !== '현금성자산') return 0
    if (m === '귀금속' && rule.exclusiveMajor9 !== '귀금속') return 0
    if (rule.riskyAssetLimit !== null && m !== '시장형채권' && m !== '현금성자산') {
      // Spending account cash x keeps account total T fixed and decreases safe assets S by x
      const total = projectedAcctTotal(acct)
      const safe =
        projectedVal(acct, '시장형채권') +
        projectedVal(acct, '현금성자산') +
        (dcIrpSafeBaseline[acct] ?? 0)
      const maxX = Math.max(0, safe - total * (1 - rule.riskyAssetLimit))
      return Math.min(availCash, Math.floor(maxX))
    }
    return availCash
  }

  if (useFiveStep) {
    // -----------------------------------------------------------------------
    // 5-STEP WORKFLOW SOLVER (No Extra Auto Hub Sweep · subRows[0] Focus)
    // Step B: Apply preCashTransferDeltas (hub receives balancing residual)
    // -----------------------------------------------------------------------
    const preTransfers = req.preCashTransferDeltas ?? {}
    let nonHubPreSum = 0
    for (const acct of accounts) {
      if (acct === hubAcct) continue
      const tVal = roundKrw(Number(preTransfers[acct] ?? 0))
      if (tVal !== 0) {
        delta[acct].현금성자산 += tVal
        nonHubPreSum += tVal
      }
    }
    const hubPreCash = roundKrw(Number(req.expectedInflowKrw) || 0) - nonHubPreSum
    delta[hubAcct].현금성자산 += hubPreCash

    const workingGap: Weights9 = { ...macroGap }

    if (req.mode === 'tax_min_full') {
      // Step C: Sell over-weighted non-cash assets capped to subRows[0] (tax-minimizing order)
      const sellSortedAccounts = [...accounts].sort((a, b) => {
        const pa = accountIpsRules[a]?.sellTaxPenalty ?? 0
        const pb = accountIpsRules[b]?.sellTaxPenalty ?? 0
        if (pa !== pb) return pa - pb
        const wa = accountIpsRules[a]?.withdrawalAllowed ? 1 : 0
        const wb = accountIpsRules[b]?.withdrawalAllowed ? 1 : 0
        return wa - wb
      })

      for (const m of MAJOR_9_KEYS) {
        if (m === '현금성자산') continue
        let excess = -workingGap[m]
        if (excess < minRebalanceUnitKrw) continue
        const pKey = primaryRowKeyOf(m)
        for (const acct of sellSortedAccounts) {
          if (excess < minRebalanceUnitKrw) break
          const primaryCap = Math.max(0, leafLookup[acct][m][pKey] ?? 0)
          const avail = Math.min(primaryCap, Math.max(0, projectedVal(acct, m)))
          if (avail < minRebalanceUnitKrw) continue
          const sellAmt = Math.min(excess, avail)
          delta[acct][m] -= sellAmt
          delta[acct].현금성자산 += sellAmt
          excess -= sellAmt
          workingGap[m] += sellAmt
          workingGap.현금성자산 -= sellAmt
        }
      }
    }

    // Step D: Deploy each account's own available cash (NO auto hub sweep)
    // Sort eligible accounts by available cash descending, tie-broken by buyPriority
    const buyOrder5: Major9Key[] = [
      '만기보유채권',
      '시장형채권',
      '선진국주식',
      '국내주식',
      '신흥국주식',
      '인컴자산',
      '귀금속',
      '원자재',
    ]
    for (const m of buyOrder5) {
      let need = workingGap[m]
      if (need < minRebalanceUnitKrw) continue
      const prio = buyPriority[m] ?? []
      const prioRank = (a: string) => {
        const idx = prio.indexOf(a)
        return idx === -1 ? 999 : idx
      }
      const candidates = [...accounts]
        .filter((a) => prio.includes(a) || accountIpsRules[a]?.allowedMajor9.includes(m))
        .sort((a, b) => {
          const ca = Math.max(0, projectedVal(a, '현금성자산'))
          const cb = Math.max(0, projectedVal(b, '현금성자산'))
          if (cb !== ca) return cb - ca
          return prioRank(a) - prioRank(b)
        })

      for (const acct of candidates) {
        if (need < minRebalanceUnitKrw) break
        const availCash = Math.max(0, projectedVal(acct, '현금성자산'))
        if (availCash < minRebalanceUnitKrw) continue
        const cap = maxRiskyBuyFromCash(acct, m, availCash)
        const amt = Math.min(need, cap)
        if (amt < minRebalanceUnitKrw) continue
        delta[acct][m] += amt
        delta[acct].현금성자산 -= amt
        need -= amt
        workingGap[m] -= amt
        workingGap.현금성자산 += amt
      }
    }
  } else if (req.mode === 'no_sell') {
    // -----------------------------------------------------------------------
    // MODE A: no_sell (Zero Sells, Cash + Expected Inflow Deployment Only)
    // -----------------------------------------------------------------------
    const remainingPositiveGap: Partial<Record<Major9Key, number>> = {}
    for (const m of MAJOR_9_KEYS) {
      if (m !== '현금성자산' && macroGap[m] > minRebalanceUnitKrw) {
        remainingPositiveGap[m] = macroGap[m]
      }
    }

    // Track deployable cash per account:
    // - Closed/locked accounts can spend their internal cash above a buffer (or all internal cash)
    // - Hub ('한투') starts with expectedInflowKrw + its own cash
    const internalCashPool: Record<string, number> = {}
    for (const acct of accounts) {
      internalCashPool[acct] = Math.max(0, curMatrix[acct].현금성자산)
    }
    let hubNewInflowPool = Math.max(0, Number(req.expectedInflowKrw) || 0)
    const hubCashReserve = Math.max(0, targetMacro.현금성자산 * hubCashReserveRatio, carveOutCashKrw)
    const hubDeployableCash = Math.max(0, internalCashPool[hubAcct] - hubCashReserve)
    internalCashPool[hubAcct] = hubDeployableCash

    const buyOrder: Major9Key[] = [
      '만기보유채권',
      '시장형채권',
      '선진국주식',
      '국내주식',
      '신흥국주식',
      '인컴자산',
      '귀금속',
      '원자재',
    ]

    for (const m of buyOrder) {
      let need = remainingPositiveGap[m] ?? 0
      if (need < minRebalanceUnitKrw) continue

      const candidates = buyPriority[m] ?? []
      // Pass 1: Spend internal cash already sitting inside eligible accounts
      for (const acct of candidates) {
        if (need < minRebalanceUnitKrw) break
        if (!canBuyInAccount(acct, m, Math.min(need, internalCashPool[acct]))) continue
        const avail = internalCashPool[acct]
        if (avail < minRebalanceUnitKrw) continue
        const amt = Math.min(need, avail)
        delta[acct][m] += amt
        delta[acct].현금성자산 -= amt
        internalCashPool[acct] -= amt
        need -= amt
      }

      // Pass 2: Deploy new expected inflow via hub (or eligible contribution accounts)
      if (need >= minRebalanceUnitKrw && hubNewInflowPool >= minRebalanceUnitKrw) {
        for (const acct of candidates) {
          if (need < minRebalanceUnitKrw || hubNewInflowPool < minRebalanceUnitKrw) break
          const rule = accountIpsRules[acct]
          if (!rule || !rule.allowNewContribution) continue

          let cap = hubNewInflowPool
          if (rule.annualContributionCapKrw) {
            const added = Math.max(0, acctExternalFlow(acct))
            cap = Math.min(cap, Math.max(0, rule.annualContributionCapKrw - added))
          }
          if (rule.remainingTotalContributionCapKrw) {
            const added = Math.max(0, acctExternalFlow(acct))
            cap = Math.min(cap, Math.max(0, rule.remainingTotalContributionCapKrw - added))
          }
          const amt = Math.min(need, cap)
          if (amt < minRebalanceUnitKrw) continue
          if (!canBuyInAccount(acct, m, amt)) continue

          delta[acct][m] += amt
          hubNewInflowPool -= amt
          need -= amt
        }
      }

      remainingPositiveGap[m] = need
    }

    // Put any remaining expectedInflowKrw into hub 현금성자산
    if (Math.abs(hubNewInflowPool) > 0) {
      delta[hubAcct].현금성자산 += hubNewInflowPool
    }
    // If expectedInflowKrw < 0 (withdrawal), deduct from withdrawable accounts (hub first)
    if ((Number(req.expectedInflowKrw) || 0) < 0) {
      let withdrawNeed = Math.abs(Number(req.expectedInflowKrw) || 0)
      const withdrawOrder = [
        hubAcct,
        ...accounts.filter((a) => a !== hubAcct && accountIpsRules[a]?.withdrawalAllowed),
      ]
      for (const acct of withdrawOrder) {
        if (withdrawNeed <= 0) break
        const avail = Math.max(0, curMatrix[acct].현금성자산 + delta[acct].현금성자산)
        const take = Math.min(withdrawNeed, avail)
        delta[acct].현금성자산 -= take
        withdrawNeed -= take
      }
      if (withdrawNeed > 0) {
        delta[hubAcct].현금성자산 -= withdrawNeed
      }
    }
  } else {
    // -----------------------------------------------------------------------
    // MODE B: tax_min_full (Tax-Minimized Full Rebalance + Hub Routing)
    // -----------------------------------------------------------------------
    const workingGap: Weights9 = { ...macroGap }

    // Step 1: Sell IPS-violating non-cash assets first
    for (const acct of accounts) {
      const rule = accountIpsRules[acct]
      if (!rule) continue
      for (const m of MAJOR_9_KEYS) {
        if (m === '현금성자산') continue
        const curVal = curMatrix[acct][m]
        if (curVal <= 0) continue
        const isViolation =
          !rule.allowedMajor9.includes(m) || (m === '귀금속' && rule.exclusiveMajor9 !== '귀금속')
        if (isViolation && (workingGap[m] < 0 || rule.riskyAssetLimit !== null)) {
          const sellAmt = curVal
          delta[acct][m] -= sellAmt
          delta[acct].현금성자산 += sellAmt
          workingGap[m] += sellAmt
          workingGap.현금성자산 -= sellAmt
        }
      }
    }

    // Step 2: Sell over-weighted non-cash assets in tax-minimizing order
    const sellSortedAccounts = [...accounts].sort((a, b) => {
      const pa = accountIpsRules[a]?.sellTaxPenalty ?? 0
      const pb = accountIpsRules[b]?.sellTaxPenalty ?? 0
      if (pa !== pb) return pa - pb
      // Within 0% tax wrappers, prefer ISA / DC / IRP over others
      const wa = accountIpsRules[a]?.withdrawalAllowed ? 1 : 0
      const wb = accountIpsRules[b]?.withdrawalAllowed ? 1 : 0
      return wa - wb
    })

    for (const m of MAJOR_9_KEYS) {
      if (m === '현금성자산') continue
      let excess = -workingGap[m]
      if (excess < minRebalanceUnitKrw) continue

      for (const acct of sellSortedAccounts) {
        if (excess < minRebalanceUnitKrw) break
        const available = Math.max(0, projectedVal(acct, m))
        if (available < minRebalanceUnitKrw) continue
        const sellAmt = Math.min(excess, available)
        delta[acct][m] -= sellAmt
        delta[acct].현금성자산 += sellAmt
        excess -= sellAmt
        workingGap[m] += sellAmt
        workingGap.현금성자산 -= sellAmt
      }
    }

    // Step 3: Reinvest internal cash inside locked/closed accounts (keeping net external flow = 0)
    const lockedInternalAccts = accounts.filter((a) => {
      const r = accountIpsRules[a]
      return r && !r.withdrawalAllowed
    })

    const buyOrderLocked: Major9Key[] = [
      '만기보유채권',
      '시장형채권',
      '선진국주식',
      '국내주식',
      '신흥국주식',
      '인컴자산',
      '원자재',
    ]

    for (const acct of lockedInternalAccts) {
      let availCash = Math.max(0, projectedVal(acct, '현금성자산'))
      if (availCash < minRebalanceUnitKrw) continue

      for (const m of buyOrderLocked) {
        if (availCash < minRebalanceUnitKrw) break
        const need = workingGap[m]
        if (need < minRebalanceUnitKrw) continue
        const amt = Math.min(need, availCash)
        if (!canBuyInAccount(acct, m, amt)) continue

        delta[acct][m] += amt
        delta[acct].현금성자산 -= amt
        availCash -= amt
        workingGap[m] -= amt
        workingGap.현금성자산 += amt
      }
    }

    // Step 4: Pool general withdrawable cash + expectedInflowKrw through Hub
    let hubPoolKrw = Number(req.expectedInflowKrw) || 0
    const withdrawableAccts = [
      ...accounts.filter((a) => a !== hubAcct && accountIpsRules[a]?.withdrawalAllowed),
      hubAcct,
    ]
    for (const acct of withdrawableAccts) {
      const cashNow = Math.max(0, projectedVal(acct, '현금성자산'))
      if (cashNow > 0) {
        delta[acct].현금성자산 -= cashNow
        hubPoolKrw += cashNow
      }
    }

    // Deploy hubPoolKrw into remaining positive non-cash gaps
    const buyOrderHub: Major9Key[] = [
      '만기보유채권',
      '시장형채권',
      '국내주식',
      '선진국주식',
      '신흥국주식',
      '귀금속',
      '인컴자산',
      '원자재',
    ]

    for (const m of buyOrderHub) {
      let need = workingGap[m]
      if (need < minRebalanceUnitKrw || hubPoolKrw < minRebalanceUnitKrw) continue

      const candidates = buyPriority[m] ?? []
      for (const acct of candidates) {
        if (need < minRebalanceUnitKrw || hubPoolKrw < minRebalanceUnitKrw) break
        const rule = accountIpsRules[acct]
        if (!rule) continue
        // Closed accounts cannot accept external hub transfers
        if (!rule.allowNewContribution) continue

        let cap = hubPoolKrw
        if (rule.annualContributionCapKrw) {
          const added = Math.max(0, acctExternalFlow(acct))
          cap = Math.min(cap, Math.max(0, rule.annualContributionCapKrw - added))
        }
        if (rule.remainingTotalContributionCapKrw) {
          const added = Math.max(0, acctExternalFlow(acct))
          cap = Math.min(cap, Math.max(0, rule.remainingTotalContributionCapKrw - added))
        }

        const amt = Math.min(need, cap)
        if (amt < minRebalanceUnitKrw) continue
        if (!canBuyInAccount(acct, m, amt)) continue

        delta[acct][m] += amt
        hubPoolKrw -= amt
        need -= amt
        workingGap[m] -= amt
      }
    }

    // Step 5: Park remaining hubPoolKrw as cash in hub
    delta[hubAcct].현금성자산 += hubPoolKrw
  }

  // -------------------------------------------------------------------------
  // Map 11x9 deltas -> 22-leaf matrixOverrides + transferPlan + orderHints
  // -------------------------------------------------------------------------
  const matrixOverrides: Record<string, number> = {}
  const orderHints: AccountOrderHint[] = []

  for (const acct of accounts) {
    for (const major of MAJOR_9_ASSETS) {
      const m = major.key
      const remDelta = roundKrw(delta[acct][m])
      if (Math.abs(remDelta) < 100) continue

      if (useFiveStep && m !== '현금성자산') {
        // Step E: 1~8 non-cash assets strictly concentrated on subRows[0]
        const primarySub = major.subRows[0]
        const rowKey = `${primarySub.자산군}_${primarySub.세부자산군}_${primarySub.세부자산군2}`
        const curSub = leafLookup[acct][m][rowKey] ?? 0
        const targetSub = Math.max(0, roundKrw(curSub + remDelta))
        const actualDelta = roundKrw(targetSub - curSub)
        if (Math.abs(actualDelta) >= 100) {
          matrixOverrides[`${rowKey}_${acct}`] = targetSub
          const matchingHolding = holdings.find(
            (h) =>
              h.계좌 === acct &&
              h.자산군 === primarySub.자산군 &&
              h.세부자산군 === primarySub.세부자산군 &&
              h.세부자산군2 === primarySub.세부자산군2 &&
              (Number(h.평가금액) || 0) > 0
          )
          const px = Number(matchingHolding?.현재가) || 0
          const dir: 'BUY' | 'SELL' = actualDelta > 0 ? 'BUY' : 'SELL'
          orderHints.push({
            account: acct,
            major9: m,
            rowKey,
            rowLabel: primarySub.name,
            deltaKrw: actualDelta,
            direction: dir,
            suggestedTicker: matchingHolding?.종목코드,
            suggestedName: matchingHolding?.상품명 || matchingHolding?.종목명,
            currentPriceKrw: px > 0 ? px : undefined,
            estimatedShares: px > 0 ? Math.max(1, Math.round(Math.abs(actualDelta) / px)) : undefined,
            taxNote: getTaxNoteForAccount(acct, dir, accountIpsRules),
          })
        }
        continue
      }

      if (useFiveStep && m === '현금성자산') {
        // Step E: Cash '+' -> primary cash row, '-' -> primary cash row first then descending held subRows
        const isFx = Boolean(accountIpsRules[acct]?.fxOnly)
        const primaryCashSub =
          major.subRows.find((s) =>
            isFx
              ? s.세부자산군 === '현금' && s.세부자산군2 === '외환'
              : s.세부자산군 === '현금' && s.세부자산군2 === '원화'
          ) ?? major.subRows[0]
        const primaryRk = `${primaryCashSub.자산군}_${primaryCashSub.세부자산군}_${primaryCashSub.세부자산군2}`

        if (remDelta > 0) {
          const curSub = leafLookup[acct][m][primaryRk] ?? 0
          matrixOverrides[`${primaryRk}_${acct}`] = roundKrw(curSub + remDelta)
        } else {
          let sellLeft = -remDelta
          const othersSorted = major.subRows
            .filter((s) => `${s.자산군}_${s.세부자산군}_${s.세부자산군2}` !== primaryRk)
            .sort((a, b) => {
              const ka = `${a.자산군}_${a.세부자산군}_${a.세부자산군2}`
              const kb = `${b.자산군}_${b.세부자산군}_${b.세부자산군2}`
              return (leafLookup[acct][m][kb] ?? 0) - (leafLookup[acct][m][ka] ?? 0)
            })
          const ordered = [primaryCashSub, ...othersSorted]
          for (let i = 0; i < ordered.length; i++) {
            if (sellLeft <= 0) break
            const sub = ordered[i]
            const rk = `${sub.자산군}_${sub.세부자산군}_${sub.세부자산군2}`
            const curSub = leafLookup[acct][m][rk] ?? 0
            if (curSub <= 0 && i < ordered.length - 1) continue
            const take = i === ordered.length - 1 ? sellLeft : Math.min(curSub, sellLeft)
            const targetSub = Math.max(0, roundKrw(curSub - take))
            const actualTake = roundKrw(curSub - targetSub)
            if (actualTake > 0) {
              matrixOverrides[`${rk}_${acct}`] = targetSub
              sellLeft -= actualTake
            }
          }
        }
        continue
      }

      if (remDelta < 0) {
        // Distribute sell across existing non-zero subRows largest-first
        let sellLeft = -remDelta
        const subRowsSorted = [...major.subRows].sort((a, b) => {
          const ka = `${a.자산군}_${a.세부자산군}_${a.세부자산군2}`
          const kb = `${b.자산군}_${b.세부자산군}_${b.세부자산군2}`
          return (leafLookup[acct][m][kb] ?? 0) - (leafLookup[acct][m][ka] ?? 0)
        })

        for (const sub of subRowsSorted) {
          if (sellLeft <= 0) break
          const rowKey = `${sub.자산군}_${sub.세부자산군}_${sub.세부자산군2}`
          const curSub = leafLookup[acct][m][rowKey] ?? 0
          if (curSub <= 0 && sub !== subRowsSorted[subRowsSorted.length - 1]) continue
          const take =
            sub === subRowsSorted[subRowsSorted.length - 1]
              ? sellLeft
              : Math.min(curSub, sellLeft)
          const targetSub = Math.max(0, roundKrw(curSub - take))
          const actualTake = roundKrw(curSub - targetSub)
          if (actualTake > 0) {
            matrixOverrides[`${rowKey}_${acct}`] = targetSub
            sellLeft -= actualTake
            if (m !== '현금성자산') {
              const matchingHolding = holdings.find(
                (h) =>
                  h.계좌 === acct &&
                  h.자산군 === sub.자산군 &&
                  h.세부자산군 === sub.세부자산군 &&
                  h.세부자산군2 === sub.세부자산군2 &&
                  (Number(h.평가금액) || 0) > 0
              )
              const px = Number(matchingHolding?.현재가) || 0
              orderHints.push({
                account: acct,
                major9: m,
                rowKey,
                rowLabel: sub.name,
                deltaKrw: -actualTake,
                direction: 'SELL',
                suggestedTicker: matchingHolding?.종목코드,
                suggestedName: matchingHolding?.상품명 || matchingHolding?.종목명,
                currentPriceKrw: px > 0 ? px : undefined,
                estimatedShares: px > 0 ? Math.max(1, Math.round(actualTake / px)) : undefined,
                taxNote: getTaxNoteForAccount(acct, 'SELL', accountIpsRules),
              })
            }
          }
        }
      } else {
        // Positive buy -> prefer existing largest subRow in that account, or canonical core subRow
        const canon = CANONICAL_SUBROW[m]
        let bestSub = major.subRows.find(
          (s) =>
            s.자산군 === canon.자산군 &&
            s.세부자산군 === canon.세부자산군 &&
            s.세부자산군2 === canon.세부자산군2
        ) ?? major.subRows[0]

        // Prefer index subRow if already held in account (skip FX cash subRows for non-fxOnly KRW cash additions)
        let maxCur = -1
        for (const sub of major.subRows) {
          if (
            m === '현금성자산' &&
            !accountIpsRules[acct]?.fxOnly &&
            !KRW_CASH_SUBROW_TYPES.has(sub.세부자산군2)
          ) {
            continue
          }
          const rk = `${sub.자산군}_${sub.세부자산군}_${sub.세부자산군2}`
          const curVal = leafLookup[acct][m][rk] ?? 0
          if (curVal > maxCur && sub.세부자산군2 !== '종목') {
            maxCur = curVal
            bestSub = sub
          }
        }

        const rowKey = `${bestSub.자산군}_${bestSub.세부자산군}_${bestSub.세부자산군2}`
        const curSub = leafLookup[acct][m][rowKey] ?? 0
        matrixOverrides[`${rowKey}_${acct}`] = roundKrw(curSub + remDelta)

        if (m !== '현금성자산') {
          const matchingHolding = holdings.find(
            (h) =>
              h.계좌 === acct &&
              h.자산군 === bestSub.자산군 &&
              h.세부자산군 === bestSub.세부자산군 &&
              h.세부자산군2 === bestSub.세부자산군2 &&
              (Number(h.평가금액) || 0) > 0
          )
          const px = Number(matchingHolding?.현재가) || 0
          let taxNote = getTaxNoteForAccount(acct, 'BUY', accountIpsRules)
          if (
            m === '만기보유채권' &&
            carveOutHtmKrw > 0 &&
            req.nearestMaturityDate &&
            nonPensionMortgageAccounts.includes(acct)
          ) {
            taxNote = `${taxNote} · 부채 만기(${req.nearestMaturityDate}) 이전 만기 원화 채권 매수 필요`
          }
          orderHints.push({
            account: acct,
            major9: m,
            rowKey,
            rowLabel: bestSub.name,
            deltaKrw: remDelta,
            direction: 'BUY',
            suggestedTicker: matchingHolding?.종목코드,
            suggestedName: matchingHolding?.상품명 || matchingHolding?.종목명,
            currentPriceKrw: px > 0 ? px : undefined,
            estimatedShares: px > 0 ? Math.max(1, Math.round(remDelta / px)) : undefined,
            taxNote,
          })
        }
      }
    }
  }

  // Build account summaries & hub transfer plan
  const accountSummaries: AccountLocationSummary[] = []
  const transferPlan: TransferInstruction[] = []

  for (const acct of accounts) {
    const currentAcctTotal = MAJOR_9_KEYS.reduce((a, m) => a + curMatrix[acct][m], 0)
    const targetAcctTotal = MAJOR_9_KEYS.reduce((a, m) => a + projectedVal(acct, m), 0)
    const netFlow = roundKrw(targetAcctTotal - currentAcctTotal)

    let internalBuy = 0
    let internalSell = 0
    for (const m of MAJOR_9_KEYS) {
      if (m === '현금성자산') continue
      if (delta[acct][m] > 0) internalBuy += roundKrw(delta[acct][m])
      if (delta[acct][m] < 0) internalSell += roundKrw(-delta[acct][m])
    }

    let dcIrpRiskyRatioPct: number | undefined
    const rule = accountIpsRules[acct]
    if (rule && rule.riskyAssetLimit !== null && targetAcctTotal > 0) {
      const safeAssets =
        projectedVal(acct, '시장형채권') +
        projectedVal(acct, '현금성자산') +
        (dcIrpSafeBaseline[acct] ?? 0)
      const riskyAssets = Math.max(0, targetAcctTotal - safeAssets)
      dcIrpRiskyRatioPct = Number(((riskyAssets / targetAcctTotal) * 100).toFixed(2))
    }

    accountSummaries.push({
      account: acct,
      currentTotalKrw: roundKrw(currentAcctTotal),
      targetTotalKrw: roundKrw(targetAcctTotal),
      netFlowKrw: netFlow,
      internalBuyKrw: internalBuy,
      internalSellKrw: internalSell,
      dcIrpRiskyRatioPct,
    })

    if (acct !== hubAcct && Math.abs(netFlow) >= minRebalanceUnitKrw) {
      if (netFlow > 0) {
        transferPlan.push({
          fromAccount: hubAcct,
          toAccount: acct,
          amountKrw: netFlow,
          reason:
            accountIpsRules[acct]?.fundedFromHub === hubAcct
              ? `${acct} 신규 배분 재원 이체 (${accountIpsRules[acct].role})`
              : `${acct} 목표 비중 복원 자금 이체`,
        })
      } else {
        transferPlan.push({
          fromAccount: acct,
          toAccount: hubAcct,
          amountKrw: -netFlow,
          reason: `${acct} 초과분 매도 대금 중앙 허브 회수`,
        })
      }
    }
  }

  // Evaluate ALM & IPS constraints (KRW-only buffer basis)
  const violations: ConstraintViolation[] = []
  let nonPensionDebtBufferBeforeKrw: number
  let eligibleHtmByAccountSub = req.eligibleHtmByAccountSub
  let ineligibleHtmByAccountSub = req.ineligibleHtmByAccountSub

  if (holdings.length > 0 && (req.nonPensionKrwBufferBeforeKrw === undefined || !eligibleHtmByAccountSub || !ineligibleHtmByAccountSub)) {
    const bufRes = computeNonPensionKrwBufferFromHoldings(holdings, nonPensionMortgageAccounts, {
      bondMaturityMap: req.bondMaturityMap,
      maxDebtMaturityDate: req.maxDebtMaturityDate,
      enforceMaturityFilter: Boolean(req.maxDebtMaturityDate),
    })
    nonPensionDebtBufferBeforeKrw =
      req.nonPensionKrwBufferBeforeKrw !== undefined
        ? roundKrw(req.nonPensionKrwBufferBeforeKrw)
        : bufRes.totalBufferKrw
    eligibleHtmByAccountSub = eligibleHtmByAccountSub ?? bufRes.eligibleHtmByAccountSub
    ineligibleHtmByAccountSub = ineligibleHtmByAccountSub ?? bufRes.ineligibleHtmByAccountSub
  } else if (req.nonPensionKrwBufferBeforeKrw !== undefined) {
    nonPensionDebtBufferBeforeKrw = roundKrw(req.nonPensionKrwBufferBeforeKrw)
  } else {
    let beforeSum = 0
    for (const major of MAJOR_9_ASSETS) {
      if (major.key !== '만기보유채권' && major.key !== '현금성자산') continue
      for (const sub of major.subRows) {
        const rowKey = `${sub.자산군}_${sub.세부자산군}_${sub.세부자산군2}`
        for (const acct of nonPensionMortgageAccounts) {
          if (!isKrwBufferEligibleSubRow(sub, accountIpsRules[acct])) continue
          beforeSum += leafLookup[acct]?.[major.key]?.[rowKey] ?? 0
        }
      }
    }
    nonPensionDebtBufferBeforeKrw = roundKrw(beforeSum)
  }

  const krwBufferDelta = computeNonPensionBufferDeltaKrw({
    accountAllocation: req.accountAllocation,
    matrixOverrides,
    nonPensionMortgageAccounts,
    accountIpsRules,
    eligibleHtmByAccountSub,
    ineligibleHtmByAccountSub,
  })
  const nonPensionDebtBufferAfterKrw = Math.max(
    0,
    roundKrw(nonPensionDebtBufferBeforeKrw + krwBufferDelta)
  )

  const floorCheckTarget = mortgageFloor > 0 ? mortgageFloor : carveOutTargetKrw
  if (floorCheckTarget > 0 && nonPensionDebtBufferAfterKrw < floorCheckTarget) {
    violations.push({
      severity: 'warning',
      code: 'MATURITY_DEBT_BUFFER_SHORTFALL',
      message: `비연금적격계좌(${nonPensionMortgageAccounts.join('·')})의 원화 만기보유채권+현금성 합계(${Math.round(
        nonPensionDebtBufferAfterKrw / 10_000
      ).toLocaleString()}만 원)가 만기상환 부채 목표 버퍼(${Math.round(
        floorCheckTarget / 10_000
      ).toLocaleString()}만 원)에 ${Math.round(
        (floorCheckTarget - nonPensionDebtBufferAfterKrw) / 10_000
      ).toLocaleString()}만 원 부족합니다.`,
    })
  }

  for (const s of accountSummaries) {
    const rule = accountIpsRules[s.account]
    const limitPct = rule?.riskyAssetLimit != null ? rule.riskyAssetLimit * 100 : null
    if (s.dcIrpRiskyRatioPct !== undefined && limitPct !== null && s.dcIrpRiskyRatioPct > limitPct) {
      violations.push({
        severity: 'error',
        account: s.account,
        code: 'DC_IRP_70_CAP_BREACH',
        message: `${s.account} 위험자산 비중(${s.dcIrpRiskyRatioPct.toFixed(1)}%)이 퇴직연금 법정 한도(${limitPct.toFixed(0)}%)를 초과했습니다.`,
      })
    }
  }

  const unallocatedGapByMajor9 = createZeroWeights9()
  for (const m of MAJOR_9_KEYS) {
    const achievedMacro = accounts.reduce((acc, a) => acc + projectedVal(a, m), 0)
    unallocatedGapByMajor9[m] = roundKrw(targetMacro[m] - achievedMacro)
  }

  const totalBuyKrw = roundKrw(
    accountSummaries.reduce((acc, s) => acc + s.internalBuyKrw, 0)
  )
  const totalSellKrw = roundKrw(
    accountSummaries.reduce((acc, s) => acc + s.internalSellKrw, 0)
  )

  return {
    mode: req.mode,
    matrixOverrides,
    accountDeltas9: delta,
    transferPlan,
    orderHints,
    accountSummaries,
    violations,
    nonPensionDebtBufferBeforeKrw,
    nonPensionDebtBufferAfterKrw,
    carveOutTargetKrw,
    carveOutHtmKrw,
    carveOutCashKrw,
    totalBuyKrw,
    totalSellKrw,
    unallocatedGapByMajor9,
  }
}
