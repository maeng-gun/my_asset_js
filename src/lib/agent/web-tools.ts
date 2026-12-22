import type { SupabaseClient } from '@supabase/supabase-js'
import YahooFinance from 'yahoo-finance2'
import * as cheerio from 'cheerio'
import { format, subYears } from 'date-fns'
import { TABLES } from '@/lib/supabase/tables'
import { calculateBeta, calculateReturns } from '@/lib/engine/stats-helpers'
import type { OutputEnvelope } from './types'

const yahooFinance = new YahooFinance()

export interface GeminiFunctionDeclaration {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export const WEB_AGENT_TOOL_DECLARATIONS: GeminiFunctionDeclaration[] = [
  {
    name: 'get_portfolio_overview',
    description:
      'Supabase latest_portfolio_summary에서 총 평가금액, 손익, 수익률, 1일 변동, 계좌별/자산군별 비중, 상위 보유종목을 조회합니다.',
    parameters: {
      type: 'OBJECT',
      properties: {
        top_n: {
          type: 'INTEGER',
          description: '상위 보유종목 반환 개수 (기본 20, 최대 60)',
        },
        account_filter: {
          type: 'STRING',
          description: '특정 계좌명으로 필터링 (선택)',
        },
      },
    },
  },
  {
    name: 'get_allocation_and_alm',
    description:
      '현행 SAA/TAA 자산배분 정책, ALM 설정, 생애주기 현금흐름 스케줄, 부채 목록, 리밸런싱 실행 계획, 활성 파라미터 세트를 조회합니다.',
    parameters: {
      type: 'OBJECT',
      properties: {
        include_parameter_values: {
          type: 'BOOLEAN',
          description: '활성 파라미터 세트의 상세 값 포함 여부 (기본 false)',
        },
      },
    },
  },
  {
    name: 'get_risk_and_tags',
    description:
      '15개 직교 리스크 팩터(risk_factors), 종목별 전략 보조 태그(asset_strategy_tags), 팩터 비중(asset_factor_weights), 분류 변경 예약 이력(asset_classification_history), 최신 경보 스냅샷(alerts_summary)을 조회합니다.',
    parameters: {
      type: 'OBJECT',
      properties: {
        ticker_code: {
          type: 'STRING',
          description: '특정 종목코드로 태그/팩터/이력 필터링 (선택)',
        },
      },
    },
  },
  {
    name: 'research_product_for_tags',
    description:
      '특정 종목코드/종목명에 대해 DB 기존 메타·전략태그·SCD2 분류 예약 이력, Yahoo Finance 시세/메타 및 KRW 환산 Ref DM:EM 합성주식 대비 OLS β_eq, 국내 ETF인 경우 네이버 금융 요약 정보를 조회합니다.',
    parameters: {
      type: 'OBJECT',
      properties: {
        ticker_code: {
          type: 'STRING',
          description: '조회할 종목코드 (예: 367380, QQQ, 005930)',
        },
        asset_name: {
          type: 'STRING',
          description: '종목명 (선택)',
        },
      },
      required: ['ticker_code'],
    },
  },
  {
    name: 'build_strategy_tag_draft',
    description:
      '검증된 전략 보조 태그 및 15개 직교 리스크 팩터 MECE 100% 추천 결과를 [운용기록 > 투자종목 관리] 편집기 자동 채우기용 버튼(OutputEnvelope)으로 발행합니다. DB에는 직접 저장하지 않습니다.',
    parameters: {
      type: 'OBJECT',
      properties: {
        ticker_code: { type: 'STRING', description: '종목코드' },
        asset_name: { type: 'STRING', description: '종목명' },
        strategy_role: {
          type: 'STRING',
          description: "전략 역할: 'core' | 'satellite' | 'cash'",
        },
        economic_currency: {
          type: 'STRING',
          description: "실질 경제 통화: 'KRW' | 'USD' | 'JPY' | 'VND' | 'HKD_CNY' | 'EUR' | 'HEDGED'",
        },
        is_pension_safe_override: {
          type: 'BOOLEAN',
          description: 'DC/IRP 70% 안전자산 특례 적격 여부',
        },
        equity_beta_override: {
          type: 'NUMBER',
          description: '추천 KRW β_eq (소수 2자리)',
        },
        factor_weights: {
          type: 'ARRAY',
          description: '합계가 정확히 100%인 15개 직교 리스크 팩터 비중 목록',
          items: {
            type: 'OBJECT',
            properties: {
              factor_code: { type: 'STRING' },
              weight_pct: { type: 'NUMBER' },
              rationale: { type: 'STRING' },
            },
            required: ['factor_code', 'weight_pct'],
          },
        },
        research_sources: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: '참고 출처 URL 또는 자료명',
        },
        summary_note: {
          type: 'STRING',
          description: '추천 근거 한 줄 요약',
        },
      },
      required: ['ticker_code', 'asset_name', 'strategy_role', 'economic_currency', 'factor_weights'],
    },
  },
]

function toNum(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

async function fetchNaverEtfSummary(code: string): Promise<Record<string, unknown> | null> {
  if (!/^[0-9A-Za-z]{6}$/.test(code)) return null
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 5000)
  try {
    const resp = await fetch(`https://finance.naver.com/item/main.naver?code=${encodeURIComponent(code)}`, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      },
      signal: ctrl.signal,
    })
    if (!resp.ok) return null
    const buf = await resp.arrayBuffer()
    const html = new TextDecoder('euc-kr').decode(buf)
    const $ = cheerio.load(html)
    const title = $('.wrap_company h2 a').first().text().trim()
    const summaryLines: string[] = []
    $('table.tbl_type1 tr, #tab_con1 table tr').each((_, tr) => {
      const th = $(tr).find('th').first().text().replace(/\s+/g, ' ').trim()
      const td = $(tr).find('td').first().text().replace(/\s+/g, ' ').trim()
      if (th && td && /기초지수|펀드보수|자산운용사|상장일|시가총액|순자산|NAV|추종|구성/i.test(th)) {
        summaryLines.push(`${th}: ${td}`)
      }
    })
    const holdings: string[] = []
    $('table.tb_type1_etf tr, .section.etf_asset table tr').each((_, tr) => {
      const cols = $(tr)
        .find('td')
        .map((__, td) => $(td).text().replace(/\s+/g, ' ').trim())
        .get()
        .filter(Boolean)
      if (cols.length >= 2 && holdings.length < 10) {
        holdings.push(cols.slice(0, 3).join(' | '))
      }
    })
    if (!title && summaryLines.length === 0 && holdings.length === 0) return null
    return {
      source_url: `https://finance.naver.com/item/main.naver?code=${code}`,
      title: title || null,
      info: summaryLines.slice(0, 12),
      top_holdings: holdings.slice(0, 10),
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function computeKrwCompositeBeta(tickerRaw: string): Promise<{
  symbol: string | null
  beta_monthly: number | null
  monthly_obs: number
  beta_weekly: number | null
  weekly_obs: number
  currency: string | null
  short_name: string | null
  long_name: string | null
  quote_type: string | null
  exchange: string | null
  note: string
}> {
  const clean = tickerRaw.trim().toUpperCase()
  const candidates = /^\d{6}$/.test(clean)
    ? [`${clean}.KS`, `${clean}.KQ`]
    : /^[0-9A-Z]{6}$/.test(clean) && /[A-Z]/.test(clean)
    ? [`${clean}.KS`, `${clean}.KQ`, clean]
    : [clean]

  let chosenSymbol: string | null = null
  let quoteInfo: Record<string, unknown> | null = null

  for (const sym of candidates) {
    try {
      const q = (await yahooFinance.quote(sym)) as Record<string, unknown> | null
      if (q && (q.regularMarketPrice || q.shortName || q.longName)) {
        chosenSymbol = sym
        quoteInfo = q
        break
      }
    } catch {
      // try next suffix
    }
  }

  if (!chosenSymbol) {
    return {
      symbol: null,
      beta_monthly: null,
      monthly_obs: 0,
      beta_weekly: null,
      weekly_obs: 0,
      currency: null,
      short_name: null,
      long_name: null,
      quote_type: null,
      exchange: null,
      note: 'Yahoo Finance에서 종목 시세를 찾지 못했습니다 (만기보유/공모펀드/신규상장 등). 구조적 β_eq 추정 필요.',
    }
  }

  const end = format(new Date(), 'yyyy-MM-dd')
  const start3y = format(subYears(new Date(), 3), 'yyyy-MM-dd')
  const start1y = format(subYears(new Date(), 1), 'yyyy-MM-dd')
  const tickerCurrency = String(quoteInfo?.currency || 'KRW').toUpperCase()

  const toCloseMap = (rows: Array<Record<string, unknown>>) => {
    const map = new Map<string, number>()
    for (const r of rows) {
      const dt = r.date instanceof Date ? format(r.date, 'yyyy-MM-dd') : null
      const px = toNum(r.adjClose ?? r.close)
      if (dt && px > 0) map.set(dt, px)
    }
    return map
  }

  const calcSeriesBeta = (
    targetMap: Map<string, number>,
    bmMap: Map<string, number>,
    fxMap: Map<string, number>,
    isTargetUsd: boolean
  ): { beta: number | null; obs: number } => {
    const dates = Array.from(targetMap.keys())
      .filter((d) => bmMap.has(d) && (fxMap.size === 0 || fxMap.has(d)))
      .sort()
    if (dates.length < 13) return { beta: null, obs: Math.max(0, dates.length - 1) }

    const tPrices: number[] = []
    const bPrices: number[] = []
    for (const d of dates) {
      const fx = fxMap.get(d) ?? 1
      tPrices.push((targetMap.get(d) || 0) * (isTargetUsd ? fx : 1))
      bPrices.push((bmMap.get(d) || 0) * fx) // ACWI is USD -> convert to KRW
    }
    const tRet = calculateReturns(tPrices)
    const bRet = calculateReturns(bPrices)
    const beta = calculateBeta(tRet, bRet)
    return {
      beta: Number.isFinite(beta) ? round2(beta) : null,
      obs: tRet.length,
    }
  }

  try {
    const [tMonthly, acwiMonthly, fxMonthly, tWeekly, acwiWeekly, fxWeekly] = await Promise.all([
      (yahooFinance.historical(chosenSymbol, { period1: start3y, period2: end, interval: '1mo' }) as Promise<Array<Record<string, unknown>>>).catch(() => []),
      (yahooFinance.historical('ACWI', { period1: start3y, period2: end, interval: '1mo' }) as Promise<Array<Record<string, unknown>>>).catch(() => []),
      (yahooFinance.historical('KRW=X', { period1: start3y, period2: end, interval: '1mo' }) as Promise<Array<Record<string, unknown>>>).catch(() => []),
      (yahooFinance.historical(chosenSymbol, { period1: start1y, period2: end, interval: '1wk' }) as Promise<Array<Record<string, unknown>>>).catch(() => []),
      (yahooFinance.historical('ACWI', { period1: start1y, period2: end, interval: '1wk' }) as Promise<Array<Record<string, unknown>>>).catch(() => []),
      (yahooFinance.historical('KRW=X', { period1: start1y, period2: end, interval: '1wk' }) as Promise<Array<Record<string, unknown>>>).catch(() => []),
    ])

    const isUsd = tickerCurrency === 'USD'
    const monthly = calcSeriesBeta(toCloseMap(tMonthly), toCloseMap(acwiMonthly), toCloseMap(fxMonthly), isUsd)
    const weekly = calcSeriesBeta(toCloseMap(tWeekly), toCloseMap(acwiWeekly), toCloseMap(fxWeekly), isUsd)

    return {
      symbol: chosenSymbol,
      beta_monthly: monthly.obs >= 24 ? monthly.beta : monthly.beta,
      monthly_obs: monthly.obs,
      beta_weekly: weekly.obs >= 12 ? weekly.beta : weekly.beta,
      weekly_obs: weekly.obs,
      currency: tickerCurrency,
      short_name: quoteInfo?.shortName ? String(quoteInfo.shortName) : null,
      long_name: quoteInfo?.longName ? String(quoteInfo.longName) : null,
      quote_type: quoteInfo?.quoteType ? String(quoteInfo.quoteType) : null,
      exchange: quoteInfo?.exchange ? String(quoteInfo.exchange) : null,
      note: 'Ref BM 프록시: ACWI(KRW 환산) 대비 OLS β_eq. 월간 관측치 ≥ 24개월 우선, 부족 시 주간 ≥ 12주 참고.',
    }
  } catch {
    return {
      symbol: chosenSymbol,
      beta_monthly: null,
      monthly_obs: 0,
      beta_weekly: null,
      weekly_obs: 0,
      currency: tickerCurrency,
      short_name: quoteInfo?.shortName ? String(quoteInfo.shortName) : null,
      long_name: quoteInfo?.longName ? String(quoteInfo.longName) : null,
      quote_type: quoteInfo?.quoteType ? String(quoteInfo.quoteType) : null,
      exchange: quoteInfo?.exchange ? String(quoteInfo.exchange) : null,
      note: 'OLS β_eq 계산 중 오류가 발생했습니다.',
    }
  }
}

export async function executeWebAgentTool(
  name: string,
  args: Record<string, unknown>,
  supabase: SupabaseClient,
  envelopesOut: OutputEnvelope[]
): Promise<Record<string, unknown>> {
  try {
    if (name === 'get_portfolio_overview') {
      const topN = Math.min(Math.max(Number(args.top_n) || 20, 5), 60)
      const accountFilter = typeof args.account_filter === 'string' ? args.account_filter.trim() : ''
      const { data: summary, error } = await supabase
        .from(TABLES.latest_portfolio_summary)
        .select('*')
        .eq('id', 'latest')
        .maybeSingle()

      if (error || !summary) {
        return { ok: false, error: error?.message || 'latest_portfolio_summary 조회 실패' }
      }

      const rawHoldings = Array.isArray(summary.t_comm2) ? (summary.t_comm2 as Array<Record<string, unknown>>) : []
      const filteredHoldings = rawHoldings
        .filter((h) => toNum(h.평가금액) > 0 && (!accountFilter || String(h.계좌 || '').includes(accountFilter)))
        .sort((a, b) => toNum(b.평가금액) - toNum(a.평가금액))
        .slice(0, topN)
        .map((h) => ({
          계좌: h.계좌,
          종목코드: h.종목코드,
          상품명: h.상품명 || h.종목명,
          자산군: h.자산군,
          세부자산군: h.세부자산군,
          세부자산군2: h.세부자산군2,
          통화: h.통화,
          평가금액: Math.round(toNum(h.평가금액)),
          비중: h.비중,
          손익: Math.round(toNum(h.총손익 ?? h.손익)),
          수익률: h.수익률 ?? h.총수익률,
        }))

      return {
        ok: true,
        기준일: summary.기준일,
        updated_at: summary.updated_at,
        total_profit: Array.isArray(summary.total_profit) ? summary.total_profit.slice(-3) : summary.total_profit,
        profit_variation: summary.profit_variation,
        account_allocation: summary.account_allocation,
        t_allo: summary.t_allo,
        t_comm1: summary.t_comm1,
        holdings_top: filteredHoldings,
      }
    }

    if (name === 'get_allocation_and_alm') {
      const includeParams = Boolean(args.include_parameter_values)
      const [policiesRes, almRes, schedRes, liabRes, plansRes, setsRes] = await Promise.all([
        supabase.from(TABLES.allocation_policies).select('*').order('effective_from', { ascending: false }).limit(20),
        supabase.from(TABLES.alm_config).select('*').limit(1).maybeSingle(),
        supabase.from(TABLES.alm_cashflow_schedules).select('*').order('start_date', { ascending: true }).limit(100),
        supabase.from(TABLES.liabilities).select('*').limit(50),
        supabase.from(TABLES.rebalancing_execution_plans).select('*').order('updated_at', { ascending: false }).limit(10),
        supabase.from(TABLES.parameter_sets).select('*').order('id', { ascending: false }).limit(20),
      ])

      let activeParamValues: unknown[] | undefined
      if (includeParams && Array.isArray(setsRes.data)) {
        const activeIds = setsRes.data.filter((s) => s.status === 'active').map((s) => s.id)
        if (activeIds.length > 0) {
          const pv = await supabase
            .from(TABLES.parameter_values)
            .select('set_id,param_group,param_key,value_json')
            .in('set_id', activeIds)
            .limit(200)
          activeParamValues = pv.data || []
        }
      }

      return {
        ok: true,
        allocation_policies: policiesRes.data || [],
        alm_config: almRes.data || null,
        alm_cashflow_schedules: schedRes.data || [],
        liabilities: liabRes.data || [],
        rebalancing_execution_plans: plansRes.data || [],
        parameter_sets: setsRes.data || [],
        ...(includeParams ? { active_parameter_values: activeParamValues || [] } : {}),
      }
    }

    if (name === 'get_risk_and_tags') {
      const ticker = typeof args.ticker_code === 'string' ? args.ticker_code.trim() : ''
      const rfQuery = supabase.from(TABLES.risk_factors).select('*').order('sort_order', { ascending: true })
      const tagQuery = ticker
        ? supabase.from(TABLES.asset_strategy_tags).select('*').eq('ticker_code', ticker)
        : supabase.from(TABLES.asset_strategy_tags).select('*').limit(200)
      const fwQuery = ticker
        ? supabase.from(TABLES.asset_factor_weights).select('*').eq('ticker_code', ticker)
        : supabase.from(TABLES.asset_factor_weights).select('*').limit(400)
      const histQuery = ticker
        ? supabase.from(TABLES.asset_classification_history).select('*').eq('ticker_code', ticker).order('effective_from', { ascending: true })
        : supabase.from(TABLES.asset_classification_history).select('*').order('effective_from', { ascending: false }).limit(50)

      const [rfRes, tagRes, fwRes, histRes, alertRes] = await Promise.all([
        rfQuery,
        tagQuery,
        fwQuery,
        histQuery,
        supabase.from(TABLES.cio_runtime_snapshots).select('payload,updated_at').eq('key', 'alerts_summary').maybeSingle(),
      ])

      return {
        ok: true,
        risk_factors: rfRes.data || [],
        asset_strategy_tags: tagRes.data || [],
        asset_factor_weights: fwRes.data || [],
        asset_classification_history: histRes.data || [],
        alerts_summary: alertRes.data?.payload || null,
        alerts_updated_at: alertRes.data?.updated_at || null,
      }
    }

    if (name === 'research_product_for_tags') {
      const tickerCode = String(args.ticker_code || '').trim()
      if (!tickerCode) return { ok: false, error: 'ticker_code가 필요합니다.' }

      const [assetsRes, tagRes, fwRes, histRes, rfRes, yahooBeta, naverInfo] = await Promise.all([
        supabase.from(TABLES.assets).select('계좌,종목코드,상품명,종목명,자산군,세부자산군,세부자산군2,통화').eq('종목코드', tickerCode).limit(10),
        supabase.from(TABLES.asset_strategy_tags).select('*').eq('ticker_code', tickerCode).maybeSingle(),
        supabase.from(TABLES.asset_factor_weights).select('*').eq('ticker_code', tickerCode),
        supabase.from(TABLES.asset_classification_history).select('*').eq('ticker_code', tickerCode).order('effective_from', { ascending: true }),
        supabase.from(TABLES.risk_factors).select('factor_code,display_name,pillar_code,cap_pct,description').eq('is_active', true).order('sort_order', { ascending: true }),
        computeKrwCompositeBeta(tickerCode),
        fetchNaverEtfSummary(tickerCode),
      ])

      return {
        ok: true,
        ticker_code: tickerCode,
        requested_name: args.asset_name || null,
        db_assets: assetsRes.data || [],
        existing_tag: tagRes.data || null,
        existing_factor_weights: fwRes.data || [],
        classification_history: histRes.data || [],
        active_risk_factors: rfRes.data || [],
        market_beta: yahooBeta,
        naver_etf_info: naverInfo,
      }
    }

    if (name === 'build_strategy_tag_draft') {
      const tickerCode = String(args.ticker_code || '').trim()
      const assetName = String(args.asset_name || tickerCode).trim()
      const strategyRole = String(args.strategy_role || '').trim().toLowerCase()
      const economicCurrency = String(args.economic_currency || 'KRW').trim().toUpperCase()
      const isPensionSafeOverride = Boolean(args.is_pension_safe_override)
      const betaRaw = args.equity_beta_override
      const equityBetaOverride =
        betaRaw === null || betaRaw === undefined || betaRaw === ''
          ? null
          : Number.isFinite(Number(betaRaw))
          ? round2(Number(betaRaw))
          : null

      if (!tickerCode) {
        return { ok: false, error: 'ticker_code가 비어 있습니다.' }
      }
      if (!['core', 'satellite', 'cash'].includes(strategyRole)) {
        return { ok: false, error: `유효하지 않은 strategy_role: ${strategyRole} (core | satellite | cash)` }
      }

      const { data: validFactors } = await supabase
        .from(TABLES.risk_factors)
        .select('factor_code')
        .eq('is_active', true)

      const validCodes = new Set((validFactors || []).map((f) => String(f.factor_code)))
      const rawWeights = Array.isArray(args.factor_weights)
        ? (args.factor_weights as Array<Record<string, unknown>>)
        : []

      const cleaned: Array<{ factor_code: string; weight_pct: number; rationale: string | null }> = []
      const invalidCodes: string[] = []
      for (const fw of rawWeights) {
        const code = String(fw.factor_code || '').trim()
        const w = toNum(fw.weight_pct)
        if (w <= 0) continue
        if (validCodes.size > 0 && !validCodes.has(code)) {
          invalidCodes.push(code)
          continue
        }
        cleaned.push({
          factor_code: code,
          weight_pct: round2(w),
          rationale: fw.rationale ? String(fw.rationale).trim() : null,
        })
      }

      if (invalidCodes.length > 0) {
        return {
          ok: false,
          error: `유효하지 않은 factor_code 포함: ${invalidCodes.join(', ')}. active_risk_factors 목록 내 코드만 사용하세요.`,
        }
      }

      const sumPct = round2(cleaned.reduce((acc, item) => acc + item.weight_pct, 0))
      if (cleaned.length === 0 || Math.abs(sumPct - 100) > 0.05) {
        return {
          ok: false,
          error: `factor_weights 합계가 정확히 100%여야 합니다 (현재 ${sumPct}%). 다시 조정해 호출하세요.`,
        }
      }

      // Normalize tiny rounding residual (<= 0.05) onto largest factor
      if (sumPct !== 100 && cleaned.length > 0) {
        let maxIdx = 0
        for (let i = 1; i < cleaned.length; i++) {
          if (cleaned[i].weight_pct > cleaned[maxIdx].weight_pct) maxIdx = i
        }
        cleaned[maxIdx].weight_pct = round2(cleaned[maxIdx].weight_pct + (100 - sumPct))
      }

      const payload = {
        ticker_code: tickerCode,
        asset_name: assetName,
        strategy_role: strategyRole,
        economic_currency: economicCurrency,
        is_pension_safe_override: isPensionSafeOverride,
        equity_beta_override: equityBetaOverride,
        source_type: 'agent_research',
        factor_weights: cleaned,
        research_sources: Array.isArray(args.research_sources)
          ? args.research_sources.map((s) => String(s))
          : [],
        summary_note: args.summary_note ? String(args.summary_note) : null,
      }

      const envelope: OutputEnvelope = {
        command: 'cio_build_tag_draft',
        meta: { source: 'web_gemini_helium_medium', ticker_code: tickerCode },
        charts: [],
        deeplinks: [
          {
            label: '운용기록 > 투자종목 관리 열기',
            route: '/trading',
            tab: 'asset',
          },
        ],
        draft_actions: [
          {
            type: 'asset_strategy_tag_draft',
            preview_only: true,
            storage_key: 'myasset_strategy_tag_draft_v1',
            label: '편집기에 전략 태그 초안 채우기 (DB 미저장)',
            payload,
          },
        ],
      }

      envelopesOut.push(envelope)
      return { ok: true, draft_emitted: true, payload }
    }

    return { ok: false, error: `지원하지 않는 도구: ${name}` }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, error: message }
  }
}
