import { afterEach, expect, it, vi } from 'vitest';
import { deleteIndexedDocument } from '@/lib/api/document-deletion';

const queries = vi.hoisted(() => ({ select: vi.fn(), delete: vi.fn(), from: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ default: () => ({ from: queries.from }) }));

const id = '00000000-0000-4000-8000-000000000001';
const reference = '00000000-0000-4000-8000-000000000002';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function fixture(document: { document_ref: string; user_id: string; status?: string; updated_at?: string } | null) {
  const lookup = { eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: document, error: null }) };
  const removal = Object.assign(Promise.resolve({ error: null }), { eq: vi.fn().mockReturnThis() });
  queries.select.mockReturnValue(lookup);
  queries.delete.mockReturnValue(removal);
  queries.from.mockReturnValue({ select: queries.select, delete: queries.delete });
  return { lookup, removal };
}

it('preserves the metadata row when the vector store returns an error', async () => {
  fixture({ document_ref: reference, user_id: 'owner' });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
  const response = await deleteIndexedDocument(id, { userId: 'owner' });
  expect(response.status).toBe(503);
  expect(queries.delete).not.toHaveBeenCalled();
});

it('passes the row scope to the backend and deletes metadata after success', async () => {
  const { lookup, removal } = fixture({ document_ref: reference, user_id: 'owner' });
  const fetchIndex = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetchIndex);
  const response = await deleteIndexedDocument(id, { userId: 'owner' });
  expect(response.status).toBe(200);
  expect(lookup.eq.mock.calls).toEqual([['id', id], ['is_global', false], ['user_id', 'owner']]);
  expect(removal.eq.mock.calls).toEqual(lookup.eq.mock.calls);
  const target: URL = fetchIndex.mock.calls[0][0];
  expect(target.pathname.endsWith('/documents/' + reference)).toBe(true);
  expect(target.searchParams.get('user_id')).toBe('owner');
  expect(target.searchParams.get('is_global')).toBe('false');
});

it('returns 404 without calling the backend when the scoped row cannot be found', async () => {
  fixture(null);
  const fetchIndex = vi.fn();
  vi.stubGlobal('fetch', fetchIndex);
  const response = await deleteIndexedDocument(id, { global: true });
  expect(response.status).toBe(404);
  expect(fetchIndex).not.toHaveBeenCalled();
});

it('keeps records with unrecognized index references available for recovery', async () => {
  fixture({ document_ref: 'unknown-reference', user_id: 'owner' });
  const fetchIndex = vi.fn();
  vi.stubGlobal('fetch', fetchIndex);
  const response = await deleteIndexedDocument(id, { userId: 'owner' });
  expect(response.status).toBe(409);
  expect(fetchIndex).not.toHaveBeenCalled();
  expect(queries.delete).not.toHaveBeenCalled();
});

it('blocks removal during the upload window and allows cleanup of an older recovery record', async () => {
  const record = {
    document_ref: reference, user_id: 'owner', status: 'processing', updated_at: new Date().toISOString(),
  };
  fixture(record);
  const fetchIndex = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetchIndex);
  expect((await deleteIndexedDocument(id, { userId: 'owner' })).status).toBe(409);
  expect(fetchIndex).not.toHaveBeenCalled();
  record.updated_at = new Date(Date.now() - 10 * 60_000).toISOString();
  expect((await deleteIndexedDocument(id, { userId: 'owner' })).status).toBe(200);
  expect(fetchIndex).toHaveBeenCalledTimes(1);
});
