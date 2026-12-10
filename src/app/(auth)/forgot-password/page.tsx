"use client";

import { useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CheckCircle, ArrowLeft } from "lucide-react";
import { AuthShell } from "../auth-shell";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const supabase = createClient();

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/auth/callback?next=/reset-password`,
    });

    if (error) {
      setError(error.message);
      setLoading(false);
      return;
    }

    setSuccess(true);
    setLoading(false);
  };

  if (success) {
    return (
      <AuthShell>
        <div className="flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-[#7c3aed]/10">
            <CheckCircle className="h-6 w-6 text-[#7c3aed]" />
          </div>
          <h1 className="text-xl font-semibold">Check your email</h1>
          <p className="mt-1.5 text-sm text-[#777384]">
            We&apos;ve sent a password reset link to{" "}
            <span className="text-[#18142d]">{email}</span>. Please check your
            inbox.
          </p>
          <Link href="/login" className="mt-6 w-full">
            <Button
              variant="outline"
              className="w-full border-[#e7e3f2] text-[#777384] hover:bg-[#f6f5fb] hover:text-[#18142d]"
            >
              Back to sign in
            </Button>
          </Link>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <h1 className="text-center text-xl font-semibold">Reset password</h1>
      <p className="mt-1.5 text-center text-sm text-[#777384]">
        Enter your email and we&apos;ll send you a reset link
      </p>

      <form onSubmit={handleReset} className="mt-6 flex flex-col gap-4">
        {error && (
          <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-500">
            {error}
          </div>
        )}

        <div className="flex flex-col gap-2">
          <Label htmlFor="email" className="text-[#4a4560]">
            Email
          </Label>
          <Input
            id="email"
            type="email"
            placeholder="you@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="border-[#e7e3f2] bg-[#f6f5fb] text-[#18142d] placeholder:text-[#aaa6ba] focus-visible:border-[#7c3aed] focus-visible:ring-[#7c3aed]/20"
          />
        </div>

        <Button
          type="submit"
          disabled={loading}
          className="mt-2 h-10 w-full bg-[#7c3aed] text-white hover:bg-[#6d28d9] disabled:opacity-50"
        >
          {loading ? "Sending..." : "Send reset link"}
        </Button>
      </form>

      <Link
        href="/login"
        className="mt-6 flex items-center justify-center gap-2 text-sm text-[#777384] hover:text-[#18142d]"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to sign in
      </Link>
    </AuthShell>
  );
}
