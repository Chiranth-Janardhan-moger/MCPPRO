"use server";

import { createSupabaseServer } from "@/lib/supabase/server";

export const verifyOtp = async (data: {
	email: string;
	otp: string;
}) => {
	if (typeof data?.email !== "string" || data.email.length > 254 ||
		typeof data.otp !== "string" || !/^[0-9]{6}$/.test(data.otp)) return { ok: false };
	const supabase = await createSupabaseServer();

	const { error } = await supabase.auth.verifyOtp({
		email: data.email,
		token: data.otp,
		type: "email",
	});
	return { ok: !error };
};
