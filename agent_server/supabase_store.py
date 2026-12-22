from __future__ import annotations

import argparse
import json
import os
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from dotenv import load_dotenv

try:
    from supabase import Client, create_client
except Exception:  # pragma: no cover - optional in minimal test envs
    Client = Any  # type: ignore[assignment,misc]
    create_client = None  # type: ignore[assignment]


MODEL_NORMALIZATION_MAP: dict[str, str] = {
    "gemini-4-hydrogen": "gemini-helium-medium",
    "gemini-4-hydrogen-low": "gemini-helium-low",
    "gemini-4-hydrogen-medium": "gemini-helium-medium",
    "gemini-4-hydrogen-high": "gemini-helium-high",
    "gemini-4-hydrogen-xhigh": "gemini-helium-xhigh",
}

DEFAULT_HELIUM_MODEL = "gemini-helium-medium"


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def normalize_model_id(model: str | None) -> str:
    raw = (model or "").strip()
    if not raw:
        return DEFAULT_HELIUM_MODEL
    lowered = raw.lower()
    if lowered in MODEL_NORMALIZATION_MAP:
        return MODEL_NORMALIZATION_MAP[lowered]
    if lowered.startswith("gemini-4-hydrogen"):
        return lowered.replace("gemini-4-hydrogen", "gemini-helium", 1)
    return raw


def _is_valid_uuid(value: str | None) -> bool:
    if not value:
        return False
    try:
        uuid.UUID(str(value))
        return True
    except (ValueError, TypeError):
        return False


def _ensure_env_loaded(project_root: Path | None = None) -> None:
    root = project_root or Path(__file__).resolve().parent.parent
    env_local = root / ".env.local"
    if env_local.exists():
        load_dotenv(env_local, override=False)


def _safe_read_json(file_path: Path) -> Any | None:
    try:
        if not file_path.exists():
            return None
        return json.loads(file_path.read_text(encoding="utf-8"))
    except Exception:
        return None


def build_local_guide_payload(project_root: Path) -> dict[str, Any] | None:
    """Mirror src/lib/local-guide.ts loadLocalGuidePayload() structure."""
    skill_dir = project_root / ".agents" / "skills" / "portfolio_cio"
    catalog_path = os.getenv("LOCAL_CIO_GUIDE_PATH", "").strip()
    catalog_file = Path(catalog_path) if catalog_path else (skill_dir / "docs" / "guide_catalog.json")

    catalog = _safe_read_json(catalog_file)
    if not isinstance(catalog, dict) or not isinstance(catalog.get("sections"), list):
        return None

    alert_rules = _safe_read_json(skill_dir / "references" / "alert_rules.json")
    raw_profile = _safe_read_json(skill_dir / "references" / "account_profile.json")
    raw_tags = _safe_read_json(skill_dir / "references" / "exposure_tags.json")

    account_tax_meta: dict[str, Any] | None = None
    if isinstance(raw_profile, dict):
        offsets = raw_profile.get("tax_offsets") or {}
        spouse_ext_raw = (offsets.get("배우자") or {}).get("external_pension_insurance_krw")
        try:
            spouse_ext = float(spouse_ext_raw) if spouse_ext_raw is not None else 0.0
        except (TypeError, ValueError):
            spouse_ext = 0.0
        th = raw_profile.get("tax_thresholds") or {}
        major7 = raw_profile.get("major_7_mapping")
        account_tax_meta = {
            "spouseExternalPensionInsuranceKrw": spouse_ext,
            "taxThresholds": {
                "financialIncomeKrw": float(th.get("financial_income_krw") or 20000000),
                "overseasCapgainDeductionKrw": float(th.get("overseas_capgain_deduction_krw") or 2500000),
                "pensionTaxCreditLimitKrw": float(th.get("pension_tax_credit_limit_krw") or 9000000),
                "pensionTotalAnnualLimitKrw": float(th.get("pension_total_annual_limit_krw") or 18000000),
                "isaAnnualLimitKrw": float(th.get("isa_annual_limit_krw") or 20000000),
                "isaTotalLimitKrw": float(th.get("isa_total_limit_krw") or 100000000),
                "childGift10yLimitKrw": float(th.get("child_gift_10y_limit_krw") or 20000000),
            },
            "major7Mapping": major7 if isinstance(major7, list) else [],
        }

    tickers_map = raw_tags.get("tickers") if isinstance(raw_tags, dict) else None
    tagged_count = len(tickers_map) if isinstance(tickers_map, dict) else 0

    return {
        "catalog": catalog,
        "alertRules": alert_rules if isinstance(alert_rules, dict) else None,
        "accountTaxMeta": account_tax_meta,
        "taggedTickersCount": tagged_count,
    }


def _normalize_alerts_result(res: Any) -> dict[str, Any]:
    checked_at = _now_iso()
    if not isinstance(res, dict):
        return {"count": 0, "alerts": [], "available": False, "checked_at": checked_at}

    summary = res.get("summary", {}) if isinstance(res.get("summary"), dict) else {}
    tables = res.get("tables", []) if isinstance(res.get("tables"), list) else []
    rows = tables[0].get("rows", []) if tables and isinstance(tables[0], dict) else []
    sev_rank = {"Critical": 0, "Warning": 1, "Info": 2}
    normalized: list[dict[str, Any]] = []
    for r in rows:
        if not isinstance(r, dict):
            continue
        sev = str(r.get("심각도") or r.get("severity") or "Info")
        normalized.append(
            {
                "severity": sev,
                "category": str(r.get("영역") or r.get("category") or "기타"),
                "title": str(r.get("경보제목") or r.get("title") or ""),
                "detail": str(r.get("상세내용") or r.get("detail") or r.get("message") or ""),
                "route": str(r.get("추천화면") or r.get("route") or ""),
                "tab": str(r.get("추천탭") or r.get("tab") or ""),
            }
        )
    normalized.sort(key=lambda a: (sev_rank.get(a["severity"], 9), a["category"], a["title"]))
    count = int(summary.get("total_alerts") or summary.get("alert_count") or len(normalized))
    return {
        "count": count,
        "alerts": normalized,
        "summary": summary,
        "available": True,
        "checked_at": checked_at,
    }


class SupabaseAgentStore:
    """Supabase-backed SSOT store for CIO agent sessions, messages, and runtime snapshots."""

    def __init__(self, project_root: Path | None = None, enabled: bool | None = None) -> None:
        self.project_root = (project_root or Path(__file__).resolve().parent.parent).resolve()
        self._client: Client | None = None
        self._forced_enabled = enabled
        self._init_error: str | None = None
        self.enabled = self._resolve_enabled()

    def _resolve_enabled(self) -> bool:
        if self._forced_enabled is False:
            return False
        if os.getenv("AGENT_DISABLE_SUPABASE", "").strip().lower() in ("1", "true", "yes"):
            return False
        if create_client is None:
            self._init_error = "supabase package not installed"
            return False
        _ensure_env_loaded(self.project_root)
        url = (os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL") or "").strip()
        key = (os.getenv("SUPABASE_SERVICE_ROLE_KEY") or "").strip()
        if not url or not key:
            self._init_error = "SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing"
            return False
        return True

    def _get_client(self) -> Client:
        if not self.enabled:
            raise RuntimeError(self._init_error or "SupabaseAgentStore is disabled")
        if self._client is None:
            _ensure_env_loaded(self.project_root)
            url = (os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL") or "").strip()
            key = (os.getenv("SUPABASE_SERVICE_ROLE_KEY") or "").strip()
            self._client = create_client(url, key)
        return self._client

    def list_sessions(self) -> list[dict[str, Any]]:
        client = self._get_client()
        resp = (
            client.table("cio_agent_sessions")
            .select("id,title,model,source,message_count,updated_at,created_at")
            .order("updated_at", desc=True)
            .execute()
        )
        rows = resp.data or []
        return [
            {
                "id": str(r["id"]),
                "title": str(r.get("title") or "새 대화"),
                "model": normalize_model_id(r.get("model")),
                "source": str(r.get("source") or "desktop"),
                "updated_at": str(r.get("updated_at") or _now_iso()),
                "message_count": int(r.get("message_count") or 0),
            }
            for r in rows
        ]

    def get_session(self, session_id: str) -> dict[str, Any] | None:
        if not _is_valid_uuid(session_id):
            return None
        client = self._get_client()
        resp = (
            client.table("cio_agent_sessions")
            .select("id,title,model,source,message_count,updated_at,created_at")
            .eq("id", session_id)
            .limit(1)
            .execute()
        )
        rows = resp.data or []
        if not rows:
            return None
        r = rows[0]
        return {
            "id": str(r["id"]),
            "title": str(r.get("title") or "새 대화"),
            "model": normalize_model_id(r.get("model")),
            "source": str(r.get("source") or "desktop"),
            "updated_at": str(r.get("updated_at") or _now_iso()),
            "created_at": str(r.get("created_at") or _now_iso()),
            "message_count": int(r.get("message_count") or 0),
        }

    def create_session(
        self,
        title: str | None = None,
        model: str | None = None,
        source: str = "desktop",
        session_id: str | None = None,
    ) -> dict[str, Any]:
        client = self._get_client()
        now = _now_iso()
        sid = session_id if _is_valid_uuid(session_id) else str(uuid.uuid4())
        payload = {
            "id": sid,
            "title": (title or "새 대화").strip() or "새 대화",
            "model": normalize_model_id(model),
            "source": source,
            "message_count": 0,
            "created_at": now,
            "updated_at": now,
        }
        client.table("cio_agent_sessions").insert(payload).execute()
        return {
            "id": sid,
            "title": payload["title"],
            "model": payload["model"],
            "source": source,
            "updated_at": now,
            "message_count": 0,
        }

    def update_session(
        self,
        session_id: str,
        *,
        title: str | None = None,
        model: str | None = None,
        updated_at: str | None = None,
    ) -> None:
        if not _is_valid_uuid(session_id):
            return
        updates: dict[str, Any] = {}
        if title is not None:
            updates["title"] = title
        if model is not None:
            updates["model"] = normalize_model_id(model)
        if updated_at is not None:
            updates["updated_at"] = updated_at
        if not updates:
            return
        client = self._get_client()
        client.table("cio_agent_sessions").update(updates).eq("id", session_id).execute()

    def delete_session(self, session_id: str) -> bool:
        if not _is_valid_uuid(session_id):
            return False
        existing = self.get_session(session_id)
        if not existing:
            return False
        client = self._get_client()
        client.table("cio_agent_sessions").delete().eq("id", session_id).execute()
        return True

    def get_messages(self, session_id: str) -> list[dict[str, Any]]:
        if not _is_valid_uuid(session_id):
            raise KeyError(session_id)
        if self.get_session(session_id) is None:
            raise KeyError(session_id)
        client = self._get_client()
        resp = (
            client.table("cio_agent_messages")
            .select("id,role,content,envelopes,tool_calls,approvals,created_at")
            .eq("session_id", session_id)
            .order("created_at", desc=False)
            .execute()
        )
        rows = resp.data or []
        out: list[dict[str, Any]] = []
        for r in rows:
            item: dict[str, Any] = {
                "id": str(r["id"]),
                "role": str(r["role"]),
                "content": str(r.get("content") or ""),
                "timestamp": str(r.get("created_at") or _now_iso()),
            }
            envelopes = r.get("envelopes")
            tool_calls = r.get("tool_calls")
            approvals = r.get("approvals")
            if isinstance(envelopes, list) and envelopes:
                item["envelopes"] = envelopes
            elif r["role"] == "assistant":
                item["envelopes"] = []
            if isinstance(tool_calls, list) and tool_calls:
                item["tool_calls"] = tool_calls
            elif r["role"] == "assistant":
                item["tool_calls"] = []
            if isinstance(approvals, list) and approvals:
                item["approvals"] = approvals
            elif r["role"] == "assistant":
                item["approvals"] = []
            out.append(item)
        return out

    def append_message(
        self,
        session_id: str,
        role: str,
        content: str,
        *,
        envelopes: list[dict[str, Any]] | None = None,
        tool_calls: list[dict[str, Any]] | None = None,
        approvals: list[dict[str, Any]] | None = None,
        msg_id: str | None = None,
        created_at: str | None = None,
    ) -> dict[str, Any]:
        client = self._get_client()
        mid = msg_id if _is_valid_uuid(msg_id) else str(uuid.uuid4())
        ts = created_at or _now_iso()
        row = {
            "id": mid,
            "session_id": session_id,
            "role": role if role in ("user", "assistant", "system") else "assistant",
            "content": content or "",
            "envelopes": envelopes if isinstance(envelopes, list) else [],
            "tool_calls": tool_calls if isinstance(tool_calls, list) else [],
            "approvals": approvals if isinstance(approvals, list) else [],
            "created_at": ts,
        }
        client.table("cio_agent_messages").insert(row).execute()
        return {
            "id": mid,
            "role": row["role"],
            "content": row["content"],
            "envelopes": row["envelopes"],
            "tool_calls": row["tool_calls"],
            "approvals": row["approvals"],
            "timestamp": ts,
        }

    def upsert_runtime_snapshot(self, key: str, payload: dict[str, Any]) -> None:
        client = self._get_client()
        client.table("cio_runtime_snapshots").upsert(
            {
                "key": key,
                "payload": payload,
                "updated_at": _now_iso(),
            },
            on_conflict="key",
        ).execute()

    def migrate_local_sessions(self, candidate_paths: list[Path] | None = None) -> dict[str, int]:
        paths = candidate_paths or [
            self.project_root / "secret" / "agent_sessions" / "sessions_index.json",
            self.project_root / ".local_agent_sessions" / "sessions_index.json",
        ]
        client = self._get_client()
        migrated_sessions = 0
        migrated_messages = 0
        seen_sids: set[str] = set()

        for path in paths:
            if not path.exists():
                continue
            raw = _safe_read_json(path)
            if not isinstance(raw, dict):
                continue

            for raw_sid, sess in raw.items():
                if not isinstance(sess, dict):
                    continue
                sid = str(sess.get("id") or raw_sid)
                if not _is_valid_uuid(sid):
                    sid = str(uuid.uuid5(uuid.NAMESPACE_URL, f"my_asset_cio_session:{sid}"))
                if sid in seen_sids:
                    continue
                seen_sids.add(sid)

                msgs = sess.get("messages") if isinstance(sess.get("messages"), list) else []
                created_at = str(sess.get("created_at") or sess.get("updated_at") or _now_iso())
                updated_at = str(sess.get("updated_at") or created_at)
                session_row = {
                    "id": sid,
                    "title": str(sess.get("title") or "새 대화").strip() or "새 대화",
                    "model": normalize_model_id(sess.get("model")),
                    "source": str(sess.get("source") or "desktop"),
                    "created_at": created_at,
                    "updated_at": updated_at,
                }
                client.table("cio_agent_sessions").upsert(session_row, on_conflict="id").execute()
                migrated_sessions += 1

                msg_rows: list[dict[str, Any]] = []
                for idx, m in enumerate(msgs):
                    if not isinstance(m, dict):
                        continue
                    mid = str(m.get("id") or "")
                    if not _is_valid_uuid(mid):
                        mid = str(uuid.uuid5(uuid.NAMESPACE_URL, f"my_asset_cio_msg:{sid}:{idx}"))
                    role = str(m.get("role") or "assistant")
                    if role not in ("user", "assistant", "system"):
                        role = "assistant"
                    msg_rows.append(
                        {
                            "id": mid,
                            "session_id": sid,
                            "role": role,
                            "content": str(m.get("content") or ""),
                            "envelopes": m.get("envelopes") if isinstance(m.get("envelopes"), list) else [],
                            "tool_calls": m.get("tool_calls") if isinstance(m.get("tool_calls"), list) else [],
                            "approvals": m.get("approvals") if isinstance(m.get("approvals"), list) else [],
                            "created_at": str(m.get("timestamp") or created_at),
                        }
                    )

                if msg_rows:
                    for i in range(0, len(msg_rows), 50):
                        chunk = msg_rows[i : i + 50]
                        client.table("cio_agent_messages").upsert(chunk, on_conflict="id").execute()
                    migrated_messages += len(msg_rows)

                # Recompute exact message_count idempotently after upsert
                cnt_resp = (
                    client.table("cio_agent_messages")
                    .select("id", count="exact")
                    .eq("session_id", sid)
                    .execute()
                )
                exact_count = int(cnt_resp.count if cnt_resp.count is not None else len(msg_rows))
                client.table("cio_agent_sessions").update(
                    {"message_count": exact_count, "updated_at": updated_at}
                ).eq("id", sid).execute()

        return {"sessions": migrated_sessions, "messages": migrated_messages}

    def sync_guide_snapshot(self) -> bool:
        payload = build_local_guide_payload(self.project_root)
        if not payload:
            return False
        self.upsert_runtime_snapshot("guide_payload", payload)
        return True

    def sync_alerts_snapshot(self) -> dict[str, Any]:
        from .tools.portfolio_db import _ensure_cio_engine_on_path

        cio_engine = _ensure_cio_engine_on_path(self.project_root)
        if cio_engine is None or not hasattr(cio_engine, "run_alerts"):
            return {"count": 0, "alerts": [], "available": False, "checked_at": _now_iso()}
        raw = cio_engine.run_alerts()
        normalized = _normalize_alerts_result(raw)
        if normalized.get("available"):
            self.upsert_runtime_snapshot("alerts_summary", normalized)
        return normalized


def main() -> None:
    parser = argparse.ArgumentParser(description="Supabase store utilities for My Asset CIO agent")
    parser.add_argument("--project-root", default=None)
    parser.add_argument("--migrate-sessions", action="store_true")
    parser.add_argument("--sync-guide", action="store_true")
    parser.add_argument("--sync-alerts", action="store_true")
    args = parser.parse_args()

    root = Path(args.project_root).resolve() if args.project_root else Path(__file__).resolve().parent.parent
    store = SupabaseAgentStore(project_root=root)
    if not store.enabled:
        print(f"[ERROR] SupabaseAgentStore disabled: {store._init_error}", file=sys.stderr)
        sys.exit(1)

    if args.migrate_sessions:
        res = store.migrate_local_sessions()
        print(f"[OK] Migrated sessions={res['sessions']}, messages={res['messages']}")

    if args.sync_guide:
        ok = store.sync_guide_snapshot()
        print(f"[{'OK' if ok else 'SKIP'}] sync-guide={ok}")

    if args.sync_alerts:
        res = store.sync_alerts_snapshot()
        print(f"[OK] sync-alerts available={res.get('available')} count={res.get('count')} checked_at={res.get('checked_at')}")


if __name__ == "__main__":
    main()
