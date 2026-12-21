---
name: product-research
description: 국내·해외 ETF, 공모펀드, 개별주식의 추종지수·보수·구성비중·ISIN·KRW 월간/주간 Ref 합성주식 대비 OLS β_eq를 고속 수집·심층 리서치하고, 투자종목 관리용 전략 보조 태그 및 15개 리스크 팩터 MECE 100% 초안 버튼을 생성하는 범용 상품 리서치 스킬
---

# Product Research Skill (`product_research`)

본 스킬은 `my_asset_js`의 **범용 ETF·펀드·개별주식 심층 리서치(Mode A)**와 **전략 보조 태그 & 15개 직교 리스크 팩터 MECE 100% 추천(Mode B)**을 수행합니다.

## 도구 경계 (`cio_product` vs `cio_research_product`)
- **`cio_product`**: 기존/후보 상품의 5년 CAGR·샤프·MDD·포트폴리오 상관계수·추가 편입 What-if·1:1 Peer 비교 (퀀트 성과 중심).
- **`cio_research_product` + `cio_build_tag_draft`**: ETF/펀드 PDF 구성비중·보수·AUM·ISIN·KRW 월간/주간 Ref 합성주식 대비 `β_eq`·전략 보조 태그/15팩터 초안 버튼 생성 (기초자산/분류 리서치 중심).

---

## 2대 실행 모드

### Mode A — 일반 ETF · 펀드 · 개별주식 심층 리서치
1. `cio_research_product(ticker, name, ...)` 호출로 정량 프로필(추종지수, 운용사, 총보수, AUM, 환헤지, 자산군/국가/섹터 비중, 상위 구성종목, KRW `β_eq`, DB 기존 태그 및 **SCD2 분류 변경 예약 이력**, FunETF/운용사 공식 URL)을 1차 고속 수집합니다.
2. 미수집/불충분 항목(공모펀드 세부 보유종목, 신규·액티브 ETF 최근 리밸런싱, TDF 글라이드패스 등)만 반환된 **FunETF ISIN URL**(`https://www.funetf.co.kr/product/etf/view/{isin}`) 또는 **운용사 공식 페이지 URL** 기반으로 웹 검색 보완합니다.
3. `[Fact]` / `[Estimate]` / `[Opinion]` 구분으로 구조화 리포트를 작성합니다.

### Mode B — 전략 보조 태그 & 15개 리스크 팩터 MECE 100% 추천
1. `cio_research_product` 호출 후 미수집 항목만 웹 검색으로 보완합니다.
2. 아래 **통일 매핑 규칙**에 따라 5대 항목을 결정합니다:
   - **`strategy_role`**:
     - `core`: 광범위 대표지수(S&P500, MSCI World, KOSPI200 등)·TDF·종합/국채·광범위 배당/인컴·**만기보유채권(`채권 > 만기보유`) 소속 약정형 발행어음·만기RP·정기예금**
     - `satellite`: 섹터/테마 ETF·**집중 지수(나스닥100 `367380`/`133690` 예외)**·개별주식·원자재·집중 액티브
     - `cash`: **`현금성` 자산군 소속** 예수금·수시RP·CMA·초단기 파킹/CD·KOFR ETF
   - **`economic_currency`**: `KRW`, `USD`, `JPY`, `VND`, `HKD_CNY`, `EUR`, 환헤지 `(H)` 상품은 `HEDGED`
   - **`is_pension_safe_override`**: DC/IRP 70% 규제상 적격 TDF·채권혼합형(주식 ≤ 40%)·채권형 특례 여부
   - **`equity_beta_override` (전 종목 필수 추천 · Zero LLM Math)**:
     - 1순위: `cio_research_product`가 반환한 **KRW 환산 · 월간(≥ 24개월) / 주간(≥ 12주) Ref DM:EM 합성주식 대비 OLS `β_eq`** (소수 2자리)
     - 2순위: 시세 부족·공모펀드·만기보유·현금은 기초자산 주식비중 기반 **구조적 `β_eq`**
   - **`factor_weights` (15개 직교 팩터 MECE 100%)**: 기본 5% 단위(필요 시 1% 허용), 합계 정확히 `100.00%`, 각 행 `rationale`에 출처+핵심 구성종목/비중 1줄 요약 기입
3. **필수 마무리**: 반드시 **`cio_build_tag_draft`** 도구를 호출해 100% MECE·팩터 코드·스키마 검증을 통과하고, 채팅 UI에 **"편집기에 전략 태그 초안 채우기 (DB 미저장)"** 버튼을 발행합니다.

---

## 주의사항
- DB 직접 쓰기는 금지됩니다. 초안 버튼을 통해 사용자가 `[운용기록 > 투자종목 관리]` 편집기에서 검토 후 직접 `[보조 태그 저장]`을 누르도록 안내하세요.
- `asset_classification_history`에 미래 분류 전환 예약(예: `2027-01-01 → 인덱스`)이 있는 종목은 리포트에 전환 예정 사실을 명시하되, `strategy_role` 예외 규칙(예: 나스닥100 `satellite`)을 준수합니다.
