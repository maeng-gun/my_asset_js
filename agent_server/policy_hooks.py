from __future__ import annotations

import asyncio
import fnmatch
import re
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Awaitable, Callable

from .config_loader import AgentRuntimeConfig

SAFE_CIO_TOOLS = {
    "query_portfolio_db",
    "cio_overview",
    "cio_performance",
    "cio_fx",
    "cio_trades",
    "cio_tax",
    "cio_liquidity",
    "cio_risk_xray",
    "cio_product",
    "cio_rebalance",
    "cio_alerts",
    "cio_pretrade",
    "cio_alm_tpa",
    "cio_ltcma_research",
    "cio_research_product",
    "cio_build_tag_draft",
}

READ_TOOLS = {
    "view_file",
    "read_file",
    "list_dir",
    "find_by_name",
    "grep_search",
    "ripgrep",
    "glob",
    "view_file_outline",
    "view_code_item",
    "search_web",
    "web_search",
    "google_search",
}

WRITE_TOOLS = {
    "write_to_file",
    "write_file",
    "replace_file_content",
    "multi_replace_file_content",
    "edit_file",
    "create_file",
    "delete_file",
}

SHELL_TOOLS = {
    "run_command",
    "bash",
    "execute_command",
    "shell",
}

PROTECTED_VAULT_PREFIXES = (
    "100. Concepts/",
    "200. AI_logs/",
    "300. Sources/",
    "400. Wiki/",
    "500. Index/",
    "600. etc/",
)


@dataclass
class PolicyDecision:
    decision: str  # "allow" | "deny" | "ask"
    reason: str


def _is_within(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def _extract_path_arg(args: dict[str, Any]) -> str | None:
    for key in (
        "path",
        "Path",
        "file_path",
        "TargetFile",
        "AbsolutePath",
        "DirectoryPath",
        "SearchPath",
        "SearchDirectory",
    ):
        val = args.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    return None


def _matches_allowed_vault_write(rel_posix: str, globs: list[str]) -> bool:
    # Ensure 000. Inbox/*.md only matches direct .md files in 000. Inbox/
    for pattern in globs:
        if pattern == "000. Inbox/*.md":
            if rel_posix.startswith("000. Inbox/") and "/" not in rel_posix[len("000. Inbox/"):] and rel_posix.endswith(".md"):
                return True
        elif pattern.endswith("/**/*"):
            prefix = pattern[: -len("/**/*")].rstrip("/") + "/"
            if rel_posix.startswith(prefix):
                return True
        elif fnmatch.fnmatch(rel_posix, pattern):
            return True
    return False


def evaluate_tool_policy(
    tool_name: str,
    args: dict[str, Any],
    cfg: AgentRuntimeConfig,
) -> PolicyDecision:
    name = tool_name.strip()

    # 1. Custom Python CIO & DB tools (including MCP-prefixed names like portfolio_cio/cio_overview)
    lowered = name.lower()
    if (
        name == "query_portfolio_db"
        or name.startswith("cio_")
        or "portfolio_cio" in lowered
        or any(t in lowered for t in SAFE_CIO_TOOLS)
    ):
        return PolicyDecision("allow", "읽기 전용 포트폴리오 분석/조회 MCP 도구 자동 승인")

    # 2. Read tools
    if name in READ_TOOLS:
        raw_path = _extract_path_arg(args)
        if not raw_path:
            return PolicyDecision("allow", "워크스페이스 내부 읽기 도구")
        target = Path(raw_path)
        if not target.is_absolute():
            target = (cfg.project_root / target).resolve()
        else:
            target = target.resolve()

        if _is_within(target, cfg.project_root):
            return PolicyDecision("allow", "프로젝트 워크스페이스 내 읽기 자동 승인")
        if cfg.obsidian_vault_path and _is_within(target, cfg.obsidian_vault_path):
            return PolicyDecision("allow", "My-Wiki 볼트 내 읽기 자동 승인")
        return PolicyDecision("deny", f"허용된 워크스페이스 외부 경로 읽기가 차단되었습니다: {target}")

    # 3. Write / Edit / Delete tools
    if name in WRITE_TOOLS:
        raw_path = _extract_path_arg(args)
        if not raw_path:
            return PolicyDecision("deny", "대상 경로가 명시되지 않은 파일 쓰기는 차단됩니다.")

        target = Path(raw_path)
        if not target.is_absolute():
            target = (cfg.project_root / target).resolve()
        else:
            target = target.resolve()

        if _is_within(target, cfg.project_root):
            return PolicyDecision(
                "deny",
                f"my_asset_js 프로젝트 소스코드 및 설정 파일 수정은 영구 차단됩니다: {target.name}",
            )

        if cfg.obsidian_vault_path and _is_within(target, cfg.obsidian_vault_path):
            rel_posix = target.relative_to(cfg.obsidian_vault_path.resolve()).as_posix()
            if name == "delete_file":
                return PolicyDecision("deny", "My-Wiki 볼트 파일 삭제는 차단되어 있습니다.")
            if _matches_allowed_vault_write(rel_posix, cfg.allowed_write_globs):
                return PolicyDecision("allow", f"허용된 볼트 인박스/첨부 경로 쓰기 자동 승인: {rel_posix}")
            for prefix in PROTECTED_VAULT_PREFIXES:
                if rel_posix.startswith(prefix) or rel_posix == prefix.rstrip("/"):
                    return PolicyDecision(
                        "deny",
                        f"My-Wiki 컴파일/인간 주권 영역({prefix}) 직접 쓰기는 영구 차단됩니다.",
                    )
            return PolicyDecision("ask", f"My-Wiki 기타 경로 쓰기 승인 필요: {rel_posix}")

        return PolicyDecision("deny", f"워크스페이스 외부 파일 쓰기가 차단되었습니다: {target}")

    # 4. Shell commands
    if name in SHELL_TOOLS:
        cmd = str(args.get("CommandLine") or args.get("command") or args.get("cmd") or "").strip()
        if not cmd:
            return PolicyDecision("deny", "빈 셸 명령은 실행할 수 없습니다.")

        # Auto-approve clean portfolio_cio CLI read invocations without chaining/redirection
        has_metachars = bool(re.search(r"[;&|><`]", cmd))
        is_cio_cli = (
            cmd.startswith("python -m portfolio_cio")
            or cmd.startswith(r".\.venv\Scripts\python.exe -m portfolio_cio")
            or (cfg.portfolio_cio_cli_prefix and cmd.startswith(cfg.portfolio_cio_cli_prefix))
        )
        if is_cio_cli and not has_metachars:
            return PolicyDecision("allow", "portfolio_cio 조회용 CLI 자동 승인")

        # Ask approval for commands that may modify files, code, git state, packages, or DB
        mutating_pattern = re.compile(
            r"(?:[;>`]|&&|\|\||"
            r"\b(?:rm|del|erase|rmdir|rd|mv|cp|mkdir|touch|chmod|chown|sed\s+-i)\b|"
            r"\b(?:Remove-Item|Set-Content|Add-Content|Out-File|New-Item|Move-Item|Copy-Item|Rename-Item|Clear-Content)\b|"
            r"\bgit\s+(?:commit|push|reset|checkout|switch|merge|rebase|cherry-pick|clean|rm|mv)\b|"
            r"\b(?:npm|pnpm|yarn)\s+(?:install|i|add|remove|uninstall|update|run)\b|"
            r"\bpip\s+(?:install|uninstall)\b|"
            r"\bsupabase\s+(?:db|migration|functions\s+deploy)\b|"
            r"\b(?:psql|sqlite3)\b|"
            r"\b(?:CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|TRUNCATE)\s+(?:TABLE|DATABASE|INDEX|INTO|FROM)\b)",
            re.IGNORECASE,
        )
        if mutating_pattern.search(cmd):
            return PolicyDecision("ask", f"코드/파일/DB 변경 가능 셸 명령 승인 필요: {cmd[:120]}")

        return PolicyDecision("allow", f"읽기/조회용 셸 명령 자동 승인: {cmd[:120]}")

    # 5. Any other unknown tool -> require inline HITL approval
    return PolicyDecision("ask", f"도구 실행 승인 필요: {name}")


class ApprovalCoordinator:
    """Coordinates HITL tool approvals via asyncio Futures with timeout."""

    def __init__(self, timeout_seconds: float = 300.0) -> None:
        self.timeout_seconds = timeout_seconds
        self._pending: dict[str, asyncio.Future[bool]] = {}

    async def request_approval(
        self,
        session_id: str,
        tool_name: str,
        args_summary: str,
        reason: str,
        emit_event: Callable[[dict[str, Any]], Awaitable[None]],
    ) -> bool:
        approval_id = str(uuid.uuid4())
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[bool] = loop.create_future()
        self._pending[approval_id] = fut

        await emit_event(
            {
                "event": "tool_approval_required",
                "data": {
                    "session_id": session_id,
                    "approval_id": approval_id,
                    "tool_name": tool_name,
                    "args_summary": args_summary,
                    "reason": reason,
                    "timeout_seconds": self.timeout_seconds,
                },
            }
        )

        try:
            return await asyncio.wait_for(fut, timeout=self.timeout_seconds)
        except asyncio.TimeoutError:
            try:
                await emit_event(
                    {
                        "event": "tool_approval_expired",
                        "data": {
                            "session_id": session_id,
                            "approval_id": approval_id,
                            "tool_name": tool_name,
                            "timeout_seconds": self.timeout_seconds,
                            "reason": f"승인 대기 시간({int(self.timeout_seconds)}초) 초과로 자동 거절되었습니다.",
                        },
                    }
                )
            except Exception:
                pass
            return False
        finally:
            self._pending.pop(approval_id, None)

    def resolve(self, approval_id: str, approved: bool) -> bool:
        fut = self._pending.get(approval_id)
        if fut is None or fut.done():
            return False
        fut.set_result(approved)
        return True

    def cancel_all(self) -> None:
        for fut in self._pending.values():
            if not fut.done():
                fut.set_result(False)
        self._pending.clear()
