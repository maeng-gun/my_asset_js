"""Validate and build Level 3 OutputEnvelope draft_action for AssetSettings strategy tags."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
SKILL_DIR = SCRIPT_DIR.parent
PROJECT_ROOT = SKILL_DIR.parent.parent.parent
PORTFOLIO_CIO_SCRIPTS = PROJECT_ROOT / ".agents" / "skills" / "portfolio_cio" / "scripts"

if str(PORTFOLIO_CIO_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(PORTFOLIO_CIO_SCRIPTS))

ALLOWED_ROLES = frozenset({"core", "satellite", "cash"})
ALLOWED_CURRENCIES = frozenset({"KRW", "USD", "JPY", "VND", "HKD_CNY", "EUR", "HEDGED"})


def _load_active_factor_codes(use_dev: bool = False) -> set[str]:
    from engine.supabase_repo import SupabaseReadOnlyRepo

    repo = SupabaseReadOnlyRepo(use_dev=use_dev)
    try:
        factors = repo.fetch_risk_factors(include_inactive=False)
    finally:
        repo.close()
    return {str(f.get("factor_code") or "").strip() for f in factors if f.get("factor_code")}


def validate_tag_draft_payload(
    ticker_code: str,
    asset_name: str,
    strategy_role: str,
    economic_currency: str,
    is_pension_safe_override: bool,
    equity_beta_override: float | None,
    factor_weights: list[dict[str, Any]],
    allowed_factor_codes: set[str] | None = None,
) -> list[str]:
    errors: list[str] = []
    if not str(ticker_code or "").strip():
        errors.append("ticker_code가 비어 있습니다.")
    if not str(asset_name or "").strip():
        errors.append("asset_name이 비어 있습니다.")

    role = str(strategy_role or "").strip()
    if role not in ALLOWED_ROLES:
        errors.append(f"strategy_role은 {sorted(ALLOWED_ROLES)} 중 하나여야 합니다 (입력값: {role!r}).")

    cur = str(economic_currency or "").strip().upper()
    if cur not in ALLOWED_CURRENCIES:
        errors.append(f"economic_currency는 {sorted(ALLOWED_CURRENCIES)} 중 하나여야 합니다 (입력값: {cur!r}).")

    if equity_beta_override is not None:
        try:
            b = float(equity_beta_override)
            if not (0.0 <= b <= 3.0):
                errors.append(f"equity_beta_override는 0.0~3.0 범위여야 합니다 (입력값: {b}).")
        except (TypeError, ValueError):
            errors.append(f"equity_beta_override가 숫자가 아닙니다: {equity_beta_override!r}")

    if not isinstance(factor_weights, list) or len(factor_weights) == 0:
        errors.append("factor_weights는 최소 1개 이상이어야 합니다.")
        return errors

    seen: set[str] = set()
    total = 0.0
    for item in factor_weights:
        fc = str(item.get("factor_code") or "").strip()
        if not fc:
            errors.append("factor_code가 비어 있는 항목이 있습니다.")
            continue
        if fc in seen:
            errors.append(f"중복된 factor_code가 있습니다: {fc}")
        seen.add(fc)
        if allowed_factor_codes is not None and fc not in allowed_factor_codes:
            errors.append(f"활성 risk_factors에 없는 factor_code입니다: {fc}")
        try:
            w = float(item.get("weight_pct"))
        except (TypeError, ValueError):
            errors.append(f"{fc}의 weight_pct가 숫자가 아닙니다: {item.get('weight_pct')!r}")
            continue
        if not (0.0 < w <= 100.0):
            errors.append(f"{fc}의 weight_pct는 0 초과 100 이하여야 합니다 (입력값: {w}).")
        total += w

    if abs(round(total, 2) - 100.0) > 0.01:
        errors.append(f"factor_weights 합계가 100.00%여야 합니다 (현재 합계: {total:.2f}%).")

    return errors


def build_tag_draft_envelope(
    ticker_code: str,
    asset_name: str,
    strategy_role: str,
    economic_currency: str,
    is_pension_safe_override: bool,
    equity_beta_override: float | None,
    factor_weights: list[dict[str, Any]],
    research_sources: list[str] | None = None,
    summary_note: str | None = None,
    allowed_factor_codes: set[str] | None = None,
    use_dev: bool = False,
) -> dict[str, Any]:
    codes = allowed_factor_codes if allowed_factor_codes is not None else _load_active_factor_codes(use_dev=use_dev)
    errors = validate_tag_draft_payload(
        ticker_code=ticker_code,
        asset_name=asset_name,
        strategy_role=strategy_role,
        economic_currency=economic_currency,
        is_pension_safe_override=is_pension_safe_override,
        equity_beta_override=equity_beta_override,
        factor_weights=factor_weights,
        allowed_factor_codes=codes,
    )
    if errors:
        return {
            "valid": False,
            "errors": errors,
        }

    clean_ticker = str(ticker_code).strip()
    clean_name = str(asset_name).strip()
    clean_role = str(strategy_role).strip()
    clean_cur = str(economic_currency).strip().upper()
    clean_beta = round(float(equity_beta_override), 2) if equity_beta_override is not None else None
    clean_weights = [
        {
            "factor_code": str(item["factor_code"]).strip(),
            "weight_pct": round(float(item["weight_pct"]), 2),
            "rationale": str(item.get("rationale") or "").strip() or None,
        }
        for item in factor_weights
    ]
    sources = [str(s).strip() for s in (research_sources or []) if str(s).strip()]

    from engine.envelope import EnvelopeBuilder

    eb = EnvelopeBuilder("product-tag-draft", env="dev" if use_dev else "prod", scope={"ticker": clean_ticker})
    eb.set_summary(
        {
            "valid": True,
            "ticker_code": clean_ticker,
            "asset_name": clean_name,
            "strategy_role": clean_role,
            "economic_currency": clean_cur,
            "is_pension_safe_override": bool(is_pension_safe_override),
            "equity_beta_override": clean_beta,
            "factors_count": len(clean_weights),
        }
    )
    eb.add_table(
        "tag_draft_factors",
        f"[{clean_ticker}] 15팩터 MECE 초안 (합계 100%)",
        [
            {"팩터코드": w["factor_code"], "비중(%)": w["weight_pct"], "근거": w["rationale"] or ""}
            for w in clean_weights
        ],
    )
    eb.draft_actions.append(
        {
            "type": "asset_strategy_tag_draft",
            "preview_only": True,
            "storage_key": "myasset_strategy_tag_draft_v1",
            "label": f"편집기에 [{clean_ticker}] 전략 태그 초안 채우기 (DB 미저장)",
            "payload": {
                "ticker_code": clean_ticker,
                "asset_name": clean_name,
                "strategy_role": clean_role,
                "economic_currency": clean_cur,
                "is_pension_safe_override": bool(is_pension_safe_override),
                "equity_beta_override": clean_beta,
                "source_type": "agent_research",
                "factor_weights": clean_weights,
                "research_sources": sources,
                "summary_note": (summary_note or "").strip() or None,
            },
        }
    )
    eb.add_deeplink("투자종목 관리 열기", "/trading", tab="asset")
    return eb.build()
