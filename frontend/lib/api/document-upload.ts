import { randomUUID } from 'node:crypto';
import { inputErrorResponse, RequestBodyError } from '@/lib/api/input';
import supabaseAdmin from '@/lib/supabase/admin';

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_FORM_BYTES = MAX_FILE_BYTES + 64 * 1024;

async function readUploadForm(request: Request): Promise<FormData> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data\s*;/i.test(contentType) || !request.body) {
    throw new RequestBodyError('Expected multipart/form-data', 415);
  }
  const tooLarge = () => new RequestBodyError('Upload exceeds the 25 MB file limit', 413);
  if (Number(request.headers.get('content-length')) > MAX_FORM_BYTES) throw tooLarge();
  let bytes = 0;
  const bounded = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > MAX_FORM_BYTES) throw tooLarge();
      controller.enqueue(chunk);
    },
  }));
  try {
    return await new Response(bounded, { headers: { 'Content-Type': contentType } }).formData();
  } catch (error) {
    if (error instanceof RequestBodyError) throw error;
    throw new RequestBodyError('Invalid multipart upload', 400);
  }
}

export async function uploadIndexedDocument(
  request: Request,
  user: { id: string; email?: string },
  visibility: 'private' | 'admin-choice' | 'global',
): Promise<Response> {
  let form: FormData;
  try {
    form = await readUploadForm(request);
  } catch (error) {
    return inputErrorResponse(error);
  }
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) {
    return Response.json({ error: 'Choose a non-empty file' }, { status: 400 });
  }
  if (file.size > MAX_FILE_BYTES) {
    return Response.json({ error: 'Upload exceeds the 25 MB file limit' }, { status: 413 });
  }
  const isGlobal = visibility === 'global' ||
    (visibility === 'admin-choice' && form.get('is_global') === 'true');
  const description = form.get('description');
  if (typeof description === 'string' && description.length > 2000) {
    return Response.json({ error: 'Description must be 2,000 characters or less' }, { status: 400 });
  }

  const id = randomUUID();
  const supabase = supabaseAdmin();
  const document = {
    id,
    document_ref: id,
    user_id: user.id,
    file_name: file.name,
    file_size: file.size,
    is_global: isGlobal,
    uploaded_by_email: user.email,
    description: isGlobal && typeof description === 'string' ? description.trim() : '',
  };
  try {
    const { error } = await supabase.from('user_documents').insert({ ...document, status: 'processing' });
    if (error) throw error;
  } catch {
    return Response.json({ error: 'Could not create an upload record. Please retry.' }, { status: 503 });
  }

  async function setStatus(status: 'ready' | 'failed', chunkCount?: number) {
    const { data, error } = await supabase.from('user_documents')
      .update({ status, chunk_count: chunkCount ?? 0, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('status', 'processing')
      .select('id')
      .maybeSingle();
    if (error || !data) throw new Error('Could not update the upload record');
  }

  const upstreamForm = new FormData();
  upstreamForm.append('file', file, file.name);
  upstreamForm.set('user_id', user.id);
  upstreamForm.set('is_global', String(isGlobal));
  upstreamForm.set('document_id', id);
  let result: { success?: boolean; document_id?: string; chunks_processed?: number; vector_store?: string } | undefined;
  let status: number;
  try {
    const backend = (process.env.BACKEND_URL || 'http://127.0.0.1:8000').trim().replace(/\/$/, '');
    const token = (process.env.BACKEND_BEARER_TOKEN || process.env.BEARER_TOKEN)?.trim();
    const upstream = await fetch(`${backend}/documents/upload`, {
      method: 'POST',
      body: upstreamForm,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      redirect: 'error',
      signal: AbortSignal.timeout(300_000),
    });
    status = upstream.status;
    result = upstream.ok ? await upstream.json() : undefined;
  } catch {
    return Response.json({
      error: 'The index did not confirm completion. Check the document list before retrying.',
      document_id: id,
    }, { status: 503 });
  }

  const chunkCount = result?.chunks_processed;
  const indexed = result?.success === true && result.document_id === id &&
    typeof chunkCount === 'number' && Number.isSafeInteger(chunkCount) && chunkCount > 0;
  try {
    await setStatus(indexed ? 'ready' : 'failed', indexed ? chunkCount : 0);
  } catch {
    return Response.json({
      error: 'Could not confirm the upload record. Check the document list before retrying.',
      document_id: id,
    }, { status: 503 });
  }

  if (!indexed) {
    const clientError = status === 400 || status === 413 || status === 422;
    return Response.json({
      error: clientError ? 'The file could not be accepted. Check its format and size.' : 'The file could not be indexed.',
      document_id: id,
    }, { status: clientError ? status : 502 });
  }
  return Response.json({
    success: true,
    document_id: id,
    filename: file.name,
    chunks_processed: chunkCount,
    vector_store: result?.vector_store,
    document: { ...document, status: 'ready', chunk_count: chunkCount },
  });
}
