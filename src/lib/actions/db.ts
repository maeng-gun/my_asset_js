'use server'

import { createAdminClient } from '@/lib/supabase/admin'
import { TABLES } from '@/lib/supabase/tables'
import { fetchAll } from '@/lib/supabase/utils'
import { fastRecalculatePortfolio } from '@/lib/engine/portfolio-runner'
import { convertToKRW } from '@/lib/engine/bookkeeping'
import { computeAfterTaxDividendCashInFromRow } from '@/lib/engine/alm-projection'
import {
  AssetClassificationHistoryRow,
  buildClassificationHistoryIndex,
  isYearBoundaryDate,
  planHistoryIntervalUpsert,
} from '@/lib/engine/classification-resolver'
import {
  AllocationPolicyRow,
  AlmCashflowScheduleRow,
  AlmConfigRow,
  AssetFactorWeightRow,
  AssetStrategyTagRow,
  CorridorRule,
  FACTOR_PILLAR_META,
  FactorPillarCode,
  FactorWeightDraft,
  LtcmaModelInputs,
  MAJOR_9_KEYS,
  Major9Key,
  PolicyPeriodType,
  RebalancingExecutionPlanRow,
  RiskFactorRow,
  TaaScorecard4Axis,
  TtmDividendSummary,
  Weights9,
  aggregate9ToAllo6,
  computeEquityEqBeta,
  formatPolicyPeriodLabel,
  formatPrimaryFactorSummary,
  inferPeriodType,
  sumWeights9,
  validateMeceFactorWeights,
} from '@/lib/engine/alm-tpa-types'
import {
  ALL_PARAMETER_DOMAINS,
  AllocationParameterBundle,
  ParameterDomain,
  ParameterGroup,
  ParameterSetRow,
  ParameterSourceType,
  ParameterValueRow,
  formatModelCode,
  getDomainForParam,
  hydrateParameterBundle,
} from '@/lib/engine/parameter-types'

export async function getTickers(_type?: '투자자산' | '연금자산') {
  void _type
  const supabase = createAdminClient()
  // 통합 체계: 모든 종목 마스터는 TABLES.assets 에 저장됨
  const { data, error } = await fetchAll(supabase, TABLES.assets, '행번호')
  if (error) throw new Error(`[getTickers] ${error.message}`)
  
  return data || []
}

export async function getAllTickers() {
  const supabase = createAdminClient()
  const { data, error } = await fetchAll(supabase, 'tickers', '티커')
  if (error) throw new Error(`[getAllTickers] ${error.message}`)
  
  return data || []
}

interface TradeHistoryItem {
  행번호?: number
  계좌: string
  통화: string
  거래일자: string
  종목명?: string
  종목코드: string
  환율?: number | null
  매입수량?: number
  매입액?: number
  현금지출?: number
  매입비용?: number
  매도수량?: number
  매도원금?: number
  매도액?: number
  매매수익?: number
  이자배당액?: number
  현금수입?: number
  매도비용?: number
  순수익?: number
  입출금?: number
  잔액?: number
  [key: string]: unknown
}

export async function getTradeHistory(type: '투자자산' | '연금자산', account: string, currency: string, limitCount: number = 30) {
  const supabase = createAdminClient()
  // 통합 체계: 모든 거래내역은 TABLES.assets_daily, 마스터는 TABLES.assets
  const dailyTable = TABLES.assets_daily
  const masterTable = TABLES.assets
  
  const { data: masterData } = await supabase.from(masterTable).select('*').eq('계좌', account)
  
  const { data: dailyData, error } = await supabase.from(dailyTable).select('*').eq('계좌', account)
  if (error) throw new Error(`[getTradeHistory] ${error.message}`)
  
  const rawList = (dailyData || []) as TradeHistoryItem[]
  
  // Join with master to get currency and itemName
  const masterMap = new Map<string, { name: string; cur: string }>()
  if (masterData) {
    for (const m of masterData) {
      masterMap.set(m['계좌'] + '_' + m['종목코드'], { name: m['종목명'], cur: m['통화'] })
    }
  }
  
  let filtered = rawList.map((d) => {
    const meta = masterMap.get(d['계좌'] + '_' + d['종목코드'])
    const cur = meta?.cur || d['통화'] || '원화'
    return {
      ...d,
      '종목명': meta?.name || d['종목코드'],
      '통화': cur,
      '환율': d['환율'] || (cur === '원화' ? 1 : null),
    }
  })
  
  if (currency && currency !== '전체') {
    const hasCur = filtered.some((d) => d['통화'] === currency)
    if (hasCur) {
      filtered = filtered.filter((d) => d['통화'] === currency)
    } else {
      const hasWon = filtered.some((d) => d['통화'] === '원화')
      if (hasWon) {
        filtered = filtered.filter((d) => d['통화'] === '원화')
      }
    }
  }
  
  // Sort ascending by date and row number to calculate cumsum
  filtered.sort((a, b) => {
    if (a['거래일자'] !== b['거래일자']) {
      return a['거래일자'] > b['거래일자'] ? 1 : -1
    }
    return (a['행번호'] || 0) - (b['행번호'] || 0)
  })
  
  let currentBalance = 0
  const computed = filtered.map((d) => {
    const buyPrincipal = (d['매입액'] as number) || 0
    const cashOut = (d['현금지출'] as number) || 0
    const buyCost = cashOut - buyPrincipal
    
    const sellPrincipal = (d['매도원금'] as number) || 0
    const sellAmt = (d['매도액'] as number) || 0
    const tradeProfit = sellAmt - sellPrincipal
    
    const dividend = (d['이자배당액'] as number) || 0
    const cashIn = (d['현금수입'] as number) || 0
    const sellCost = sellAmt + dividend - cashIn
    
    const netProfit = tradeProfit + dividend - sellCost - buyCost
    const inOut = (d['입출금'] as number) || 0
    const netCashIn = inOut + cashIn - cashOut
    
    currentBalance += netCashIn
    
    return {
      행번호: d['행번호'],
      계좌: d['계좌'],
      통화: d['통화'],
      환율: d['환율'],
      거래일자: d['거래일자'],
      종목명: d['종목명'],
      종목코드: d['종목코드'],
      매입수량: d['매입수량'],
      매입액: buyPrincipal,
      현금지출: cashOut,
      매입비용: buyCost,
      매도수량: d['매도수량'],
      매도원금: sellPrincipal,
      매도액: sellAmt,
      매매수익: tradeProfit,
      이자배당액: dividend,
      현금수입: cashIn,
      매도비용: sellCost,
      순수익: netProfit,
      입출금: inOut,
      잔액: currentBalance
    }
  })
  
  // Sort descending and limit
  computed.sort((a, b) => {
    if (a['거래일자'] !== b['거래일자']) {
      return a['거래일자'] < b['거래일자'] ? 1 : -1
    }
    return (b['행번호'] || 0) - (a['행번호'] || 0)
  })
  
  return computed.slice(0, limitCount)
}

export async function getCategories() {
  const supabase = createAdminClient()
  const { data, error } = await fetchAll(supabase, TABLES.categories)
  
  if (error) throw new Error(`[getCategories] ${error.message}`)
  return data || []
}

export async function getGroups() {
  const supabase = createAdminClient()
  const { data, error } = await fetchAll(supabase, TABLES.groups)

  if (error) throw new Error(`[getGroups] ${error.message}`)
  return (data || []) as Array<{ 자산군: string; 세부자산군: string; 세부자산군2: string }>
}

export async function addTrade(
  type: '투자자산' | '연금자산',
  record: Record<string, unknown>,
  options?: { autoLinkWonCash?: boolean }
) {
  const supabase = createAdminClient()
  const dailyTable = TABLES.assets_daily
  
  const { data: maxRow } = await supabase
    .from(dailyTable)
    .select('행번호')
    .order('행번호', { ascending: false })
    .limit(1)
    .single()

  const nextNum = ((maxRow as { 행번호?: number } | null)?.행번호 || 0) + 1
  const newRecord = { ...record, 행번호: nextNum }

  const { error } = await supabase.from(dailyTable).insert(newRecord)
  if (error) throw new Error(`[addTrade] ${error.message}`)

  // 외화예수금 환전 자동 연동 옵션 처리
  if (options?.autoLinkWonCash && record.입출금 && record.환율 && record.통화 !== '원화') {
    const inOutVal = Number(record.입출금)
    const rateVal = Number(record.환율)
    const cur = String(record.통화)
    const acct = String(record.계좌)
    
    // 원화 환산 상계 금액: 외화 입금(+inOut) 시 원화 차감(-wonAmt), 외화 출금(-inOut) 시 원화 증가(+wonAmt)
    const wonAmt = convertToKRW(inOutVal, cur, rateVal)
    const offsettingInOut = -wonAmt

    // 계좌별 원화예수금 종목코드 매핑
    let wonCashTicker = 'CASH_KOIN1'
    if (acct === '불리오') wonCashTicker = 'BOOL_WON'

    const linkedRecord = {
      행번호: nextNum + 1,
      계좌: acct,
      종목코드: wonCashTicker,
      거래일자: record.거래일자,
      매입수량: 0,
      매입액: 0,
      현금지출: 0,
      매도수량: 0,
      매도원금: 0,
      매도액: 0,
      이자배당액: 0,
      현금수입: 0,
      입출금: offsettingInOut,
      환율: 1,
    }

    await supabase.from(dailyTable).insert(linkedRecord)
  }
  
  await fastRecalculatePortfolio()
  return true
}

export async function deleteTrade(type: '투자자산' | '연금자산', id: number) {
  const supabase = createAdminClient()
  const dailyTable = TABLES.assets_daily
  
  const { error } = await supabase.from(dailyTable).delete().eq('행번호', id)
  if (error) throw new Error(`[deleteTrade] ${error.message}`)
  
  await fastRecalculatePortfolio()
  return true
}

export async function updateTrade(type: '투자자산' | '연금자산', id: number, record: Record<string, unknown>) {
  const supabase = createAdminClient()
  const dailyTable = TABLES.assets_daily
  const { error } = await supabase
    .from(dailyTable)
    .update(record)
    .eq('행번호', id)
    
  if (error) throw new Error(`[updateTrade] ${error.message}`)
  
  await fastRecalculatePortfolio()
  return true
}

export async function getLatestPortfolioSummary() {
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from(TABLES.latest_portfolio_summary)
    .select('*')
    .eq('id', 'latest')
    .single()

  if (error) throw new Error(`[getLatestPortfolioSummary] ${error.message}`)
  return data
}

export interface SummaryReturnTrendRow {
  기준일: string
  자산군: string
  평가금액: number
  총손익: number
}

export interface ReturnDataRow {
  기준일: string
  자산군: string
  세부자산군: string
  세부자산군2: string
  평가금액: number
  총손익: number
  총수익률: number
}

export async function getSummaryReturnTrend(startDate?: string): Promise<SummaryReturnTrendRow[]> {
  const supabase = createAdminClient()
  const result: SummaryReturnTrendRow[] = []
  const limit = 1000
  let start = 0
  while (true) {
    let query = supabase
      .from(TABLES.return)
      .select('기준일, 자산군, 평가금액, 총손익')
      .eq('자산군', '<합계>')

    if (startDate) {
      query = query.gte('기준일', startDate)
    }
    query = query.order('기준일', { ascending: true })

    const { data, error } = (await query.range(start, start + limit - 1)) as unknown as {
      data: SummaryReturnTrendRow[] | null
      error: Error | null
    }
    if (error) throw new Error(`[getSummaryReturnTrend] ${error.message}`)
    if (!data || data.length === 0) break
    result.push(...data)
    if (data.length < limit) break
    start += limit
  }
  return result
}

export async function getReturnData(params?: { startDate?: string; endDate?: string }): Promise<ReturnDataRow[]> {
  const supabase = createAdminClient()
  const result: ReturnDataRow[] = []
  const limit = 1000
  let start = 0
  while (true) {
    let query = supabase.from(TABLES.return).select('*')
    if (params?.startDate) {
      query = query.gte('기준일', params.startDate)
    }
    if (params?.endDate) {
      query = query.lte('기준일', params.endDate)
    }
    query = query.order('기준일', { ascending: true })

    const { data, error } = (await query.range(start, start + limit - 1)) as unknown as {
      data: Array<{
        기준일: string
        자산군: string
        세부자산군?: string
        세부자산군2?: string
        평가금액?: number
        총손익?: number
        총수익률?: number
      }> | null
      error: Error | null
    }
    if (error) throw new Error(`[getReturnData] ${error.message}`)
    if (!data || data.length === 0) break
    for (const r of data) {
      result.push({
        기준일: r.기준일,
        자산군: r.자산군,
        세부자산군: r.세부자산군 || '',
        세부자산군2: r.세부자산군2 || '',
        평가금액: r.평가금액 || 0,
        총손익: r.총손익 || 0,
        총수익률: r.총수익률 || 0,
      })
    }
    if (data.length < limit) break
    start += limit
  }
  return result
}

export async function getInflowList() {
  const supabase = createAdminClient()
  const { data, error } = await fetchAll(supabase, TABLES.inflow, '거래일자')

  if (error) throw new Error(`[getInflowList] ${error.message}`)
  return data || []
}

export async function addInflowRecord(record: Record<string, unknown>) {
  const supabase = createAdminClient()
  const { data: maxRow } = await supabase
    .from(TABLES.inflow)
    .select('행번호')
    .order('행번호', { ascending: false })
    .limit(1)
    .single()
    
  const nextNum = ((maxRow as { 행번호?: number } | null)?.행번호 || 0) + 1
  const newRecord = { ...record, 행번호: nextNum }

  const { error } = await supabase.from(TABLES.inflow).insert(newRecord)
  if (error) throw new Error(`[addInflowRecord] ${error.message}`)
  return true
}

export async function updateInflowRecord(id: number, record: Record<string, unknown>) {
  const supabase = createAdminClient()
  const { error } = await supabase
    .from(TABLES.inflow)
    .update(record)
    .eq('행번호', id)

  if (error) throw new Error(`[updateInflowRecord] ${error.message}`)
  return true
}

export async function deleteInflowRecord(id: number) {
  const supabase = createAdminClient()
  const { error } = await supabase
    .from(TABLES.inflow)
    .delete()
    .eq('행번호', id)

  if (error) throw new Error(`[deleteInflowRecord] ${error.message}`)
  return true
}

export async function getAlloTableRows() {
  const supabase = createAdminClient()
  const { data, error } = await fetchAll(supabase, TABLES.allo_table, '행번호')

  if (error) throw new Error(`[getAlloTableRows] ${error.message}`)
  return data || []
}

export interface AlloStrategyInput {
  국내주식: number
  해외주식: number
  만기보유채권: number
  시장형채권: number
  실물자산: number
  인컴자산: number
}

export async function saveAlloStrategy(
  strategy: 'SAA' | 'TAA',
  ratios: AlloStrategyInput,
  dateStr?: string
) {
  const supabase = createAdminClient()
  const todayStr = dateStr || new Date().toISOString().slice(0, 10)

  const sum =
    (ratios.국내주식 || 0) +
    (ratios.해외주식 || 0) +
    (ratios.만기보유채권 || 0) +
    (ratios.시장형채권 || 0) +
    (ratios.실물자산 || 0) +
    (ratios.인컴자산 || 0)

  if (sum > 100.01) {
    throw new Error(`자산군 비중 합계(${sum.toFixed(2)}%)가 100%를 초과할 수 없습니다.`)
  }

  const { data: existingRows } = (await supabase
    .from(TABLES.allo_table)
    .select('행번호')
    .eq('배분일자', todayStr)
    .eq('구분', strategy)
    .limit(1)) as { data: Array<{ 행번호: number }> | null }

  if (existingRows && existingRows.length > 0) {
    const targetRow = existingRows[0]
    const { error: updateErr } = await supabase
      .from(TABLES.allo_table)
      .update({
        국내주식: Number(ratios.국내주식.toFixed(2)),
        해외주식: Number(ratios.해외주식.toFixed(2)),
        만기보유채권: Number(ratios.만기보유채권.toFixed(2)),
        시장형채권: Number(ratios.시장형채권.toFixed(2)),
        실물자산: Number(ratios.실물자산.toFixed(2)),
        인컴자산: Number(ratios.인컴자산.toFixed(2)),
      })
      .eq('행번호', targetRow.행번호)

    if (updateErr) throw new Error(`[saveAlloStrategy:update] ${updateErr.message}`)
  } else {
    const { data: maxRow } = (await supabase
      .from(TABLES.allo_table)
      .select('행번호')
      .order('행번호', { ascending: false })
      .limit(1)
      .single()) as { data: { 행번호?: number } | null }

    const nextNum = ((maxRow as { 행번호?: number } | null)?.행번호 || 0) + 1
    const newRecord = {
      행번호: nextNum,
      배분일자: todayStr,
      구분: strategy,
      국내주식: Number(ratios.국내주식.toFixed(2)),
      해외주식: Number(ratios.해외주식.toFixed(2)),
      만기보유채권: Number(ratios.만기보유채권.toFixed(2)),
      시장형채권: Number(ratios.시장형채권.toFixed(2)),
      실물자산: Number(ratios.실물자산.toFixed(2)),
      인컴자산: Number(ratios.인컴자산.toFixed(2)),
    }

    const { error: insertErr } = await supabase.from(TABLES.allo_table).insert(newRecord)
    if (insertErr) throw new Error(`[saveAlloStrategy:insert] ${insertErr.message}`)
  }

  return true
}

export async function saveBothAlloStrategies(
  saaRatios: AlloStrategyInput,
  taaRatios: AlloStrategyInput,
  dateStr?: string
) {
  await saveAlloStrategy('SAA', saaRatios, dateStr)
  await saveAlloStrategy('TAA', taaRatios, dateStr)
  return true
}

export async function addTicker(type: '투자자산' | '연금자산', record: Record<string, unknown>) {
  const supabase = createAdminClient()
  const table = TABLES.assets
  
  const { data: maxRow } = await supabase
    .from(table)
    .select('행번호')
    .order('행번호', { ascending: false })
    .limit(1)
    .single()

  const nextNum = ((maxRow as { 행번호?: number } | null)?.행번호 || 0) + 1
  const newRecord = { ...record, 행번호: nextNum }

  const { error } = await supabase.from(table).insert(newRecord)
  if (error) throw new Error(`[addTicker] ${error.message}`)
  
  await fastRecalculatePortfolio()
  return true
}

export async function updateTicker(
  type: '투자자산' | '연금자산',
  id: number,
  record: Record<string, unknown>,
  options?: { allowDirectClassificationOverride?: boolean }
) {
  const supabase = createAdminClient()
  const table = TABLES.assets

  if (!options?.allowDirectClassificationOverride) {
    const { data: currentRow, error: curErr } = await supabase
      .from(table)
      .select('종목코드, 자산군, 세부자산군, 세부자산군2')
      .eq('행번호', id)
      .maybeSingle()
    if (curErr) throw new Error(`[updateTicker:lookup] ${curErr.message}`)

    if (currentRow) {
      const cur = currentRow as {
        종목코드?: string
        자산군?: string
        세부자산군?: string
        세부자산군2?: string
      }
      const nextA1 = record.자산군 !== undefined ? String(record.자산군 || '').trim() : String(cur.자산군 || '').trim()
      const nextA2 = record.세부자산군 !== undefined ? String(record.세부자산군 || '').trim() : String(cur.세부자산군 || '').trim()
      const nextA3 = record.세부자산군2 !== undefined ? String(record.세부자산군2 || '').trim() : String(cur.세부자산군2 || '').trim()
      const classChanged =
        nextA1 !== String(cur.자산군 || '').trim() ||
        nextA2 !== String(cur.세부자산군 || '').trim() ||
        nextA3 !== String(cur.세부자산군2 || '').trim()

      const tickerCode = String(cur.종목코드 || record.종목코드 || '').trim()
      if (classChanged && tickerCode) {
        const { count, error: cntErr } = await supabase
          .from(TABLES.assets_daily)
          .select('행번호', { count: 'exact', head: true })
          .eq('종목코드', tickerCode)
        if (cntErr) throw new Error(`[updateTicker:tradeCount] ${cntErr.message}`)
        if ((count || 0) > 0) {
          throw new Error(
            `거래 이력이 있는 종목(${tickerCode}, ${count}건)의 자산군 분류는 직접 덮어쓸 수 없습니다. [자산군 분류 이력 및 변경 예약 (SCD2)] 패널을 이용해 주세요.`
          )
        }
      }
    }
  }

  const { error } = await supabase.from(table).update(record).eq('행번호', id)
  if (error) throw new Error(`[updateTicker] ${error.message}`)

  await fastRecalculatePortfolio()
  return true
}

export async function deleteTicker(type: '투자자산' | '연금자산', id: number) {
  const supabase = createAdminClient()
  const table = TABLES.assets
  
  const { error } = await supabase.from(table).delete().eq('행번호', id)
  if (error) throw new Error(`[deleteTicker] ${error.message}`)
  
  await fastRecalculatePortfolio()
  return true
}

export async function addCategory(key: string, value: string) {
  const supabase = createAdminClient()
  await supabase.from(TABLES.categories).delete().eq('key', key).eq('value', value)
  const { error } = await supabase.from(TABLES.categories).insert({ key, value })
  if (error) throw new Error(`[addCategory] ${error.message}`)
  return true
}

export async function deleteCategory(key: string, value: string) {
  const supabase = createAdminClient()
  const { error } = await supabase
    .from(TABLES.categories)
    .delete()
    .eq('key', key)
    .eq('value', value)
  if (error) throw new Error(`[deleteCategory] ${error.message}`)
  return true
}

// ==============================================================================
// ALM · TPA · SAA · TAA Integrated Asset Allocation Actions
// ==============================================================================

export async function getAlmConfig(): Promise<AlmConfigRow | null> {
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from(TABLES.alm_config)
    .select('*')
    .eq('id', 'default')
    .maybeSingle()

  if (error) throw new Error(`[getAlmConfig] ${error.message}`)
  return (data as AlmConfigRow | null) ?? null
}

export async function saveAlmConfig(payload: Partial<AlmConfigRow>) {
  const supabase = createAdminClient()
  const record = {
    ...payload,
    id: payload.id || 'default',
    updated_at: new Date().toISOString(),
  }
  const { error } = await supabase
    .from(TABLES.alm_config)
    .upsert(record, { onConflict: 'id' })
  if (error) throw new Error(`[saveAlmConfig] ${error.message}`)
  return true
}

export async function getAlmCashflowSchedules(): Promise<AlmCashflowScheduleRow[]> {
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from(TABLES.alm_cashflow_schedules)
    .select('*')
    .order('id', { ascending: true })

  if (error) throw new Error(`[getAlmCashflowSchedules] ${error.message}`)
  return (data || []) as AlmCashflowScheduleRow[]
}

export async function getAllocationPolicies(): Promise<AllocationPolicyRow[]> {
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from(TABLES.allocation_policies)
    .select('*')
    .order('policy_type', { ascending: true })
    .order('start_date', { ascending: false })
    .order('id', { ascending: false })

  if (error) throw new Error(`[getAllocationPolicies] ${error.message}`)
  return (data || []) as AllocationPolicyRow[]
}

export interface UpsertAllocationPolicyInput {
  id?: number | null
  policyType: 'REF' | 'SAA' | 'TAA'
  startDate: string
  endDate: string
  periodType?: PolicyPeriodType
  periodLabel?: string
  effectiveDate?: string
  parameterSetId: number | null
  weights9: Weights9
  corridorRule: CorridorRule
  betaEqMap: Record<Major9Key, number>
  ltcmaInputs?: LtcmaModelInputs | null
  taaScorecard?: TaaScorecard4Axis | null
  rationale?: string | null
  mirrorAlloTable?: boolean
}

export async function upsertAllocationPolicy(input: UpsertAllocationPolicyInput): Promise<AllocationPolicyRow> {
  const supabase = createAdminClient()
  const startDate = input.startDate.slice(0, 10)
  const endDate = input.endDate.slice(0, 10)
  if (!startDate || !endDate || startDate > endDate) {
    throw new Error(`적용 기간이 올바르지 않습니다. (${startDate} ~ ${endDate})`)
  }
  const weightSum = sumWeights9(input.weights9)
  if (Math.abs(weightSum - 100) > 0.05) {
    throw new Error(`${input.policyType} 비중 합계가 100.00%여야 합니다. (현재 ${weightSum.toFixed(2)}%)`)
  }
  const negativeKey = MAJOR_9_KEYS.find((k) => (Number(input.weights9[k]) || 0) < -1e-6)
  if (negativeKey) {
    throw new Error(
      `${input.policyType}의 ${negativeKey} 비중(${Number(input.weights9[negativeKey]).toFixed(2)}%)은 0% 미만일 수 없습니다.`
    )
  }

  // Overlap check against existing policies of the same policy_type
  const { data: existingOfType, error: listErr } = await supabase
    .from(TABLES.allocation_policies)
    .select('id, start_date, end_date, period_label')
    .eq('policy_type', input.policyType)

  if (listErr) throw new Error(`[upsertAllocationPolicy:check] ${listErr.message}`)

  for (const row of existingOfType || []) {
    if (input.id && Number(row.id) === Number(input.id)) continue
    const rStart = String(row.start_date || '').slice(0, 10)
    const rEnd = String(row.end_date || '').slice(0, 10)
    if (rStart && rEnd && rStart <= endDate && startDate <= rEnd) {
      throw new Error(
        `기존 ${input.policyType} 기간 [${row.period_label || `${rStart}~${rEnd}`}] (${rStart} ~ ${rEnd})과 기간이 겹칩니다. 기존 기간을 수정하거나 겹치지 않게 지정하세요.`
      )
    }
  }

  const periodType = input.periodType || inferPeriodType(startDate, endDate)
  const periodLabel = input.periodLabel?.trim() || formatPolicyPeriodLabel(startDate, endDate)
  const todayStr = new Date().toISOString().slice(0, 10)
  const effectiveDate = input.effectiveDate?.slice(0, 10) || startDate
  const coversToday = startDate <= todayStr && todayStr <= endDate
  const nowIso = new Date().toISOString()

  if (coversToday) {
    await supabase
      .from(TABLES.allocation_policies)
      .update({ is_current: false, updated_at: nowIso })
      .eq('policy_type', input.policyType)
      .eq('is_current', true)
  }

  const record = {
    effective_date: effectiveDate,
    start_date: startDate,
    end_date: endDate,
    period_type: periodType,
    period_label: periodLabel,
    policy_type: input.policyType,
    weights_9: input.weights9,
    corridor_rule: input.corridorRule,
    ltcma_inputs: input.policyType === 'SAA' ? (input.ltcmaInputs ?? null) : null,
    taa_scorecard: input.policyType === 'TAA' ? (input.taaScorecard ?? null) : null,
    equity_eq_beta_pct: computeEquityEqBeta(input.weights9, input.betaEqMap),
    parameter_set_id: input.parameterSetId,
    rationale:
      input.rationale?.trim() ||
      (input.policyType === 'REF'
        ? `1층 Ref 기준 (${periodLabel})`
        : input.policyType === 'SAA'
        ? `2층 SAA (${periodLabel})`
        : `3층 TAA (${periodLabel})`),
    is_current: coversToday,
    updated_at: nowIso,
  }

  let savedRow: AllocationPolicyRow
  if (input.id) {
    const { data, error: updErr } = await supabase
      .from(TABLES.allocation_policies)
      .update(record)
      .eq('id', input.id)
      .select('*')
      .single()
    if (updErr || !data) {
      throw new Error(`[upsertAllocationPolicy:update] ${updErr?.message || '수정 실패'}`)
    }
    savedRow = data as AllocationPolicyRow
  } else {
    const { data, error: insErr } = await supabase
      .from(TABLES.allocation_policies)
      .insert({ ...record, created_at: nowIso })
      .select('*')
      .single()
    if (insErr || !data) {
      throw new Error(`[upsertAllocationPolicy:insert] ${insErr?.message || '저장 실패'}`)
    }
    savedRow = data as AllocationPolicyRow
  }

  // Backward-compatible mirroring to 6-column legacy allo_table when policy covers today & SAA/TAA
  if (input.mirrorAlloTable !== false && coversToday && (input.policyType === 'SAA' || input.policyType === 'TAA')) {
    await saveAlloStrategy(input.policyType, aggregate9ToAllo6(input.weights9), todayStr)
  }

  return savedRow
}

export async function deleteAllocationPolicy(id: number): Promise<boolean> {
  const supabase = createAdminClient()
  const { error } = await supabase.from(TABLES.allocation_policies).delete().eq('id', id)
  if (error) throw new Error(`[deleteAllocationPolicy] ${error.message}`)
  return true
}

export interface SaveAllocationPoliciesInput {
  effectiveDate?: string
  parameterSetId: number
  refWeights?: Weights9
  saaWeights: Weights9
  taaWeights: Weights9
  corridorRule: CorridorRule
  betaEqMap: Record<Major9Key, number>
  ltcmaInputs?: LtcmaModelInputs | null
  taaScorecard?: TaaScorecard4Axis | null
  rationaleRef?: string
  rationaleSaa?: string
  rationaleTaa?: string
}

export async function saveAllocationPolicies(input: SaveAllocationPoliciesInput) {
  const todayStr = input.effectiveDate || new Date().toISOString().slice(0, 10)
  const year = parseInt(todayStr.slice(0, 4), 10) || new Date().getFullYear()
  const month = parseInt(todayStr.slice(5, 7), 10) || 1
  const q = Math.floor((month - 1) / 3) + 1
  const qStartMonth = (q - 1) * 3 + 1
  const qEndMonth = q * 3
  const qEndDay = new Date(Date.UTC(year, qEndMonth, 0)).getUTCDate()

  await upsertAllocationPolicy({
    policyType: 'SAA',
    startDate: `${year}-01-01`,
    endDate: `${year}-12-31`,
    periodType: 'annual',
    periodLabel: `${year}`,
    effectiveDate: todayStr,
    parameterSetId: input.parameterSetId,
    weights9: input.saaWeights,
    corridorRule: input.corridorRule,
    betaEqMap: input.betaEqMap,
    ltcmaInputs: input.ltcmaInputs ?? null,
    rationale: input.rationaleSaa,
    mirrorAlloTable: true,
  })

  await upsertAllocationPolicy({
    policyType: 'TAA',
    startDate: `${year}-${String(qStartMonth).padStart(2, '0')}-01`,
    endDate: `${year}-${String(qEndMonth).padStart(2, '0')}-${String(qEndDay).padStart(2, '0')}`,
    periodType: 'quarterly',
    periodLabel: `${year}Q${q}`,
    effectiveDate: todayStr,
    parameterSetId: input.parameterSetId,
    weights9: input.taaWeights,
    corridorRule: input.corridorRule,
    betaEqMap: input.betaEqMap,
    taaScorecard: input.taaScorecard ?? null,
    rationale: input.rationaleTaa,
    mirrorAlloTable: true,
  })

  return true
}

// ==============================================================================
// Model Parameter Sets & Values (4-Domain Independent DB SSOT)
// ==============================================================================

export async function getParameterSets(domain?: ParameterDomain): Promise<ParameterSetRow[]> {
  const supabase = createAdminClient()
  let query = supabase.from(TABLES.parameter_sets).select('*')
  if (domain) {
    query = query.eq('domain', domain)
  }
  const { data, error } = await query
    .order('domain', { ascending: true })
    .order('domain_version', { ascending: false })
    .order('id', { ascending: false })

  if (error) throw new Error(`[getParameterSets] ${error.message}`)
  return (data || []) as ParameterSetRow[]
}

export async function getParameterSetDetail(setId: number): Promise<{
  set: ParameterSetRow
  values: ParameterValueRow[]
} | null> {
  const supabase = createAdminClient()
  const [{ data: setRow, error: setErr }, { data: valRows, error: valErr }] = await Promise.all([
    supabase.from(TABLES.parameter_sets).select('*').eq('id', setId).maybeSingle(),
    supabase
      .from(TABLES.parameter_values)
      .select('*')
      .eq('set_id', setId)
      .order('param_group', { ascending: true })
      .order('param_key', { ascending: true })
      .order('asset_scope', { ascending: true }),
  ])

  if (setErr) throw new Error(`[getParameterSetDetail:set] ${setErr.message}`)
  if (valErr) throw new Error(`[getParameterSetDetail:values] ${valErr.message}`)
  if (!setRow) return null

  return {
    set: setRow as ParameterSetRow,
    values: (valRows || []) as ParameterValueRow[],
  }
}

export async function getParameterBundleForModels(
  overrides?: Partial<Record<ParameterDomain, number | null | undefined>>
): Promise<AllocationParameterBundle | null> {
  const supabase = createAdminClient()
  const [{ data: activeSets, error: setErr }, almConfig, { data: assAcctRows, error: catErr }] =
    await Promise.all([
      supabase.from(TABLES.parameter_sets).select('*').eq('status', 'active'),
      getAlmConfig(),
      supabase.from(TABLES.categories).select('value').eq('key', 'ass_account'),
    ])

  if (setErr) throw new Error(`[getParameterBundleForModels:active] ${setErr.message}`)
  if (catErr) throw new Error(`[getParameterBundleForModels:categories] ${catErr.message}`)
  const activeRows = (activeSets || []) as ParameterSetRow[]
  if (activeRows.length === 0) return null

  const assAccountNames = ((assAcctRows || []) as Array<{ value: string }>)
    .map((r) => String(r.value || '').trim())
    .filter(Boolean)

  const domainSets: Partial<Record<ParameterDomain, ParameterSetRow>> = {}
  for (const row of activeRows) {
    const dom = (row.domain || 'COMMON') as ParameterDomain
    domainSets[dom] = row
  }

  // Apply explicit model overrides (e.g. historical SAA #1 or TAA #2 bound to a period policy)
  const overrideIds = ALL_PARAMETER_DOMAINS.map((d) => overrides?.[d]).filter(
    (id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0
  )

  if (overrideIds.length > 0) {
    const { data: overrideRows, error: ovErr } = await supabase
      .from(TABLES.parameter_sets)
      .select('*')
      .in('id', overrideIds)
    if (ovErr) throw new Error(`[getParameterBundleForModels:overrides] ${ovErr.message}`)
    for (const r of (overrideRows || []) as ParameterSetRow[]) {
      const dom = (r.domain || 'COMMON') as ParameterDomain
      if (overrides?.[dom] === r.id) {
        domainSets[dom] = r
      }
    }
  }

  // Require all 4 domains to have a resolved set (unless legacy single COMMON set fallback)
  const selectedIds = Array.from(
    new Set(
      Object.values(domainSets)
        .filter((s): s is ParameterSetRow => Boolean(s))
        .map((s) => s.id)
    )
  )
  if (selectedIds.length === 0) return null

  const { data: valRows, error: valErr } = await supabase
    .from(TABLES.parameter_values)
    .select('*')
    .in('set_id', selectedIds)
    .order('id', { ascending: true })

  if (valErr) throw new Error(`[getParameterBundleForModels:values] ${valErr.message}`)

  const rawRows = (valRows || []) as ParameterValueRow[]
  let scopedRows = rawRows
  if (selectedIds.length > 1) {
    const domainBySetId = new Map<number, ParameterDomain>()
    for (const dom of ALL_PARAMETER_DOMAINS) {
      const s = domainSets[dom]
      if (s) domainBySetId.set(s.id, dom)
    }
    scopedRows = rawRows.filter((r) => {
      const ownerDom = domainBySetId.get(r.set_id)
      return ownerDom ? getDomainForParam(r.param_group, r.param_key) === ownerDom : true
    })
  }

  return hydrateParameterBundle(
    domainSets,
    scopedRows,
    almConfig,
    assAccountNames
  )
}

export async function getActiveParameterBundle(): Promise<AllocationParameterBundle | null> {
  return getParameterBundleForModels()
}

/**
 * 최근 12개월(TTM) 비연금적격계좌 '원화' 세후 배당·이자 실수령 현금수입 집계 (ICR 분자용)
 */
export async function getTtmNonPensionKrwDividendCashIn(
  asOfDateStr: string,
  nonPensionAccounts: string[]
): Promise<TtmDividendSummary> {
  const endDate = (asOfDateStr || new Date().toISOString().slice(0, 10)).slice(0, 10)
  const dt = new Date(`${endDate}T00:00:00Z`)
  dt.setUTCFullYear(dt.getUTCFullYear() - 1)
  const startDate = Number.isFinite(dt.getTime()) ? dt.toISOString().slice(0, 10) : endDate
  const accounts = Array.from(new Set(nonPensionAccounts.map((a) => a.trim()).filter(Boolean)))

  if (accounts.length === 0) {
    return { amountKrw: 0, startDate, endDate, accounts: [], count: 0 }
  }

  const supabase = createAdminClient()
  const [{ data: dailyRows, error: dailyErr }, { data: assetRows, error: assetErr }] =
    await Promise.all([
      supabase
        .from(TABLES.assets_daily)
        .select('거래일자, 계좌, 종목코드, 이자배당액, 매도액, 현금수입, 환율')
        .in('계좌', accounts)
        .gt('거래일자', startDate)
        .lte('거래일자', endDate)
        .gt('이자배당액', 0),
      supabase
        .from(TABLES.assets)
        .select('계좌, 종목코드, 통화')
        .in('계좌', accounts),
    ])

  if (dailyErr) throw new Error(`[getTtmNonPensionKrwDividendCashIn:daily] ${dailyErr.message}`)
  if (assetErr) throw new Error(`[getTtmNonPensionKrwDividendCashIn:assets] ${assetErr.message}`)

  const currencyMap = new Map<string, string>()
  for (const a of ((assetRows || []) as unknown) as Array<{ 계좌: string; 종목코드: string; 통화?: string | null }>) {
    if (a.통화) {
      currencyMap.set(`${a.계좌}|${a.종목코드}`, a.통화)
    }
  }

  let totalKrw = 0
  let count = 0
  for (const r of ((dailyRows || []) as unknown) as Array<{
    계좌: string
    종목코드: string
    이자배당액?: number | null
    매도액?: number | null
    현금수입?: number | null
    환율?: number | null
  }>) {
    const cur =
      currencyMap.get(`${r.계좌}|${r.종목코드}`) ??
      (Number(r.환율) === 1 ? '원화' : '외화')
    if (cur !== '원화') continue
    const cashIn = computeAfterTaxDividendCashInFromRow(r)
    if (cashIn > 0) {
      totalKrw += cashIn
      count += 1
    }
  }

  return {
    amountKrw: Math.round(totalKrw),
    startDate,
    endDate,
    accounts,
    count,
  }
}

/**
 * 종목 마스터(assets)에서 계좌·종목코드별 유효 만기일(YYYY-MM-DD) 맵을 조회한다.
 */
export async function getBondMaturityMap(): Promise<Record<string, string>> {
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from(TABLES.assets)
    .select('계좌, 종목코드, 만기일')
    .not('만기일', 'is', null)

  if (error) throw new Error(`[getBondMaturityMap] ${error.message}`)

  const map: Record<string, string> = {}
  for (const r of ((data || []) as unknown) as Array<{
    계좌?: string | null
    종목코드?: string | null
    만기일?: string | null
  }>) {
    const code = String(r.종목코드 || '').trim()
    const acct = String(r.계좌 || '').trim()
    const ymd = typeof r.만기일 === 'string' ? r.만기일.trim().slice(0, 10) : ''
    if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) continue
    if (acct) {
      map[`${acct}_${code}`] = ymd
    }
    if (!map[code]) {
      map[code] = ymd
    }
  }
  return map
}

export async function createManualProposedSet(
  baseSetId: number,
  versionLabel: string,
  notes?: string,
  domainOverride?: ParameterDomain
): Promise<number> {
  const supabase = createAdminClient()
  const detail = await getParameterSetDetail(baseSetId)
  if (!detail) throw new Error(`기준 파라미터 세트(#${baseSetId})를 찾을 수 없습니다.`)

  const domain = domainOverride || (detail.set.domain as ParameterDomain) || 'COMMON'
  const { data: maxVerRow } = await supabase
    .from(TABLES.parameter_sets)
    .select('domain_version')
    .eq('domain', domain)
    .order('domain_version', { ascending: false })
    .limit(1)
    .maybeSingle()

  const nextDomainVersion = Number(maxVerRow?.domain_version || 0) + 1
  const nowIso = new Date().toISOString()
  const todayStr = nowIso.slice(0, 10)
  const defaultLabel = `${domain} #${nextDomainVersion} (${todayStr} 수기 초안)`

  const { data: insertedSet, error: insErr } = await supabase
    .from(TABLES.parameter_sets)
    .insert({
      domain,
      domain_version: nextDomainVersion,
      version_label: versionLabel.trim() || defaultLabel,
      as_of_date: todayStr,
      status: 'proposed',
      trigger_source: 'manual_clone',
      base_set_id: baseSetId,
      notes: notes?.trim() || null,
      created_at: nowIso,
      updated_at: nowIso,
    })
    .select('id')
    .single()

  if (insErr || !insertedSet) {
    throw new Error(`[createManualProposedSet:insert] ${insErr?.message || '생성 실패'}`)
  }

  const newSetId = Number(insertedSet.id)
  const domainValues = detail.values.filter(
    (v) => getDomainForParam(v.param_group, v.param_key) === domain
  )
  const cloneRows = (domainValues.length > 0 ? domainValues : detail.values).map((v) => ({
    set_id: newSetId,
    param_group: v.param_group,
    param_key: v.param_key,
    asset_scope: v.asset_scope,
    value_json: v.value_json,
    auto_proposed_json: v.auto_proposed_json,
    source_type: v.source_type,
    calc_rule: v.calc_rule,
    data_window: v.data_window,
    source_ref: v.source_ref,
    updated_at: nowIso,
  }))

  if (cloneRows.length > 0) {
    const { error: valInsErr } = await supabase.from(TABLES.parameter_values).insert(cloneRows)
    if (valInsErr) {
      throw new Error(`[createManualProposedSet:values] ${valInsErr.message}`)
    }
  }
  return newSetId
}

export interface ParameterValueUpdateItem {
  param_group: ParameterGroup
  param_key: string
  asset_scope: string
  value_json: unknown
  source_type?: ParameterSourceType
  calc_rule?: string | null
  data_window?: string | null
  source_ref?: string | null
}

export async function updateParameterValues(
  setId: number,
  updates: ParameterValueUpdateItem[]
): Promise<boolean> {
  if (updates.length === 0) return true
  const supabase = createAdminClient()

  const { data: setRow, error: setErr } = await supabase
    .from(TABLES.parameter_sets)
    .select('id, status')
    .eq('id', setId)
    .maybeSingle()

  if (setErr) throw new Error(`[updateParameterValues:set] ${setErr.message}`)
  if (!setRow) throw new Error(`파라미터 세트(#${setId})를 찾을 수 없습니다.`)
  if (setRow.status !== 'draft' && setRow.status !== 'proposed') {
    throw new Error(
      `상태가 '${setRow.status}'인 세트는 직접 수정할 수 없습니다. 새 제안/초안을 만들어 수정한 뒤 승인하세요.`
    )
  }

  const nowIso = new Date().toISOString()
  for (const item of updates) {
    const { data: existing } = await supabase
      .from(TABLES.parameter_values)
      .select('id, auto_proposed_json, source_type')
      .eq('set_id', setId)
      .eq('param_group', item.param_group)
      .eq('param_key', item.param_key)
      .eq('asset_scope', item.asset_scope)
      .maybeSingle()

    const nextSourceType: ParameterSourceType =
      item.source_type || (existing?.auto_proposed_json !== null ? 'manual' : 'manual')

    if (existing) {
      const { error: updErr } = await supabase
        .from(TABLES.parameter_values)
        .update({
          value_json: item.value_json,
          source_type: nextSourceType,
          ...(item.calc_rule !== undefined ? { calc_rule: item.calc_rule } : {}),
          ...(item.data_window !== undefined ? { data_window: item.data_window } : {}),
          ...(item.source_ref !== undefined ? { source_ref: item.source_ref } : {}),
          updated_at: nowIso,
        })
        .eq('id', existing.id)
      if (updErr) throw new Error(`[updateParameterValues:update] ${updErr.message}`)
    } else {
      const { error: insErr } = await supabase.from(TABLES.parameter_values).insert({
        set_id: setId,
        param_group: item.param_group,
        param_key: item.param_key,
        asset_scope: item.asset_scope,
        value_json: item.value_json,
        auto_proposed_json: null,
        source_type: nextSourceType,
        calc_rule: item.calc_rule ?? '수기 추가',
        data_window: item.data_window ?? '현행',
        source_ref: item.source_ref ?? '사용자 수기 입력',
        updated_at: nowIso,
      })
      if (insErr) throw new Error(`[updateParameterValues:insert] ${insErr.message}`)
    }
  }

  await supabase
    .from(TABLES.parameter_sets)
    .update({ updated_at: nowIso })
    .eq('id', setId)

  return true
}

export async function approveParameterSet(setId: number): Promise<boolean> {
  const supabase = createAdminClient()
  const detail = await getParameterSetDetail(setId)
  if (!detail) throw new Error(`승인할 파라미터 세트(#${setId})를 찾을 수 없습니다.`)
  if (detail.set.status !== 'proposed' && detail.set.status !== 'draft') {
    throw new Error(`이미 '${detail.set.status}' 상태인 세트입니다.`)
  }

  const targetDomain = (detail.set.domain || 'COMMON') as ParameterDomain

  // Strict validation combined with active sets from the other 3 domains
  const mergedBundle = await getParameterBundleForModels({ [targetDomain]: setId })
  if (!mergedBundle) {
    throw new Error(`${formatModelCode(detail.set)} 검증용 통합 파라미터 조합에 실패했습니다.`)
  }
  const nowIso = new Date().toISOString()

  // Demote current active ONLY within the same domain -> archived
  const { error: archiveErr } = await supabase
    .from(TABLES.parameter_sets)
    .update({ status: 'archived', updated_at: nowIso })
    .eq('domain', targetDomain)
    .eq('status', 'active')

  if (archiveErr) throw new Error(`[approveParameterSet:archive] ${archiveErr.message}`)

  // Promote target -> active
  const { error: promoErr } = await supabase
    .from(TABLES.parameter_sets)
    .update({ status: 'active', approved_at: nowIso, updated_at: nowIso })
    .eq('id', setId)

  if (promoErr) throw new Error(`[approveParameterSet:promote] ${promoErr.message}`)

  return true
}

export async function deleteProposedParameterSet(setId: number): Promise<boolean> {
  const supabase = createAdminClient()
  const { data: row, error: getErr } = await supabase
    .from(TABLES.parameter_sets)
    .select('id, status')
    .eq('id', setId)
    .maybeSingle()

  if (getErr) throw new Error(`[deleteProposedParameterSet:get] ${getErr.message}`)
  if (!row) return true
  if (row.status === 'active' || row.status === 'archived') {
    throw new Error('active 또는 archived 세트는 삭제할 수 없습니다.')
  }

  const { error: delErr } = await supabase
    .from(TABLES.parameter_sets)
    .delete()
    .eq('id', setId)
  if (delErr) throw new Error(`[deleteProposedParameterSet:del] ${delErr.message}`)
  return true
}

export async function getAssetStrategyTags(): Promise<AssetStrategyTagRow[]> {
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from(TABLES.asset_strategy_tags)
    .select('*')
    .order('ticker_code', { ascending: true })

  if (error) throw new Error(`[getAssetStrategyTags] ${error.message}`)
  return (data || []) as AssetStrategyTagRow[]
}

export async function upsertAssetStrategyTag(tag: AssetStrategyTagRow) {
  const supabase = createAdminClient()
  const record = {
    ticker_code: tag.ticker_code.trim(),
    asset_name: tag.asset_name.trim(),
    strategy_role: tag.strategy_role,
    factor_cluster: tag.factor_cluster ? tag.factor_cluster.trim() : null,
    economic_currency: tag.economic_currency ? tag.economic_currency.trim() : null,
    is_pension_safe_override: Boolean(tag.is_pension_safe_override),
    equity_beta_override:
      tag.equity_beta_override !== null && tag.equity_beta_override !== undefined
        ? Number(tag.equity_beta_override)
        : null,
    updated_at: new Date().toISOString(),
  }
  const { error } = await supabase
    .from(TABLES.asset_strategy_tags)
    .upsert(record, { onConflict: 'ticker_code' })

  if (error) throw new Error(`[upsertAssetStrategyTag] ${error.message}`)
  return true
}

export async function deleteAssetStrategyTag(tickerCode: string) {
  const supabase = createAdminClient()
  const { error } = await supabase
    .from(TABLES.asset_strategy_tags)
    .delete()
    .eq('ticker_code', tickerCode)

  if (error) throw new Error(`[deleteAssetStrategyTag] ${error.message}`)
  return true
}

// ---------------------------------------------------------------------------
// Look-Through Risk Factors & Asset Factor Weights (Part A)
// ---------------------------------------------------------------------------
export async function getRiskFactors(includeInactive = false): Promise<RiskFactorRow[]> {
  const supabase = createAdminClient()
  let query = supabase
    .from(TABLES.risk_factors)
    .select('*')
    .order('sort_order', { ascending: true })

  if (!includeInactive) {
    query = query.eq('is_active', true)
  }

  const { data, error } = await query
  if (error) throw new Error(`[getRiskFactors] ${error.message}`)
  return (data || []) as RiskFactorRow[]
}

export async function upsertRiskFactor(factor: {
  factor_code: string
  display_name: string
  pillar_code: FactorPillarCode
  pillar_label?: string
  cap_pct: number | null
  sort_order?: number
  color_hex?: string | null
  description?: string | null
  is_active?: boolean
}) {
  const supabase = createAdminClient()
  const code = factor.factor_code.trim()
  if (!code) throw new Error('[upsertRiskFactor] factor_code is required')

  const pillarLabel =
    factor.pillar_label?.trim() || FACTOR_PILLAR_META[factor.pillar_code]?.label || factor.pillar_code
  const capVal =
    factor.cap_pct !== null && factor.cap_pct !== undefined && factor.cap_pct !== ('' as unknown as number)
      ? Number(factor.cap_pct)
      : null
  if (capVal !== null && (!Number.isFinite(capVal) || capVal <= 0 || capVal > 100)) {
    throw new Error('[upsertRiskFactor] cap_pct must be between 0 and 100, or null')
  }

  const record = {
    factor_code: code,
    display_name: factor.display_name.trim(),
    pillar_code: factor.pillar_code,
    pillar_label: pillarLabel,
    cap_pct: capVal,
    sort_order: Number.isFinite(Number(factor.sort_order)) ? Number(factor.sort_order) : 100,
    color_hex: factor.color_hex ? factor.color_hex.trim() : null,
    description: factor.description ? factor.description.trim() : null,
    is_active: factor.is_active ?? true,
    updated_at: new Date().toISOString(),
  }

  const { error } = await supabase
    .from(TABLES.risk_factors)
    .upsert(record, { onConflict: 'factor_code' })

  if (error) throw new Error(`[upsertRiskFactor] ${error.message}`)
  return true
}

export async function toggleRiskFactorActive(factorCode: string, isActive: boolean) {
  const supabase = createAdminClient()
  const { error } = await supabase
    .from(TABLES.risk_factors)
    .update({ is_active: isActive, updated_at: new Date().toISOString() })
    .eq('factor_code', factorCode.trim())

  if (error) throw new Error(`[toggleRiskFactorActive] ${error.message}`)
  return true
}

export async function getAssetFactorWeights(tickerCode?: string): Promise<AssetFactorWeightRow[]> {
  const supabase = createAdminClient()
  let query = supabase
    .from(TABLES.asset_factor_weights)
    .select('*')
    .order('ticker_code', { ascending: true })
    .order('weight_pct', { ascending: false })

  if (tickerCode) {
    query = query.eq('ticker_code', tickerCode.trim())
  }

  const { data, error } = await query
  if (error) throw new Error(`[getAssetFactorWeights] ${error.message}`)
  return (data || []) as AssetFactorWeightRow[]
}

export async function replaceAssetFactorWeights(input: {
  tickerCode: string
  weights: FactorWeightDraft[]
  sourceType?: 'migration_seed' | 'manual' | 'agent_research' | 'preset'
}) {
  const ticker = input.tickerCode.trim()
  if (!ticker) throw new Error('[replaceAssetFactorWeights] tickerCode is required')

  const validation = validateMeceFactorWeights(input.weights)
  if (!validation.valid) {
    throw new Error(`[replaceAssetFactorWeights] ${validation.error}`)
  }

  const supabase = createAdminClient()
  const nowIso = new Date().toISOString()
  const sourceType = input.sourceType ?? 'manual'

  const { error: delErr } = await supabase
    .from(TABLES.asset_factor_weights)
    .delete()
    .eq('ticker_code', ticker)
  if (delErr) throw new Error(`[replaceAssetFactorWeights:delete] ${delErr.message}`)

  const rows = input.weights.map((w) => ({
    ticker_code: ticker,
    factor_code: w.factor_code.trim(),
    weight_pct: Number(Number(w.weight_pct).toFixed(2)),
    rationale: w.rationale ? w.rationale.trim() : null,
    source_type: sourceType,
    updated_at: nowIso,
  }))

  const { error: insErr } = await supabase.from(TABLES.asset_factor_weights).insert(rows)
  if (insErr) throw new Error(`[replaceAssetFactorWeights:insert] ${insErr.message}`)

  // Sync primary factor summary back to asset_strategy_tags.factor_cluster
  const factors = await getRiskFactors(true)
  const factorMap = new Map(factors.map((f) => [f.factor_code, f]))
  const summary = formatPrimaryFactorSummary(input.weights, factorMap)

  const { error: syncErr } = await supabase
    .from(TABLES.asset_strategy_tags)
    .update({ factor_cluster: summary, updated_at: nowIso })
    .eq('ticker_code', ticker)
  if (syncErr) throw new Error(`[replaceAssetFactorWeights:syncTag] ${syncErr.message}`)

  return { ok: true, factorClusterSummary: summary }
}

export async function deleteAssetFactorWeights(tickerCode: string) {
  const supabase = createAdminClient()
  const { error } = await supabase
    .from(TABLES.asset_factor_weights)
    .delete()
    .eq('ticker_code', tickerCode.trim())

  if (error) throw new Error(`[deleteAssetFactorWeights] ${error.message}`)
  return true
}

export async function addAlmCashflowSchedule(
  record: Omit<AlmCashflowScheduleRow, 'id' | 'created_at' | 'updated_at'>
) {
  const supabase = createAdminClient()
  const nowIso = new Date().toISOString()
  const payload = {
    title: record.title.trim(),
    account: record.account,
    flow_type: record.flow_type,
    cadence: record.cadence,
    amount_krw: Math.round(Number(record.amount_krw) || 0),
    growth_rate_pct: Number(record.growth_rate_pct) || 0,
    start_date: record.start_date,
    end_date: record.end_date || null,
    is_active: record.is_active ?? true,
    note: record.note ? record.note.trim() : null,
    created_at: nowIso,
    updated_at: nowIso,
  }
  const { error } = await supabase.from(TABLES.alm_cashflow_schedules).insert(payload)
  if (error) throw new Error(`[addAlmCashflowSchedule] ${error.message}`)
  return true
}

export async function updateAlmCashflowSchedule(
  id: number,
  record: Partial<AlmCashflowScheduleRow>
) {
  const supabase = createAdminClient()
  const payload: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  }
  if (record.title !== undefined) payload.title = record.title.trim()
  if (record.account !== undefined) payload.account = record.account
  if (record.flow_type !== undefined) payload.flow_type = record.flow_type
  if (record.cadence !== undefined) payload.cadence = record.cadence
  if (record.amount_krw !== undefined) payload.amount_krw = Math.round(Number(record.amount_krw) || 0)
  if (record.growth_rate_pct !== undefined)
    payload.growth_rate_pct = Number(record.growth_rate_pct) || 0
  if (record.start_date !== undefined) payload.start_date = record.start_date
  if (record.end_date !== undefined) payload.end_date = record.end_date || null
  if (record.is_active !== undefined) payload.is_active = Boolean(record.is_active)
  if (record.note !== undefined) payload.note = record.note ? record.note.trim() : null

  const { error } = await supabase
    .from(TABLES.alm_cashflow_schedules)
    .update(payload)
    .eq('id', id)

  if (error) throw new Error(`[updateAlmCashflowSchedule] ${error.message}`)
  return true
}

export async function deleteAlmCashflowSchedule(id: number) {
  const supabase = createAdminClient()
  const { error } = await supabase
    .from(TABLES.alm_cashflow_schedules)
    .delete()
    .eq('id', id)

  if (error) throw new Error(`[deleteAlmCashflowSchedule] ${error.message}`)
  return true
}

// ==============================================================================
// Asset Classification History (SCD Type 2) — Phase 1
// ==============================================================================

function getKstTodayStr(): string {
  const kst = new Date(Date.now() + 9 * 60 * 60 * 1000)
  return kst.toISOString().slice(0, 10)
}

export async function getAssetClassificationHistory(
  tickerCode?: string
): Promise<AssetClassificationHistoryRow[]> {
  const supabase = createAdminClient()
  let query = supabase
    .from(TABLES.asset_classification_history)
    .select('*')
    .order('ticker_code', { ascending: true })
    .order('effective_from', { ascending: true })

  if (tickerCode && tickerCode.trim()) {
    query = query.eq('ticker_code', tickerCode.trim())
  }
  const { data, error } = await query
  if (error) throw new Error(`[getAssetClassificationHistory] ${error.message}`)
  return (data || []) as AssetClassificationHistoryRow[]
}

export async function getTickerTradeCounts(): Promise<Record<string, number>> {
  const supabase = createAdminClient()
  const { data, error } = await fetchAll(supabase, TABLES.assets_daily, '행번호')
  if (error) throw new Error(`[getTickerTradeCounts] ${error.message}`)
  const counts: Record<string, number> = {}
  for (const row of (data || []) as Array<{ 종목코드?: string }>) {
    const code = String(row.종목코드 || '').trim()
    if (!code) continue
    counts[code] = (counts[code] || 0) + 1
  }
  return counts
}

export interface ScheduleAssetClassificationInput {
  tickerCode: string
  effectiveFrom: string
  자산군: string
  세부자산군: string
  세부자산군2: string
  reason?: string | null
  confirmMidYear?: boolean
}

export async function scheduleAssetClassificationChange(
  input: ScheduleAssetClassificationInput
): Promise<AssetClassificationHistoryRow[]> {
  const supabase = createAdminClient()
  const tickerCode = String(input.tickerCode || '').trim()
  const effectiveFrom = String(input.effectiveFrom || '').trim().slice(0, 10)
  if (!tickerCode) throw new Error('종목코드는 필수입니다.')

  const { count: tradeCount, error: cntErr } = await supabase
    .from(TABLES.assets_daily)
    .select('행번호', { count: 'exact', head: true })
    .eq('종목코드', tickerCode)
  if (cntErr) throw new Error(`[scheduleAssetClassificationChange:count] ${cntErr.message}`)

  if ((tradeCount || 0) > 0 && !isYearBoundaryDate(effectiveFrom) && !input.confirmMidYear) {
    throw new Error(
      `거래 이력이 있는 종목(${tickerCode})에 연중 전환(${effectiveFrom})을 적용하려면 경고 확인 체크박스를 선택해 주세요.`
    )
  }

  const [{ data: existingRows, error: exErr }, { data: masterRows, error: mErr }] = await Promise.all([
    supabase
      .from(TABLES.asset_classification_history)
      .select('*')
      .eq('ticker_code', tickerCode)
      .order('effective_from', { ascending: true }),
    supabase
      .from(TABLES.assets)
      .select('행번호, 종목코드, 자산군, 세부자산군, 세부자산군2')
      .eq('종목코드', tickerCode),
  ])
  if (exErr) throw new Error(`[scheduleAssetClassificationChange:history] ${exErr.message}`)
  if (mErr) throw new Error(`[scheduleAssetClassificationChange:assets] ${mErr.message}`)

  const firstMaster = ((masterRows || [])[0] ?? {
    자산군: input.자산군,
    세부자산군: input.세부자산군,
    세부자산군2: input.세부자산군2,
  }) as unknown as { 자산군: string; 세부자산군: string; 세부자산군2: string }

  const planned = planHistoryIntervalUpsert(
    (existingRows || []) as AssetClassificationHistoryRow[],
    {
      ticker_code: tickerCode,
      effective_from: effectiveFrom,
      자산군: input.자산군,
      세부자산군: input.세부자산군,
      세부자산군2: input.세부자산군2,
      reason: input.reason ?? null,
    },
    firstMaster
  )

  const nowIso = new Date().toISOString()
  const upsertRows = planned.map((r) => ({
    ticker_code: r.ticker_code,
    effective_from: r.effective_from,
    effective_to: r.effective_to,
    자산군: r.자산군,
    세부자산군: r.세부자산군,
    세부자산군2: r.세부자산군2,
    reason: r.reason,
    updated_at: nowIso,
  }))

  const { data: savedRows, error: upErr } = await supabase
    .from(TABLES.asset_classification_history)
    .upsert(upsertRows, { onConflict: 'ticker_code,effective_from' })
    .select('*')
    .order('effective_from', { ascending: true })
  if (upErr) throw new Error(`[scheduleAssetClassificationChange:upsert] ${upErr.message}`)

  const todayStr = getKstTodayStr()
  if (effectiveFrom <= todayStr) {
    const idx = buildClassificationHistoryIndex((savedRows || []) as AssetClassificationHistoryRow[])
    const rows = idx.get(tickerCode) || []
    const active = [...rows].reverse().find(
      (r) => r.effective_from <= todayStr && (r.effective_to === null || todayStr <= r.effective_to)
    )
    if (active) {
      await supabase
        .from(TABLES.assets)
        .update({
          자산군: active.자산군,
          세부자산군: active.세부자산군,
          세부자산군2: active.세부자산군2,
        })
        .eq('종목코드', tickerCode)
    }
    await fastRecalculatePortfolio()
  }

  return (savedRows || []) as AssetClassificationHistoryRow[]
}

export async function deleteScheduledClassificationChange(historyId: number): Promise<boolean> {
  const supabase = createAdminClient()
  const { data: target, error: tErr } = await supabase
    .from(TABLES.asset_classification_history)
    .select('*')
    .eq('id', historyId)
    .maybeSingle()
  if (tErr) throw new Error(`[deleteScheduledClassificationChange:lookup] ${tErr.message}`)
  if (!target) throw new Error('삭제할 분류 예약 이력을 찾을 수 없습니다.')

  const row = target as AssetClassificationHistoryRow
  const todayStr = getKstTodayStr()
  if (row.effective_from <= todayStr) {
    throw new Error('이미 발효되었거나 과거 이력인 구간은 삭제할 수 없습니다. 미래 예약만 취소할 수 있습니다.')
  }

  const { error: delErr } = await supabase
    .from(TABLES.asset_classification_history)
    .delete()
    .eq('id', historyId)
  if (delErr) throw new Error(`[deleteScheduledClassificationChange:delete] ${delErr.message}`)

  const { data: remaining, error: rErr } = await supabase
    .from(TABLES.asset_classification_history)
    .select('*')
    .eq('ticker_code', row.ticker_code)
    .order('effective_from', { ascending: true })
  if (rErr) throw new Error(`[deleteScheduledClassificationChange:remaining] ${rErr.message}`)

  const remList = (remaining || []) as AssetClassificationHistoryRow[]
  if (remList.length > 0) {
    const nowIso = new Date().toISOString()
    for (let i = 0; i < remList.length; i++) {
      const nextTo =
        i < remList.length - 1
          ? new Date(Date.parse(`${remList[i + 1].effective_from}T00:00:00Z`) - 86400000)
              .toISOString()
              .slice(0, 10)
          : null
      if (remList[i].effective_to !== nextTo) {
        await supabase
          .from(TABLES.asset_classification_history)
          .update({ effective_to: nextTo, updated_at: nowIso })
          .eq('id', remList[i].id)
      }
    }
  }

  return true
}

// ==============================================================================
// Rebalancing Execution Plans (TAA-scoped multi-scenario persistence) — Phase 4
// ==============================================================================

export async function getRebalancingExecutionPlans(
  taaPolicyId?: number | null
): Promise<RebalancingExecutionPlanRow[]> {
  const supabase = createAdminClient()
  let query = supabase
    .from(TABLES.rebalancing_execution_plans)
    .select('*')
    .order('is_active', { ascending: false })
    .order('updated_at', { ascending: false })

  if (taaPolicyId !== undefined) {
    if (taaPolicyId === null) {
      query = query.is('taa_policy_id', null)
    } else {
      query = query.eq('taa_policy_id', taaPolicyId)
    }
  }

  const { data, error } = await query
  if (error) throw new Error(`[getRebalancingExecutionPlans] ${error.message}`)
  return (data || []) as RebalancingExecutionPlanRow[]
}

export interface SaveRebalancingExecutionPlanInput {
  id?: number | null
  taaPolicyId: number | null
  taaPeriodLabel: string
  planName: string
  memo?: string | null
  setActive?: boolean
  solverMode: 'no_sell' | 'tax_min_full'
  expectedInflowKrw: number
  snapshotTotalEvalKrw: number
  targetDeltas9: Partial<Record<Major9Key, number>>
  targetDeltaOverrides: Partial<Record<Major9Key, number>>
  preCashTransferDeltas: Record<string, number>
  matrixOverrides: Record<string, number>
  solverSummaryJson?: Record<string, unknown> | null
}

export async function saveRebalancingExecutionPlan(
  input: SaveRebalancingExecutionPlanInput
): Promise<RebalancingExecutionPlanRow> {
  const supabase = createAdminClient()
  const planName = String(input.planName || '').trim()
  if (!planName) throw new Error('배정안 이름은 필수입니다.')

  const nowIso = new Date().toISOString()
  const setActive = input.setActive !== false

  if (setActive) {
    let deactivateQuery = supabase
      .from(TABLES.rebalancing_execution_plans)
      .update({ is_active: false, updated_at: nowIso })
      .eq('is_active', true)
    deactivateQuery =
      input.taaPolicyId === null
        ? deactivateQuery.is('taa_policy_id', null)
        : deactivateQuery.eq('taa_policy_id', input.taaPolicyId)
    const { error: deErr } = await deactivateQuery
    if (deErr) throw new Error(`[saveRebalancingExecutionPlan:deactivate] ${deErr.message}`)
  }

  const payload = {
    taa_policy_id: input.taaPolicyId ?? null,
    taa_period_label: String(input.taaPeriodLabel || '').trim(),
    plan_name: planName,
    memo: input.memo?.trim() || null,
    is_active: setActive,
    solver_mode: input.solverMode,
    expected_inflow_krw: Math.round(Number(input.expectedInflowKrw) || 0),
    snapshot_total_eval_krw: Math.round(Number(input.snapshotTotalEvalKrw) || 0),
    target_deltas_9: input.targetDeltas9 || {},
    target_delta_overrides: input.targetDeltaOverrides || {},
    pre_cash_transfer_deltas: input.preCashTransferDeltas || {},
    matrix_overrides: input.matrixOverrides || {},
    solver_summary_json: input.solverSummaryJson ?? null,
    updated_at: nowIso,
  }

  if (input.id) {
    const { data, error } = await supabase
      .from(TABLES.rebalancing_execution_plans)
      .update(payload)
      .eq('id', input.id)
      .select('*')
      .single()
    if (error) throw new Error(`[saveRebalancingExecutionPlan:update] ${error.message}`)
    return data as RebalancingExecutionPlanRow
  }

  const { data, error } = await supabase
    .from(TABLES.rebalancing_execution_plans)
    .insert({ ...payload, created_at: nowIso })
    .select('*')
    .single()
  if (error) throw new Error(`[saveRebalancingExecutionPlan:insert] ${error.message}`)
  return data as RebalancingExecutionPlanRow
}

export async function activateRebalancingExecutionPlan(
  planId: number
): Promise<RebalancingExecutionPlanRow> {
  const supabase = createAdminClient()
  const { data: target, error: tErr } = await supabase
    .from(TABLES.rebalancing_execution_plans)
    .select('*')
    .eq('id', planId)
    .maybeSingle()
  if (tErr) throw new Error(`[activateRebalancingExecutionPlan:lookup] ${tErr.message}`)
  if (!target) throw new Error('활성화할 배정안을 찾을 수 없습니다.')

  const row = target as RebalancingExecutionPlanRow
  const nowIso = new Date().toISOString()

  let deactivateQuery = supabase
    .from(TABLES.rebalancing_execution_plans)
    .update({ is_active: false, updated_at: nowIso })
    .eq('is_active', true)
  deactivateQuery =
    row.taa_policy_id === null
      ? deactivateQuery.is('taa_policy_id', null)
      : deactivateQuery.eq('taa_policy_id', row.taa_policy_id)
  const { error: deErr } = await deactivateQuery
  if (deErr) throw new Error(`[activateRebalancingExecutionPlan:deactivate] ${deErr.message}`)

  const { data: updated, error: upErr } = await supabase
    .from(TABLES.rebalancing_execution_plans)
    .update({ is_active: true, updated_at: nowIso })
    .eq('id', planId)
    .select('*')
    .single()
  if (upErr) throw new Error(`[activateRebalancingExecutionPlan:activate] ${upErr.message}`)
  return updated as RebalancingExecutionPlanRow
}

export async function deleteRebalancingExecutionPlan(planId: number): Promise<boolean> {
  const supabase = createAdminClient()
  const { error } = await supabase
    .from(TABLES.rebalancing_execution_plans)
    .delete()
    .eq('id', planId)
  if (error) throw new Error(`[deleteRebalancingExecutionPlan] ${error.message}`)
  return true
}
