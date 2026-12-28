import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// PGlite 0.3.16 includes pgvector. Use an explicit local installation so this
// check cannot accidentally connect to a production database.
if (!process.env.MCPPRO_PGLITE_DIST) {
  throw new Error('Set MCPPRO_PGLITE_DIST to the extracted PGlite dist directory');
}
const dist = pathToFileURL(resolve(process.env.MCPPRO_PGLITE_DIST) + '/');
const { PGlite } = await import(new URL('index.js', dist));
const { vector } = await import(new URL('vector/index.js', dist));
const database = new PGlite({ extensions: { vector } });
const reader = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const sqlFile = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const values = async (sql, column) => (await database.query(sql)).rows.map((row) => row[column]);

async function checkPolicies() {
  await database.exec(`SET ROLE authenticated; SET request.jwt.claim.sub = '${reader}';`);
  assert.deepEqual(await values('SELECT title FROM conversations ORDER BY title', 'title'), ['own']);
  assert.deepEqual(await values('SELECT content FROM messages ORDER BY content', 'content'), ['own']);
  assert.deepEqual(await values('SELECT file_name FROM user_documents ORDER BY file_name', 'file_name'), ['own', 'shared']);
  assert.deepEqual(await values('SELECT document_url FROM mcppro_requests ORDER BY document_url', 'document_url'), ['own']);
  await assert.rejects(database.query("DELETE FROM user_documents WHERE file_name = 'own'"), { code: '42501' });
  await assert.rejects(database.query("DELETE FROM user_documents WHERE file_name = 'shared'"), { code: '42501' });
  await assert.rejects(
    database.query("UPDATE user_documents SET is_global = true WHERE file_name = 'own'"),
    { code: '42501' },
  );
  await assert.rejects(
    database.query("INSERT INTO messages(conversation_id, role) SELECT $1, 'user'", ['10000000-0000-4000-8000-000000000002']),
    { code: '42501' },
  );
  await database.exec('BEGIN');
  try {
    const insert = `INSERT INTO messages(id, conversation_id, role, content)
      VALUES ($1, $2, 'user', 'retry fixture') ON CONFLICT (id) DO NOTHING`;
    const messageId = '30000000-0000-4000-8000-000000000001';
    const ownedConversation = '10000000-0000-4000-8000-000000000001';
    const foreignConversation = '10000000-0000-4000-8000-000000000002';
    const first = await database.query(insert, [messageId, ownedConversation]);
    const retry = await database.query(insert, [messageId, ownedConversation]);
    assert.equal(first.affectedRows, 1);
    assert.equal(retry.affectedRows, 0);
    await assert.rejects(database.query(insert, [messageId, foreignConversation]), { code: '42501' });
  } finally {
    await database.exec('ROLLBACK');
  }
  await assert.rejects(database.query('SELECT * FROM app_system_settings'), { code: '42501' });
  await assert.rejects(database.query('SELECT * FROM documents'), { code: '42501' });
  await assert.rejects(database.query('SELECT get_document_count()'), { code: '42501' });
  await database.exec('RESET ROLE; SET ROLE anon');
  assert.deepEqual(await values('SELECT title FROM conversations', 'title'), []);
  await assert.rejects(database.query('SELECT get_document_count()'), { code: '42501' });
  await database.exec('RESET ROLE; SET ROLE service_role');
  assert.deepEqual(await values('SELECT get_document_count() AS count', 'count'), [2]);
  assert.deepEqual(await values(`
    SELECT content FROM match_documents(
      (ARRAY[1::real] || array_fill(0::real, ARRAY[1535]))::vector,
      '{"fixture":"owned"}'::jsonb
    )
  `, 'content'), ['owned chunk']);
  assert.deepEqual(await values('SELECT key FROM app_system_settings', 'key'), ['fixture']);
  await database.exec('RESET ROLE');
}

try {
  await database.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    CREATE SCHEMA storage;
    CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean);
    INSERT INTO auth.users VALUES ('${reader}'), ('${other}');
  `);
  const schema = await sqlFile('../schemas/supabase_full_setup.sql');
  await database.exec(schema);
  await database.exec(schema);
  await database.exec(`
    INSERT INTO conversations (id, user_id, title) VALUES
      ('10000000-0000-4000-8000-000000000001', '${reader}', 'own'),
      ('10000000-0000-4000-8000-000000000002', '${other}', 'private');
    INSERT INTO messages (conversation_id, role, content)
      SELECT id, 'user', title FROM conversations;
    INSERT INTO user_documents (user_id, file_name, is_global, file_size, description) VALUES
      ('${reader}', 'own', false, 10, 'fixture'),
      ('${reader}', 'shared', true, 11, 'fixture'),
      ('${other}', 'private', false, 12, 'fixture');
    INSERT INTO mcppro_requests (user_id, document_url, questions, answers, processing_time, document_metadata, raw_response, model, route)
      VALUES ('${reader}', 'own', '[]', '[]', 0, '{}', '{}', 'fixture', 'DIRECT'),
             ('${other}', 'private', '[]', '[]', 0, '{}', '{}', 'fixture', 'DIRECT'),
             (NULL, 'system', '[]', '[]', 0, '{}', '{}', 'fixture', 'DIRECT');
    INSERT INTO app_system_settings(key) VALUES ('fixture');
    INSERT INTO documents (content, metadata, embedding) VALUES
      ('owned chunk', '{"fixture":"owned"}', (ARRAY[1::real] || array_fill(0::real, ARRAY[1535]))::vector),
      ('other chunk', '{"fixture":"other"}', (ARRAY[1::real] || array_fill(0::real, ARRAY[1535]))::vector);
  `);
  await checkPolicies();
  const migrationBase = '../../frontend/lib/supabase/migrations/';
  await database.exec(await sqlFile(migrationBase + 'admin_schema.sql'));
  await database.exec(await sqlFile(migrationBase + '20261118_fix_rls_security_advisor.sql'));
  await checkPolicies();
  await database.exec(`
    SET ROLE service_role;
    INSERT INTO user_documents (id, document_ref, user_id, file_name, status, is_global)
    VALUES ('20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001',
      '${reader}', 'upload fixture', 'processing', false);
  `);
  assert.deepEqual(await values(`
    UPDATE user_documents SET status = 'ready', chunk_count = 2
    WHERE id = '20000000-0000-4000-8000-000000000001' AND status = 'processing'
    RETURNING chunk_count
  `, 'chunk_count'), [2]);
  await database.exec('RESET ROLE');
  process.stdout.write('Fresh install, idempotent setup, and migration row policies passed against local PostgreSQL and pgvector.\n');
} finally {
  await database.close();
}
