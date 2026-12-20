import assert from 'node:assert/strict'
import test from 'node:test'
import {
  extractBoundModelOverrides,
  formatQuarterKey,
  getQuarterDateRange,
  getQuarterFromDate,
  getQuarterMidpointDate,
  parseQuarterKey,
  resolveOperationalPoliciesAsOf,
  resolvePoliciesForQuarter,
  shiftQuarter,
} from './policy-resolver'
import { AllocationPolicyRow, AlmConfigRow, Weights9, createZeroWeights9 } from './alm-tpa-types'
import { ParameterSetRow, RefPolicyConfig } from './parameter-types'

const BASE_REF_POLICY: RefPolicyConfig = {
  equityTotalPct: 60,
  dmEmSplitRatio: { dm: 85, em: 15 },
  bondAssetKey: '시장형채권',
}

const ALM_CONFIG: AlmConfigRow = {
  id: 'default',
  birth_year: 1986,
  accumulation_end_age: 55,
  pension_start_age: 60,
  max_tolerable_mdd_pct: 25,
  liabilities: [],
  glide_path: [
    {
      stage: '성장기',
      age_start: 30,
      age_end: 44,
      equity_ref_pct: 70,
      bond_ref_pct: 30,
      annual_step_pct: 0,
    },
    {
      stage: '이행기',
      age_start: 45,
      age_end: 55,
      equity_ref_pct: 55,
      bond_ref_pct: 45,
      annual_step_pct: -2,
    },
  ],
  tax_offsets: {},
  updated_at: '2026-01-01T00:00:00Z',
}

const PARAMETER_SETS: ParameterSetRow[] = [
  {
    id: 10,
    domain: 'REF',
    domain_version: 1,
    version_label: 'REF #1',
    as_of_date: '2026-01-01',
    status: 'archived',
    trigger_source: 'manual_clone',
    base_set_id: null,
    notes: null,
    refresh_report: null,
    approved_at: '2026-01-01T00:00:00Z',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 11,
    domain: 'REF',
    domain_version: 2,
    version_label: 'REF #2',
    as_of_date: '2026-06-01',
    status: 'active',
    trigger_source: 'auto_refresh',
    base_set_id: 10,
    notes: null,
    refresh_report: null,
    approved_at: '2026-06-01T00:00:00Z',
    created_at: '2026-06-01T00:00:00Z',
    updated_at: '2026-06-01T00:00:00Z',
  },
  {
    id: 20,
    domain: 'SAA',
    domain_version: 1,
    version_label: 'SAA #1',
    as_of_date: '2026-01-01',
    status: 'active',
    trigger_source: 'migration_seed',
    base_set_id: null,
    notes: null,
    refresh_report: null,
    approved_at: '2026-01-01T00:00:00Z',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 30,
    domain: 'TAA',
    domain_version: 3,
    version_label: 'TAA #3',
    as_of_date: '2026-07-01',
    status: 'active',
    trigger_source: 'manual_clone',
    base_set_id: null,
    notes: null,
    refresh_report: null,
    approved_at: '2026-07-01T00:00:00Z',
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
  },
]

function makeWeights(eqDm: number, eqEm: number, bond: number): Weights9 {
  const w = createZeroWeights9()
  w.선진국주식 = eqDm
  w.신흥국주식 = eqEm
  w.시장형채권 = bond
  return w
}

function makePolicy(
  partial: Partial<AllocationPolicyRow> & {
    id: number
    policy_type: 'REF' | 'SAA' | 'TAA'
    start_date: string
    end_date: string
    period_label: string
    weights_9: Weights9
  }
): AllocationPolicyRow {
  return {
    effective_date: partial.start_date,
    period_type: partial.policy_type === 'TAA' ? 'quarterly' : 'annual',
    corridor_rule: { max_abs_pct: 5, min_abs_pct: 1, relative_ratio: 0.2 },
    ltcma_inputs: null,
    taa_scorecard: null,
    equity_eq_beta_pct: 60,
    rationale: null,
    is_current: false,
    parameter_set_id: null,
    ...partial,
  }
}

test('1. REF 명시적 연간 정책 vs 미등록 연도 glide_path 폴백 및 hasUnregisteredRef 판정', () => {
  const policies: AllocationPolicyRow[] = [
    makePolicy({
      id: 1,
      policy_type: 'REF',
      start_date: '2026-01-01',
      end_date: '2026-12-31',
      period_label: '2026',
      weights_9: makeWeights(59.5, 10.5, 30),
      parameter_set_id: 10,
    }),
    makePolicy({
      id: 2,
      policy_type: 'SAA',
      start_date: '2026-01-01',
      end_date: '2026-12-31',
      period_label: '2026',
      weights_9: makeWeights(50, 10, 40),
      parameter_set_id: 20,
    }),
    makePolicy({
      id: 3,
      policy_type: 'TAA',
      start_date: '2026-07-01',
      end_date: '2026-12-31',
      period_label: '2026H2',
      weights_9: makeWeights(52, 8, 40),
      parameter_set_id: 30,
    }),
  ]

  const summary2026 = resolveOperationalPoliciesAsOf('2026-12-17', {
    policies,
    almConfig: ALM_CONFIG,
    refPolicy: BASE_REF_POLICY,
    parameterSets: PARAMETER_SETS,
  })
  assert.equal(summary2026.hasUnregisteredRef, false)
  assert.equal(summary2026.hasUnregisteredSaa, false)
  assert.equal(summary2026.hasUnregisteredTaa, false)
  assert.equal(summary2026.ref.source, 'explicit')
  assert.equal(summary2026.ref.parameterSetId, 10)
  assert.equal(summary2026.ref.modelLabel, 'REF #1')

  // 2027 has no explicit REF policy -> glide_path fallback, hasUnregisteredRef = true
  const summary2027 = resolveOperationalPoliciesAsOf('2027-02-15', {
    policies,
    almConfig: ALM_CONFIG,
    refPolicy: BASE_REF_POLICY,
    parameterSets: PARAMETER_SETS,
  })
  assert.equal(summary2027.hasUnregisteredRef, true)
  assert.equal(summary2027.ref.source, 'glide_path')
  assert.equal(summary2027.ref.parameterSetId, 11) // falls back to active REF set
  assert.equal(summary2027.hasUnregisteredSaa, true)
  assert.equal(summary2027.hasUnregisteredTaa, true)
})

test('2. extractBoundModelOverrides 도메인별 parameterSetId 추출', () => {
  const policies: AllocationPolicyRow[] = [
    makePolicy({
      id: 1,
      policy_type: 'REF',
      start_date: '2026-01-01',
      end_date: '2026-12-31',
      period_label: '2026',
      weights_9: makeWeights(59.5, 10.5, 30),
      parameter_set_id: 10,
    }),
    makePolicy({
      id: 2,
      policy_type: 'SAA',
      start_date: '2026-01-01',
      end_date: '2026-12-31',
      period_label: '2026',
      weights_9: makeWeights(50, 10, 40),
      parameter_set_id: 20,
    }),
    makePolicy({
      id: 3,
      policy_type: 'TAA',
      start_date: '2026-10-01',
      end_date: '2026-12-31',
      period_label: '2026Q4',
      weights_9: makeWeights(52, 8, 40),
      parameter_set_id: 30,
    }),
  ]

  const resolved = resolvePoliciesForQuarter(2026, 4, {
    policies,
    almConfig: ALM_CONFIG,
    refPolicy: BASE_REF_POLICY,
    parameterSets: PARAMETER_SETS,
  })
  assert.deepEqual(extractBoundModelOverrides(resolved), {
    REF: 10,
    SAA: 20,
    TAA: 30,
  })
  assert.deepEqual(extractBoundModelOverrides(null), {})
})

test('3. 분기 유틸(shiftQuarter, getQuarterMidpointDate, getQuarterDateRange, resolvePoliciesForQuarter) 검증', () => {
  assert.equal(formatQuarterKey({ year: 2026, quarter: 4 }), '2026Q4')
  assert.deepEqual(parseQuarterKey('2026q1'), { year: 2026, quarter: 1 })
  assert.equal(parseQuarterKey('2026Q5'), null)
  assert.deepEqual(getQuarterFromDate('2026-12-17'), { year: 2026, quarter: 4 })
  assert.deepEqual(getQuarterFromDate('2026-01-01'), { year: 2026, quarter: 1 })

  // Q1 -> -1 => prev year Q4, Q4 -> +1 => next year Q1
  assert.deepEqual(shiftQuarter({ year: 2026, quarter: 1 }, -1), { year: 2025, quarter: 4 })
  assert.deepEqual(shiftQuarter({ year: 2026, quarter: 4 }, 1), { year: 2027, quarter: 1 })
  assert.deepEqual(shiftQuarter({ year: 2026, quarter: 2 }, -6), { year: 2024, quarter: 4 })

  assert.equal(getQuarterMidpointDate(2026, 1), '2026-02-15')
  assert.equal(getQuarterMidpointDate(2026, 2), '2026-05-15')
  assert.equal(getQuarterMidpointDate(2026, 3), '2026-08-15')
  assert.equal(getQuarterMidpointDate(2026, 4), '2026-11-15')

  assert.deepEqual(getQuarterDateRange(2024, 1), {
    startDate: '2024-01-01',
    endDate: '2024-03-31',
  })
  assert.deepEqual(getQuarterDateRange(2026, 2), {
    startDate: '2026-04-01',
    endDate: '2026-06-30',
  })
  assert.deepEqual(getQuarterDateRange(2026, 4), {
    startDate: '2026-10-01',
    endDate: '2026-12-31',
  })

  const policies: AllocationPolicyRow[] = [
    makePolicy({
      id: 1,
      policy_type: 'TAA',
      start_date: '2026-01-01',
      end_date: '2026-06-30',
      period_label: '2026H1',
      weights_9: makeWeights(50, 10, 40),
      parameter_set_id: 30,
    }),
    makePolicy({
      id: 2,
      policy_type: 'TAA',
      start_date: '2026-07-01',
      end_date: '2026-12-31',
      period_label: '2026H2',
      weights_9: makeWeights(54, 6, 40),
      parameter_set_id: 30,
    }),
  ]

  const q2 = resolvePoliciesForQuarter(2026, 2, {
    policies,
    almConfig: ALM_CONFIG,
    refPolicy: BASE_REF_POLICY,
    parameterSets: PARAMETER_SETS,
  })
  assert.equal(q2.taa.periodLabel, '2026H1')

  const q3 = resolvePoliciesForQuarter(2026, 3, {
    policies,
    almConfig: ALM_CONFIG,
    refPolicy: BASE_REF_POLICY,
    parameterSets: PARAMETER_SETS,
  })
  assert.equal(q3.taa.periodLabel, '2026H2')
})
