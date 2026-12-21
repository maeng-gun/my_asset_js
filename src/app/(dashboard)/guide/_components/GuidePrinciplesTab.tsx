'use client'

import React from 'react'
import { Card, CardBody, CardHeader } from '@/components/ui/card'
import {
  AlmConfigRow,
  RiskFactorRow,
  normalizeMaturityBufferPolicy,
} from '@/lib/engine/alm-tpa-types'
import { AllocationParameterBundle } from '@/lib/engine/parameter-types'
import type { GuideCatalog, LocalAlertRules } from '@/lib/local-guide'

export function GuidePrinciplesTab({
  catalog,
  activeBundle,
  almConfig,
  riskFactors,
  alertRules,
}: {
  catalog: GuideCatalog
  activeBundle: AllocationParameterBundle | null
  almConfig: AlmConfigRow | null
  riskFactors: RiskFactorRow[]
  alertRules: LocalAlertRules | null
}) {
  const cor = activeBundle?.corridorRule
  const gr = activeBundle?.guardrails
  const refEq = activeBundle?.refPolicy.equityTotalPct ?? 75
  const matPolicy = normalizeMaturityBufferPolicy(almConfig?.maturity_buffer_policy)
  const cappedFactors = riskFactors.filter((r) => r.cap_pct !== null)
  const capMin =
    cappedFactors.length > 0 ? Math.min(...cappedFactors.map((r) => Number(r.cap_pct))) : 10
  const capMax =
    cappedFactors.length > 0 ? Math.max(...cappedFactors.map((r) => Number(r.cap_pct))) : 25

  const thresholdRows = [
    {
      area: '9대 비례밴드 이탈 (표준)',
      value: cor
        ? `TAA 비중 × ${Math.round(cor.relative_ratio * 100)}% (하한 ±${cor.min_abs_pct}%p ~ 상한 ±${cor.max_abs_pct}%p)`
        : 'TAA 대비 비례밴드 적용',
    },
    {
      area: 'TPA 리스크 가드레일 (β_eq · 하드캡)',
      value: gr
        ? `BM 기준 + 실제 상품가중 β_eq(ACTUAL_BETA_EQ_BAND_BREACH) 이중 점검 (${refEq}%±${gr.taaBetaTolPct}%p) · Satellite ≤ ${gr.satelliteMaxPct}% · 개별주 ≤ ${gr.individualStockTotalMaxPct}% (단일 ${gr.singleStockMaxPct}%) · TE ≤ ${gr.teWarnPct}%`
        : 'active_bundle 기준 BM·실제 상품가중 β_eq(ACTUAL_BETA_EQ_BAND_BREACH) 이중 점검 적용',
    },
    {
      area: '2-Tier 15개 직교 리스크 팩터 상한',
      value: `${riskFactors.length}개 활성 팩터 중 ${cappedFactors.length}개 상한 적용 (개별 Cap ${capMin}~${capMax}%, 초과 시 Warning / +3%p 초과 Critical)`,
    },
    {
      area: '0층 ALM LDI Carve-out 부채매칭',
      value: `${matPolicy.ramp_start_months}개월 전 선형 점증 → ${matPolicy.full_lock_months}개월 전 100% 락인 (${matPolicy.carve_out_enabled ? 'Carve-out 활성' : '비활성'})`,
    },
    {
      area: 'DC/IRP 위험자산 규제 한도',
      value: alertRules?.dc_irp_risky_limit
        ? `Warning ${alertRules.dc_irp_risky_limit.warning_pct}% / Critical ${alertRules.dc_irp_risky_limit.critical_pct}% / 법정 한도 ${alertRules.dc_irp_risky_limit.hard_limit_pct}%`
        : '65% / 68% / 70%',
    },
    {
      area: '인별 금융소득 · 해외양도세 임계치',
      value: alertRules?.tax_limits
        ? `금융소득 ${(alertRules.tax_limits.financial_income_warning_krw / 10000).toLocaleString()}만/${(alertRules.tax_limits.financial_income_critical_krw / 10000).toLocaleString()}만 | 해외양도 ${(alertRules.tax_limits.overseas_capgain_warning_krw / 10000).toLocaleString()}만/${(alertRules.tax_limits.overseas_capgain_critical_krw / 10000).toLocaleString()}만`
        : '금융소득 1,500만/1,800만 | 해외양도 200만/250만',
    },
    {
      area: '만기 도래 · 현금과다 · 급등락',
      value: `만기 D-${alertRules?.liquidity_maturity?.info_days ?? 30}/D-${alertRules?.liquidity_maturity?.warning_days ?? 7} | 현금과다 TAA +${alertRules?.cash_drag?.excess_pp ?? 3}%p | 손실 ${alertRules?.extreme_moves?.drawdown_from_52w_high_pct ?? -15}% / 수익 +${alertRules?.extreme_moves?.unrealized_gain_review_pct ?? 30}%`,
    },
  ]

  return (
    <div className="space-y-6">
      {/* 1. 4대 엄격 가드레일 */}
      <Card>
        <CardHeader className="py-4 px-5">
          <h2 className="text-base font-bold text-slate-100">
            1. CIO 4대 엄격 가드레일 (Core Persona 헌법)
          </h2>
        </CardHeader>
        <CardBody className="p-4 grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {catalog.guardrails.map((g) => (
            <div
              key={g.id}
              className="rounded-xl border border-slate-800 bg-slate-950/65 p-4 space-y-1.5"
            >
              <h3 className="text-sm font-bold text-emerald-300">{g.title}</h3>
              <p className="text-xs text-slate-300 leading-relaxed">{g.description}</p>
            </div>
          ))}
        </CardBody>
      </Card>

      {/* 2. 실시간 선제 경보 임계치 통합표 */}
      <Card>
        <CardHeader className="py-4 px-5">
          <h2 className="text-base font-bold text-slate-100">
            2. 실시간 선제 경보 임계치 (Supabase SSOT + alert_rules.json)
          </h2>
        </CardHeader>
        <CardBody className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="bg-slate-950/80 text-slate-400 border-b border-slate-800">
                  <th className="py-2.5 px-4 font-semibold w-64">경보 영역</th>
                  <th className="py-2.5 px-4 font-semibold">현재 적용 임계치</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {thresholdRows.map((row) => (
                  <tr key={row.area} className="hover:bg-slate-800/30 transition">
                    <td className="py-2.5 px-4 font-semibold text-slate-200">{row.area}</td>
                    <td className="py-2.5 px-4 text-slate-300">{row.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardBody>
      </Card>

      {/* 3. 답변 포맷 미리보기 */}
      <Card>
        <CardHeader className="py-4 px-5">
          <h2 className="text-base font-bold text-slate-100">
            3. 실제 CIO 답변 포맷 미리보기 (BLUF + Fact / Estimate / Opinion)
          </h2>
        </CardHeader>
        <CardBody className="p-4 space-y-3">
          {catalog.sample_answers.map((sa, idx) => (
            <details
              key={sa.id}
              open={idx === 0}
              className="rounded-xl border border-slate-800 bg-slate-950/65 p-4"
            >
              <summary className="cursor-pointer text-xs sm:text-sm font-bold text-sky-300">
                {sa.title}
              </summary>
              <div className="mt-3 p-3.5 rounded-lg bg-slate-900/90 border border-slate-800 space-y-1.5 text-xs">
                <p className="text-slate-400 font-mono">{sa.meta_line}</p>
                {sa.body_lines.map((line, i) => (
                  <p key={i} className="text-slate-200 leading-relaxed">
                    {line}
                  </p>
                ))}
              </div>
            </details>
          ))}
        </CardBody>
      </Card>

      {/* 4. 활용 팁 & 트러블슈팅 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="py-4 px-5">
            <h2 className="text-base font-bold text-slate-100">4. 데스크탑 CIO 활용 팁</h2>
          </CardHeader>
          <CardBody className="p-4 space-y-3">
            {catalog.usage_tips.map((tip) => (
              <div
                key={tip.id}
                className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-1"
              >
                <h3 className="text-xs font-bold text-emerald-300">{tip.title}</h3>
                <p className="text-xs text-slate-300 leading-relaxed">{tip.description}</p>
              </div>
            ))}
          </CardBody>
        </Card>

        <Card>
          <CardHeader className="py-4 px-5">
            <h2 className="text-base font-bold text-slate-100">5. 자주 묻는 문제 (트러블슈팅)</h2>
          </CardHeader>
          <CardBody className="p-4 space-y-3">
            {catalog.troubleshooting.map((ts) => (
              <div
                key={ts.id}
                className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-1"
              >
                <h3 className="text-xs font-bold text-amber-300">{ts.title}</h3>
                <p className="text-xs text-slate-300 leading-relaxed">{ts.solution}</p>
              </div>
            ))}
          </CardBody>
        </Card>
      </div>
    </div>
  )
}
