import {
  LiabilityRow,
  LiabilityTransactionRow,
  LiabilityWithSummary,
} from './alm-tpa-types'

export interface LiabilityAggregateResult {
  liabilities: LiabilityWithSummary[]
  activeLiabilities: LiabilityWithSummary[]
  totalDebtKrw: number
  totalInterestPaidKrw: number
}

/**
 * 부채 종목 마스터 + 거래원장을 집계하여 종목별 현재 잔여원금/누적이자 및 전체 총부채를 산출합니다.
 */
export function computeLiabilityBalances(
  liabilities: LiabilityRow[],
  transactions: LiabilityTransactionRow[],
  asOfDate?: string
): LiabilityAggregateResult {
  const cutoff = asOfDate ? asOfDate.slice(0, 10) : null
  const byId = new Map<
    number,
    {
      drawdown: number
      repayment: number
      interest: number
      firstDrawdownDate: string | null
    }
  >()

  for (const tx of transactions) {
    const txDate = (tx.tx_date || '').slice(0, 10)
    if (cutoff && txDate > cutoff) continue

    let acc = byId.get(tx.liability_id)
    if (!acc) {
      acc = { drawdown: 0, repayment: 0, interest: 0, firstDrawdownDate: null }
      byId.set(tx.liability_id, acc)
    }

    const amt = Number(tx.amount_krw) || 0
    if (tx.tx_type === 'drawdown') {
      acc.drawdown += amt
      if (!acc.firstDrawdownDate || txDate < acc.firstDrawdownDate) {
        acc.firstDrawdownDate = txDate
      }
    } else if (tx.tx_type === 'repayment') {
      acc.repayment += amt
    } else if (tx.tx_type === 'interest') {
      acc.interest += amt
    }
  }

  let totalDebtKrw = 0
  let totalInterestPaidKrw = 0

  const enriched: LiabilityWithSummary[] = liabilities.map((l) => {
    const acc = byId.get(l.id) ?? {
      drawdown: 0,
      repayment: 0,
      interest: 0,
      firstDrawdownDate: null,
    }
    const currentPrincipal = Math.max(0, acc.drawdown - acc.repayment)
    totalDebtKrw += currentPrincipal
    totalInterestPaidKrw += acc.interest

    return {
      ...l,
      annual_rate_pct: Number(l.annual_rate_pct) || 0,
      interest_cadence: l.interest_cadence || 'annual',
      interest_account: l.interest_account || '한투',
      current_principal_krw: currentPrincipal,
      total_drawdown_krw: acc.drawdown,
      total_repayment_krw: acc.repayment,
      total_interest_paid_krw: acc.interest,
      first_drawdown_date: acc.firstDrawdownDate,
      status: currentPrincipal > 0 ? 'active' : 'repaid',
    }
  })

  return {
    liabilities: enriched,
    activeLiabilities: enriched.filter((l) => l.current_principal_krw > 0),
    totalDebtKrw,
    totalInterestPaidKrw,
  }
}

export interface TotalProfitRowLike {
  연도: string | number
  장부금액: number
  평잔: number
  총손익: number
}

export interface AnnualNetEquityRow {
  연도: string
  자산장부금액: number
  부채장부금액: number
  자산평잔: number
  부채평잔: number
  순자산평잔: number
  총손익: number
  총이자비용: number
  순이익: number
  순자산수익률: number | null
}

function toUtcEpochDay(ymd: string): number {
  const [y, m, d] = ymd.slice(0, 10).split('-').map((n) => parseInt(n, 10) || 1)
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000)
}

function fromUtcEpochDay(epochDay: number): string {
  const dt = new Date(epochDay * 86_400_000)
  const y = dt.getUTCFullYear()
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const d = String(dt.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * [손익현황] '연도별 순자산 & 순이익' 집계 엔진
 * - 기존 자산 total_profit과 부채 거래원장을 결합해 일할 가중평균 부채평잔 및 순자산수익률 산출
 * - 현금주의 이자비용(interest) 차감
 */
export function computeAnnualNetEquitySummary(
  totalProfitRows: TotalProfitRowLike[],
  transactions: LiabilityTransactionRow[],
  latestAsOfDate: string
): AnnualNetEquityRow[] {
  const asOfKey = (latestAsOfDate || new Date().toISOString().slice(0, 10)).slice(0, 10)
  const asOfYear = asOfKey.slice(0, 4)

  // 일자별 원금 증감 및 이자비용 사전 인덱싱
  const sortedTx = [...transactions].sort((a, b) => a.tx_date.localeCompare(b.tx_date))

  const results: AnnualNetEquityRow[] = []

  for (const row of totalProfitRows) {
    const yearStr = String(row.연도).trim()
    if (!/^\d{4}$/.test(yearStr)) {
      continue
    }

    const periodStart = `${yearStr}-01-01`
    const periodEnd = yearStr === asOfYear ? asOfKey : `${yearStr}-12-31`
    const startDay = toUtcEpochDay(periodStart)
    const endDay = toUtcEpochDay(periodEnd)

    let openingPrincipal = 0
    const dailyDelta = new Map<string, number>()
    let totalInterest = 0

    for (const tx of sortedTx) {
      const d = (tx.tx_date || '').slice(0, 10)
      if (!d) continue
      const amt = Number(tx.amount_krw) || 0

      if (tx.tx_type === 'drawdown' || tx.tx_type === 'repayment') {
        const signed = tx.tx_type === 'drawdown' ? amt : -amt
        if (d < periodStart) {
          openingPrincipal += signed
        } else if (d <= periodEnd) {
          dailyDelta.set(d, (dailyDelta.get(d) || 0) + signed)
        }
      } else if (tx.tx_type === 'interest') {
        if (d >= periodStart && d <= periodEnd) {
          totalInterest += amt
        }
      }
    }

    let runningPrincipal = Math.max(0, openingPrincipal)
    let sumPrincipal = 0
    let dayCount = 0

    if (endDay >= startDay) {
      for (let day = startDay; day <= endDay; day++) {
        const key = fromUtcEpochDay(day)
        const delta = dailyDelta.get(key)
        if (delta) {
          runningPrincipal = Math.max(0, runningPrincipal + delta)
        }
        sumPrincipal += runningPrincipal
        dayCount += 1
      }
    }

    const debtAvg = dayCount > 0 ? Math.round(sumPrincipal / dayCount) : runningPrincipal
    const debtBook = runningPrincipal
    const assetBook = Math.round(Number(row.장부금액) || 0)
    const assetAvg = Math.round(Number(row.평잔) || 0)
    const netEquityAvg = assetAvg - debtAvg
    const grossProfit = Math.round(Number(row.총손익) || 0)
    const netProfit = grossProfit - totalInterest
    const netEquityReturnPct =
      netEquityAvg > 0 ? Number(((netProfit / netEquityAvg) * 100).toFixed(2)) : null

    results.push({
      연도: yearStr,
      자산장부금액: assetBook,
      부채장부금액: debtBook,
      자산평잔: assetAvg,
      부채평잔: debtAvg,
      순자산평잔: netEquityAvg,
      총손익: grossProfit,
      총이자비용: totalInterest,
      순이익: netProfit,
      순자산수익률: netEquityReturnPct,
    })
  }

  return results
}

/**
 * 부채 ALM 설정에서 '현금흐름 등록' 버튼을 눌렀을 때,
 * 연이율이 0%이고 만기상환이 미체크 상태이지만 만기일이 등록된 부채라면
 * 자동으로 만기상환(repay_at_maturity)을 활성화해야 하는지 판단합니다.
 */
export function shouldAutoEnableRepayAtMaturity(input: {
  ensureCashflowSchedule: boolean
  annualRatePct: number
  repayAtMaturity: boolean
  maturityDate: string | null | undefined
}): boolean {
  return (
    input.ensureCashflowSchedule &&
    input.annualRatePct <= 0 &&
    !input.repayAtMaturity &&
    Boolean(input.maturityDate && String(input.maturityDate).trim())
  )
}
