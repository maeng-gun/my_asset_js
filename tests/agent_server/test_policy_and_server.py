from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from agent_server.config_loader import AgentRuntimeConfig
from agent_server.policy_hooks import ApprovalCoordinator, evaluate_tool_policy
from agent_server.server import create_app
from agent_server.tools.portfolio_db import ALLOWED_READ_TABLES, query_portfolio_db, validate_readonly_sql


@pytest.fixture(autouse=True)
def _disable_supabase_in_tests(monkeypatch):
    monkeypatch.setenv("AGENT_DISABLE_SUPABASE", "1")


@pytest.fixture
def sample_cfg(tmp_path: Path) -> AgentRuntimeConfig:
    proj = tmp_path / "my_asset_js"
    vault = tmp_path / "My-Wiki"
    sessions = tmp_path / "sessions"
    (proj / "src").mkdir(parents=True)
    (vault / "000. Inbox").mkdir(parents=True)
    (vault / "100. Concepts").mkdir(parents=True)
    (vault / "400. Wiki").mkdir(parents=True)
    (vault / "900. config" / "910. Attached").mkdir(parents=True)
    sessions.mkdir(parents=True)

    return AgentRuntimeConfig(
        project_root=proj,
        obsidian_vault_path=vault,
        skills_paths=[],
        sessions_save_dir=sessions,
        default_model="gemini-3.1-pro",
        fast_model="gemini-3.8-flash",
        portfolio_cio_cli_prefix="python -m portfolio_cio",
        allowed_write_globs=["000. Inbox/*.md", "900. config/910. Attached/**/*"],
    )


def test_sql_readonly_and_deprecated_table_blocking():
    ok, _ = validate_readonly_sql("SELECT * FROM asset_transactions LIMIT 10")
    assert ok is True

    ok, msg = validate_readonly_sql("DELETE FROM asset_transactions")
    assert ok is False and "읽기 전용" in msg

    ok, msg = validate_readonly_sql("SELECT * FROM holdings LIMIT 5")
    assert ok is False and "폐기된 테이블" in msg

    ok, msg = validate_readonly_sql("SELECT * FROM macro_scores")
    assert ok is False and "폐기된 테이블" in msg

    ok, msg = validate_readonly_sql("SELECT 1; DROP TABLE assets;")
    assert ok is False


def test_query_portfolio_db_rejects_deprecated_and_unknown_tables():
    res1 = query_portfolio_db("holdings")
    assert "폐기된 테이블" in res1

    res2 = query_portfolio_db("unknown_secret_table")
    assert "허용되지 않은 테이블" in res2

    assert {"assets_daily", "latest_portfolio_summary", "liabilities", "risk_factors", "parameter_sets"}.issubset(
        ALLOWED_READ_TABLES
    )
    assert "holdings" not in ALLOWED_READ_TABLES
    assert "asset_ratio" not in ALLOWED_READ_TABLES


def test_policy_hooks_three_tier_decisions(sample_cfg: AgentRuntimeConfig):
    # Auto-approve read inside project & vault
    assert evaluate_tool_policy("view_file", {"Path": str(sample_cfg.project_root / "src" / "a.ts")}, sample_cfg).decision == "allow"
    assert evaluate_tool_policy("view_file", {"Path": str(sample_cfg.obsidian_vault_path / "400. Wiki" / "x.md")}, sample_cfg).decision == "allow"

    # Auto-approve custom tools (including MCP-prefixed names)
    assert evaluate_tool_policy("query_portfolio_db", {"table_name": "assets"}, sample_cfg).decision == "allow"
    assert evaluate_tool_policy("cio_overview", {}, sample_cfg).decision == "allow"
    assert evaluate_tool_policy("mcp__portfolio_cio__cio_overview", {}, sample_cfg).decision == "allow"
    assert evaluate_tool_policy("portfolio_cio/query_portfolio_db", {}, sample_cfg).decision == "allow"

    # Auto-approve My-Wiki 000. Inbox/*.md and 910. Attached
    assert evaluate_tool_policy(
        "write_to_file",
        {"TargetFile": str(sample_cfg.obsidian_vault_path / "000. Inbox" / "daily_brief.md")},
        sample_cfg,
    ).decision == "allow"
    assert evaluate_tool_policy(
        "write_to_file",
        {"TargetFile": str(sample_cfg.obsidian_vault_path / "900. config" / "910. Attached" / "c1.png")},
        sample_cfg,
    ).decision == "allow"

    # Hard deny my_asset_js code modification
    assert evaluate_tool_policy(
        "replace_file_content",
        {"TargetFile": str(sample_cfg.project_root / "src" / "page.tsx")},
        sample_cfg,
    ).decision == "deny"

    # Hard deny My-Wiki protected folders
    assert evaluate_tool_policy(
        "write_to_file",
        {"TargetFile": str(sample_cfg.obsidian_vault_path / "400. Wiki" / "note.md")},
        sample_cfg,
    ).decision == "deny"
    assert evaluate_tool_policy(
        "write_to_file",
        {"TargetFile": str(sample_cfg.obsidian_vault_path / "100. Concepts" / "note.md")},
        sample_cfg,
    ).decision == "deny"

    # Shell commands: portfolio_cio CLI auto-approved, general shell asks HITL
    assert evaluate_tool_policy("run_command", {"CommandLine": "python -m portfolio_cio overview"}, sample_cfg).decision == "allow"
    assert evaluate_tool_policy("run_command", {"CommandLine": "python -m portfolio_cio overview && dir"}, sample_cfg).decision == "ask"
    assert evaluate_tool_policy("run_command", {"CommandLine": "git status"}, sample_cfg).decision == "ask"


def test_hitl_approval_coordinator():
    async def _run():
        coord = ApprovalCoordinator(timeout_seconds=0.2)
        events = []

        async def emit(ev):
            events.append(ev)

        task = asyncio.create_task(
            coord.request_approval("s1", "run_command", "git status", "needs approval", emit)
        )
        await asyncio.sleep(0.02)
        assert len(events) == 1
        approval_id = events[0]["data"]["approval_id"]
        assert coord.resolve(approval_id, True) is True
        assert await task is True

        # Timeout case emits tool_approval_expired
        timeout_events = []

        async def emit_timeout(ev):
            timeout_events.append(ev)

        timed_out = await coord.request_approval("s1", "run_command", "dir", "needs approval", emit_timeout)
        assert timed_out is False
        assert len(timeout_events) == 2
        assert timeout_events[0]["event"] == "tool_approval_required"
        assert timeout_events[0]["data"]["timeout_seconds"] == 0.2
        assert timeout_events[1]["event"] == "tool_approval_expired"
        assert timeout_events[1]["data"]["approval_id"] == timeout_events[0]["data"]["approval_id"]

    asyncio.run(_run())


def test_sidecar_auth_and_sessions_api(sample_cfg: AgentRuntimeConfig):
    app = create_app(cfg=sample_cfg, token="secret-token-123")
    client = TestClient(app)

    # /health works without token
    res_health = client.get("/health")
    assert res_health.status_code == 200
    assert res_health.json()["status"] == "ok"

    # /sessions requires X-Agent-Token
    assert client.get("/sessions").status_code == 401
    assert client.get("/sessions", headers={"X-Agent-Token": "wrong"}).status_code == 401

    headers = {"X-Agent-Token": "secret-token-123"}
    created = client.post("/sessions", json={"title": "테스트 세션"}, headers=headers)
    assert created.status_code == 200
    sid = created.json()["id"]

    listed = client.get("/sessions", headers=headers)
    assert listed.status_code == 200
    assert any(s["id"] == sid for s in listed.json())

    deleted = client.delete(f"/sessions/{sid}", headers=headers)
    assert deleted.status_code == 200


def test_sidecar_reloads_external_sessions_index_updates(sample_cfg: AgentRuntimeConfig):
    import json
    import time

    app = create_app(cfg=sample_cfg, token="secret-token-123")
    client = TestClient(app)
    headers = {"X-Agent-Token": "secret-token-123"}

    assert client.get("/sessions", headers=headers).json() == []

    # Simulate external update (e.g. Google Drive sync) to sessions_index.json
    time.sleep(0.02)
    index_path = sample_cfg.sessions_save_dir / "sessions_index.json"
    ext_sid = "ext-session-1"
    index_path.write_text(
        json.dumps(
            {
                ext_sid: {
                    "id": ext_sid,
                    "title": "동기화된 과거 대화",
                    "model": "gemini-4-hydrogen-medium",
                    "created_at": "2026-12-15T00:00:00+00:00",
                    "updated_at": "2026-12-15T00:01:00+00:00",
                    "messages": [
                        {"id": "m1", "role": "user", "content": "안녕", "timestamp": "2026-12-15T00:00:00+00:00"},
                        {"id": "m2", "role": "assistant", "content": "안녕하세요", "timestamp": "2026-12-15T00:01:00+00:00"},
                    ],
                }
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    listed = client.get("/sessions", headers=headers)
    assert listed.status_code == 200
    assert any(s["id"] == ext_sid and s["message_count"] == 2 and s["model"] == "gemini-helium-medium" for s in listed.json())

    health = client.get("/health")
    assert health.status_code == 200
    model_ids = [m["id"] for m in health.json()["models"]]
    assert "gemini-helium-medium" in model_ids
    assert all("hydrogen" not in mid for mid in model_ids)

    msgs = client.get(f"/sessions/{ext_sid}/messages", headers=headers)
    assert msgs.status_code == 200
    assert len(msgs.json()) == 2
    assert msgs.json()[1]["content"] == "안녕하세요"


def test_load_agent_config_sessions_save_dir(tmp_path: Path):
    import json
    from agent_server.config_loader import load_agent_config

    proj = tmp_path / "repo"
    secret = proj / "secret"
    secret.mkdir(parents=True)

    # 1) Relative sessions_save_dir resolves against project_root
    (secret / "agent_config.json").write_text(
        json.dumps({"project_root": str(proj), "sessions_save_dir": "secret/agent_sessions"}),
        encoding="utf-8",
    )
    cfg = load_agent_config(proj)
    assert cfg.sessions_save_dir == (secret / "agent_sessions").resolve()
    assert cfg.sessions_save_dir.exists()

    # 2) Omitted sessions_save_dir defaults to secret/agent_sessions when secret/ exists
    (secret / "agent_config.json").write_text(
        json.dumps({"project_root": str(proj)}),
        encoding="utf-8",
    )
    cfg_default = load_agent_config(proj)
    assert cfg_default.sessions_save_dir == (secret / "agent_sessions").resolve()


def test_files_reveal_resolution_and_security(sample_cfg: AgentRuntimeConfig, monkeypatch):
    from agent_server import server as srv

    target_ts = sample_cfg.project_root / "src" / "market-estimator.ts"
    target_ts.write_text("// test", encoding="utf-8")
    route_group_tsx = sample_cfg.project_root / "src" / "app" / "(dashboard)" / "FiveStageAttributionTab.tsx"
    route_group_tsx.parent.mkdir(parents=True, exist_ok=True)
    route_group_tsx.write_text("// route group test", encoding="utf-8")
    vault_note = sample_cfg.obsidian_vault_path / "000. Inbox" / "test note.md"
    vault_note.write_text("# test", encoding="utf-8")

    revealed_calls: list[Path] = []
    monkeypatch.setattr(srv, "_reveal_in_explorer", lambda p: revealed_calls.append(p))

    app = create_app(cfg=sample_cfg, token="secret-token-123")
    client = TestClient(app)
    headers = {"X-Agent-Token": "secret-token-123"}

    # Requires token
    assert client.post("/files/reveal", json={"target": str(target_ts)}).status_code == 401

    # Direct file:// URI with line fragment
    res_direct = client.post(
        "/files/reveal",
        json={"target": f"{target_ts.as_uri()}#L10-L20"},
        headers=headers,
    )
    assert res_direct.status_code == 200
    assert Path(res_direct.json()["path"]) == target_ts.resolve()

    # Cross-PC path fallback matching /my_asset_js/
    res_cross = client.post(
        "/files/reveal",
        json={"target": "file:///C:/Users/other-pc/Desktop/my_asset_js/src/market-estimator.ts#L646-L679"},
        headers=headers,
    )
    assert res_cross.status_code == 200
    assert Path(res_cross.json()["path"]) == target_ts.resolve()

    # Vault path with URL-encoded space
    res_vault = client.post(
        "/files/reveal",
        json={"target": f"file:///D:/SomeDrive/My-Wiki/000.%20Inbox/test%20note.md"},
        headers=headers,
    )
    assert res_vault.status_code == 200
    assert Path(res_vault.json()["path"]) == vault_note.resolve()

    # Direct file:// URI with Next.js route group parentheses (dashboard) and line fragment
    res_parens = client.post(
        "/files/reveal",
        json={"target": f"{route_group_tsx.as_uri()}#L98-L150"},
        headers=headers,
    )
    assert res_parens.status_code == 200
    assert Path(res_parens.json()["path"]) == route_group_tsx.resolve()

    # Reject outside paths & traversal
    outside = sample_cfg.project_root.parent / "outside.txt"
    outside.write_text("secret", encoding="utf-8")
    res_outside = client.post(
        "/files/reveal",
        json={"target": outside.as_uri()},
        headers=headers,
    )
    assert res_outside.status_code == 404

    res_traversal = client.post(
        "/files/reveal",
        json={"target": f"{sample_cfg.project_root.as_uri()}/../outside.txt"},
        headers=headers,
    )
    assert res_traversal.status_code == 404
    assert len(revealed_calls) == 4


def test_parse_agy_usage_json():
    from agent_server.server import _parse_agy_usage_json

    payload = {
        "command": {
            "data": {
                "groups": [
                    {
                        "name": "Other Models",
                        "buckets": [{"id": "other-5h", "window": "5h", "remaining_fraction": 0.1}],
                    },
                    {
                        "name": "Gemini Models",
                        "buckets": [
                            {
                                "id": "gemini-weekly",
                                "window": "weekly",
                                "remaining_fraction": 0.72,
                                "reset_time": "2026-12-28T00:00:00Z",
                                "description": "Weekly Gemini quota",
                            },
                            {
                                "id": "gemini-5h",
                                "window": "5h",
                                "remaining_fraction": 0.35,
                                "reset_time": "2026-12-21T18:00:00Z",
                                "description": "5h Gemini quota",
                            },
                        ],
                    },
                ]
            }
        }
    }

    parsed = _parse_agy_usage_json(payload, fetched_at="2026-12-21T14:00:00+00:00")
    assert parsed["available"] is True
    assert parsed["group_name"] == "Gemini Models"
    assert parsed["five_hour"]["used_pct"] == 65.0
    assert parsed["five_hour"]["remaining_pct"] == 35.0
    assert parsed["five_hour"]["reset_time"] == "2026-12-21T18:00:00Z"
    assert parsed["weekly"]["used_pct"] == 28.0
    assert parsed["weekly"]["remaining_pct"] == 72.0

    missing = _parse_agy_usage_json({"command": {"data": {"groups": []}}})
    assert missing["available"] is False


def test_usage_endpoint_cache_refresh_and_fallback(sample_cfg: AgentRuntimeConfig, monkeypatch):
    import json as _json
    from agent_server import server as srv

    cfg_with_cli = AgentRuntimeConfig(
        project_root=sample_cfg.project_root,
        obsidian_vault_path=sample_cfg.obsidian_vault_path,
        skills_paths=sample_cfg.skills_paths,
        sessions_save_dir=sample_cfg.sessions_save_dir,
        default_model=sample_cfg.default_model,
        fast_model=sample_cfg.fast_model,
        portfolio_cio_cli_prefix=sample_cfg.portfolio_cio_cli_prefix,
        allowed_write_globs=sample_cfg.allowed_write_globs,
        agy_cli_path="agy",
    )

    calls: list[tuple] = []
    mode = {"fail": False, "rem_5h": 0.6}

    class _FakeProc:
        def __init__(self, rc: int, out: bytes, err: bytes = b""):
            self.returncode = rc
            self._out = out
            self._err = err

        async def communicate(self):
            return self._out, self._err

        def kill(self):
            pass

        async def wait(self):
            return self.returncode

    async def _fake_exec(*args, **kwargs):
        calls.append(args)
        if mode["fail"]:
            return _FakeProc(1, b"", b"CLI error")
        body = _json.dumps(
            {
                "command": {
                    "data": {
                        "groups": [
                            {
                                "name": "Gemini Models",
                                "buckets": [
                                    {"id": "gemini-5h", "window": "5h", "remaining_fraction": mode["rem_5h"]},
                                    {"id": "gemini-weekly", "window": "weekly", "remaining_fraction": 0.8},
                                ],
                            }
                        ]
                    }
                }
            }
        ).encode("utf-8")
        return _FakeProc(0, body)

    monkeypatch.setattr(srv.asyncio, "create_subprocess_exec", _fake_exec)

    app = create_app(cfg=cfg_with_cli, token="secret-token-123")
    client = TestClient(app)
    headers = {"X-Agent-Token": "secret-token-123"}

    # Auth required
    assert client.get("/usage").status_code == 401

    # First call populates cache
    r1 = client.get("/usage", headers=headers)
    assert r1.status_code == 200
    assert r1.json()["available"] is True
    assert r1.json()["five_hour"]["used_pct"] == 40.0
    assert len(calls) == 1

    # Second call hits 30s TTL cache
    mode["rem_5h"] = 0.2
    r2 = client.get("/usage", headers=headers)
    assert r2.status_code == 200
    assert r2.json()["five_hour"]["used_pct"] == 40.0
    assert len(calls) == 1

    # refresh=1 bypasses cache
    r3 = client.get("/usage?refresh=1", headers=headers)
    assert r3.status_code == 200
    assert r3.json()["five_hour"]["used_pct"] == 80.0
    assert len(calls) == 2

    # Failure falls back safely with HTTP 200 available=false
    mode["fail"] = True
    r4 = client.get("/usage?refresh=1", headers=headers)
    assert r4.status_code == 200
    assert r4.json()["available"] is False
    assert "CLI error" in (r4.json().get("error") or "")

    # Missing agy_cli_path safe fallback
    app_no_cli = create_app(cfg=sample_cfg, token="secret-token-123")
    client_no_cli = TestClient(app_no_cli)
    r5 = client_no_cli.get("/usage", headers=headers)
    assert r5.status_code == 200
    assert r5.json()["available"] is False
