from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from agent_server.config_loader import AgentRuntimeConfig
from agent_server.policy_hooks import ApprovalCoordinator, evaluate_tool_policy
from agent_server.server import create_app
from agent_server.tools.portfolio_db import ALLOWED_READ_TABLES, query_portfolio_db, validate_readonly_sql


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

        # Timeout case
        timed_out = await coord.request_approval("s1", "run_command", "dir", "needs approval", emit)
        assert timed_out is False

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
    assert any(s["id"] == ext_sid and s["message_count"] == 2 for s in listed.json())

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
