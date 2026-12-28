"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { verifyOtp } from "@/actions/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function SignUp({ redirectTo }: { redirectTo: string }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [confirmationSent, setConfirmationSent] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    setError("");
    setPending(true);
    try {
      if (confirmationSent) {
        const result = await verifyOtp({ email, otp: String(form.get("otp") ?? "") });
        if (!result.ok) {
          setError("That code is invalid or has expired.");
          return;
        }
      } else {
        const address = String(form.get("email") ?? "").trim();
        const password = form.get("password");
        if (password !== form.get("confirmation")) {
          setError("Passwords do not match.");
          return;
        }
        const response = await fetch("/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: address, password, next: redirectTo }),
        });
        const result = await response.json();
        if (!response.ok) {
          setError(typeof result.error?.message === "string" ? result.error.message : "Check your details and try again.");
          return;
        }
        if (!result.signedIn) {
          setEmail(address);
          setConfirmationSent(true);
          return;
        }
      }
      router.replace(redirectTo);
      router.refresh();
    } catch {
      setError("Could not reach the authentication service. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-4">
      <form aria-label={confirmationSent ? "Confirm your email" : "Create your account"} className="space-y-4" onSubmit={submit}>
        {confirmationSent ? (
          <>
            <p role="status" className="text-sm">
              Check your email for a confirmation link. If your email contains a code, enter it below.
            </p>
            <div className="space-y-2">
              <Label htmlFor="signup-otp">Verification code</Label>
              <Input id="signup-otp" name="otp" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" required />
            </div>
          </>
        ) : (
          <>
            <div className="space-y-2">
              <Label htmlFor="signup-email">Email address</Label>
              <Input id="signup-email" name="email" type="email" autoComplete="email" maxLength={254} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="signup-password">Password</Label>
              <Input id="signup-password" name="password" type="password" autoComplete="new-password" minLength={8} maxLength={128} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="signup-confirmation">Confirm password</Label>
              <Input id="signup-confirmation" name="confirmation" type="password" autoComplete="new-password" minLength={8} maxLength={128} required />
            </div>
          </>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button
          type="submit"
          disabled={pending}
          className="w-full h-10 sm:h-11 bg-gradient-to-r from-blue-600 via-sky-500 to-cyan-500 hover:from-blue-700 hover:via-sky-600 hover:to-cyan-600 text-white rounded-xl font-medium transition-all duration-300 shadow-lg shadow-blue-500/25"
        >
          {pending ? "Please wait…" : confirmationSent ? "Verify code" : "Create account"}
        </Button>
      </form>
      {confirmationSent && (
        <Button variant="ghost" type="button" disabled={pending} onClick={() => {
          setConfirmationSent(false);
          setError("");
        }}>
          Start over
        </Button>
      )}
      <p className="text-center text-xs sm:text-sm text-zinc-600 dark:text-zinc-400">
        <Link
          className="text-blue-600 hover:text-blue-700 dark:text-sky-400 dark:hover:text-sky-300 font-medium transition-colors"
          href={{ pathname: "/signin", query: { next: redirectTo } }}
        >
          Back to sign-in
        </Link>
      </p>
    </div>
  );
}
