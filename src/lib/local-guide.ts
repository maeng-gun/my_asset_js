import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@/lib/supabase/server'
import { TABLES } from '@/lib/supabase/tables'

const RELATIVE_CATALOG_PARTS = '.agents|skills|portfolio_cio|docs|guide_catalog.json'
const RELATIVE_ALERTS_PARTS = '.agents|skills|portfolio_cio|references|alert_rules.json'
const RELATIVE_PROFILE_PARTS = '.agents|skills|portfolio_cio|references|account_profile.json'
const RELATIVE_TAGS_PARTS = '.agents|skills|portfolio_cio|references|exposure_tags.json'

export interface GuidePromptItem {
  id: string
  title: string
  mode: 'instant' | 'template'
  prompt: string
  placeholder_hint?: string
  cli_hint?: string
}

export interface GuideSubtab {
  id: string
  label: string
  description: string
  prompts: GuidePromptItem[]
}

export interface GuideMenuSection {
  id: string
  order: number
  menu_name: string
  route: string
  icon: string
  summary: string
  cli_commands: string[]
  subtabs: GuideSubtab[]
}

export interface GuideGuardrailItem {
  id: string
  title: string
  description: string
}

export interface GuideSampleAnswer {
  id: string
  title: string
  meta_line: string
  body_lines: string[]
}

export interface GuideTipItem {
  id: string
  title: string
  description: string
}

export interface GuideTroubleshootingItem {
  id: string
  title: string
  solution: string
}

export interface GuideCatalog {
  version: string
  updated_at: string
  title: string
  subtitle: string
  sections: GuideMenuSection[]
  guardrails: GuideGuardrailItem[]
  sample_answers: GuideSampleAnswer[]
  usage_tips: GuideTipItem[]
  troubleshooting: GuideTroubleshootingItem[]
}

export interface LocalAlertRules {
  version?: string
  dc_irp_risky_limit?: {
    warning_pct: number
    critical_pct: number
    hard_limit_pct: number
  }
  tax_limits?: {
    financial_income_warning_krw: number
    financial_income_critical_krw: number
    overseas_capgain_warning_krw: number
    overseas_capgain_critical_krw: number
    year_end_months?: number[]
  }
  liquidity_maturity?: {
    info_days: number
    warning_days: number
  }
  cash_drag?: {
    excess_pp: number
    idle_account_cash_warning_krw: number
  }
  extreme_moves?: {
    drawdown_from_52w_high_pct: number
    unrealized_gain_review_pct: number
  }
}

export interface LegacyMajor7MappingItem {
  key: string
  label: string
  db_col: string | null
  sub_rules: Array<{ 자산군: string; 세부자산군: string; 세부자산군2: string }>
}

export interface LocalAccountTaxMeta {
  spouseExternalPensionInsuranceKrw: number
  taxThresholds: {
    financialIncomeKrw: number
    overseasCapgainDeductionKrw: number
    pensionTaxCreditLimitKrw: number
    pensionTotalAnnualLimitKrw: number
    isaAnnualLimitKrw: number
    isaTotalLimitKrw: number
    childGift10yLimitKrw: number
  }
  major7Mapping: LegacyMajor7MappingItem[]
}

export interface LocalGuidePayload {
  catalog: GuideCatalog
  alertRules: LocalAlertRules | null
  accountTaxMeta: LocalAccountTaxMeta | null
  taggedTickersCount: number
}

function resolveSkillFile(relativeParts: string): string {
  const getCwd: () => string = process['cwd']
  const rootDir = getCwd()
  const segments = relativeParts.split('|')
  return path.resolve(/*turbopackIgnore: true*/ rootDir, ...segments)
}

/**
 * 로컬 전용(Google Drive 정션) guide_catalog.json 경로를 반환합니다.
 * 이 모듈은 서버 컴포넌트 전용이며 민감한 개인 데이터를 코드에 포함하지 않습니다.
 */
export function getLocalGuidePath(): string {
  const override = process.env['LOCAL_CIO_GUIDE_PATH']
  if (override && override.trim()) {
    return override.trim()
  }
  return resolveSkillFile(RELATIVE_CATALOG_PARTS)
}

/**
 * Vercel 클라우드 배포 환경에서는 무조건 false를 반환하고,
 * 로컬 환경이면서 비공개 카탈로그 JSON 파일이 실제 디스크에 존재할 때만 true를 반환합니다.
 */
export function isLocalGuideAvailable(): boolean {
  if (process.env['VERCEL'] || process.env['VERCEL_ENV']) {
    return false
  }
  try {
    const existsCheck: (p: fs.PathLike) => boolean = fs['existsSync']
    return existsCheck(getLocalGuidePath())
  } catch {
    return false
  }
}

function safeReadJson<T>(filePath: string): T | null {
  try {
    const existsCheck: (p: fs.PathLike) => boolean = fs['existsSync']
    if (!existsCheck(filePath)) return null
    const readText = fs['readFileSync']
    const raw = readText(filePath, 'utf-8')
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/**
 * 로컬 전용 CIO 가이드 카탈로그 및 보조 설정(경보 규칙·세무 오프셋·레거시 7대 매핑)을 로드합니다.
 */
export function loadLocalGuidePayload(): LocalGuidePayload | null {
  if (!isLocalGuideAvailable()) {
    return null
  }
  const catalog = safeReadJson<GuideCatalog>(getLocalGuidePath())
  if (!catalog || !Array.isArray(catalog.sections)) {
    return null
  }

  const alertRules = safeReadJson<LocalAlertRules>(resolveSkillFile(RELATIVE_ALERTS_PARTS))
  const rawProfile = safeReadJson<{
    tax_thresholds?: Record<string, number>
    tax_offsets?: Record<string, { external_pension_insurance_krw?: number | null }>
    major_7_mapping?: LegacyMajor7MappingItem[]
  }>(resolveSkillFile(RELATIVE_PROFILE_PARTS))

  const rawTags = safeReadJson<{ tickers?: Record<string, unknown> }>(
    resolveSkillFile(RELATIVE_TAGS_PARTS)
  )

  const spouseExt = Number(
    rawProfile?.tax_offsets?.['배우자']?.external_pension_insurance_krw ?? 0
  )
  const th = rawProfile?.tax_thresholds ?? {}

  const accountTaxMeta: LocalAccountTaxMeta | null = rawProfile
    ? {
        spouseExternalPensionInsuranceKrw: Number.isFinite(spouseExt) ? spouseExt : 0,
        taxThresholds: {
          financialIncomeKrw: Number(th.financial_income_krw ?? 20000000),
          overseasCapgainDeductionKrw: Number(th.overseas_capgain_deduction_krw ?? 2500000),
          pensionTaxCreditLimitKrw: Number(th.pension_tax_credit_limit_krw ?? 9000000),
          pensionTotalAnnualLimitKrw: Number(th.pension_total_annual_limit_krw ?? 18000000),
          isaAnnualLimitKrw: Number(th.isa_annual_limit_krw ?? 20000000),
          isaTotalLimitKrw: Number(th.isa_total_limit_krw ?? 100000000),
          childGift10yLimitKrw: Number(th.child_gift_10y_limit_krw ?? 20000000),
        },
        major7Mapping: Array.isArray(rawProfile.major_7_mapping) ? rawProfile.major_7_mapping : [],
      }
    : null

  return {
    catalog,
    alertRules,
    accountTaxMeta,
    taggedTickersCount: rawTags?.tickers ? Object.keys(rawTags.tickers).length : 0,
  }
}

/**
 * 로컬 JSON 우선 -> Supabase cio_runtime_snapshots('guide_payload') 폴백으로
 * 데스크톱과 Vercel 배포 환경 모두에서 CIO 가이드 페이로드를 로드합니다.
 */
export async function loadGuidePayload(): Promise<LocalGuidePayload | null> {
  const local = loadLocalGuidePayload()
  if (local) return local

  try {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from(TABLES.cio_runtime_snapshots)
      .select('payload')
      .eq('key', 'guide_payload')
      .maybeSingle()

    if (error || !data?.payload) return null
    const payload = data.payload as LocalGuidePayload
    if (!payload?.catalog || !Array.isArray(payload.catalog.sections)) return null
    return payload
  } catch {
    return null
  }
}

/**
 * 로컬 또는 Supabase 스냅샷에 CIO 가이드 데이터가 존재하는지 확인합니다.
 */
export async function isGuideAvailable(): Promise<boolean> {
  if (isLocalGuideAvailable()) return true
  try {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from(TABLES.cio_runtime_snapshots)
      .select('key')
      .eq('key', 'guide_payload')
      .maybeSingle()
    return !error && Boolean(data?.key)
  } catch {
    return false
  }
}
