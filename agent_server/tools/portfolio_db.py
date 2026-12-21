from __future__ import annotations

import json
import os
import re
import sys
from contextvars import ContextVar
from pathlib import Path
from typing import Any

import sqlglot
from sqlglot import exp

DEPRECATED_TABLES = {
    "asset_ratio",
    "holdings",
    "pension",
    "pension_daily",
}
DEPRECATED_PREFIXES = ("macro_",)

ALLOWED_READ_TABLES = {
    "assets",
    "assets_daily",
    "latest_portfolio_summary",
    "return",
    "eval_profit",
    "groups",
    "inflow",
    "categories",
    "allo_table",
    "tickers",
    "alm_config",
    "alm_cashflow_schedules",
    "allocation_policies",
    "asset_strategy_tags",
    "risk_factors",
    "asset_factor_weights",
    "parameter_sets",
    "parameter_values",
    "liabilities",
    "liability_transactions",
    "asset_classification_history",
    "rebalancing_execution_plans",
}

# Per-turn collector for Level 3 output_envelopes emitted by engine tools
_turn_envelopes: ContextVar[list[dict[str, Any]] | None] = ContextVar("_turn_envelopes", default=None)


def start_envelope_collection() -> list[dict[str, Any]]:
    bucket: list[dict[str, Any]] = []
    _turn_envelopes.set(bucket)
    return bucket


def get_collected_envelopes() -> list[dict[str, Any]]:
    return _turn_envelopes.get() or []


def _record_envelope(result: Any) -> Any:
    if isinstance(result, dict) and {"command", "meta", "charts", "deeplinks", "draft_actions"}.issubset(result.keys()):
        bucket = _turn_envelopes.get()
        if bucket is not None:
            bucket.append(result)
    return result


def is_deprecated_table(table_name: str) -> bool:
    clean = table_name.strip().strip('"').strip("'").lower()
    if "." in clean:
        clean = clean.split(".")[-1]
    if clean in DEPRECATED_TABLES:
        return True
    return any(clean.startswith(prefix) for prefix in DEPRECATED_PREFIXES)


def validate_readonly_sql(sql: str) -> tuple[bool, str]:
    """Validate that a SQL string is a single SELECT/WITH query without deprecated tables."""
    if not sql or not sql.strip():
        return False, "SQL 쿼리가 비어 있습니다."

    try:
        statements = sqlglot.parse(sql, read="postgres")
    except Exception as exc:
        return False, f"SQL 구문 파싱 실패: {exc}"

    if len(statements) != 1 or statements[0] is None:
        return False, "보안상 단일 SELECT 문만 허용됩니다."

    stmt = statements[0]
    if not isinstance(stmt, (exp.Select, exp.Union, exp.Subquery)):
        return False, f"읽기 전용 위반: {type(stmt).__name__} 구문은 허용되지 않습니다."

    forbidden_nodes = (
        exp.Insert,
        exp.Update,
        exp.Delete,
        exp.Drop,
        exp.Alter,
        exp.Create,
        exp.Command,
        exp.Merge,
    )
    for node in stmt.walk():
        if isinstance(node, forbidden_nodes):
            return False, f"읽기 전용 위반: {type(node).__name__} 노드는 허용되지 않습니다."
        if isinstance(node, exp.Table):
            tname = node.name
            if is_deprecated_table(tname):
                return False, f"폐기된 테이블({tname}) 조회는 차단되어 있습니다."

    return True, "ok"


def _get_supabase_client():
    from supabase import create_client

    url = os.getenv("NEXT_PUBLIC_SUPABASE_URL", "").strip()
    key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip() or os.getenv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "").strip()
    if not url or not key:
        raise RuntimeError(".env.local에 NEXT_PUBLIC_SUPABASE_URL 또는 SUPABASE_SERVICE_ROLE_KEY가 없습니다.")
    return create_client(url, key)


def query_portfolio_db(
    table_name: str,
    columns: str = "*",
    filters: dict[str, Any] | None = None,
    order_by: str | None = None,
    descending: bool = False,
    limit: int = 100,
) -> str:
    """Read-only Supabase PostgREST query tool for portfolio tables.

    Args:
        table_name: Target table name (e.g. 'assets_daily', 'latest_portfolio_summary', 'allocation_policies', 'liabilities', 'risk_factors').
        columns: Comma-separated column projection (default '*').
        filters: Optional equality filters {column: value}.
        order_by: Optional column name to sort by.
        descending: Sort descending when order_by is specified.
        limit: Maximum rows to return (clamped to 1..200).
    """
    clean_table = table_name.strip().lower()
    if not re.fullmatch(r"[a-z0-9_]+", clean_table):
        return json.dumps({"error": f"유효하지 않은 테이블명입니다: {table_name}"}, ensure_ascii=False)

    if is_deprecated_table(clean_table):
        return json.dumps(
            {"error": f"폐기된 테이블({clean_table}) 조회는 차단되어 있습니다."},
            ensure_ascii=False,
        )

    if clean_table not in ALLOWED_READ_TABLES:
        return json.dumps(
            {
                "error": f"허용되지 않은 테이블({clean_table})입니다.",
                "allowed_tables": sorted(ALLOWED_READ_TABLES),
            },
            ensure_ascii=False,
        )

    safe_limit = max(1, min(int(limit or 100), 200))
    client = _get_supabase_client()
    query = client.table(clean_table).select(columns or "*")

    if filters:
        for col, val in filters.items():
            if not re.fullmatch(r"[a-zA-Z0-9_]+", str(col)):
                return json.dumps({"error": f"유효하지 않은 필터 컬럼: {col}"}, ensure_ascii=False)
            query = query.eq(col, val)

    if order_by:
        if not re.fullmatch(r"[a-zA-Z0-9_]+", order_by):
            return json.dumps({"error": f"유효하지 않은 정렬 컬럼: {order_by}"}, ensure_ascii=False)
        query = query.order(order_by, desc=descending)

    res = query.limit(safe_limit).execute()
    rows = res.data or []
    return json.dumps({"table": clean_table, "count": len(rows), "rows": rows}, ensure_ascii=False, default=str)


def _ensure_cio_engine_on_path(project_root: Path) -> Any | None:
    scripts_dir = project_root / ".agents" / "skills" / "portfolio_cio" / "scripts"
    if not scripts_dir.exists():
        return None
    if str(scripts_dir) not in sys.path:
        sys.path.insert(0, str(scripts_dir))
    try:
        import engine as cio_engine

        return cio_engine
    except Exception:
        return None


def build_cio_engine_tools(project_root: Path) -> list[Any]:
    """Build SDK-compatible Python callables wrapping portfolio_cio/scripts/engine functions."""
    cio_engine = _ensure_cio_engine_on_path(project_root)
    tools: list[Any] = [query_portfolio_db]
    if cio_engine is None:
        return tools

    def _wrap_engine_fn(name: str, doc: str, fn: Any):
        def _tool(
            account: str | None = None,
            owner: str | None = None,
            currency: str | None = None,
            start_date: str | None = None,
            end_date: str | None = None,
            extra_json: str | None = None,
        ) -> str:
            kwargs: dict[str, Any] = {}
            ctx: dict[str, Any] = {}
            if account:
                ctx["account"] = account
            if owner:
                ctx["owner"] = owner
            if currency:
                ctx["currency"] = currency
            if start_date:
                ctx["start_date"] = start_date
            if end_date:
                ctx["end_date"] = end_date
            if extra_json:
                try:
                    parsed = json.loads(extra_json)
                    if isinstance(parsed, dict):
                        kwargs.update(parsed)
                except Exception:
                    pass
            if ctx:
                kwargs.setdefault("context", ctx)
            try:
                res = fn(**kwargs)
            except TypeError:
                res = fn()
            _record_envelope(res)
            return json.dumps(res, ensure_ascii=False, default=str)

        _tool.__name__ = name
        _tool.__doc__ = doc
        return _tool

    engine_specs = [
        ("cio_overview", "포트폴리오 전체 자산 현황·9대/7대 비중·Q5 IPS 감사 요약(Level 3 Envelope 반환).", "run_overview"),
        ("cio_performance", "포트폴리오 기간별 TWR/XIRR 성과·벤치마크 비교·5단 성과귀속(Ref→MyPF) 분석.", "run_performance"),
        ("cio_fx", "불리오 외화 주가/환율 수익 분해 및 Look-Through 실질 환노출·민감도 분석.", "run_fx"),
        ("cio_trades", "과거 매매 사후평가·매도 후회도·교체매매 승률·처분효과 분석.", "run_trades"),
        ("cio_tax", "가족 명의별 금융소득·해외주식 양도세(TLH)·연금/ISA/DC·IRP 70% 한도 점검.", "run_tax"),
        ("cio_liquidity", "배당/이자 인컴·만기사다리·LDI Carve-out 부채매칭·부채원장·순자산 투사 점검.", "run_liquidity"),
        ("cio_risk_xray", "2-Tier 15개 직교 리스크 팩터·TPA 가드레일(Satellite/개별주/β_eq)·스트레스·중복 ETF 점검.", "run_risk_xray"),
        ("cio_product", "개별/신규 상품 3단 풀스택 정밀분석·What-if 편입·Peer 비교.", "run_product"),
        ("cio_rebalance", "9대 비례밴드 괴리·예정 유출입 반영 3대 리밸런싱·한투 허브 이체 시나리오 산출.", "run_rebalance"),
        ("cio_alerts", "9대 비례밴드·LDI Carve-out·15개 리스크 팩터·세무·IPS 선제 경보 스캔.", "run_alerts"),
        ("cio_pretrade", "매매 직전 Q5 IPS·DC/IRP 70%·Ref β_eq·15개 팩터 상한·세금 사전 게이트키핑.", "run_pretrade"),
        ("cio_alm_tpa", "TPA 6계층(0층 ALM/LDI Carve-out → 1층 Ref → SAA → TAA → 계좌배정 → 5단 성과귀속) 통합 진단.", "run_alm_tpa"),
        ("cio_ltcma_research", "4도메인(SAA/REF) LTCMA·ACWI DM/EM 리서치 검증 및 proposed 파라미터 세트 등록.", "run_ltcma_research"),
    ]

    for tool_name, doc, attr_name in engine_specs:
        fn = getattr(cio_engine, attr_name, None)
        if callable(fn):
            tools.append(_wrap_engine_fn(tool_name, doc, fn))

    # Register product_research skill MCP tools (cio_research_product & cio_build_tag_draft)
    pr_scripts_dir = project_root / ".agents" / "skills" / "product_research" / "scripts"
    if pr_scripts_dir.exists():
        if str(pr_scripts_dir) not in sys.path:
            sys.path.insert(0, str(pr_scripts_dir))
        try:
            import fetch_product_profile as pr_fetch
            import tag_draft_builder as pr_draft

            def cio_research_product(
                ticker: str,
                name: str | None = None,
                asset_class: str | None = None,
                sub_class1: str | None = None,
                sub_class2: str | None = None,
                currency: str | None = None,
            ) -> str:
                """ETF·공모펀드·개별주식의 추종지수·보수·구성비중·ISIN·KRW 월간/주간 Ref 합성주식 대비 OLS β_eq·기존 DB 태그 및 SCD2 예약 분류 이력을 수집합니다."""
                res = pr_fetch.research_product(
                    ticker=ticker,
                    name=name,
                    asset_class=asset_class,
                    sub_class1=sub_class1,
                    sub_class2=sub_class2,
                    currency=currency,
                )
                return json.dumps(res, ensure_ascii=False, default=str)

            def cio_build_tag_draft(
                ticker_code: str,
                asset_name: str,
                strategy_role: str,
                economic_currency: str,
                is_pension_safe_override: bool,
                equity_beta_override: float | None,
                factor_weights_json: str,
                research_sources_json: str | None = None,
                summary_note: str | None = None,
            ) -> str:
                """검증된 전략 보조 태그 및 15개 직교 리스크 팩터(MECE 100%) 초안 Level 3 OutputEnvelope(편집기 원클릭 채우기 버튼)을 생성합니다."""
                try:
                    fw = json.loads(factor_weights_json) if isinstance(factor_weights_json, str) else factor_weights_json
                except Exception as exc:
                    return json.dumps({"valid": False, "errors": [f"factor_weights_json 파싱 실패: {exc}"]}, ensure_ascii=False)
                sources: list[str] = []
                if research_sources_json:
                    try:
                        parsed_s = json.loads(research_sources_json) if isinstance(research_sources_json, str) else research_sources_json
                        if isinstance(parsed_s, list):
                            sources = [str(x) for x in parsed_s]
                    except Exception:
                        sources = [str(research_sources_json)]

                res = pr_draft.build_tag_draft_envelope(
                    ticker_code=ticker_code,
                    asset_name=asset_name,
                    strategy_role=strategy_role,
                    economic_currency=economic_currency,
                    is_pension_safe_override=bool(is_pension_safe_override),
                    equity_beta_override=equity_beta_override,
                    factor_weights=fw if isinstance(fw, list) else [],
                    research_sources=sources,
                    summary_note=summary_note,
                )
                _record_envelope(res)
                return json.dumps(res, ensure_ascii=False, default=str)

            tools.append(cio_research_product)
            tools.append(cio_build_tag_draft)
        except Exception:
            pass

    return tools
