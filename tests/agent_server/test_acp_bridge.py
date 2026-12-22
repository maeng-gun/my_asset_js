from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

import pytest

from agent_server.agent_manager import AgentSessionManager
from agent_server.config_loader import AgentRuntimeConfig
from agent_server.mcp_portfolio_server import build_mcp_server


MOCK_ACP_SCRIPT = r"""
import json, sys

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    req_id = msg.get("id")
    method = msg.get("method")
    params = msg.get("params") or {}

    if method == "initialize":
        print(json.dumps({"jsonrpc": "2.0", "id": req_id, "result": {"protocolVersion": 1}}), flush=True)
    elif method == "session/new":
        print(json.dumps({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "sessionId": "acp-sess-1",
                "models": {"availableModels": [{"modelId": "gemini-helium-medium", "name": "Gemini Helium (Medium)"}]}
            }
        }), flush=True)
    elif method == "session/set_model":
        print(json.dumps({"jsonrpc": "2.0", "id": req_id, "result": {}}), flush=True)
    elif method == "session/prompt":
        sid = params["sessionId"]
        # 1. Ask permission for forbidden edit (should be denied by policy_hooks)
        print(json.dumps({
            "jsonrpc": "2.0",
            "id": 9001,
            "method": "session/request_permission",
            "params": {
                "sessionId": sid,
                "toolCall": {"title": "edit_file", "kind": "edit", "rawInput": {"path": "src/app/page.tsx"}},
                "options": [
                    {"optionId": "allow_once", "kind": "allow_once"},
                    {"optionId": "reject_once", "kind": "reject_once"}
                ]
            }
        }), flush=True)
        resp_deny = json.loads(sys.stdin.readline())

        # 2. Emit tool_call + tool_call_update with Level 3 output_envelope
        env = {
            "command": "overview",
            "meta": {"as_of_date": "2026-12-05"},
            "charts": [{"id": "c1", "type": "pie", "title": "비중", "series": [{"data": []}]}],
            "deeplinks": [{"label": "보유현황", "route": "/holdings"}],
            "draft_actions": []
        }
        print(json.dumps({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": sid,
                "update": {"sessionUpdate": "tool_call", "toolCallId": "tc1", "title": "cio_overview", "rawInput": {}}
            }
        }), flush=True)
        print(json.dumps({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": sid,
                "update": {
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": "tc1",
                    "title": "cio_overview",
                    "status": "completed",
                    "rawOutput": json.dumps(env)
                }
            }
        }), flush=True)
        print(json.dumps({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": sid,
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": {"type": "text", "text": f"deny={resp_deny['result']['outcome']['optionId']} ok"}
                }
            }
        }), flush=True)
        print(json.dumps({"jsonrpc": "2.0", "id": req_id, "result": {"stopReason": "end_turn"}}), flush=True)
"""


@pytest.fixture
def acp_cfg(tmp_path: Path) -> AgentRuntimeConfig:
    proj = tmp_path / "my_asset_js"
    vault = tmp_path / "My-Wiki"
    sessions = tmp_path / "sessions"
    (proj / "src" / "app").mkdir(parents=True)
    (vault / "000. Inbox").mkdir(parents=True)
    sessions.mkdir(parents=True)
    return AgentRuntimeConfig(
        project_root=proj,
        obsidian_vault_path=vault,
        skills_paths=[],
        sessions_save_dir=sessions,
        default_model="gemini-helium-medium",
        fast_model="gemini-4-neon-low",
        portfolio_cio_cli_prefix="python -m portfolio_cio",
        allowed_write_globs=["000. Inbox/*.md"],
        agy_cli_path="mock-agy",
    )


def test_mcp_portfolio_server_registers_tools():
    root = Path(__file__).resolve().parent.parent.parent
    mcp = build_mcp_server(root)
    assert mcp.name == "portfolio_cio"


def test_acp_bridge_streaming_permission_and_envelope(acp_cfg: AgentRuntimeConfig, tmp_path: Path):
    mock_script = tmp_path / "mock_acp.py"
    mock_script.write_text(MOCK_ACP_SCRIPT, encoding="utf-8")

    async def _run():
        mgr = AgentSessionManager(
            acp_cfg,
            acp_command_override=[sys.executable, str(mock_script)],
        )
        sess = mgr.create_session(title="ACP 테스트")
        events = []
        async for ev in mgr.stream_chat(sess["id"], "포트폴리오 요약해줘"):
            events.append(ev)
        await mgr.shutdown()

        event_names = [e["event"] for e in events]
        assert "tool_call" in event_names
        assert "tool_result" in event_names
        assert "envelope" in event_names
        assert "token" in event_names
        assert "done" in event_names

        tokens = "".join(e["data"]["text"] for e in events if e["event"] == "token")
        assert "deny=reject_once ok" in tokens

        envelopes = [e["data"] for e in events if e["event"] == "envelope"]
        assert envelopes[0]["command"] == "overview"
        assert envelopes[0]["deeplinks"][0]["route"] == "/holdings"

    asyncio.run(_run())
