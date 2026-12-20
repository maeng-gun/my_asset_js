from __future__ import annotations

from contextlib import asynccontextmanager
import json
import os
import re
import secrets
import subprocess
import sys
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

import uvicorn
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sse_starlette.sse import EventSourceResponse

from .agent_manager import AgentSessionManager
from .config_loader import AgentRuntimeConfig, load_agent_config
from .tools.portfolio_db import _ensure_cio_engine_on_path


class CreateSessionReq(BaseModel):
    title: str | None = None
    model: str | None = None


class ChatStreamReq(BaseModel):
    session_id: str
    message: str
    model: str | None = None
    screen_context: dict[str, Any] | None = None
    screenshot_base64: str | None = None


class ApproveReq(BaseModel):
    session_id: str
    approval_id: str
    decision: str  # "approve" | "reject"


class AbortReq(BaseModel):
    session_id: str


class RevealFileReq(BaseModel):
    target: str


def _is_within(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def _resolve_workspace_target(raw_target: str, cfg: AgentRuntimeConfig) -> Path | None:
    cleaned = raw_target.strip()
    if not cleaned:
        return None

    cleaned = cleaned.split("#", 1)[0].split("?", 1)[0].strip()

    if cleaned.lower().startswith("file://"):
        parsed = urlparse(cleaned)
        path_str = unquote(parsed.path or "")
        if os.name == "nt" or re.match(r"^/[A-Za-z]:/", path_str):
            path_str = path_str.lstrip("/")
        if parsed.netloc and parsed.netloc.lower() != "localhost":
            path_str = f"//{parsed.netloc}/{path_str.lstrip('/')}"
        cleaned = path_str
    else:
        cleaned = unquote(cleaned)

    if not cleaned:
        return None

    allowed_roots: list[Path] = [cfg.project_root.resolve()]
    if cfg.obsidian_vault_path:
        allowed_roots.append(cfg.obsidian_vault_path.resolve())

    candidate = Path(cleaned)

    if not candidate.is_absolute():
        for root in allowed_roots:
            resolved = (root / candidate).resolve()
            if _is_within(resolved, root) and resolved.exists():
                return resolved
    else:
        resolved = candidate.resolve()
        for root in allowed_roots:
            if _is_within(resolved, root) and resolved.exists():
                return resolved

    norm_posix = cleaned.replace("\\", "/")
    for root in allowed_roots:
        marker = f"/{root.name}/"
        idx = norm_posix.lower().rfind(marker.lower())
        if idx != -1:
            rel = norm_posix[idx + len(marker):].lstrip("/")
            if rel:
                resolved = (root / rel).resolve()
                if _is_within(resolved, root) and resolved.exists():
                    return resolved

    return None


def _reveal_in_explorer(target_path: Path) -> None:
    target_str = str(target_path)
    if any(ch in target_str for ch in ('"', "\r", "\n", "\x00")):
        raise ValueError("Invalid characters in target path")
    if os.name == "nt":
        if target_path.is_dir():
            subprocess.Popen(f'explorer.exe "{target_str}"')
        else:
            subprocess.Popen(f'explorer.exe /select,"{target_str}"')
    elif sys.platform == "darwin":
        subprocess.Popen(["open", "-R", target_str])
    else:
        open_target = target_str if target_path.is_dir() else str(target_path.parent)
        subprocess.Popen(["xdg-open", open_target])


def create_app(
    cfg: AgentRuntimeConfig | None = None,
    token: str | None = None,
    acp_command_override: list[str] | None = None,
) -> FastAPI:
    runtime_cfg = cfg or load_agent_config()
    expected_token = token or os.getenv("DESKTOP_AGENT_TOKEN") or secrets.token_urlsafe(32)
    manager = AgentSessionManager(runtime_cfg, acp_command_override=acp_command_override)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        yield
        await manager.shutdown()

    app = FastAPI(title="My Asset Desktop Agent Sidecar", version="1.0.0", lifespan=lifespan)
    app.state.cfg = runtime_cfg
    app.state.manager = manager
    app.state.token = expected_token

    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://127.0.0.1:3000",
            "http://localhost:3000",
            "http://127.0.0.1:3001",
            "http://localhost:3001",
        ],
        allow_origin_regex=r"^http://(127\.0\.0\.1|localhost):\d+$",
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def verify_agent_token(request: Request, call_next):
        if request.method == "OPTIONS" or request.url.path == "/health":
            return await call_next(request)
        provided = request.headers.get("X-Agent-Token", "")
        if not provided or not secrets.compare_digest(provided, expected_token):
            return JSONResponse(status_code=401, content={"detail": "Invalid or missing X-Agent-Token"})
        return await call_next(request)

    @app.get("/health")
    async def health() -> dict[str, Any]:
        models = [
            {"id": "gemini-4-hydrogen-low", "label": "Hydrogen Low", "tier": "pro"},
            {"id": "gemini-4-hydrogen-medium", "label": "Hydrogen Medium", "tier": "pro"},
            {"id": "gemini-4-hydrogen-high", "label": "Hydrogen High", "tier": "pro"},
            {"id": "gemini-4-neon-low", "label": "Neon Low", "tier": "flash"},
            {"id": "gemini-4-neon-medium", "label": "Neon Medium", "tier": "flash"},
            {"id": "gemini-4-neon-high", "label": "Neon High", "tier": "flash"},
        ]
        return {
            "status": "ok",
            "auth_ready": bool(runtime_cfg.agy_cli_path),
            "agy_cli_ready": bool(runtime_cfg.agy_cli_path),
            "warnings": runtime_cfg.warnings,
            "models": models,
            "config": runtime_cfg.to_health_dict(),
        }

    @app.get("/alerts/summary")
    def alerts_summary() -> dict[str, Any]:
        cio_engine = _ensure_cio_engine_on_path(runtime_cfg.project_root)
        if cio_engine is None or not hasattr(cio_engine, "run_alerts"):
            return {"count": 0, "alerts": [], "available": False}
        try:
            res = cio_engine.run_alerts()
            summary = res.get("summary", {}) if isinstance(res, dict) else {}
            tables = res.get("tables", []) if isinstance(res, dict) else []
            rows = tables[0].get("rows", []) if tables else []
            sev_rank = {"Critical": 0, "Warning": 1, "Info": 2}
            normalized = []
            for r in rows:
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
            return {"count": count, "alerts": normalized, "summary": summary, "available": True}
        except Exception as exc:
            return {"count": 0, "alerts": [], "available": False, "error": str(exc)}

    @app.get("/sessions")
    async def list_sessions() -> list[dict[str, Any]]:
        return manager.list_sessions()

    @app.post("/sessions")
    async def create_session(req: CreateSessionReq) -> dict[str, Any]:
        return manager.create_session(title=req.title, model=req.model)

    @app.get("/sessions/{session_id}/messages")
    async def get_session_messages(session_id: str) -> list[dict[str, Any]]:
        try:
            return manager.get_messages(session_id)
        except KeyError:
            raise HTTPException(status_code=404, detail="Session not found")

    @app.delete("/sessions/{session_id}")
    async def delete_session(session_id: str) -> dict[str, bool]:
        if not manager.delete_session(session_id):
            raise HTTPException(status_code=404, detail="Session not found")
        return {"deleted": True}

    @app.post("/chat/stream")
    async def chat_stream(req: ChatStreamReq):
        if req.session_id not in manager._sessions:
            raise HTTPException(status_code=404, detail="Session not found")

        async def event_generator():
            async for item in manager.stream_chat(
                session_id=req.session_id,
                message=req.message,
                model=req.model,
                screen_context=req.screen_context,
                screenshot_base64=req.screenshot_base64,
            ):
                yield {
                    "event": item["event"],
                    "data": json.dumps(item["data"], ensure_ascii=False, default=str),
                }

        return EventSourceResponse(event_generator())

    @app.post("/chat/approve")
    async def approve_tool(req: ApproveReq) -> dict[str, bool]:
        approved = req.decision == "approve"
        ok = manager.approvals.resolve(req.approval_id, approved)
        if not ok:
            raise HTTPException(status_code=404, detail="Approval request not found or expired")
        return {"resolved": True, "approved": approved}

    @app.post("/chat/abort")
    async def abort_chat(req: AbortReq) -> dict[str, bool]:
        aborted = await manager.abort_session(req.session_id)
        return {"aborted": aborted}

    @app.post("/files/reveal")
    async def reveal_file(req: RevealFileReq) -> dict[str, Any]:
        resolved = _resolve_workspace_target(req.target, runtime_cfg)
        if resolved is None:
            raise HTTPException(
                status_code=404,
                detail="로컬 워크스페이스에서 해당 파일을 찾을 수 없습니다.",
            )
        try:
            _reveal_in_explorer(resolved)
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"탐색기 실행 실패: {exc}")
        return {"revealed": True, "path": str(resolved)}

    return app


def main() -> None:
    import argparse

    parser = argparse.ArgumentParser(description="My Asset Desktop Agent Sidecar")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=3005)
    parser.add_argument("--project-root", default=None)
    args = parser.parse_args()

    cfg = load_agent_config(Path(args.project_root) if args.project_root else None)
    app = create_app(cfg=cfg, token=os.getenv("DESKTOP_AGENT_TOKEN"))
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
