from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import time
import uuid
from typing import Any, Awaitable, Callable

from .config_loader import AgentRuntimeConfig
from .policy_hooks import ApprovalCoordinator, evaluate_tool_policy


def _extract_envelopes_from_obj(obj: Any) -> list[dict[str, Any]]:
    """Extract Level 3 output_envelope dicts from tool_call_update payloads."""
    found: list[dict[str, Any]] = []
    required = {"command", "meta", "charts", "deeplinks", "draft_actions"}

    def _walk(val: Any) -> None:
        if isinstance(val, dict):
            if required.issubset(val.keys()):
                found.append(val)
                return
            for v in val.values():
                _walk(v)
        elif isinstance(val, list):
            for item in val:
                _walk(item)
        elif isinstance(val, str) and '"charts"' in val and '"deeplinks"' in val:
            try:
                parsed = json.loads(val)
                _walk(parsed)
            except Exception:
                pass

    _walk(obj)
    return found


def _pick_permission_option_id(options: list[dict[str, Any]], want_allow: bool) -> str:
    preferred_kinds = ("allow_once", "allow_always") if want_allow else ("reject_once", "reject_always")
    for kind in preferred_kinds:
        for opt in options:
            if opt.get("kind") == kind and opt.get("optionId"):
                return str(opt["optionId"])
    if options and options[0].get("optionId"):
        return str(options[0]["optionId"])
    return "allow_once" if want_allow else "reject_once"


class AcpBridgeClient:
    """Persistent JSON-RPC 2.0 client for `agy acp` (Agent Client Protocol)."""

    def __init__(
        self,
        cfg: AgentRuntimeConfig,
        approvals: ApprovalCoordinator,
        command_override: list[str] | None = None,
        idle_timeout_seconds: float = 300.0,
    ) -> None:
        self.cfg = cfg
        self.approvals = approvals
        self._command_override = command_override
        self.idle_timeout_seconds = idle_timeout_seconds
        self._proc: asyncio.subprocess.Process | None = None
        self._reader_task: asyncio.Task[None] | None = None
        self._stderr_task: asyncio.Task[None] | None = None
        self._stderr_tail: list[str] = []
        self._write_lock = asyncio.Lock()
        self._start_lock = asyncio.Lock()
        self._next_id = 1
        self._pending_rpc: dict[int, asyncio.Future[dict[str, Any]]] = {}
        self._session_emitters: dict[str, Callable[[dict[str, Any]], Awaitable[None]]] = {}
        self._session_local_ids: dict[str, str] = {}
        self._tool_call_names: dict[str, str] = {}
        self._last_activity_ts: dict[str, float] = {}
        self._in_approval_sessions: set[str] = set()
        self.discovered_models: list[dict[str, Any]] = []
        self.initialized = False

    def _build_command(self) -> list[str]:
        if self._command_override:
            return list(self._command_override)
        if not self.cfg.agy_cli_path:
            raise FileNotFoundError(
                "agy CLI를 찾을 수 없습니다. PowerShell에서 `irm https://antigravity.google/cli/install.ps1 | iex`를 실행해 설치하세요."
            )
        cmd = [self.cfg.agy_cli_path, "acp", "--stdio"]
        if self.cfg.obsidian_vault_path:
            cmd.extend(["--add-dir", str(self.cfg.obsidian_vault_path)])
        return cmd

    async def ensure_started(self) -> None:
        if self._proc is not None and self._proc.returncode is None and self.initialized:
            return

        async with self._start_lock:
            if self._proc is not None and self._proc.returncode is None and self.initialized:
                return

            cmd = self._build_command()
            creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
            self._proc = await asyncio.create_subprocess_exec(
                *cmd,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                cwd=str(self.cfg.project_root),
                limit=10 * 1024 * 1024,
                creationflags=creationflags,
            )
            self._reader_task = asyncio.create_task(self._read_loop())
            self._stderr_task = asyncio.create_task(self._drain_stderr())

            init_res = await self._request(
                "initialize",
                {
                    "protocolVersion": 1,
                    "clientCapabilities": {
                        "fs": {"readTextFile": False, "writeTextFile": False},
                        "terminal": False,
                    },
                    "clientInfo": {"name": "my_asset_desktop_agent", "version": "1.0.0"},
                },
                timeout=30.0,
            )
            self.initialized = True
            if isinstance(init_res, dict) and isinstance(init_res.get("models"), list):
                self.discovered_models = init_res["models"]

    async def _send_json(self, payload: dict[str, Any]) -> None:
        if not self._proc or not self._proc.stdin:
            raise RuntimeError("agy acp 프로세스가 실행 중이 아닙니다.")
        line = json.dumps(payload, ensure_ascii=False) + "\n"
        async with self._write_lock:
            self._proc.stdin.write(line.encode("utf-8"))
            await self._proc.stdin.drain()

    async def _request(
        self,
        method: str,
        params: dict[str, Any] | None = None,
        timeout: float | None = None,
    ) -> Any:
        req_id = self._next_id
        self._next_id += 1
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[dict[str, Any]] = loop.create_future()
        self._pending_rpc[req_id] = fut

        try:
            await self._send_json(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "method": method,
                    "params": params or {},
                }
            )
            msg = await asyncio.wait_for(fut, timeout=timeout) if timeout is not None else await fut
        except BaseException:
            self._pending_rpc.pop(req_id, None)
            raise
        if "error" in msg and msg["error"] is not None:
            err = msg["error"]
            raise RuntimeError(err.get("message") or json.dumps(err, ensure_ascii=False))
        return msg.get("result")

    async def _notify(self, method: str, params: dict[str, Any] | None = None) -> None:
        await self._send_json(
            {
                "jsonrpc": "2.0",
                "method": method,
                "params": params or {},
            }
        )

    async def _drain_stderr(self) -> None:
        assert self._proc and self._proc.stderr
        try:
            while True:
                raw_line = await self._proc.stderr.readline()
                if not raw_line:
                    break
                text = raw_line.decode("utf-8", errors="replace").strip()
                if text:
                    self._stderr_tail.append(text)
                    if len(self._stderr_tail) > 40:
                        del self._stderr_tail[:-40]
        except asyncio.CancelledError:
            raise
        except Exception:
            pass

    async def _read_loop(self) -> None:
        assert self._proc and self._proc.stdout
        try:
            while True:
                try:
                    raw_line = await self._proc.stdout.readline()
                except Exception:
                    break
                if not raw_line:
                    break
                text = raw_line.decode("utf-8", errors="replace").strip()
                if not text:
                    continue
                try:
                    msg = json.loads(text)
                except Exception:
                    continue

                if "id" in msg and "method" not in msg:
                    fut = self._pending_rpc.pop(msg["id"], None)
                    if fut and not fut.done():
                        fut.set_result(msg)
                elif "id" in msg and "method" in msg:
                    asyncio.create_task(self._handle_server_request(msg))
                elif "method" in msg:
                    await self._handle_notification(msg)
        finally:
            self.initialized = False
            for fut in self._pending_rpc.values():
                if not fut.done():
                    fut.set_exception(RuntimeError("agy acp 연결이 종료되었습니다."))
            self._pending_rpc.clear()

    async def _handle_notification(self, msg: dict[str, Any]) -> None:
        if msg.get("method") != "session/update":
            return
        params = msg.get("params") or {}
        acp_sid = str(params.get("sessionId") or "")
        self._last_activity_ts[acp_sid] = time.monotonic()
        emit = self._session_emitters.get(acp_sid)
        if emit is None:
            return

        update = params.get("update") or {}
        kind = update.get("sessionUpdate")

        if kind == "agent_message_chunk":
            content = update.get("content") or {}
            if content.get("type") == "text" and content.get("text"):
                await emit({"event": "token", "data": {"text": str(content["text"])}})

        elif kind == "tool_call":
            call_id = str(update.get("toolCallId") or uuid.uuid4())
            tool_name = str(update.get("title") or update.get("kind") or "tool")
            self._tool_call_names[call_id] = tool_name
            raw_input = update.get("rawInput") or {}
            await emit(
                {
                    "event": "tool_call",
                    "data": {
                        "call_id": call_id,
                        "tool_name": tool_name,
                        "args_summary": json.dumps(raw_input, ensure_ascii=False, default=str)[:240],
                        "auto_approved": True,
                    },
                }
            )

        elif kind == "tool_call_update":
            status = str(update.get("status") or "").lower()
            if status in ("completed", "failed", "cancelled", "canceled", "error"):
                call_id = str(update.get("toolCallId") or "")
                stored_name = self._tool_call_names.pop(call_id, None) if call_id else None
                tool_name = str(update.get("title") or stored_name or call_id or "tool")
                preview = "완료" if status == "completed" else ("취소됨" if "cancel" in status else "실패")
                await emit(
                    {
                        "event": "tool_result",
                        "data": {
                            "call_id": call_id,
                            "tool_name": tool_name,
                            "ok": status == "completed",
                            "preview": preview,
                        },
                    }
                )
                for env in _extract_envelopes_from_obj(update):
                    await emit({"event": "envelope", "data": env})

    async def _handle_server_request(self, msg: dict[str, Any]) -> None:
        req_id = msg["id"]
        method = msg.get("method")
        params = msg.get("params") or {}

        if method != "session/request_permission":
            await self._send_json(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32601, "message": f"Method not supported: {method}"},
                }
            )
            return

        acp_sid = str(params.get("sessionId") or "")
        self._last_activity_ts[acp_sid] = time.monotonic()
        local_sid = self._session_local_ids.get(acp_sid, acp_sid)
        emit = self._session_emitters.get(acp_sid)
        tool_call = params.get("toolCall") or {}
        call_id = str(tool_call.get("toolCallId") or "")
        options = params.get("options") or []

        raw_name = str(
            tool_call.get("toolName")
            or tool_call.get("name")
            or tool_call.get("title")
            or tool_call.get("kind")
            or "unknown_tool"
        )
        raw_input = tool_call.get("rawInput") if isinstance(tool_call.get("rawInput"), dict) else {}
        args = dict(raw_input)
        locations = tool_call.get("locations") or []
        if locations and isinstance(locations, list) and isinstance(locations[0], dict):
            if "path" not in args and locations[0].get("path"):
                args["path"] = locations[0]["path"]

        # Map ACP kind/title to policy_hooks tool categories when needed
        policy_tool_name = raw_name
        tc_kind = str(tool_call.get("kind") or "").lower()
        if "portfolio_cio" in str(tool_call).lower() or raw_name.startswith("cio_") or "query_portfolio_db" in raw_name:
            policy_tool_name = raw_name
        elif tc_kind == "edit" and policy_tool_name not in ("write_file", "edit_file", "replace_file_content"):
            policy_tool_name = "edit_file"
        elif tc_kind == "execute" and policy_tool_name not in ("run_command", "shell"):
            policy_tool_name = "run_command"
        elif tc_kind in ("read", "search") and policy_tool_name not in ("read_file", "view_file", "grep_search"):
            policy_tool_name = "read_file" if tc_kind == "read" else "grep_search"

        decision = evaluate_tool_policy(policy_tool_name, args, self.cfg)
        args_summary = json.dumps(args, ensure_ascii=False, default=str)[:240]

        if decision.decision == "allow":
            opt_id = _pick_permission_option_id(options, want_allow=True)
            await self._send_json(
                {"jsonrpc": "2.0", "id": req_id, "result": {"outcome": {"outcome": "selected", "optionId": opt_id}}}
            )
            return

        if decision.decision == "deny":
            if emit is not None:
                await emit(
                    {
                        "event": "tool_result",
                        "data": {
                            "call_id": call_id,
                            "tool_name": raw_name,
                            "ok": False,
                            "preview": f"차단됨: {decision.reason}",
                        },
                    }
                )
            opt_id = _pick_permission_option_id(options, want_allow=False)
            await self._send_json(
                {"jsonrpc": "2.0", "id": req_id, "result": {"outcome": {"outcome": "selected", "optionId": opt_id}}}
            )
            return

        # HITL ask
        approved = False
        if emit is not None:
            await emit({"event": "status", "data": {"state": "waiting_approval"}})
            self._in_approval_sessions.add(acp_sid)
            try:
                approved = await self.approvals.request_approval(
                    session_id=local_sid,
                    tool_name=raw_name,
                    args_summary=args_summary,
                    reason=decision.reason,
                    emit_event=emit,
                )
            finally:
                self._in_approval_sessions.discard(acp_sid)
                self._last_activity_ts[acp_sid] = time.monotonic()

            if approved:
                await emit({"event": "status", "data": {"state": "tool_running"}})
            else:
                await emit({"event": "status", "data": {"state": "running"}})
                if call_id:
                    self._tool_call_names.pop(call_id, None)
                    await emit(
                        {
                            "event": "tool_result",
                            "data": {
                                "call_id": call_id,
                                "tool_name": raw_name,
                                "ok": False,
                                "preview": "승인 거절 또는 만료",
                            },
                        }
                    )

        opt_id = _pick_permission_option_id(options, want_allow=approved)
        await self._send_json(
            {"jsonrpc": "2.0", "id": req_id, "result": {"outcome": {"outcome": "selected", "optionId": opt_id}}}
        )

    def _build_mcp_servers(self) -> list[dict[str, Any]]:
        if self._command_override:
            return []
        py_exe = sys.executable
        return [
            {
                "name": "portfolio_cio",
                "command": py_exe,
                "args": ["-m", "agent_server.mcp_portfolio_server", "--project-root", str(self.cfg.project_root)],
                "env": [],
            }
        ]

    async def create_acp_session(self, local_session_id: str) -> str:
        await self.ensure_started()
        res = await self._request(
            "session/new",
            {
                "cwd": str(self.cfg.project_root),
                "mcpServers": self._build_mcp_servers(),
            },
            timeout=30.0,
        )
        acp_sid = str(res["sessionId"])
        self._session_local_ids[acp_sid] = local_session_id
        if isinstance(res.get("models"), dict) and isinstance(res["models"].get("availableModels"), list):
            self.discovered_models = res["models"]["availableModels"]
        return acp_sid

    async def set_model(self, acp_session_id: str, model_id: str) -> None:
        if not model_id:
            return
        try:
            await self._request(
                "session/set_model",
                {"sessionId": acp_session_id, "modelId": model_id},
                timeout=30.0,
            )
        except Exception:
            pass

    async def send_prompt(
        self,
        acp_session_id: str,
        prompt_blocks: list[dict[str, Any]],
        emit_cb: Callable[[dict[str, Any]], Awaitable[None]],
    ) -> Any:
        self._session_emitters[acp_session_id] = emit_cb
        start_ts = time.monotonic()
        self._last_activity_ts[acp_session_id] = start_ts
        prompt_task = asyncio.create_task(
            self._request(
                "session/prompt",
                {
                    "sessionId": acp_session_id,
                    "prompt": prompt_blocks,
                },
            )
        )
        poll_interval = min(5.0, max(0.05, self.idle_timeout_seconds / 4))
        try:
            while True:
                done, _ = await asyncio.wait({prompt_task}, timeout=poll_interval)
                if done:
                    return prompt_task.result()
                if (
                    acp_session_id not in self._in_approval_sessions
                    and (time.monotonic() - self._last_activity_ts.get(acp_session_id, start_ts))
                    >= self.idle_timeout_seconds
                ):
                    prompt_task.cancel()
                    try:
                        await prompt_task
                    except (asyncio.CancelledError, Exception):
                        pass
                    try:
                        await self.cancel(acp_session_id)
                    except Exception:
                        pass
                    raise TimeoutError(
                        f"에이전트 응답 대기 시간({int(self.idle_timeout_seconds)}초)을 초과했습니다."
                    )
        finally:
            if not prompt_task.done():
                prompt_task.cancel()
                try:
                    await prompt_task
                except (asyncio.CancelledError, Exception):
                    pass
            self._session_emitters.pop(acp_session_id, None)
            self._last_activity_ts.pop(acp_session_id, None)
            self._in_approval_sessions.discard(acp_session_id)

    async def cancel(self, acp_session_id: str) -> None:
        if not self.initialized:
            return
        await self._notify("session/cancel", {"sessionId": acp_session_id})

    async def close(self) -> None:
        if self._reader_task and not self._reader_task.done():
            self._reader_task.cancel()
        if self._stderr_task and not self._stderr_task.done():
            self._stderr_task.cancel()
        if self._proc and self._proc.returncode is None:
            try:
                self._proc.terminate()
                await asyncio.wait_for(self._proc.wait(), timeout=2.0)
            except Exception:
                try:
                    self._proc.kill()
                except Exception:
                    pass
        self._proc = None
        self._tool_call_names.clear()
        self.initialized = False
