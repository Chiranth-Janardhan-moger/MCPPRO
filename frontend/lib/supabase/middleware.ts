import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { protectedPaths, authPaths } from "@/lib/constants";
import { safeAuthRedirect } from "@/lib/auth/redirect";

export async function updateSession(request: NextRequest) {
	const url = new URL(request.url);
	const needsSession = protectedPaths.some(
		(path) => url.pathname === path || url.pathname.startsWith(path + "/")
	);
	const isAuthPath = authPaths.includes(url.pathname);
	const signIn = new URL("/signin", url);
	if (needsSession) signIn.searchParams.set("next", safeAuthRedirect(url.pathname + url.search));
	let response = NextResponse.next({
		request: {
			headers: request.headers,
		},
	});

	// API routes verify auth themselves via getUser(); skip duplicate remote call here.
	if (url.pathname.startsWith("/api/")) {
		return response;
	}

	const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
	const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

	// Without Supabase credentials the app runs in "local demo" mode:
	// session refresh is skipped and protected pages redirect to /signin.
	if (!supabaseUrl || !supabaseAnonKey) {
		if (needsSession) return NextResponse.redirect(signIn);
		return response;
	}

	// Fast path: skip remote auth check when no Supabase auth cookie is present.
	const hasAuthCookie = request.cookies
		.getAll()
		.some((c) => c.name.startsWith("sb-") && c.name.includes("auth-token"));
	if (!hasAuthCookie) {
		if (needsSession) return NextResponse.redirect(signIn);
		return response;
	}

	// Public marketing/content pages don't need a blocking auth round-trip.
	if (!needsSession && !isAuthPath) {
		return response;
	}

	const supabase = createServerClient(
		supabaseUrl,
		supabaseAnonKey,
		{
			cookies: {
				getAll() {
					return request.cookies.getAll();
				},
				setAll(cookiesToSet) {
					cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
					response = NextResponse.next({
						request: {
							headers: request.headers,
						},
					});
					cookiesToSet.forEach(({ name, value, options }) =>
						response.cookies.set(name, value, options)
					);
				},
			},
		}
	);

	const user = await supabase.auth.getUser();
	if (user.data.user?.id) {
		if (authPaths.includes(url.pathname)) {
			const redirect = NextResponse.redirect(new URL("/", request.url));
			response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
			return redirect;
		}
		return response;
	} else {
		if (needsSession) {
			const redirect = NextResponse.redirect(signIn);
			response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
			return redirect;
		}
		return response;
	}
}
