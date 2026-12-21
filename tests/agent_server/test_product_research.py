from __future__ import annotations

import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
PR_SCRIPTS = PROJECT_ROOT / ".agents" / "skills" / "product_research" / "scripts"
if str(PR_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(PR_SCRIPTS))

import fetch_product_profile as pr_fetch
import tag_draft_builder as pr_draft
from agent_server.config_loader import AgentRuntimeConfig
from agent_server.policy_hooks import evaluate_tool_policy


def test_kr_ticker_to_isin_numeric_and_alphanumeric():
    isin_360200 = pr_fetch.kr_ticker_to_isin("360200")
    assert isin_360200 is not None and isin_360200.startswith("KR73602000") and len(isin_360200) == 12
    isin_402970 = pr_fetch.kr_ticker_to_isin("402970")
    assert isin_402970 is not None and isin_402970.startswith("KR74029700") and len(isin_402970) == 12
    # Alphanumeric 6-char ETF codes
    isin_0082v0 = pr_fetch.kr_ticker_to_isin("0082V0")
    assert isin_0082v0 is not None and isin_0082v0.startswith("KR70082V00") and len(isin_0082v0) == 12
    isin_0053l0 = pr_fetch.kr_ticker_to_isin("0053L0")
    assert isin_0053l0 is not None and isin_0053l0.startswith("KR70053L00") and len(isin_0053l0) == 12
    # Fund & US tickers return None
    assert pr_fetch.kr_ticker_to_isin("K55210CO3828") is None
    assert pr_fetch.kr_ticker_to_isin("VST") is None


def test_build_reference_urls_maps_funetf_amc_and_funddoctor():
    etf_urls = pr_fetch.build_reference_urls("360200", name="ACE 미국S&P500")
    assert etf_urls["funetf_url"] and "funetf.co.kr/product/etf/view/KR73602000" in etf_urls["funetf_url"]
    assert etf_urls["amc_brand"] == "ACE"
    assert etf_urls["naver_url"] and "360200" in etf_urls["naver_url"]

    tiger_urls = pr_fetch.build_reference_urls("133690", name="TIGER미국나스닥100")
    assert tiger_urls["amc_brand"] == "TIGER"
    assert tiger_urls["amc_url"] and "ksdFund=KR71336900" in tiger_urls["amc_url"]

    fund_urls = pr_fetch.build_reference_urls("K55210CO3828", name="신한마음편한TDF2050")
    assert fund_urls["funddoctor_url"] and "K55210CO3828" in fund_urls["funddoctor_url"]


def test_tag_draft_builder_valid_and_rejections():
    allowed = {"bigtech_platform", "ai_semiconductor", "credit_carry", "cash_liquidity"}
    ok = pr_draft.build_tag_draft_envelope(
        ticker_code="360200",
        asset_name="ACE 미국S&P500",
        strategy_role="core",
        economic_currency="USD",
        is_pension_safe_override=False,
        equity_beta_override=1.01,
        factor_weights=[
            {"factor_code": "bigtech_platform", "weight_pct": 60, "rationale": "IT/빅테크"},
            {"factor_code": "ai_semiconductor", "weight_pct": 40, "rationale": "반도체"},
        ],
        research_sources=["https://www.funetf.co.kr"],
        allowed_factor_codes=allowed,
    )
    assert ok["command"] == "product-tag-draft"
    assert ok["draft_actions"][0]["type"] == "asset_strategy_tag_draft"
    assert ok["draft_actions"][0]["payload"]["source_type"] == "agent_research"

    # Reject non-100% sum
    bad_sum = pr_draft.build_tag_draft_envelope(
        ticker_code="360200",
        asset_name="ACE 미국S&P500",
        strategy_role="core",
        economic_currency="USD",
        is_pension_safe_override=False,
        equity_beta_override=1.0,
        factor_weights=[{"factor_code": "bigtech_platform", "weight_pct": 80}],
        allowed_factor_codes=allowed,
    )
    assert bad_sum["valid"] is False
    assert any("100.00%" in e for e in bad_sum["errors"])

    # Reject unknown factor_code & bad role & EUR is allowed
    bad_meta = pr_draft.validate_tag_draft_payload(
        ticker_code="379790",
        asset_name="유로스탁스50",
        strategy_role="invalid_role",
        economic_currency="EUR",
        is_pension_safe_override=False,
        equity_beta_override=3.5,
        factor_weights=[{"factor_code": "unknown_factor", "weight_pct": 100}],
        allowed_factor_codes=allowed,
    )
    assert any("strategy_role" in e for e in bad_meta)
    assert not any("economic_currency" in e for e in bad_meta)
    assert any("equity_beta_override" in e for e in bad_meta)
    assert any("unknown_factor" in e for e in bad_meta)


def test_policy_hooks_allow_research_and_web_search_and_block_project_writes():
    cfg = AgentRuntimeConfig(
        project_root=PROJECT_ROOT,
        obsidian_vault_path=None,
        skills_paths=[],
        sessions_save_dir=PROJECT_ROOT / "tests",
        default_model="gemini",
        fast_model="gemini-flash",
        portfolio_cio_cli_prefix="",
        allowed_write_globs=[],
    )
    assert evaluate_tool_policy("cio_research_product", {}, cfg).decision == "allow"
    assert evaluate_tool_policy("cio_build_tag_draft", {}, cfg).decision == "allow"
    assert evaluate_tool_policy("search_web", {}, cfg).decision == "allow"
    assert evaluate_tool_policy("web_search", {}, cfg).decision == "allow"
    assert evaluate_tool_policy("write_file", {"Path": str(PROJECT_ROOT / "src" / "x.ts")}, cfg).decision == "deny"
