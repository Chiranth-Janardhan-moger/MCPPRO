import { deleteIndexedDocument } from '@/lib/api/document-deletion';
import { uploadIndexedDocument } from '@/lib/api/document-upload';
import { requireAdmin } from '@/lib/auth/admin';
import supabaseAdmin from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function documentError(error: unknown) {
  const code = error instanceof Error ? error.message : '';
  if (code === 'UNAUTHORIZED') return Response.json({ error: 'Unauthorized' }, { status: 401 });
  if (code === 'FORBIDDEN') return Response.json({ error: 'Forbidden' }, { status: 403 });
  return Response.json({ error: 'Document service is temporarily unavailable' }, { status: 503 });
}

export async function GET() {
  try {
    await requireAdmin();
    const { data, error } = await supabaseAdmin()
      .from('user_documents')
      .select('*')
      .eq('is_global', true)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return Response.json({ success: true, documents: data || [] });
  } catch (error) {
    return documentError(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireAdmin();
    return await uploadIndexedDocument(request, user, 'global');
  } catch (error) {
    return documentError(error);
  }
}

export async function DELETE(request: Request) {
  try {
    await requireAdmin();
    return await deleteIndexedDocument(new URL(request.url).searchParams.get('id') ?? '', { global: true });
  } catch (error) {
    return documentError(error);
  }
}
