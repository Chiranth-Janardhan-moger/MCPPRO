import { deleteIndexedDocument } from '@/lib/api/document-deletion';
import { uploadIndexedDocument } from '@/lib/api/document-upload';
import { inputErrorResponse, readJsonBody } from '@/lib/api/input';
import { getUser } from '@/app/chat/hooks/get-user';
import { isUserAdmin } from '@/lib/auth/admin';
import { isUserUploadAllowed } from '@/lib/services/admin-settings';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  const user = await getUser();
  if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const isAdmin = await isUserAdmin(user);
    if (!isAdmin && !(await isUserUploadAllowed())) {
      return Response.json({ error: 'File uploads are restricted by the administrator.' }, { status: 403 });
    }
    return await uploadIndexedDocument(request, user, isAdmin ? 'admin-choice' : 'private');
  } catch {
    return Response.json({ error: 'Document upload is temporarily unavailable' }, { status: 503 });
  }
}

export async function DELETE(request: Request) {
  const user = await getUser();
  if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

  let id = new URL(request.url).searchParams.get('id');
  try {
    if (!id && request.body) {
      const body = await readJsonBody(request, 1024);
      if (body && typeof body === 'object' && 'id' in body && typeof body.id === 'string') id = body.id;
    }
  } catch (error) {
    return inputErrorResponse(error);
  }
  try {
    return await deleteIndexedDocument(id ?? '', { userId: user.id });
  } catch {
    return Response.json({ error: 'Document deletion is temporarily unavailable' }, { status: 503 });
  }
}
