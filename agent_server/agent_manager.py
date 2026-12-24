from __future__ import annotations

import asyncio
import json
import uuid
from datetime import datetime, timezone
from typing import Any, AsyncIterator

from .acp_client import AcpBridgeClient
from .config_loader import AgentRuntimeConfig
from .policy_hooks import ApprovalCoordinator
from .supabase_store import SupabaseAgentStore, normalize_model_id


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class AgentSessionManager:
    """Manages sessions, persistence, streaming, and HITL approvals via agy acp."""

    def __init__(
        self,
        cfg: AgentRuntimeConfig,
        acp_command_override: list[str] | None = None,
        store: SupabaseAgentStore | None = None,
    ) -> None:
        self.cfg = cfg
        self.index_path = cfg.sessions_save_dir / "sessions_index.json"
        self.approvals = ApprovalCoordinator(timeout_seconds=300.0)
        self.acp = AcpBridgeClient(
            cfg=cfg,
            approvals=self.approvals,
            command_override=acp_command_override,
        )
        if store is not None:
            self.store = store
        elif acp_command_override is not None:
            # Keep unit tests isolated from production Supabase unless explicitly injected
            self.store = SupabaseAgentStore(project_root=cfg.project_root, enabled=False)
        else:
            self.store = SupabaseAgentStore(project_root=cfg.project_root)
        self._active_tasks: dict[str, asyncio.Task[Any]] = {}
        self._active_acp_sessions: dict[str, str] = {}
        self._index_mtime_ns: int | None = None
        self._sessions: dict[str, dict[str, Any]] = {} if self.store.enabled else self._load_index()

    def _load_index(self) -> dict[str, dict[str, Any]]:
        if not self.index_path.exists():
            self._index_mtime_ns = None
            return {}
        try:
            mtime_ns = self.index_path.stat().st_mtime_ns
            data = json.loads(self.index_path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                self._index_mtime_ns = mtime_ns
                return data
        except Exception:
            pass
        return {}

    def _reload_if_stale(self) -> None:
        """Reload sessions_index.json if modified externally (e.g. Drive sync) while idle."""
        if self._active_tasks or not self.index_path.exists():
            return
        try:
            mtime_ns = self.index_path.stat().st_mtime_ns
        except OSError:
            return
        if self._index_mtime_ns != mtime_ns:
            loaded = self._load_index()
            if loaded:
                self._sessions = loaded

    def _save_index(self) -> None:
        self.index_path.write_text(
            json.dumps(self._sessions, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        try:
            self._index_mtime_ns = self.index_path.stat().st_mtime_ns
        except OSError:
            pass

    def _load_system_instructions(self) -> str:
        parts: list[str] = []
        persona_path = (
            self.cfg.project_root
            / ".agents"
            / "skills"
            / "portfolio_cio"
            / "references"
            / "core_persona.md"
        )
        if persona_path.exists():
            parts.append(persona_path.read_text(encoding="utf-8"))
        else:
            parts.append(
                "당신은 사용자의 개인 포트폴리오 CIO 및 자산관리 AI 어시스턴트입니다. "
                "모든 수치 계산은 제공된 Python 엔진/DB 도구에 위임하고 근거 없는 추정을 피하세요."
            )

        vault_str = str(self.cfg.obsidian_vault_path) if self.cfg.obsidian_vault_path else "(미연결)"
        parts.append(
            "\n\n[로컬 데스크톱 환경 및 보안 규칙]\n"
            f"- 프로젝트 루트(읽기 전용): {self.cfg.project_root}\n"
            f"- 옵시디언 볼트(읽기 및 `000. Inbox/*.md`, `900. config/910. Attached/**` 저장만 허용): {vault_str}\n"
            "- `my_asset_js` 소스코드 수정, DB 쓰기, 폐기 테이블(`asset_ratio`, `holdings`, `pension`, `pension_daily`, `macro_*`) 조회는 금지됩니다.\n"
            "- 포트폴리오 정량 분석 시 MCP `portfolio_cio` 도구(`cio_*` 또는 `query_portfolio_db`)를 우선 사용하여 정확한 수치와 Level 3 차트/딥링크를 제공하세요.\n"
            "- 도구 경계: `cio_product`는 기존/후보 상품의 5년 CAGR·샤프·MDD·포트폴리오 상관계수·추가편입 What-if·1:1 Peer 비교 전용이며, "
            "ETF·펀드·종목의 추종지수·보수·구성비중·ISIN·KRW 월간/주간 β_eq 심층 리서치 및 전략 보조 태그/15팩터 초안 추천 요청 시에는 "
            "`.agents/skills/product_research/SKILL.md` 절차에 따라 `cio_research_product`를 호출하고 태그 추천 완료 시 반드시 `cio_build_tag_draft`를 호출해 편집기 초안 버튼을 제공하세요."
        )
        return "\n".join(parts)

    def has_session(self, session_id: str) -> bool:
        if self.store.enabled:
            return self.store.get_session(session_id) is not None
        self._reload_if_stale()
        return session_id in self._sessions

    def list_sessions(self) -> list[dict[str, Any]]:
        if self.store.enabled:
            return self.store.list_sessions()
        self._reload_if_stale()
        items = [
            {
                "id": s["id"],
                "title": s["title"],
                "model": normalize_model_id(s["model"]),
                "updated_at": s["updated_at"],
                "message_count": len(s.get("messages", [])),
            }
            for s in self._sessions.values()
        ]
        items.sort(key=lambda x: x["updated_at"], reverse=True)
        return items

    def create_session(self, title: str | None = None, model: str | None = None) -> dict[str, Any]:
        chosen_model = normalize_model_id(model or self.cfg.default_model)
        if self.store.enabled:
            return self.store.create_session(title=title, model=chosen_model, source="desktop")
        sid = str(uuid.uuid4())
        now = _now_iso()
        session = {
            "id": sid,
            "title": (title or "새 대화").strip() or "새 대화",
            "model": chosen_model,
            "created_at": now,
            "updated_at": now,
            "messages": [],
        }
        self._sessions[sid] = session
        self._save_index()
        return {
            "id": sid,
            "title": session["title"],
            "model": session["model"],
            "updated_at": now,
            "message_count": 0,
        }

    def get_messages(self, session_id: str) -> list[dict[str, Any]]:
        if self.store.enabled:
            return self.store.get_messages(session_id)
        self._reload_if_stale()
        session = self._sessions.get(session_id)
        if not session:
            raise KeyError(session_id)
        return list(session.get("messages", []))

    def delete_session(self, session_id: str) -> bool:
        if self.store.enabled:
            ok = self.store.delete_session(session_id)
            if ok:
                self._active_acp_sessions.pop(session_id, None)
            return ok
        if session_id not in self._sessions:
            return False
        self._sessions.pop(session_id, None)
        self._active_acp_sessions.pop(session_id, None)
        self._save_index()
        return True

    async def abort_session(self, session_id: str) -> bool:
        acp_sid = self._active_acp_sessions.get(session_id)
        if acp_sid:
            try:
                await self.acp.cancel(acp_sid)
            except Exception:
                pass
        task = self._active_tasks.get(session_id)
        if task is not None and not task.done():
            task.cancel()
            return True
        return bool(acp_sid)

    async def shutdown(self) -> None:
        self.approvals.cancel_all()
        await self.acp.close()

    async def stream_chat(
        self,
        session_id: str,
        message: str,
        model: str | None = None,
        screen_context: dict[str, Any] | None = None,
        screenshot_base64: str | None = None,
    ) -> AsyncIterator[dict[str, Any]]:
        use_db = self.store.enabled
        if use_db:
            session = self.store.get_session(session_id)
            if session is None:
                raise KeyError(session_id)
        else:
            if session_id not in self._sessions:
                raise KeyError(session_id)
            session = self._sessions[session_id]

        chosen_model = normalize_model_id(model or session.get("model") or self.cfg.default_model)
        new_title: str | None = None
        if session.get("title") == "새 대화" and message.strip():
            new_title = message.strip().splitlines()[0][:36]

        now = _now_iso()
        if use_db:
            self.store.update_session(session_id, title=new_title, model=chosen_model, updated_at=now)
            self.store.append_message(session_id, "user", message, created_at=now)
        else:
            session["model"] = chosen_model
            if new_title:
                session["title"] = new_title
            user_msg = {
                "id": str(uuid.uuid4()),
                "role": "user",
                "content": message,
                "timestamp": now,
            }
            session["messages"].append(user_msg)
            session["updated_at"] = now
            self._save_index()

        queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()

        async def emit(ev: dict[str, Any]) -> None:
            await queue.put(ev)

        async def _runner() -> None:
            assistant_chunks: list[str] = []
            envelopes: list[dict[str, Any]] = []
            tool_calls_log: list[dict[str, Any]] = []

            async def _intercept_emit(ev: dict[str, Any]) -> None:
                etype = ev.get("event")
                edata = ev.get("data") or {}
                if etype == "token":
                    txt = str(edata.get("text") or "")
                    if txt:
                        assistant_chunks.append(txt)
                elif etype == "envelope":
                    envelopes.append(edata)
                elif etype == "tool_call":
                    tool_calls_log.append({**edata, "status": "running"})
                elif etype == "tool_result":
                    res_call_id = str(edata.get("call_id") or "")
                    res_name = str(edata.get("tool_name") or "")
                    new_status = "done" if edata.get("ok") else "blocked"
                    new_preview = str(edata.get("preview") or "")
                    matched = False
                    if res_call_id:
                        for entry in reversed(tool_calls_log):
                            if str(entry.get("call_id") or "") == res_call_id:
                                entry["status"] = new_status
                                entry["preview"] = new_preview
                                matched = True
                                break
                    if not matched:
                        for entry in reversed(tool_calls_log):
                            if entry.get("status") == "running" and (
                                str(entry.get("tool_name") or "") == res_name
                                or (entry.get("call_id") and str(entry.get("call_id")) == res_name)
                            ):
                                entry["status"] = new_status
                                entry["preview"] = new_preview
                                break
                await emit(ev)

            try:
                await emit({"event": "status", "data": {"state": "thinking"}})

                acp_sid = self._active_acp_sessions.get(session_id)
                is_new_acp = False
                if not acp_sid or not self.acp.initialized:
                    acp_sid = await self.acp.create_acp_session(session_id)
                    self._active_acp_sessions[session_id] = acp_sid
                    is_new_acp = True

                await self.acp.set_model(acp_sid, chosen_model)

                prompt_parts: list[str] = []
                if is_new_acp:
                    prompt_parts.append(f"[시스템 지침]\n{self._load_system_instructions()}")
                if screen_context:
                    ctx_json = json.dumps(screen_context, ensure_ascii=False)
                    prompt_parts.append(f"[현재 화면 컨텍스트(Screen Context)]\n```json\n{ctx_json}\n```")
                prompt_parts.append(f"[사용자 질문]\n{message}")

                prompt_blocks: list[dict[str, Any]] = [
                    {"type": "text", "text": "\n\n".join(prompt_parts)}
                ]
                if screenshot_base64:
                    raw_b64 = screenshot_base64.split(",")[-1]
                    prompt_blocks.append(
                        {"type": "image", "mimeType": "image/png", "data": raw_b64}
                    )

                await emit({"event": "status", "data": {"state": "running"}})
                await self.acp.send_prompt(acp_sid, prompt_blocks, _intercept_emit)

                for entry in tool_calls_log:
                    if entry.get("status") == "running":
                        entry["status"] = "done"

                full_text = "".join(assistant_chunks).strip()
                if full_text or envelopes:
                    done_ts = _now_iso()
                    if use_db:
                        self.store.append_message(
                            session_id,
                            "assistant",
                            full_text,
                            envelopes=envelopes,
                            tool_calls=tool_calls_log,
                            created_at=done_ts,
                        )
                        self.store.update_session(session_id, updated_at=done_ts)
                    else:
                        session["messages"].append(
                            {
                                "id": str(uuid.uuid4()),
                                "role": "assistant",
                                "content": full_text,
                                "envelopes": envelopes,
                                "tool_calls": tool_calls_log,
                                "timestamp": done_ts,
                            }
                        )
                        session["updated_at"] = done_ts
                        self._save_index()

                await emit({"event": "done", "data": {"session_id": session_id}})

            except asyncio.CancelledError:
                for entry in tool_calls_log:
                    if entry.get("status") == "running":
                        entry["status"] = "blocked"
                partial = "".join(assistant_chunks).strip()
                if partial:
                    cancel_ts = _now_iso()
                    cancel_text = partial + "\n\n*(응답이 사용자에 의해 중단되었습니다)*"
                    if use_db:
                        self.store.append_message(
                            session_id,
                            "assistant",
                            cancel_text,
                            envelopes=envelopes,
                            tool_calls=tool_calls_log,
                            created_at=cancel_ts,
                        )
                        self.store.update_session(session_id, updated_at=cancel_ts)
                    else:
                        session["messages"].append(
                            {
                                "id": str(uuid.uuid4()),
                                "role": "assistant",
                                "content": cancel_text,
                                "timestamp": cancel_ts,
                            }
                        )
                        session["updated_at"] = cancel_ts
                        self._save_index()
                await emit({"event": "done", "data": {"session_id": session_id, "aborted": True}})
            except FileNotFoundError as exc:
                await emit({"event": "error", "data": {"code": "CLI_NOT_FOUND", "message": str(exc)}})
            except TimeoutError as exc:
                self._active_acp_sessions.pop(session_id, None)
                await emit({"event": "error", "data": {"code": "TIMEOUT", "message": str(exc)}})
            except Exception as exc:
                err_str = str(exc)
                if "연결이 종료" in err_str:
                    self._active_acp_sessions.pop(session_id, None)
                code = "RUNTIME_ERROR"
                if any(k in err_str.lower() for k in ("auth", "oauth", "login", "unauthorized", "401")):
                    code = "AUTH_EXPIRED"
                await emit({"event": "error", "data": {"code": code, "message": err_str}})
            finally:
                self._active_tasks.pop(session_id, None)
                await queue.put(None)

        task = asyncio.create_task(_runner())
        self._active_tasks[session_id] = task

        while True:
            item = await queue.get()
            if item is None:
                break
            yield item
