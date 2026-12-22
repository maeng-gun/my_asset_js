-- ==============================================================================
-- Migration: 20261222150000_create_cio_agent_and_guide_tables.sql
-- Purpose: Share CIO agent sessions/messages and runtime snapshots (guide/alerts)
--          between desktop (agent_server) and web (Vercel) via Supabase SSOT.
-- Security: 4-step Atomic Unit (CREATE TABLE -> GRANT -> ENABLE RLS -> POLICY)
--           with authenticated + service_role access only (ZERO grants to anon).
-- ==============================================================================

-- 1. cio_agent_sessions
CREATE TABLE IF NOT EXISTS public.cio_agent_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title TEXT NOT NULL DEFAULT '새 대화',
    model TEXT NOT NULL DEFAULT 'gemini-helium-medium',
    source TEXT NOT NULL DEFAULT 'desktop',
    message_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cio_agent_sessions_updated_at
    ON public.cio_agent_sessions (updated_at DESC);

-- 2. cio_agent_messages
CREATE TABLE IF NOT EXISTS public.cio_agent_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES public.cio_agent_sessions(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    content TEXT NOT NULL DEFAULT '',
    envelopes JSONB NOT NULL DEFAULT '[]'::jsonb,
    tool_calls JSONB NOT NULL DEFAULT '[]'::jsonb,
    approvals JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cio_agent_messages_session_created
    ON public.cio_agent_messages (session_id, created_at ASC);

-- 3. cio_runtime_snapshots (key: 'guide_payload' | 'alerts_summary')
CREATE TABLE IF NOT EXISTS public.cio_runtime_snapshots (
    key TEXT PRIMARY KEY,
    payload JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Keep cio_agent_sessions.message_count and updated_at synchronized
CREATE OR REPLACE FUNCTION public.sync_cio_session_message_stats()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        UPDATE public.cio_agent_sessions
        SET message_count = message_count + 1,
            updated_at = GREATEST(updated_at, NEW.created_at)
        WHERE id = NEW.session_id;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        UPDATE public.cio_agent_sessions
        SET message_count = GREATEST(0, message_count - 1)
        WHERE id = OLD.session_id;
        RETURN OLD;
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER trg_sync_cio_session_message_stats
AFTER INSERT OR DELETE ON public.cio_agent_messages
FOR EACH ROW EXECUTE FUNCTION public.sync_cio_session_message_stats();

-- 2단계: 명시적 권한 부여 (anon 권한 부여 절대 금지)
GRANT USAGE ON SCHEMA public TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cio_agent_sessions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cio_agent_messages TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cio_runtime_snapshots TO authenticated;
GRANT ALL ON public.cio_agent_sessions, public.cio_agent_messages, public.cio_runtime_snapshots TO service_role;

-- 3단계: RLS 강제 활성화
ALTER TABLE public.cio_agent_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cio_agent_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cio_runtime_snapshots ENABLE ROW LEVEL SECURITY;

-- 4단계: 역할별 RLS 보안 정책 정의 (service_role + authenticated 전용)
CREATE POLICY "Allow service_role full access" ON public.cio_agent_sessions
    FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY "Allow authenticated full access" ON public.cio_agent_sessions
    FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "Allow service_role full access" ON public.cio_agent_messages
    FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY "Allow authenticated full access" ON public.cio_agent_messages
    FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "Allow service_role full access" ON public.cio_runtime_snapshots
    FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY "Allow authenticated full access" ON public.cio_runtime_snapshots
    FOR ALL TO authenticated USING (true) WITH CHECK (true);
