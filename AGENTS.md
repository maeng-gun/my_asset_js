<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Worktree Environment Guidelines
- **Copy .env.local for Worktrees**: Whenever you are asked to start a local development server (e.g., Next.js) inside a branched worktree, ALWAYS check if .env.local exists. If not, you MUST copy the .env.local file from the parent repository before starting the server.

# Supabase DDL & Migration Guidelines (Atomic Unit Rule)
Whenever creating new tables or migrating Supabase DB schemas:
- **Mandatory 4-Step Atomic Unit Execution**:
  1. `CREATE TABLE public.xxx ...`
  2. `GRANT ... ON public.xxx TO authenticated, service_role;` (and GRANT USAGE ON SEQUENCES)
  3. `ALTER TABLE public.xxx ENABLE ROW LEVEL SECURITY;`
  4. `CREATE POLICY ... ON public.xxx ...` (Must define `service_role` and `authenticated` policies; Never grant open C.R.U.D to `anon`).
- Refer to `supabase/MIGRATION_GUIDE.md` for full template and checklist.

# Obsidian Analysis Report & Chart Generation Guidelines (`My-Wiki/000. Inbox`)
Whenever generating an Obsidian analysis report from `my_asset_js` (Supabase DB) data alone or combined with `My-PKM` (`My-Wiki`) notes:
- **Inbox Staging Rule**: Save the report as pure Markdown (no YAML frontmatter) at `My-Wiki/000. Inbox/<리포트명>_YYYY-MM-DD.md` (never write directly to `My-Wiki/100. Concepts/`). Fallback to `.agents/skills/portfolio_cio/journal/` only when `My-Wiki` is unavailable on the machine.
- **Active PNG Chart Insertion (Original Artifact Principle)**: Because an agent-generated report IS the original artifact (unlike external PDF/HWPX/web parsing which stays text+tables only), actively generate and embed PNG charts alongside Markdown tables — typically **3–6 charts** for comprehensive reports and **1–2 charts** for focused analyses. Use Obsidian native Mermaid for qualitative causal/framework diagrams; avoid forced charts on pure text notes with no numerical data.
- **Chart Renderer, Storage & Quality Guardrails**:
  - Use `.\.venv\Scripts\python.exe .agents\skills\portfolio_cio\scripts\chart_renderer.py` (`--from-cio-json` / `--spec`, or library import for custom multi-panel Matplotlib figures; synced with `My-PKM/.agents/skills/pkm_manager/scripts/report_chart_helper.py`).
  - Save charts to `My-Wiki/900. config/910. Attached/<주제슬러그>_YYYY-MM-DD/<접두사>_NN_<차트명>.png` (opaque white background, 180–200 DPI, PNG optimization targeting ≤ 500 KB per image).
  - Embed as `![[파일명.png]]` followed by `*▲ [차트 N] 캡션*`.
  - **Mandatory Visual QA**: Inspect every generated PNG via `read_file` right after creation to verify Korean typography, zero label overlap, and clean axes before delivering the report.


