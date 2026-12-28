import { afterEach, expect, it, vi } from 'vitest';
import { uploadIndexedDocument } from '@/lib/api/document-upload';

const mocks = vi.hoisted(() => ({ insert: vi.fn(), update: vi.fn(), finish: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({
  default: () => ({ from: () => ({ insert: mocks.insert, update: mocks.update }) }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const user = { id: 'owner' };
function request() {
  const form = new FormData();
  form.set('file', new File(['fixture'], 'notes.txt'));
  form.set('is_global', 'true');
  return new Request('http://localhost/api/rag/upload', { method: 'POST', body: form });
}

function databaseFixture() {
  mocks.insert.mockResolvedValue({ error: null });
  const query = { eq: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), maybeSingle: mocks.finish };
  mocks.update.mockReturnValue(query);
  mocks.finish.mockResolvedValue({ data: { id: 'fixture' }, error: null });
  return query;
}

it('creates the tracking record before indexing and sends its ID and authorized scope', async () => {
  const query = databaseFixture();
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    const row = mocks.insert.mock.calls[0][0];
    expect(row).toMatchObject({ status: 'processing', is_global: false, user_id: user.id });
    expect(row.id).toBe(row.document_ref);
    expect(init.body.get('document_id')).toBe(row.id);
    expect(init.body.get('is_global')).toBe('false');
    return Response.json({ success: true, document_id: row.id, chunks_processed: 2 });
  }));
  const response = await uploadIndexedDocument(request(), user, 'private');
  const row = mocks.insert.mock.calls[0][0];
  expect(response.status).toBe(200);
  expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'ready', chunk_count: 2 }));
  expect(query.eq.mock.calls).toEqual([['id', row.id], ['status', 'processing']]);
  expect(await response.json()).toMatchObject({ success: true, document_id: row.id });
});

it('skips indexing when the tracking row cannot be created', async () => {
  mocks.insert.mockResolvedValue({ error: new Error('database down') });
  const backend = vi.fn();
  vi.stubGlobal('fetch', backend);
  const response = await uploadIndexedDocument(request(), user, 'global');
  expect(response.status).toBe(503);
  expect(backend).not.toHaveBeenCalled();
});

it('keeps the document reference and reports failure when status confirmation fails', async () => {
  databaseFixture();
  mocks.finish.mockResolvedValue({ data: null, error: new Error('database down') });
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => Response.json({
    success: true, document_id: init.body.get('document_id'), chunks_processed: 2,
  })));
  const response = await uploadIndexedDocument(request(), user, 'global');
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ document_id: mocks.insert.mock.calls[0][0].document_ref });
});

it('marks a rejected file as failed and leaves ambiguous results recoverable', async () => {
  databaseFixture();
  const backend = vi.fn().mockResolvedValueOnce(new Response(null, { status: 413 }))
    .mockRejectedValueOnce(new Error('timeout'));
  vi.stubGlobal('fetch', backend);
  expect((await uploadIndexedDocument(request(), user, 'global')).status).toBe(413);
  expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }));
  expect((await uploadIndexedDocument(request(), user, 'global')).status).toBe(503);
  expect(mocks.update).toHaveBeenCalledTimes(1);
});

it('rejects oversized streamed multipart input before writing metadata', async () => {
  const block = new Uint8Array(1024 * 1024);
  let count = 0;
  const stream = new ReadableStream<Uint8Array>({ pull(controller) {
    if (count++ === 27) controller.close();
    else controller.enqueue(block);
  } });
  const options: RequestInit & { duplex: 'half' } = {
    method: 'POST',
    headers: { 'Content-Type': 'multipart/form-data; boundary=fixture' },
    body: stream,
    duplex: 'half',
  };
  const response = await uploadIndexedDocument(new Request('http://localhost', options), user, 'private');
  expect(response.status).toBe(413);
  expect(mocks.insert).not.toHaveBeenCalled();
});
