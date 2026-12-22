'use client'

import { useMemo } from 'react'
import { useLiabilityUiStore } from '@/lib/stores/navigation-state'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Card, CardBody, CardHeader } from '@/components/ui/card'
import {
  LiabilityTransactionRow,
  LiabilityTxType,
  LiabilityWithSummary,
} from '@/lib/engine/alm-tpa-types'
import { formatKRW } from '@/lib/utils'
import { toast } from 'sonner'
import { format } from 'date-fns'
import { Edit2, Landmark, PlusCircle, RotateCcw, Trash2 } from 'lucide-react'

const TX_TYPE_LABELS: Record<LiabilityTxType, string> = {
  drawdown: '차입 / 설정',
  repayment: '원금 상환',
  interest: '이자 지급',
}

export default function LiabilityManager() {
  const queryClient = useQueryClient()
  const [liabUi, setLiabUi] = useLiabilityUiStore()

  // 부채 종목 폼 상태 (sessionStorage 유지)
  const editLiabilityId = liabUi.editLiabilityId
  const setEditLiabilityId = (v: number | null) => setLiabUi({ editLiabilityId: v })
  const liabTitle = liabUi.liabTitle
  const setLiabTitle = (v: string) => setLiabUi({ liabTitle: v })
  const liabLender = liabUi.liabLender
  const setLiabLender = (v: string) => setLiabUi({ liabLender: v })
  const liabMaturityDate = liabUi.liabMaturityDate
  const setLiabMaturityDate = (v: string) => setLiabUi({ liabMaturityDate: v })
  const liabNote = liabUi.liabNote
  const setLiabNote = (v: string) => setLiabUi({ liabNote: v })

  // 부채 거래 폼 상태 (sessionStorage 유지)
  const editTxId = liabUi.editTxId
  const setEditTxId = (v: number | null) => setLiabUi({ editTxId: v })
  const txLiabilityId = liabUi.txLiabilityId
  const setTxLiabilityId = (v: number | '') => setLiabUi({ txLiabilityId: v })
  const txDate = liabUi.txDate
  const setTxDate = (v: string) => setLiabUi({ txDate: v })
  const txType = liabUi.txType as LiabilityTxType
  const setTxType = (v: LiabilityTxType) => setLiabUi({ txType: v })
  const txAmount = liabUi.txAmount
  const setTxAmount = (v: number) => setLiabUi({ txAmount: v })
  const txNote = liabUi.txNote
  const setTxNote = (v: string) => setLiabUi({ txNote: v })
  const filterLiabilityId = liabUi.filterLiabilityId
  const setFilterLiabilityId = (v: string) => setLiabUi({ filterLiabilityId: v })

  const { data: liabRes, isLoading: isLiabLoading } = useQuery({
    queryKey: ['liabilities'],
    queryFn: async () => {
      const res = await fetch('/api/liabilities')
      if (!res.ok) throw new Error('부채 목록 조회 실패')
      return (await res.json()) as {
        liabilities: LiabilityWithSummary[]
        totalDebtKrw: number
        totalInterestPaidKrw: number
      }
    },
  })

  const { data: txRes, isLoading: isTxLoading } = useQuery({
    queryKey: ['liability-transactions', filterLiabilityId],
    queryFn: async () => {
      const url =
        filterLiabilityId === 'ALL'
          ? '/api/liabilities/transactions'
          : `/api/liabilities/transactions?liabilityId=${filterLiabilityId}`
      const res = await fetch(url)
      if (!res.ok) throw new Error('부채 거래내역 조회 실패')
      return (await res.json()) as { transactions: LiabilityTransactionRow[] }
    },
  })

  const liabilities = liabRes?.liabilities ?? []
  const transactions = txRes?.transactions ?? []

  const liabMap = useMemo(() => {
    const m = new Map<number, LiabilityWithSummary>()
    for (const l of liabilities) m.set(l.id, l)
    return m
  }, [liabilities])

  const selectedLiability =
    txLiabilityId !== '' ? liabMap.get(Number(txLiabilityId)) : undefined

  const isOverRepayment =
    txType === 'repayment' &&
    selectedLiability !== undefined &&
    txAmount > selectedLiability.current_principal_krw &&
    editTxId === null

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ['liabilities'] })
    queryClient.invalidateQueries({ queryKey: ['liability-transactions'] })
    queryClient.invalidateQueries({ queryKey: ['alm-cashflow-schedules'] })
    queryClient.invalidateQueries({ queryKey: ['liquidity-analytics'] })
  }

  const resetLiabForm = () => {
    setEditLiabilityId(null)
    setLiabTitle('')
    setLiabLender('')
    setLiabMaturityDate('')
    setLiabNote('')
  }

  const resetTxForm = () => {
    setEditTxId(null)
    setTxDate(format(new Date(), 'yyyy-MM-dd'))
    setTxType('drawdown')
    setTxAmount(0)
    setTxNote('')
  }

  const saveLiabilityMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        id: editLiabilityId,
        scope: 'master',
        title: liabTitle.trim(),
        lender: liabLender.trim() || null,
        maturity_date: liabMaturityDate || null,
        note: liabNote.trim() || null,
      }
      const res = await fetch('/api/liabilities', {
        method: editLiabilityId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const json = await res.json()
      if (!res.ok || !json.success) {
        throw new Error(json.error || '부채 종목 저장 실패')
      }
      return json
    },
    onSuccess: () => {
      toast.success(editLiabilityId ? '부채 종목이 수정되었습니다.' : '부채 종목이 등록되었습니다.')
      resetLiabForm()
      invalidateAll()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const deleteLiabilityMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`/api/liabilities?id=${id}`, { method: 'DELETE' })
      const json = await res.json()
      if (!res.ok || !json.success) throw new Error(json.error || '삭제 실패')
    },
    onSuccess: () => {
      toast.success('부채 종목이 삭제되었습니다.')
      invalidateAll()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const saveTxMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        id: editTxId,
        liability_id: Number(txLiabilityId),
        tx_date: txDate,
        tx_type: txType,
        amount_krw: Math.round(Number(txAmount) || 0),
        note: txNote.trim() || null,
      }
      const res = await fetch('/api/liabilities/transactions', {
        method: editTxId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const json = await res.json()
      if (!res.ok || !json.success) throw new Error(json.error || '부채 거래 저장 실패')
      return json
    },
    onSuccess: () => {
      toast.success(editTxId ? '부채 거래가 수정되었습니다.' : '부채 거래가 등록되었습니다.')
      resetTxForm()
      invalidateAll()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const deleteTxMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`/api/liabilities/transactions?id=${id}`, {
        method: 'DELETE',
      })
      const json = await res.json()
      if (!res.ok || !json.success) throw new Error(json.error || '거래 삭제 실패')
    },
    onSuccess: () => {
      toast.success('부채 거래가 삭제되었습니다.')
      invalidateAll()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const totalDrawdown = liabilities.reduce((s, l) => s + l.total_drawdown_krw, 0)
  const totalRepayment = liabilities.reduce((s, l) => s + l.total_repayment_krw, 0)

  return (
    <div className="space-y-6">
      {/* 상단 요약 KPI */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardBody className="p-4">
            <div className="text-xs text-slate-400">총 잔여 부채원금</div>
            <div className="text-lg font-bold font-mono text-rose-400 mt-1">
              {formatKRW(liabRes?.totalDebtKrw ?? 0)}
            </div>
          </CardBody>
        </Card>
        <Card>
          <CardBody className="p-4">
            <div className="text-xs text-slate-400">누적 차입원금</div>
            <div className="text-lg font-bold font-mono text-slate-100 mt-1">
              {formatKRW(totalDrawdown)}
            </div>
          </CardBody>
        </Card>
        <Card>
          <CardBody className="p-4">
            <div className="text-xs text-slate-400">누적 상환원금</div>
            <div className="text-lg font-bold font-mono text-emerald-400 mt-1">
              {formatKRW(totalRepayment)}
            </div>
          </CardBody>
        </Card>
        <Card>
          <CardBody className="p-4">
            <div className="text-xs text-slate-400">누적 이자지급액</div>
            <div className="text-lg font-bold font-mono text-amber-400 mt-1">
              {formatKRW(liabRes?.totalInterestPaidKrw ?? 0)}
            </div>
          </CardBody>
        </Card>
      </div>

      {/* 1. 부채 종목 마스터 관리 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4">
          <Card>
            <CardHeader
              title={editLiabilityId ? '부채 종목 수정' : '신규 부채 종목 등록'}
              subtitle="자산 원장(assets_daily)과 완전히 독립된 부채 마스터"
              action={
                editLiabilityId && (
                  <button
                    onClick={resetLiabForm}
                    className="text-xs text-slate-400 hover:text-slate-200 flex items-center gap-1"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> 취소
                  </button>
                )
              }
            />
            <CardBody className="space-y-3 text-xs">
              <div>
                <label className="text-slate-400 block mb-1">부채 종목명 *</label>
                <input
                  type="text"
                  value={liabTitle}
                  onChange={(e) => setLiabTitle(e.target.value)}
                  placeholder="예: 부모님 차입 투자자금"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-slate-200"
                />
              </div>
              <div>
                <label className="text-slate-400 block mb-1">채권자 / 금융기관</label>
                <input
                  type="text"
                  value={liabLender}
                  onChange={(e) => setLiabLender(e.target.value)}
                  placeholder="예: 부모님, 우리은행 등"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-slate-200"
                />
              </div>
              <div>
                <label className="text-slate-400 block mb-1">만기일자 (무만기 시 비움)</label>
                <input
                  type="date"
                  value={liabMaturityDate}
                  onChange={(e) => setLiabMaturityDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-slate-200"
                />
              </div>
              <div>
                <label className="text-slate-400 block mb-1">메모</label>
                <input
                  type="text"
                  value={liabNote}
                  onChange={(e) => setLiabNote(e.target.value)}
                  placeholder="차입 조건 등"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-slate-200"
                />
              </div>
              <button
                onClick={() => saveLiabilityMutation.mutate()}
                disabled={!liabTitle.trim() || saveLiabilityMutation.isPending}
                className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold flex items-center justify-center gap-1.5 transition"
              >
                <Landmark className="w-4 h-4" />
                {editLiabilityId ? '종목 수정 저장' : '부채 종목 등록'}
              </button>
            </CardBody>
          </Card>
        </div>

        <div className="lg:col-span-8">
          <Card>
            <CardHeader
              title="등록된 부채 종목 목록"
              subtitle="이율·이자출금계좌 등 미래 추정 속성은 [ALM/유동성]에서 관리됩니다"
            />
            <CardBody className="p-0 overflow-auto">
              <table className="w-full text-xs sm:text-sm text-left border-collapse">
                <thead>
                  <tr className="bg-slate-900 text-slate-400 border-b border-slate-800">
                    <th className="py-3 px-4">종목명</th>
                    <th className="py-3 px-3">채권자</th>
                    <th className="py-3 px-3">만기일</th>
                    <th className="py-3 px-3 text-right">잔여원금</th>
                    <th className="py-3 px-3 text-right">누적이자</th>
                    <th className="py-3 px-3 text-center">상태</th>
                    <th className="py-3 px-3 text-right">관리</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {isLiabLoading ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-500">
                        불러오는 중...
                      </td>
                    </tr>
                  ) : liabilities.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-500">
                        등록된 부채 종목이 없습니다. 좌측 폼에서 먼저 부채 종목을 등록하세요.
                      </td>
                    </tr>
                  ) : (
                    liabilities.map((l) => (
                      <tr key={l.id} className="hover:bg-slate-800/40">
                        <td className="py-2.5 px-4 font-medium text-slate-100">
                          <div>{l.title}</div>
                          {l.note && (
                            <div className="text-[11px] text-slate-500">{l.note}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-slate-300">{l.lender || '-'}</td>
                        <td className="py-2.5 px-3 font-mono text-slate-400">
                          {l.maturity_date || '무만기'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-rose-400">
                          {formatKRW(l.current_principal_krw)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-amber-400">
                          {formatKRW(l.total_interest_paid_krw)}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                              l.status === 'active'
                                ? 'bg-rose-500/20 text-rose-300'
                                : 'bg-slate-700/60 text-slate-400'
                            }`}
                          >
                            {l.status === 'active' ? '조달중' : '완제'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right space-x-1 whitespace-nowrap">
                          <button
                            onClick={() => {
                              setEditLiabilityId(l.id)
                              setLiabTitle(l.title)
                              setLiabLender(l.lender || '')
                              setLiabMaturityDate(l.maturity_date || '')
                              setLiabNote(l.note || '')
                            }}
                            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-sky-400"
                            title="수정"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => {
                              if (confirm(`'${l.title}' 부채 종목을 삭제하시겠습니까?`)) {
                                deleteLiabilityMutation.mutate(l.id)
                              }
                            }}
                            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-rose-400"
                            title="삭제"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </CardBody>
          </Card>
        </div>
      </div>

      {/* 2. 부채 거래원장 입력 및 조회 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4">
          <Card>
            <CardHeader
              title={editTxId ? '부채 거래 수정' : '부채 거래 입력'}
              subtitle="차입/상환 입력 시 ALM 이자·만기 스케줄이 자동 동기화됩니다"
              action={
                editTxId && (
                  <button
                    onClick={resetTxForm}
                    className="text-xs text-slate-400 hover:text-slate-200 flex items-center gap-1"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> 취소
                  </button>
                )
              }
            />
            <CardBody className="space-y-3 text-xs">
              <div>
                <label className="text-slate-400 block mb-1">부채 종목 *</label>
                <select
                  value={txLiabilityId}
                  onChange={(e) =>
                    setTxLiabilityId(e.target.value ? Number(e.target.value) : '')
                  }
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-slate-200"
                >
                  <option value="">종목 선택</option>
                  {liabilities.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.title} (잔여: {formatKRW(l.current_principal_krw)})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-slate-400 block mb-1">거래일자 *</label>
                  <input
                    type="date"
                    value={txDate}
                    onChange={(e) => setTxDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-slate-200"
                  />
                </div>
                <div>
                  <label className="text-slate-400 block mb-1">거래유형 *</label>
                  <select
                    value={txType}
                    onChange={(e) => setTxType(e.target.value as LiabilityTxType)}
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-slate-200"
                  >
                    <option value="drawdown">차입 / 설정</option>
                    <option value="repayment">원금 상환</option>
                    <option value="interest">이자 지급</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="text-slate-400 block mb-1">금액 (원) *</label>
                <input
                  type="number"
                  min={1}
                  value={txAmount || ''}
                  onChange={(e) => setTxAmount(Number(e.target.value) || 0)}
                  placeholder="예: 50000000"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-slate-200 font-mono"
                />
                {isOverRepayment && (
                  <p className="mt-1 text-rose-400 text-[11px]">
                    상환액이 현재 잔여원금({formatKRW(selectedLiability!.current_principal_krw)})을 초과합니다.
                  </p>
                )}
              </div>
              <div>
                <label className="text-slate-400 block mb-1">메모</label>
                <input
                  type="text"
                  value={txNote}
                  onChange={(e) => setTxNote(e.target.value)}
                  placeholder="예: 1차 차입금, 연말 이자 지급 등"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-slate-200"
                />
              </div>
              <button
                onClick={() => saveTxMutation.mutate()}
                disabled={
                  !txLiabilityId ||
                  !txDate ||
                  txAmount <= 0 ||
                  isOverRepayment ||
                  saveTxMutation.isPending
                }
                className="w-full py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-semibold flex items-center justify-center gap-1.5 transition"
              >
                <PlusCircle className="w-4 h-4" />
                {editTxId ? '부채 거래 수정 저장' : '부채 거래 등록'}
              </button>
            </CardBody>
          </Card>
        </div>

        <div className="lg:col-span-8">
          <Card>
            <CardHeader
              title="부채 거래원장 내역"
              subtitle="과거 연도 차입/상환 및 이자지급 이력은 [손익현황] 순자산수익률 계산에 반영됩니다"
              action={
                <select
                  value={filterLiabilityId}
                  onChange={(e) => setFilterLiabilityId(e.target.value)}
                  className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-300"
                >
                  <option value="ALL">전체 종목</option>
                  {liabilities.map((l) => (
                    <option key={l.id} value={String(l.id)}>
                      {l.title}
                    </option>
                  ))}
                </select>
              }
            />
            <CardBody className="p-0 overflow-auto max-h-[520px]">
              <table className="w-full text-xs sm:text-sm text-left border-collapse">
                <thead className="sticky top-0 z-10">
                  <tr className="bg-slate-900 text-slate-400 border-b border-slate-800">
                    <th className="py-3 px-4">거래일자</th>
                    <th className="py-3 px-3">부채 종목</th>
                    <th className="py-3 px-3">유형</th>
                    <th className="py-3 px-3 text-right">금액</th>
                    <th className="py-3 px-3">메모</th>
                    <th className="py-3 px-3 text-right">관리</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {isTxLoading ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">
                        불러오는 중...
                      </td>
                    </tr>
                  ) : transactions.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">
                        부채 거래내역이 없습니다.
                      </td>
                    </tr>
                  ) : (
                    transactions.map((tx) => {
                      const l = liabMap.get(tx.liability_id)
                      const typeBadgeClass =
                        tx.tx_type === 'drawdown'
                          ? 'bg-rose-500/20 text-rose-300'
                          : tx.tx_type === 'repayment'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-amber-500/20 text-amber-300'
                      return (
                        <tr key={tx.id} className="hover:bg-slate-800/40">
                          <td className="py-2.5 px-4 font-mono text-slate-300">
                            {tx.tx_date}
                          </td>
                          <td className="py-2.5 px-3 font-medium text-slate-100">
                            {l?.title ?? `#${tx.liability_id}`}
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${typeBadgeClass}`}
                            >
                              {TX_TYPE_LABELS[tx.tx_type]}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-slate-100">
                            {formatKRW(tx.amount_krw)}
                          </td>
                          <td className="py-2.5 px-3 text-slate-400">{tx.note || '-'}</td>
                          <td className="py-2.5 px-3 text-right space-x-1 whitespace-nowrap">
                            <button
                              onClick={() => {
                                setEditTxId(tx.id)
                                setTxLiabilityId(tx.liability_id)
                                setTxDate(tx.tx_date.slice(0, 10))
                                setTxType(tx.tx_type)
                                setTxAmount(tx.amount_krw)
                                setTxNote(tx.note || '')
                              }}
                              className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-sky-400"
                              title="수정"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => {
                                if (confirm('이 부채 거래내역을 삭제하시겠습니까?')) {
                                  deleteTxMutation.mutate(tx.id)
                                }
                              }}
                              className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-rose-400"
                              title="삭제"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  )
}
