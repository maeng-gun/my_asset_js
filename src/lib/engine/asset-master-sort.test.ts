import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createAssetMasterOrderComparator,
  createGroupOrderComparator,
  type GroupOrderEntry,
} from './valuation'

test('createAssetMasterOrderComparator follows groupsMaster order and falls back to CLASS*_ORDER', () => {
  const groupsMaster: GroupOrderEntry[] = [
    { 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '크레딧' },
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스' },
    { 자산군: '주식', 세부자산군: '국내', 세부자산군2: '종목' },
  ]

  const rows = [
    { 행번호: 1, 자산군: '현금성', 세부자산군: '현금', 세부자산군2: '원화', 통화: '원화', 계좌: '한투', 상품명: '원화예수금' },
    { 행번호: 2, 자산군: '주식', 세부자산군: '국내', 세부자산군2: '종목', 통화: '원화', 계좌: '한투', 상품명: '삼성전자' },
    { 행번호: 3, 자산군: '채권', 세부자산군: '만기보유', 세부자산군2: '크레딧', 통화: '원화', 계좌: '한투', 상품명: '회사채A' },
    { 행번호: 4, 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 통화: '원화', 계좌: '한투', 상품명: 'S&P500' },
    { 행번호: 5, 자산군: '대체자산', 세부자산군: '실물자산', 세부자산군2: '귀금속', 통화: '원화', 계좌: '금현물', 상품명: '금현물' },
  ]

  const sorted = [...rows].sort(createAssetMasterOrderComparator(groupsMaster))
  assert.deepEqual(
    sorted.map((r) => r.상품명),
    ['회사채A', 'S&P500', '삼성전자', '금현물', '원화예수금']
  )
})

test('createAssetMasterOrderComparator sorts by currency order (원화 -> 달러 -> 엔화 -> 기타) and ignores 평가금액', () => {
  const rows = [
    { 행번호: 1, 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 통화: '유로', 계좌: '한투', 상품명: 'EUR상품', 평가금액: 999999999 },
    { 행번호: 2, 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 통화: '엔화', 계좌: '한투', 상품명: 'JPY상품', 평가금액: 500000000 },
    { 행번호: 3, 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 통화: '달러', 계좌: '한투', 상품명: 'USD상품', 평가금액: 200000000 },
    { 행번호: 4, 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 통화: '원화', 계좌: '한투', 상품명: 'KRW상품', 평가금액: 0 },
    { 행번호: 5, 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 통화: '기타', 계좌: '한투', 상품명: 'ETC상품', 평가금액: 1000000000 },
  ]

  const sorted = [...rows].sort(createAssetMasterOrderComparator())
  assert.deepEqual(
    sorted.map((r) => r.통화),
    ['원화', '달러', '엔화', '기타', '유로']
  )
})

test('createAssetMasterOrderComparator tie-breaks by ACCOUNT_ORDER, name (ko), then 행번호 desc', () => {
  const rows = [
    { 행번호: 10, 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 통화: '원화', 계좌: '한투ISA', 상품명: 'ACE미국' },
    { 행번호: 11, 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 통화: '원화', 계좌: '한투', 상품명: 'TIGER미국' },
    { 행번호: 12, 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 통화: '원화', 계좌: '한투', 상품명: 'ACE미국' },
    { 행번호: 25, 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 통화: '원화', 계좌: '한투', 상품명: 'ACE미국' },
    { 행번호: 15, 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 통화: '원화', 계좌: '미등록계좌B', 상품명: '상품' },
    { 행번호: 16, 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 통화: '원화', 계좌: '미등록계좌A', 상품명: '상품' },
  ]

  const sorted = [...rows].sort(createAssetMasterOrderComparator())
  assert.deepEqual(
    sorted.map((r) => r.행번호),
    [25, 12, 11, 10, 16, 15]
  )
})

test('createGroupOrderComparator keeps existing 평가금액 desc behavior unchanged', () => {
  const groupsMaster: GroupOrderEntry[] = [
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스' },
  ]
  const rows = [
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 평가금액: 100, 계좌: '한투', 상품명: 'A' },
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 평가금액: 500, 계좌: '엔투IRP', 상품명: 'B' },
    { 자산군: '주식', 세부자산군: '선진국', 세부자산군2: '인덱스', 평가금액: 300, 계좌: '한투', 상품명: 'C' },
  ]

  const sorted = [...rows].sort(createGroupOrderComparator(groupsMaster))
  assert.deepEqual(
    sorted.map((r) => r.상품명),
    ['B', 'C', 'A']
  )
})
