import { inputErrorResponse, readJsonBody } from '@/lib/api/input';
import { signupSchema } from '@/lib/api/schemas';
import { safeAuthRedirect } from '@/lib/auth/redirect';
import { createSupabaseServer } from '@/lib/supabase/server';

const MAX_SIGNUP_BODY_BYTES = 4 * 1024;

export async function POST(request: Request) {
  let input;
  try {
    input = signupSchema.parse(await readJsonBody(request, MAX_SIGNUP_BODY_BYTES));
  } catch (error) {
    return inputErrorResponse(error);
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return Response.json(
      { error: { message: 'Registration is not configured.' } },
      { status: 503 },
    );
  }

  const supabase = await createSupabaseServer();
  const callback = new URL('/auth/callback', request.url);
  callback.searchParams.set('next', safeAuthRedirect(input.next));
  const { data, error } = await supabase.auth.signUp({
    email: input.email,
    password: input.password,
    options: { emailRedirectTo: callback.href },
  });

  if (error) {
    const status = error.status && error.status >= 400 && error.status < 500 ? error.status : 400;
    return Response.json(
      { error: { message: error.message || 'Registration failed.' } },
      { status },
    );
  }

  return Response.json({ success: true, signedIn: Boolean(data.session) });
}
