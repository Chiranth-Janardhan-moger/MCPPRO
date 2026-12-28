import { ZodError } from 'zod4';

export class RequestBodyError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 413 | 415,
  ) {
    super(message);
  }
}

export async function readJsonBody(
  request: Request,
  maxBytes = 1024 * 1024,
): Promise<unknown> {
  const contentType = request.headers.get('content-type')?.split(';', 1)[0];
  if (contentType !== 'application/json') {
    throw new RequestBodyError('Content-Type must be application/json', 415);
  }

  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new RequestBodyError('Request body is too large', 413);
  }

  if (!request.body) {
    throw new RequestBodyError('Request body is required', 400);
  }

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytesRead = 0;
  let text = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytesRead += value.byteLength;
    if (bytesRead > maxBytes) {
      await reader.cancel();
      throw new RequestBodyError('Request body is too large', 413);
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();

  try {
    return JSON.parse(text);
  } catch {
    throw new RequestBodyError('Request body must be valid JSON', 400);
  }
}

export function inputErrorResponse(error: unknown): Response {
  if (error instanceof RequestBodyError) {
    return Response.json({ error: error.message }, { status: error.status });
  }
  if (error instanceof ZodError) {
    return Response.json(
      { error: 'Invalid request', issues: error.issues.map(({ path, message }) => ({ path, message })) },
      { status: 400 },
    );
  }
  return Response.json({ error: 'Invalid request' }, { status: 400 });
}

