from __future__ import annotations

import json
import os
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from dotenv import load_dotenv


@dataclass
class AgentRuntimeConfig:
    project_root: Path
    obsidian_vault_path: Path | None
    skills_paths: list[Path]
    sessions_save_dir: Path
    default_model: str
    fast_model: str
    portfolio_cio_cli_prefix: str
    allowed_write_globs: list[str]
    agy_cli_path: str | None = None
    warnings: list[str] = field(default_factory=list)

    def to_health_dict(self) -> dict[str, Any]:
        return {
            "project_root": str(self.project_root),
            "obsidian_vault_path": str(self.obsidian_vault_path) if self.obsidian_vault_path else None,
            "skills_paths": [str(p) for p in self.skills_paths],
            "sessions_save_dir": str(self.sessions_save_dir),
            "default_model": self.default_model,
            "fast_model": self.fast_model,
            "agy_cli_path": self.agy_cli_path,
            "warnings": list(self.warnings),
        }


def _detect_agy_cli(explicit_path: str | None = None) -> str | None:
    if explicit_path:
        p = Path(explicit_path)
        if p.exists():
            return str(p.resolve())
    found = shutil.which("agy")
    if found:
        return found
    home = Path.home()
    local_app = Path(os.environ.get("LOCALAPPDATA", home / "AppData" / "Local"))
    candidates = [
        local_app / "agy" / "bin" / "agy.exe",
        home / ".antigravity" / "bin" / "agy.exe",
        home / ".antigravity" / "bin" / "agy.cmd",
        home / ".local" / "bin" / "agy.exe",
        local_app / "Programs" / "Antigravity" / "agy.exe",
        local_app / "Antigravity" / "agy.exe",
    ]
    for c in candidates:
        if c.exists():
            return str(c.resolve())
    return None


def _detect_default_vault(project_root: Path) -> Path | None:
    candidates = [
        os.getenv("MY_WIKI_PATH"),
        str(project_root.parent / "My-PKM" / "My-Wiki"),
        r"G:\내 드라이브\My-Wiki",
        r"G:\My Drive\My-Wiki",
    ]
    for raw in candidates:
        if not raw:
            continue
        p = Path(raw)
        if p.exists() and p.is_dir():
            return p
    return None


def load_agent_config(project_root: Path | None = None) -> AgentRuntimeConfig:
    root = (project_root or Path(__file__).resolve().parent.parent).resolve()

    # Load .env.local without overriding already-set process env vars
    env_local = root / ".env.local"
    if env_local.exists():
        load_dotenv(env_local, override=False)

    warnings: list[str] = []
    secret_cfg_path = root / "secret" / "agent_config.json"
    example_cfg_path = root / "agent_server" / "agent_config.example.json"

    raw_cfg: dict[str, Any] = {}
    if secret_cfg_path.exists():
        try:
            raw_cfg = json.loads(secret_cfg_path.read_text(encoding="utf-8"))
        except Exception as exc:
            warnings.append(f"secret/agent_config.json 파싱 실패: {exc}")
    elif example_cfg_path.exists():
        warnings.append("secret/agent_config.json이 없어 기본 경로 탐지 모드로 동작합니다.")

    cfg_root = Path(raw_cfg.get("project_root", root)).resolve()
    if not cfg_root.exists():
        warnings.append(f"설정된 project_root가 존재하지 않아 현재 루트를 사용합니다: {cfg_root}")
        cfg_root = root

    vault_raw = raw_cfg.get("obsidian_vault_path")
    vault_path: Path | None = None
    if vault_raw:
        vp = Path(vault_raw)
        if vp.exists() and vp.is_dir():
            vault_path = vp.resolve()
        else:
            warnings.append(f"옵시디언 볼트 경로를 찾을 수 없습니다: {vault_raw}")
    if vault_path is None:
        vault_path = _detect_default_vault(cfg_root)
        if vault_path is None:
            warnings.append("옵시디언 볼트(My-Wiki) 경로가 연결되지 않았습니다.")

    skills_raw = raw_cfg.get("skills_paths") or [str(cfg_root / ".agents" / "skills")]
    valid_skills: list[Path] = []
    for sp in skills_raw:
        p = Path(sp)
        if p.exists() and p.is_dir():
            resolved = p.resolve()
            if resolved not in valid_skills:
                valid_skills.append(resolved)
        else:
            warnings.append(f"스킬 경로를 찾을 수 없습니다: {sp}")

    raw_save_dir = raw_cfg.get("sessions_save_dir")
    if raw_save_dir:
        save_path = Path(str(raw_save_dir)).expanduser()
        save_dir = (save_path if save_path.is_absolute() else (cfg_root / save_path)).resolve()
    else:
        secret_dir = cfg_root / "secret"
        save_dir = (
            (secret_dir / "agent_sessions")
            if secret_dir.exists() and secret_dir.is_dir()
            else (cfg_root / ".local_agent_sessions")
        ).resolve()
    save_dir.mkdir(parents=True, exist_ok=True)

    agy_cli_path = _detect_agy_cli(raw_cfg.get("agy_cli_path"))
    if agy_cli_path is None:
        warnings.append("agy CLI를 찾을 수 없습니다. 터미널에서 `irm https://antigravity.google/cli/install.ps1 | iex`로 설치하세요.")

    return AgentRuntimeConfig(
        project_root=cfg_root,
        obsidian_vault_path=vault_path,
        skills_paths=valid_skills,
        sessions_save_dir=save_dir,
        default_model=str(raw_cfg.get("default_model") or "gemini-4-hydrogen-medium"),
        fast_model=str(raw_cfg.get("fast_model") or "gemini-4-neon-low"),
        portfolio_cio_cli_prefix=str(raw_cfg.get("portfolio_cio_cli_prefix") or "python -m portfolio_cio"),
        allowed_write_globs=list(
            raw_cfg.get("allowed_write_globs")
            or ["000. Inbox/*.md", "900. config/910. Attached/**/*"]
        ),
        agy_cli_path=agy_cli_path,
        warnings=warnings,
    )
