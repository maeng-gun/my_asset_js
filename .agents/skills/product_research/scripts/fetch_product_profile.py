"""Deterministic ETF / Fund / Stock profile fetcher & KRW monthly/weekly OLS beta_eq estimator."""

from __future__ import annotations

import argparse
import html
import json
import re
import sys
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

SCRIPT_DIR = Path(__file__).resolve().parent
SKILL_DIR = SCRIPT_DIR.parent
PROJECT_ROOT = SKILL_DIR.parent.parent.parent
PORTFOLIO_CIO_SCRIPTS = PROJECT_ROOT / ".agents" / "skills" / "portfolio_cio" / "scripts"
AMC_CATALOG_PATH = SKILL_DIR / "references" / "amc_url_catalog.json"

if str(PORTFOLIO_CIO_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(PORTFOLIO_CIO_SCRIPTS))

HTTP_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7",
}


def kr_ticker_to_isin(code: str) -> str | None:
    """Convert 6-char KRX ticker (numeric or alphanumeric like 0082V0, 0053L0) to ISO 6166 ISIN KR7{CODE}00{CHECK}."""
    raw = str(code or "").strip().upper()
    if raw.endswith(".KS") or raw.endswith(".KQ"):
        raw = raw.rsplit(".", 1)[0]
    if not re.fullmatch(r"[0-9A-Z]{6}", raw):
        return None
    if raw.startswith("K5"):
        return None
    body = f"KR7{raw}00"
    digits = "".join(str(ord(ch) - 55) if ch.isalpha() else ch for ch in body)
    total = 0
    for idx, ch in enumerate(reversed(digits)):
        val = int(ch)
        if idx % 2 == 0:
            val *= 2
            if val > 9:
                val -= 9
        total += val
    check = (10 - (total % 10)) % 10
    return f"{body}{check}"


def detect_instrument_type(
    ticker: str,
    name: str | None = None,
    asset_class: str | None = None,
) -> str:
    raw = str(ticker or "").strip().upper()
    nm = str(name or "").upper()
    ac = str(asset_class or "").strip()

    if raw == "04020000" or "금현물" in nm:
        return "gold_spot"
    if ac == "현금성" or any(
        raw.startswith(p)
        for p in ("CASH_", "BOOL_", "QVCMA", "CP2_", "CP3_", "DF_", "GOLD_CASH", "NI_IRP_CASH", "NH_ISA_", "MYDO_", "BLDO_", "MYWN_", "OVSCP2", "OVSRP")
    ):
        return "bond_or_cash"
    if ac == "채권" and not re.fullmatch(r"\d[0-9A-Z]{4}\d", raw):
        return "bond_or_cash"
    if raw.startswith("K5") and len(raw) >= 10:
        return "kr_fund"
    if re.fullmatch(r"\d[0-9A-Z]{4}\d", raw):
        etf_brands = ("ACE", "KODEX", "TIGER", "RISE", "SOL", "PLUS", "TIMEFOLIO", "TIME ", "KIWOOM", "KOSEF", "HANARO", "1Q", "WON", "KOACT", "ETF", "TDF", "리츠")
        if any(b in nm for b in etf_brands):
            return "kr_etf"
        return "kr_etf_or_stock"
    if re.fullmatch(r"[A-Z]{1,6}(?:\.[A-Z]{1,2})?", raw):
        return "us_etf_or_stock"
    return "bond_or_cash"


def _load_amc_catalog() -> dict[str, Any]:
    if AMC_CATALOG_PATH.exists():
        return json.loads(AMC_CATALOG_PATH.read_text(encoding="utf-8"))
    return {"templates": {}, "amc_brands": []}


def build_reference_urls(
    ticker: str,
    isin: str | None = None,
    name: str | None = None,
    issuer: str | None = None,
) -> dict[str, Any]:
    catalog = _load_amc_catalog()
    templates = catalog.get("templates") or {}
    clean = str(ticker or "").strip().upper()
    if clean.endswith(".KS") or clean.endswith(".KQ"):
        clean = clean.rsplit(".", 1)[0]
    computed_isin = isin or kr_ticker_to_isin(clean)

    urls: dict[str, str | None] = {
        "funetf_url": None,
        "amc_url": None,
        "amc_brand": None,
        "naver_url": None,
        "wisereport_url": None,
        "funddoctor_url": None,
    }

    if clean.startswith("K5"):
        if "funddoctor" in templates:
            urls["funddoctor_url"] = templates["funddoctor"].format(code=clean)
        return urls

    if re.fullmatch(r"\d[0-9A-Z]{4}\d", clean):
        if computed_isin and "funetf_isin" in templates:
            urls["funetf_url"] = templates["funetf_isin"].format(isin=computed_isin)
        if "naver_etf" in templates:
            urls["naver_url"] = templates["naver_etf"].format(code=clean)
        if "wisereport_etf" in templates:
            urls["wisereport_url"] = templates["wisereport_etf"].format(code=clean)

    nm_up = str(name or "").upper()
    iss_str = str(issuer or "")
    for item in catalog.get("amc_brands") or []:
        brand = str(item.get("brand") or "")
        aliases = [str(a).upper() for a in (item.get("aliases") or [])]
        b_issuer = str(item.get("issuer") or "")
        if (
            (brand and nm_up.startswith(brand.upper()))
            or any(nm_up.startswith(a) for a in aliases)
            or (b_issuer and b_issuer in iss_str)
        ):
            urls["amc_brand"] = brand
            tmpl = str(item.get("search_url_template") or item.get("home_url") or "")
            if tmpl:
                urls["amc_url"] = tmpl.format(code=clean, isin=computed_isin or clean)
            break

    return urls


def fetch_naver_etf_analysis(code: str) -> dict[str, Any]:
    import httpx

    clean = str(code or "").strip().upper().replace(".KS", "").replace(".KQ", "")
    if not re.fullmatch(r"\d[0-9A-Z]{4}\d", clean):
        return {}
    out: dict[str, Any] = {}
    with httpx.Client(headers=HTTP_HEADERS, timeout=8.0, follow_redirects=True) as client:
        for endpoint, key in (
            (f"https://m.stock.naver.com/api/stock/{clean}/etfAnalysis", "analysis"),
            (f"https://m.stock.naver.com/api/stock/{clean}/integration", "integration"),
        ):
            try:
                r = client.get(endpoint)
                if r.status_code == 200:
                    data = r.json()
                    if isinstance(data, dict):
                        out[key] = data
            except Exception as exc:
                out[f"{key}_error"] = str(exc)

    analysis = out.get("analysis") or {}
    integ = out.get("integration") or {}
    if not analysis and not integ:
        return {}

    return {
        "source": "naver_etf_api",
        "stock_name": integ.get("stockName") or analysis.get("stockName"),
        "base_index": analysis.get("etfBaseIndex") or analysis.get("baseIndexName"),
        "issuer": analysis.get("issuerName") or analysis.get("etfIssuerName"),
        "total_fee": analysis.get("totalFee") or analysis.get("etfTotalFee"),
        "market_value": analysis.get("marketValue") or integ.get("totalInfos"),
        "summary": analysis.get("etfSummary") or analysis.get("summary"),
        "asset_portfolio": analysis.get("assetPortfolioList") or [],
        "country_portfolio": analysis.get("countryPortfolioList") or [],
        "sector_portfolio": analysis.get("sectorPortfolioList") or [],
        "top_10_holdings": analysis.get("etfTop10MajorConstituentAssets") or [],
        "return_performance": analysis.get("returnPerformanceList") or [],
        "dividend": analysis.get("dividend") or analysis.get("dividendList") or [],
    }


def fetch_wisereport_etf_holdings(code: str, limit: int = 20) -> list[dict[str, Any]]:
    import httpx

    clean = str(code or "").strip().upper().replace(".KS", "").replace(".KQ", "")
    if not re.fullmatch(r"\d[0-9A-Z]{4}\d", clean):
        return []
    url = f"https://navercomp.wisereport.co.kr/v2/ETF/index.aspx?cmp_cd={clean}"
    try:
        with httpx.Client(headers=HTTP_HEADERS, timeout=8.0, follow_redirects=True) as client:
            resp = client.get(url)
            if resp.status_code != 200:
                return []
            body = resp.text
    except Exception:
        return []

    holdings: list[dict[str, Any]] = []
    # Match simple table rows: name | shares | weight%
    row_pattern = re.compile(
        r"<td[^>]*>\s*(?:<a[^>]*>)?([^<]+?)(?:</a>)?\s*</td>\s*"
        r"<td[^>]*>\s*([\d,\.\-]+)\s*</td>\s*"
        r"<td[^>]*>\s*([\d\.]+)\s*%?\s*</td>",
        re.S,
    )
    for m in row_pattern.finditer(body):
        nm = html.unescape(re.sub(r"\s+", " ", m.group(1)).strip())
        if not nm or nm in ("구성종목", "종목명", "합계"):
            continue
        try:
            wt = float(m.group(3))
        except ValueError:
            continue
        if 0 < wt <= 100:
            holdings.append({"name": nm, "shares": m.group(2).strip(), "weight_pct": wt})
            if len(holdings) >= limit:
                break
    return holdings


def fetch_funddoctor_profile(fund_code: str) -> dict[str, Any]:
    import httpx

    clean = str(fund_code or "").strip().upper()
    if not clean.startswith("K5"):
        return {}
    url = f"https://www.funddoctor.co.kr/afn/fund/fprofile2.jsp?fund_cd={clean}"
    try:
        with httpx.Client(headers=HTTP_HEADERS, timeout=8.0, follow_redirects=True) as client:
            resp = client.get(url)
            if resp.status_code != 200:
                return {}
            text = resp.text
    except Exception as exc:
        return {"source": "funddoctor", "error": str(exc)}

    def _strip(val: str) -> str:
        return html.unescape(re.sub(r"<[^>]+>", " ", val)).replace("\xa0", " ").strip()

    info: dict[str, Any] = {"source": "funddoctor", "url": url, "fund_code": clean}
    for label in ("펀드명", "유형", "운용사", "설정일", "총보수", "순자산"):
        m = re.search(rf"<th[^>]*>[^<]*{label}[^<]*</th>\s*<td[^>]*>(.*?)</td>", text, re.S | re.I)
        if m:
            info[label] = re.sub(r"\s+", " ", _strip(m.group(1)))
    return info


def fetch_yfinance_profile(ticker: str) -> dict[str, Any]:
    try:
        import yfinance as yf

        t = yf.Ticker(ticker)
        info = t.info or {}
        out: dict[str, Any] = {
            "source": "yfinance",
            "symbol": ticker,
            "name": info.get("longName") or info.get("shortName"),
            "quote_type": info.get("quoteType"),
            "currency": info.get("currency"),
            "sector": info.get("sector"),
            "industry": info.get("industry"),
            "expense_ratio": info.get("annualReportExpenseRatio") or info.get("netExpenseRatio"),
            "total_assets": info.get("totalAssets"),
            "dividend_yield": info.get("dividendYield"),
            "summary": (info.get("longBusinessSummary") or "")[:600],
        }
        try:
            fd = getattr(t, "funds_data", None)
            if fd is not None:
                if getattr(fd, "asset_classes", None):
                    out["asset_classes"] = dict(fd.asset_classes)
                if getattr(fd, "sector_weightings", None):
                    out["sector_weightings"] = dict(fd.sector_weightings)
                th = getattr(fd, "top_holdings", None)
                if th is not None and not th.empty:
                    out["top_holdings"] = [
                        {"symbol": str(idx), "name": str(row.get("Name", "")), "weight_pct": round(float(row.get("Holding Percent", 0)) * 100, 2)}
                        for idx, row in th.head(10).iterrows()
                    ]
        except Exception:
            pass
        return out
    except Exception as exc:
        return {"source": "yfinance", "symbol": ticker, "error": str(exc)}


def _extract_structural_equity_weight(
    asset_portfolio: list[dict[str, Any]] | None,
    asset_class: str | None,
    instrument_type: str,
    name: str | None,
) -> float:
    """Estimate structural equity weight (0..1.5) when price history is unavailable or insufficient."""
    if instrument_type == "gold_spot":
        return 0.45
    if instrument_type == "bond_or_cash":
        return 0.0 if (asset_class or "") == "현금성" else 0.05
    if asset_portfolio:
        eq_sum = 0.0
        for row in asset_portfolio:
            lbl = str(row.get("itemName") or row.get("name") or row.get("type") or "").upper()
            raw_w = row.get("weight") or row.get("rate") or row.get("ratio") or 0
            try:
                w = float(str(raw_w).replace("%", "").replace(",", "").strip())
            except ValueError:
                continue
            if any(k in lbl for k in ("주식", "EQUITY", "STOCK")):
                eq_sum += w
        if eq_sum > 0:
            return round(min(1.5, eq_sum / 100.0), 2)

    nm_up = str(name or "").upper()
    if "TDF" in nm_up:
        m = re.search(r"20(\d{2})", nm_up)
        if m:
            yr = 2000 + int(m.group(1))
            if yr >= 2055:
                return 0.80
            if yr >= 2050:
                return 0.75
            if yr >= 2045:
                return 0.70
            return 0.60
        return 0.70
    if "채권혼합" in nm_up:
        return 0.40
    if asset_class == "채권":
        return 0.02
    if asset_class == "현금성":
        return 0.0
    if asset_class == "대체자산":
        return 0.45
    return 1.00


def compute_beta_eq_estimate(
    ticker: str,
    name: str | None = None,
    asset_portfolio: list[dict[str, Any]] | None = None,
    asset_class: str | None = None,
    currency_hint: str | None = None,
    instrument_type: str | None = None,
    active_params: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Compute KRW monthly (>=24m) or weekly (>=12w) OLS beta_eq vs active REF DM:EM composite equity, plus structural fallback."""
    inst_type = instrument_type or detect_instrument_type(ticker, name, asset_class)
    structural_beta = _extract_structural_equity_weight(asset_portfolio, asset_class, inst_type, name)

    result: dict[str, Any] = {
        "recommended_beta_eq": structural_beta,
        "basis": "structural_fallback",
        "ols_beta_eq": None,
        "structural_beta_eq": structural_beta,
        "frequency": None,
        "obs_count": 0,
        "benchmark_desc": "Ref DM:EM 합성주식 (KRW)",
        "note": "",
    }

    if inst_type in ("bond_or_cash", "kr_fund"):
        result["note"] = "만기보유/현금성/공모펀드 유형은 기초자산 구조적 β_eq를 우선 권장합니다."
        return result

    try:
        from engine.market_cache import MarketPriceCache
        from engine.mod_alm_tpa import fetch_krw_bm_series, resolve_ticker_currency, convert_series_to_krw
    except Exception as exc:
        result["note"] = f"시세 캐시 모듈 로드 실패: {exc}"
        return result

    end_dt = datetime.now()
    start_dt = end_dt - timedelta(days=365 * 5 + 30)
    s_str = start_dt.strftime("%Y-%m-%d")
    e_str = end_dt.strftime("%Y-%m-%d")

    cache = MarketPriceCache()
    fx_cache: dict[str, pd.Series] = {}

    # 1. Build REF DM:EM composite equity KRW price series
    bms = (active_params or {}).get("benchmarks") or {}
    ref_pol = (active_params or {}).get("ref_policy") or {}
    split = ref_pol.get("dm_em_split_ratio") or {"dm": 0.9, "em": 0.1}
    dm_w = float(split.get("dm", 0.9))
    em_w = float(split.get("em", 0.1))
    w_sum = dm_w + em_w
    if w_sum > 0:
        dm_w /= w_sum
        em_w /= w_sum
    dm_cfg = bms.get("선진국주식") or {"primaryTicker": "251350.KS", "proxyTicker": "URTH", "primaryCurrency": "AUTO", "proxyCurrency": "AUTO"}
    em_cfg = bms.get("신흥국주식") or {"primaryTicker": "EEM", "proxyTicker": "EEM", "primaryCurrency": "AUTO", "proxyCurrency": "AUTO"}

    result["benchmark_desc"] = f"Ref 합성주식 ({dm_cfg.get('primaryTicker')}×{dm_w*100:.0f}% + {em_cfg.get('primaryTicker')}×{em_w*100:.0f}%, KRW)"

    try:
        dm_krw = fetch_krw_bm_series(dm_cfg, s_str, e_str, cache, fx_cache)
        em_krw = fetch_krw_bm_series(em_cfg, s_str, e_str, cache, fx_cache)
    except Exception as exc:
        result["note"] = f"Ref 합성주식 시세 조회 실패: {exc}"
        return result

    if dm_krw.empty:
        result["note"] = "Ref DM 기준 시계열 부재로 구조적 β_eq 폴백"
        return result

    # 2. Target ticker KRW series
    query_sym = ticker.strip().upper()
    if inst_type == "gold_spot":
        query_sym = "411060.KS"
    elif re.fullmatch(r"\d[0-9A-Z]{4}\d", query_sym):
        query_sym = f"{query_sym}.KS"

    t_res = cache.get_prices(query_sym, s_str, e_str)
    if t_res.get("status") != "ok" or t_res["series"].empty:
        result["note"] = f"대상 종목 시세 부재({query_sym}) → 구조적 β_eq 폴백"
        return result

    t_ser = t_res["series"]
    cfg_cur = "KRW" if query_sym.endswith((".KS", ".KQ")) else ("AUTO" if not currency_hint else ("KRW" if currency_hint == "원화" else ("JPY" if currency_hint == "엔화" else "USD")))
    t_cur = resolve_ticker_currency(query_sym, cfg_cur)
    if t_cur != "KRW":
        fx_sym = "JPYKRW=X" if t_cur == "JPY" else ("EURKRW=X" if t_cur == "EUR" else "KRW=X")
        if fx_sym not in fx_cache:
            fx_r = cache.get_prices(fx_sym, s_str, e_str)
            fx_cache[fx_sym] = fx_r["series"] if fx_r.get("status") == "ok" else pd.Series(dtype=float)
        try:
            t_ser = convert_series_to_krw(t_ser, fx_cache[fx_sym], t_cur)
        except Exception as exc:
            result["note"] = f"환율 환산 실패: {exc}"
            return result

    # Align and compute monthly (>=24) first, fallback to weekly (>=12)
    def _calc_ols(rule: str) -> tuple[float | None, int]:
        df = pd.DataFrame({"t": t_ser, "dm": dm_krw})
        df.index = pd.to_datetime(df.index)
        if not em_krw.empty:
            em_s = em_krw.copy()
            em_s.index = pd.to_datetime(em_s.index)
            df["em"] = em_s
        df = df.sort_index().ffill().dropna()
        if df.empty:
            return None, 0
        resampled = df.resample(rule).last().dropna()
        rets = resampled.pct_change().dropna()
        if len(rets) < 4:
            return None, len(rets)
        if "em" in rets.columns:
            bm_r = dm_w * rets["dm"].to_numpy() + em_w * rets["em"].to_numpy()
        else:
            bm_r = rets["dm"].to_numpy()
        y = rets["t"].to_numpy()
        var_bm = float(np.var(bm_r, ddof=1))
        if var_bm <= 1e-12:
            return None, len(rets)
        cov = float(np.cov(y, bm_r, ddof=1)[0, 1])
        return round(cov / var_bm, 2), len(rets)

    beta_m, obs_m = _calc_ols("ME")
    if beta_m is not None and obs_m >= 24:
        clamped = float(max(0.0, min(3.0, beta_m)))
        result.update({
            "recommended_beta_eq": clamped,
            "basis": "ols_monthly_krw",
            "ols_beta_eq": beta_m,
            "frequency": "monthly",
            "obs_count": obs_m,
            "note": f"KRW 월간 수익률 {obs_m}개월 OLS 회귀베타 (market-estimator.ts 동일 기준)",
        })
        return result

    beta_w, obs_w = _calc_ols("W-FRI")
    if beta_w is not None and obs_w >= 12:
        clamped = float(max(0.0, min(3.0, beta_w)))
        result.update({
            "recommended_beta_eq": clamped,
            "basis": "ols_weekly_krw",
            "ols_beta_eq": beta_w,
            "frequency": "weekly",
            "obs_count": obs_w,
            "note": f"월간 표본 부족({obs_m}개월) → KRW 주간 수익률 {obs_w}주 OLS 회귀베타 폴백",
        })
        return result

    result["obs_count"] = obs_w
    result["note"] = f"시계열 표본 부족(월간 {obs_m}개월 / 주간 {obs_w}주) → 구조적 β_eq 폴백"
    return result


def load_db_context(ticker: str, use_dev: bool = False) -> tuple[dict[str, Any], dict[str, Any] | None]:
    ctx: dict[str, Any] = {
        "assets_rows": [],
        "classification_history": [],
        "existing_strategy_tag": None,
        "existing_factor_weights": [],
        "active_risk_factors": [],
    }
    active_params: dict[str, Any] | None = None
    try:
        from engine.supabase_repo import SupabaseReadOnlyRepo

        repo = SupabaseReadOnlyRepo(use_dev=use_dev)
        try:
            assets = repo.fetch_all("assets", order="행번호.asc")
            ctx["assets_rows"] = [r for r in assets if str(r.get("종목코드") or "").strip().upper() == ticker.upper()]
            ach = repo.fetch_all("asset_classification_history", order="ticker_code.asc,effective_from.asc")
            ctx["classification_history"] = [r for r in ach if str(r.get("ticker_code") or "").strip().upper() == ticker.upper()]
            tags = repo.fetch_all("asset_strategy_tags")
            for t in tags:
                if str(t.get("ticker_code") or "").strip().upper() == ticker.upper():
                    ctx["existing_strategy_tag"] = t
                    break
            fw = repo.fetch_all("asset_factor_weights")
            ctx["existing_factor_weights"] = [w for w in fw if str(w.get("ticker_code") or "").strip().upper() == ticker.upper()]
            ctx["active_risk_factors"] = repo.fetch_risk_factors(include_inactive=False)
            active_params = repo.fetch_active_parameter_bundle()
        finally:
            repo.close()
    except Exception as exc:
        ctx["db_error"] = str(exc)
    return ctx, active_params


def research_product(
    ticker: str,
    name: str | None = None,
    asset_class: str | None = None,
    sub_class1: str | None = None,
    sub_class2: str | None = None,
    currency: str | None = None,
    use_dev: bool = False,
) -> dict[str, Any]:
    clean_ticker = str(ticker or "").strip()
    db_ctx, active_params = load_db_context(clean_ticker, use_dev=use_dev)
    first_asset = (db_ctx.get("assets_rows") or [{}])[0]

    eff_name = name or first_asset.get("상품명") or first_asset.get("종목명")
    eff_a1 = asset_class or first_asset.get("자산군")
    eff_a2 = sub_class1 or first_asset.get("세부자산군")
    eff_a3 = sub_class2 or first_asset.get("세부자산군2")
    eff_cur = currency or first_asset.get("통화")

    inst_type = detect_instrument_type(clean_ticker, eff_name, eff_a1)
    isin = kr_ticker_to_isin(clean_ticker)

    profile: dict[str, Any] = {}
    holdings: list[dict[str, Any]] = []
    if inst_type in ("kr_etf", "kr_etf_or_stock"):
        profile = fetch_naver_etf_analysis(clean_ticker)
        holdings = fetch_wisereport_etf_holdings(clean_ticker)
        if not eff_name and profile.get("stock_name"):
            eff_name = profile.get("stock_name")
    elif inst_type == "kr_fund":
        profile = fetch_funddoctor_profile(clean_ticker)
        if not eff_name and profile.get("펀드명"):
            eff_name = profile.get("펀드명")
    elif inst_type == "us_etf_or_stock":
        profile = fetch_yfinance_profile(clean_ticker)
        if not eff_name and profile.get("name"):
            eff_name = profile.get("name")

    ref_urls = build_reference_urls(
        clean_ticker,
        isin=isin,
        name=eff_name,
        issuer=profile.get("issuer"),
    )

    beta_info = compute_beta_eq_estimate(
        ticker=clean_ticker,
        name=eff_name,
        asset_portfolio=profile.get("asset_portfolio"),
        asset_class=eff_a1,
        currency_hint=eff_cur,
        instrument_type=inst_type,
        active_params=active_params,
    )

    return {
        "ticker": clean_ticker,
        "name": eff_name,
        "isin": isin,
        "instrument_type": inst_type,
        "classification": {"자산군": eff_a1, "세부자산군": eff_a2, "세부자산군2": eff_a3, "통화": eff_cur},
        "reference_urls": ref_urls,
        "profile": profile,
        "wisereport_holdings": holdings,
        "beta_eq_estimate": beta_info,
        "db_context": db_ctx,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch ETF/Fund/Stock research profile and KRW OLS beta_eq")
    parser.add_argument("--ticker", required=True)
    parser.add_argument("--name", default=None)
    parser.add_argument("--asset-class", default=None)
    parser.add_argument("--currency", default=None)
    parser.add_argument("--dev", action="store_true")
    args = parser.parse_args()
    res = research_product(
        ticker=args.ticker,
        name=args.name,
        asset_class=args.asset_class,
        currency=args.currency,
        use_dev=args.dev,
    )
    print(json.dumps(res, ensure_ascii=False, indent=2, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
