from __future__ import annotations

import argparse
from pathlib import Path

from dotenv import load_dotenv
from mcp.server.mcpserver import MCPServer

from .tools.portfolio_db import build_cio_engine_tools


def build_mcp_server(project_root: Path) -> MCPServer:
    env_local = project_root / ".env.local"
    if env_local.exists():
        load_dotenv(env_local, override=False)

    server = MCPServer("portfolio_cio")
    for fn in build_cio_engine_tools(project_root):
        server.add_tool(
            fn,
            name=getattr(fn, "__name__", None),
            description=getattr(fn, "__doc__", None),
        )
    return server


def main() -> None:
    parser = argparse.ArgumentParser(description="My Asset Portfolio CIO MCP Stdio Server")
    parser.add_argument("--project-root", default=None)
    args = parser.parse_args()

    root = (Path(args.project_root) if args.project_root else Path(__file__).resolve().parent.parent).resolve()
    mcp = build_mcp_server(root)
    mcp.run(transport="stdio")


if __name__ == "__main__":
    main()
