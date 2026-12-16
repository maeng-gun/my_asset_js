'use client'

import React, { useMemo } from 'react'
import { Card, CardBody, CardHeader } from '@/components/ui/card'
import {
  FACTOR_PILLAR_META,
  FactorPillarCode,
  MAJOR_9_ASSETS,
  RiskFactorRow,
  Weights9,
} from '@/lib/engine/alm-tpa-types'
import { AllocationParameterBundle } from '@/lib/engine/parameter-types'
import { computeProportionalCorridor } from '@/lib/engine/saa-taa-optimizer'
import { ACCOUNT_ORDER } from '@/lib/engine/types'
import type { LocalAccountTaxMeta } from '@/lib/local-guide'

const WRAPPER_LABELS: Record<string, string> = {
  general: '일반(과세)',
  gold_tax_free: '금현물(비과세)',
  isa: '중개형 ISA',
  pension_savings: '연금저축',
  dc: '퇴직연금(DC)',
  irp: '개인형IRP',
  child_general: '자녀일반(증여)',
}

const PILLAR_ORDER: FactorPillarCode[] = [
  'tech_innovation',
  'cyclical_economy',
  'defensive_income',
  'inflation_commodities',
  'rates_credit_cash',
]

export function GuideIpsReferenceTab({
  activeBundle,
  saaWeights,
  taaWeights,
  saaLabel,
  taaLabel,
  riskFactors,
  accountTaxMeta,
}: {
  activeBundle: AllocationParameterBundle | null
  saaWeights: Weights9 | null
  taaWeights: Weights9 | null
  saaLabel: string | null
  taaLabel: string | null
  riskFactors: RiskFactorRow[]
  accountTaxMeta: LocalAccountTaxMeta | null
}) {
  const orderedAccounts = useMemo(() => {
    const rules = activeBundle?.accountIpsRules || {}
    const orderIdx = new Map(ACCOUNT_ORDER.map((a, i) => [a, i]))
    return Object.values(rules).sort(
      (a, b) => (orderIdx.get(a.account) ?? 99) - (orderIdx.get(b.account) ?? 99)
    )
  }, [activeBundle?.accountIpsRules])

  const nonPenSet = useMemo(
    () => new Set(activeBundle?.nonPensionMortgageAccounts ?? []),
    [activeBundle?.nonPensionMortgageAccounts]
  )

  const groupedFactors = useMemo(() => {
    const map = new Map<FactorPillarCode, RiskFactorRow[]>()
    for (const p of PILLAR_ORDER) map.set(p, [])
    for (const rf of riskFactors) {
      const arr = map.get(rf.pillar_code) || []
      arr.push(rf)
      map.set(rf.pillar_code, arr)
    }
    return PILLAR_ORDER.map((code) => ({
      code,
      meta: FACTOR_PILLAR_META[code],
      items: (map.get(code) || []).sort((a, b) => a.sort_order - b.sort_order),
    })).filter((g) => g.items.length > 0)
  }, [riskFactors])

  const safeCodes = activeBundle?.solver.pensionSafeCodes ?? []
  const spouseOffsetMan = accountTaxMeta
    ? Math.round(accountTaxMeta.spouseExternalPensionInsuranceKrw / 10000)
    : 360

  return (
    <div className="space-y-6">
      {/* 1. 실시간 11계좌 Q5 IPS 헌법 */}
      <Card>
        <CardHeader className="py-4 px-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-slate-100">
                1. 내 11개 계좌 Q5 IPS 헌법 (Supabase 실시간 SSOT)
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                운용 제약은 <code>COMMON &gt; account_ips</code> · 비연금 적격계좌는 <code>categories(ass_account)</code>에서 실시간 조회합니다.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold">
                LDI 비연금 버퍼: {Array.from(nonPenSet).join(' · ') || '-'}
              </span>
            </div>
          </div>
        </CardHeader>
        <CardBody className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="bg-slate-950/80 text-slate-400 border-b border-slate-800">
                  <th className="py-2.5 px-4 font-semibold">계좌명</th>
                  <th className="py-2.5 px-3 font-semibold">명의</th>
                  <th className="py-2.5 px-3 font-semibold">세제유형</th>
                  <th className="py-2.5 px-3 font-semibold">LDI 버퍼</th>
                  <th className="py-2.5 px-3 font-semibold">핵심 IPS 제약 · 허용 자산군</th>
                  <th className="py-2.5 px-4 font-semibold">운용 역할</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {orderedAccounts.map((rule) => {
                  const isLdiBuffer = nonPenSet.has(rule.account) || Boolean(rule.includeInMaturityDebtBuffer)
                  const constraints: string[] = []
                  if (rule.isHub) constraints.push('중앙 자금 허브')
                  if (rule.exclusiveMajor9 === '귀금속') constraints.push('귀금속(금현물) 독점')
                  if (rule.fxOnly) constraints.push('외화(USD·JPY)+원화예수금/RP')
                  if (rule.riskyAssetLimit !== null) {
                    constraints.push(`위험자산 ${Math.round(rule.riskyAssetLimit * 100)}% 한도`)
                  }
                  if (!rule.allowIndividualStock) constraints.push('개별주 불가')
                  if (!rule.allowNewContribution) constraints.push('추가납입 불가')
                  else if (rule.fundedFromHub) constraints.push(`${rule.fundedFromHub} 허브 이체`)
                  if (!rule.withdrawalAllowed) constraints.push('중도인출 제한')

                  return (
                    <tr key={rule.account} className="hover:bg-slate-800/30 transition">
                      <td className="py-2.5 px-4 font-bold text-slate-100 whitespace-nowrap">
                        {rule.account}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-200 text-[11px]">
                          {rule.owner}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                        {WRAPPER_LABELS[rule.taxWrapper] || rule.taxWrapper}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {isLdiBuffer ? (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[11px] font-semibold">
                            포함
                          </span>
                        ) : (
                          <span className="text-slate-500 text-[11px]">제외</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-slate-300">
                        <div>{constraints.join(' · ') || '-'}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          허용: {rule.allowedMajor9.join(', ')}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-slate-400">{rule.role}</td>
                    </tr>
                  )
                })}
                {orderedAccounts.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-slate-500">
                      활성 파라미터 세트에서 계좌 IPS 정보를 불러오는 중입니다...
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="px-4 py-3 border-t border-slate-800/80 text-xs text-slate-400 flex flex-wrap gap-x-4 gap-y-1">
            <span>
              <strong className="text-slate-200">DC/IRP 70% 안전자산 분기 코드:</strong>{' '}
              <code>{safeCodes.join(', ') || '-'}</code>
            </span>
            <span>
              <strong className="text-slate-200">배우자 외부 연금저축보험 오프셋:</strong> 연{' '}
              <code>{spouseOffsetMan.toLocaleString()}만원</code> 자동 차감
            </span>
          </div>
        </CardBody>
      </Card>

      {/* 2. 실시간 9대 전략자산군 기준표 */}
      <Card>
        <CardHeader className="py-4 px-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-slate-100">
                2. 9대 전략자산군 기준표 (TPA 표준)
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Ref DM:EM 합성주식 대비 β_eq 및 현행 기간 정책(SAA {saaLabel || '-'} · TAA {taaLabel || '-'})
              </p>
            </div>
          </div>
        </CardHeader>
        <CardBody className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="bg-slate-950/80 text-slate-400 border-b border-slate-800">
                  <th className="py-2.5 px-4 font-semibold">9대 전략자산군</th>
                  <th className="py-2.5 px-3 font-semibold text-right">β_eq</th>
                  <th className="py-2.5 px-3 font-semibold text-right">장기 SAA</th>
                  <th className="py-2.5 px-3 font-semibold text-right">현행 TAA</th>
                  <th className="py-2.5 px-3 font-semibold text-right">비례밴드</th>
                  <th className="py-2.5 px-4 font-semibold">대표 BM 티커</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {MAJOR_9_ASSETS.map((asset) => {
                  const k = asset.key
                  const betaVal = activeBundle?.betaEqMap[k] ?? 0
                  const saaVal = saaWeights?.[k] ?? activeBundle?.refWeights[k] ?? 0
                  const taaVal = taaWeights?.[k] ?? saaVal
                  const band = activeBundle
                    ? computeProportionalCorridor(taaVal, activeBundle.corridorRule)
                    : 0
                  const bmTicker = activeBundle?.benchmarks[k]?.primaryTicker || '-'
                  return (
                    <tr key={k} className="hover:bg-slate-800/30 transition">
                      <td className="py-2.5 px-4 font-semibold text-slate-100 flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: asset.color }}
                        />
                        {asset.label}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-slate-300">
                        {betaVal.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-slate-300">
                        {saaVal.toFixed(1)}%
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-300">
                        {taaVal.toFixed(1)}%
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-slate-300">
                        ±{band.toFixed(2)}%p
                      </td>
                      <td className="py-2.5 px-4 font-mono text-sky-300">{bmTicker}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </CardBody>
      </Card>

      {/* 3. 실시간 2-Tier 15개 직교 리스크 팩터 */}
      <Card>
        <CardHeader className="py-4 px-5">
          <h2 className="text-base font-bold text-slate-100">
            3. 2-Tier 리스크 팩터 기준표 (5대 매크로 필라 × 15개 직교 팩터)
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            보유 종목별 MECE 100% Look-Through 비중(<code>asset_factor_weights</code>)을 합산해 아래 개별 팩터 상한(<code>cap_pct</code>)을 감시합니다.
          </p>
        </CardHeader>
        <CardBody className="p-4 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {groupedFactors.map((group) => (
              <div
                key={group.code}
                className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-2.5"
              >
                <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                  <span className="text-xs font-bold text-slate-100">
                    {group.meta.label}
                  </span>
                  <span className="text-[11px] text-slate-400">{group.items.length}개 팩터</span>
                </div>
                <div className="space-y-2">
                  {group.items.map((rf) => (
                    <div key={rf.factor_code} className="text-xs space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: rf.color_hex || '#64748b' }}
                          />
                          {rf.display_name}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                            rf.cap_pct !== null
                              ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {rf.cap_pct !== null ? `상한 ${rf.cap_pct}%` : '모니터링 전용'}
                        </span>
                      </div>
                      {rf.description && (
                        <p className="text-[11px] text-slate-400 pl-3.5">{rf.description}</p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {accountTaxMeta && accountTaxMeta.major7Mapping.length > 0 && (
            <details className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
              <summary className="cursor-pointer text-xs font-bold text-sky-300">
                레거시 7대 전략자산군 매핑 (하위 호환 allo_table 6컬럼 기준)
              </summary>
              <div className="overflow-x-auto mt-3">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2 px-3">7대 전략자산군</th>
                      <th className="py-2 px-3">allo_table 컬럼</th>
                      <th className="py-2 px-3">포함되는 원장 3단계 리프</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {accountTaxMeta.major7Mapping.map((m) => (
                      <tr key={m.key}>
                        <td className="py-2 px-3 font-semibold text-slate-200">{m.label}</td>
                        <td className="py-2 px-3 font-mono text-slate-400">
                          {m.db_col || '100 - 6개합계'}
                        </td>
                        <td className="py-2 px-3 text-slate-400">
                          {m.sub_rules
                            .map((s) => `${s.자산군}>${s.세부자산군}>${s.세부자산군2}`)
                            .join(', ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </CardBody>
      </Card>
    </div>
  )
}
