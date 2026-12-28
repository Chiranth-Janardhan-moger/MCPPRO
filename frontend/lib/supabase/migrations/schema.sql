CREATE OR REPLACE FUNCTION execute_sql(query text) 
RETURNS jsonb 
LANGUAGE plpgsql
AS $$
DECLARE
  result jsonb;
  clean_query text := rtrim(query, ';');
BEGIN
  EXECUTE 'SELECT jsonb_agg(t) FROM (' || clean_query || ') t' INTO result;
  RETURN result;
END;
$$;

create table if not exists agent_config (
  user_id        uuid primary key references auth.users(id) on delete cascade,
  model          text        not null default 'gpt-4o-mini',
  system_prompt  text        default '',
  enabled_tools  text[]      not null default '{}',
  updated_at     timestamptz not null default now()
);

CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

create table public.conversations (
  id uuid not null default extensions.uuid_generate_v4 (),
  user_id uuid null,
  title text not null,
  created_at timestamp with time zone null default CURRENT_TIMESTAMP,
  updated_at timestamp with time zone null default CURRENT_TIMESTAMP,
  constraint conversations_pkey primary key (id),
  constraint conversations_user_id_fkey foreign KEY (user_id) references auth.users (id) on delete CASCADE
) TABLESPACE pg_default;

create trigger update_conversations_updated_at BEFORE
update on conversations for EACH row
execute FUNCTION update_updated_at ();

create table public.messages (
  id uuid not null default extensions.uuid_generate_v4 (),
  conversation_id uuid null,
  role text not null,
  content text not null,
  tool_invocations jsonb null,
  created_at timestamp with time zone null default CURRENT_TIMESTAMP,
  constraint messages_pkey primary key (id),
  constraint messages_conversation_id_fkey foreign KEY (conversation_id) references conversations (id) on delete CASCADE
) TABLESPACE pg_default;

CREATE TABLE IF NOT EXISTS mcppro_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    timestamp TIMESTAMPTZ DEFAULT NOW(),
    document_url TEXT NOT NULL,
    questions JSONB NOT NULL,
    answers JSONB NOT NULL,
    processing_time FLOAT NOT NULL,
    document_metadata JSONB NOT NULL,
    raw_response JSONB NOT NULL,
    success BOOLEAN DEFAULT TRUE,
    error_message TEXT,
    questions_count INTEGER,
    chunks_processed INTEGER,
    vector_store TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mcppro_requests_timestamp ON mcppro_requests(timestamp);
CREATE INDEX IF NOT EXISTS idx_mcppro_requests_success ON mcppro_requests(success);
CREATE INDEX IF NOT EXISTS idx_mcppro_requests_vector_store ON mcppro_requests(vector_store);

-- Enable Row Level Security (RLS)
ALTER TABLE agent_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcppro_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "own_agent_config_policy" ON agent_config;
CREATE POLICY "own_agent_config_policy" ON agent_config
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "own_conversations_policy" ON conversations;
CREATE POLICY "own_conversations_policy" ON conversations
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "own_messages_policy" ON messages;
CREATE POLICY "own_messages_policy" ON messages
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM conversations c
      WHERE c.id = messages.conversation_id
        AND c.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM conversations c
      WHERE c.id = messages.conversation_id
        AND c.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "authenticated_read_requests" ON mcppro_requests;
CREATE POLICY "authenticated_read_requests" ON mcppro_requests
  FOR SELECT TO authenticated
  USING (auth.uid()::text = user_id::text);
