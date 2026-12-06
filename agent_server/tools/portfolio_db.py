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
    "asset_transactions",
    "assets",
    "accounts",
    "allo_table",
    "daily_portfolio_snapshots",
    "asset_groups",
    "asset_group_items",
    "liquidity_snapshots",
    "rebalance_logs",
    "target_allocations",
    "valuation_history",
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
        table_name: Target table name (e.g. 'asset_transactions', 'allo_table', 'daily_portfolio_snapshots').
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
        ("cio_overview", "포트폴리오 전체 자산 현황·비중·수익률 요약(Level 3 Envelope 반환).", "run_overview"),
        ("cio_performance", "포트폴리오 기간별 성과·벤치마크 비교·5단 귀인 분석.", "run_performance"),
        ("cio_fx", "통화별 환노출·환율 민감도 분석.", "run_fx"),
        ("cio_trades", "매매 이력 및 교체매매 사후평가 분석.", "run_trades"),
        ("cio_tax", "가족 명의별 금융소득·해외주식 양도세·절세 시뮬레이션.", "run_tax"),
        ("cio_liquidity", "현금성·유동성 버퍼·만기 일정 점검.", "run_liquidity"),
        ("cio_risk_xray", "리스크 X-ray·집중도·Q5 IPS 위반 여부 점검.", "run_risk_xray"),
        ("cio_product", "보유 상품·ETF 보수 및 괴리/중복 점검.", "run_product"),
        ("cio_rebalance", "목표 배분 대비 괴리 및 리밸런싱·무매도 이체 시나리오 산출.", "run_rebalance"),
        ("cio_alerts", "포트폴리오 이상 징후·IPS 경보(Critical/Warning) 점검.", "run_alerts"),
        ("cio_pretrade", "매매 실행 전 사전 영향도 및 세금/한도 체크.", "run_pretrade"),
        ("cio_alm_tpa", "0층 ALM 만기상환 매칭률 및 1층 TPA 베타 분석.", "run_alm_tpa"),
        ("cio_ltcma_research", "장기자본시장가정(LTCMA) 리서치 및 자산군 기대수익 점검.", "run_ltcma_research"),
    ]

    for tool_name, doc, attr_name in engine_specs:
        fn = getattr(cio_engine, attr_name, None)
        if callable(fn):
            tools.append(_wrap_engine_fn(tool_name, doc, fn))

    return tools
