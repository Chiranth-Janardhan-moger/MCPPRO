import supabaseAdmin from '@/lib/supabase/admin';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function deleteIndexedDocument(id: string, scope: { userId: string } | { global: true }) {
  if (!UUID.test(id)) {
    return Response.json({ error: 'Valid document ID is required' }, { status: 400 });
  }

  const supabase = supabaseAdmin();
  const global = 'global' in scope;
  let query = supabase
    .from('user_documents')
    .select('document_ref,user_id,status,updated_at')
    .eq('id', id)
    .eq('is_global', global);
  if (!global) query = query.eq('user_id', scope.userId);
  const { data: document, error: lookupError } = await query.maybeSingle();
  if (lookupError) return Response.json({ error: 'Document lookup failed' }, { status: 503 });
  if (!document) return Response.json({ error: 'Document not found' }, { status: 404 });
  if (document.status === 'processing' && Date.now() - Date.parse(document.updated_at) < 6 * 60_000) {
    return Response.json({ error: 'This upload is still processing. Try again shortly.' }, { status: 409 });
  }

  if (document.document_ref) {
    if (!UUID.test(document.document_ref) || !document.user_id) {
      return Response.json({ error: 'Document index reference is invalid' }, { status: 409 });
    }
    try {
      const backend = (process.env.BACKEND_URL || 'http://127.0.0.1:8000').trim().replace(/\/$/, '');
      const target = new URL(`${backend}/documents/${document.document_ref}`);
      target.searchParams.set('user_id', document.user_id);
      target.searchParams.set('is_global', String(global));
      const token = (process.env.BACKEND_BEARER_TOKEN || process.env.BEARER_TOKEN)?.trim();
      const result = await fetch(target, {
        method: 'DELETE',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (!result.ok) return Response.json({ error: 'Index deletion failed. Please retry.' }, { status: 503 });
    } catch {
      return Response.json({ error: 'Index deletion failed. Please retry.' }, { status: 503 });
    }
  }

  let removal = supabase.from('user_documents').delete().eq('id', id).eq('is_global', global);
  if (!global) removal = removal.eq('user_id', scope.userId);
  const { error } = await removal;
  if (error) return Response.json({ error: 'Document record deletion failed. Please retry.' }, { status: 503 });
  return Response.json({ success: true });
}
