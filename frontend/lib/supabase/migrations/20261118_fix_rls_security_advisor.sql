-- ============================================================================
-- Supabase Security Advisory Fix: rls_disabled_in_public
-- Resolves: "Table publicly accessible: Row-Level Security is not enabled"
-- Safe and idempotent: can be run repeatedly without side effects.
-- ============================================================================

-- 1. Lock Down app_system_settings (CRITICAL: Contains System API Keys)
-- Server-side admin routes access this via service_role, which bypasses RLS.
-- Anonymous and standard authenticated client requests must have zero access.
ALTER TABLE IF EXISTS public.app_system_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.app_system_settings FROM anon, authenticated;

-- 2. Conversations: Enforce user ownership
ALTER TABLE IF EXISTS public.conversations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "own_conversations_select" ON public.conversations;
CREATE POLICY "own_conversations_select" ON public.conversations
    FOR SELECT TO authenticated
    USING (user_id = auth.uid());

DROP POLICY IF EXISTS "own_conversations_insert" ON public.conversations;
CREATE POLICY "own_conversations_insert" ON public.conversations
    FOR INSERT TO authenticated
    WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "own_conversations_update" ON public.conversations;
CREATE POLICY "own_conversations_update" ON public.conversations
    FOR UPDATE TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "own_conversations_delete" ON public.conversations;
CREATE POLICY "own_conversations_delete" ON public.conversations
    FOR DELETE TO authenticated
    USING (user_id = auth.uid());

-- 3. Messages: Inherit ownership from conversation
ALTER TABLE IF EXISTS public.messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "own_messages_select" ON public.messages;
CREATE POLICY "own_messages_select" ON public.messages
    FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.conversations c
            WHERE c.id = messages.conversation_id
              AND c.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "own_messages_insert" ON public.messages;
CREATE POLICY "own_messages_insert" ON public.messages
    FOR INSERT TO authenticated
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.conversations c
            WHERE c.id = messages.conversation_id
              AND c.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "own_messages_update" ON public.messages;
CREATE POLICY "own_messages_update" ON public.messages
    FOR UPDATE TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.conversations c
            WHERE c.id = messages.conversation_id
              AND c.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "own_messages_delete" ON public.messages;
CREATE POLICY "own_messages_delete" ON public.messages
    FOR DELETE TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.conversations c
            WHERE c.id = messages.conversation_id
              AND c.user_id = auth.uid()
        )
    );

-- 4. User Documents: Protect user-uploaded files and global documents
ALTER TABLE IF EXISTS public.user_documents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "own_user_documents_select" ON public.user_documents;
CREATE POLICY "own_user_documents_select" ON public.user_documents
    FOR SELECT TO authenticated
    USING (user_id = auth.uid() OR COALESCE(is_global, false) = true);

DROP POLICY IF EXISTS "own_user_documents_insert" ON public.user_documents;
CREATE POLICY "own_user_documents_insert" ON public.user_documents
    FOR INSERT TO authenticated
    WITH CHECK (user_id = auth.uid() AND COALESCE(is_global, false) = false);

DROP POLICY IF EXISTS "own_user_documents_update" ON public.user_documents;
CREATE POLICY "own_user_documents_update" ON public.user_documents
    FOR UPDATE TO authenticated
    USING (user_id = auth.uid() AND COALESCE(is_global, false) = false)
    WITH CHECK (user_id = auth.uid() AND COALESCE(is_global, false) = false);

DROP POLICY IF EXISTS "own_user_documents_delete" ON public.user_documents;
CREATE POLICY "own_user_documents_delete" ON public.user_documents
    FOR DELETE TO authenticated
    USING (user_id = auth.uid() AND COALESCE(is_global, false) = false);

-- Document mutations must pass through the indexing API.
REVOKE INSERT, UPDATE, DELETE ON public.user_documents FROM PUBLIC, anon, authenticated;

-- 5. MCPPro Request Telemetry: Authenticated user read only; writes via service_role
ALTER TABLE IF EXISTS public.mcppro_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "authenticated_read_requests" ON public.mcppro_requests;
CREATE POLICY "authenticated_read_requests" ON public.mcppro_requests
    FOR SELECT TO authenticated
    USING (auth.uid()::text = user_id::text);

-- 6. Vector Document Chunks: Service-role only for direct table manipulation
ALTER TABLE IF EXISTS public.documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.documents FROM anon, authenticated;

DO $$
BEGIN
    IF to_regprocedure('public.match_documents(vector,jsonb)') IS NOT NULL THEN
        REVOKE ALL ON FUNCTION public.match_documents(VECTOR, JSONB) FROM PUBLIC, anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.match_documents(VECTOR, JSONB) TO service_role;
    END IF;
    IF to_regprocedure('public.get_document_count(jsonb)') IS NOT NULL THEN
        REVOKE ALL ON FUNCTION public.get_document_count(JSONB) FROM PUBLIC, anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.get_document_count(JSONB) TO service_role;
    END IF;
    IF to_regprocedure('public.delete_documents(jsonb)') IS NOT NULL THEN
        REVOKE ALL ON FUNCTION public.delete_documents(JSONB) FROM PUBLIC, anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.delete_documents(JSONB) TO service_role;
    END IF;
END;
$$;

-- 7. Agent Config (if exists)
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_tables WHERE schemaname = 'public' AND tablename = 'agent_config') THEN
        ALTER TABLE public.agent_config ENABLE ROW LEVEL SECURITY;
        
        DROP POLICY IF EXISTS "own_agent_config_policy" ON public.agent_config;
        CREATE POLICY "own_agent_config_policy" ON public.agent_config
            FOR ALL TO authenticated
            USING (user_id = auth.uid())
            WITH CHECK (user_id = auth.uid());
    END IF;
END;
$$;

-- 8. Catch-All: Enable RLS on every table in the public schema
-- Dynamically ensures zero tables remain flagged by the Supabase Security Advisor linter.
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN (
        SELECT tablename 
        FROM pg_tables 
        WHERE schemaname = 'public' 
          AND rowsecurity = false
    ) LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', r.tablename);
        RAISE NOTICE 'Enabled RLS on public table: %', r.tablename;
    END LOOP;
END;
$$;
