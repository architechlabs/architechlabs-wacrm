'use client';

import { Suspense, useId, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { createClient } from '@/lib/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { loginDestination, startGoogleSignIn } from '@/lib/auth/google-sign-in';

// `useSearchParams` opts the component out of static prerendering
// unless it sits under a Suspense boundary. We split the form into
// a child component so the outer page can prerender the chrome
// (brand panel, card frame) while the form hydrates with the query
// string on the client.
export default function LoginPage() {
  return (
    <main className="min-h-screen bg-[#f6f5fb] lg:grid lg:grid-cols-2">
      <MarketingPanel />
      <section className="flex min-h-screen items-center justify-center bg-[#f6f5fb] px-4 py-10 sm:px-6">
        <div className="w-full max-w-[320px] xl:max-w-[360px] 2xl:max-w-[400px]">
          <LoginBrand className="mb-8 justify-center lg:hidden" />
          <div className="rounded-[12px] bg-white p-7 text-[#18142d] shadow-[0_24px_70px_rgba(75,54,139,0.14)] ring-1 ring-[#e7e3f2] xl:p-8">
            <Suspense fallback={null}>
              <LoginForm />
            </Suspense>
          </div>
        </div>
      </section>
    </main>
  );
}

function MarketingPanel() {
  const t = useTranslations('LoginPage');

  return (
    <section className="relative hidden min-h-screen overflow-hidden bg-[#0b0c10] px-[46px] text-white lg:block">
      <div className="absolute top-[44px] left-[46px] xl:top-[52px] xl:left-[52px] 2xl:top-[56px] 2xl:left-[56px]">
        <LoginBrand inverted />
      </div>

      <div className="flex min-h-screen items-center justify-center">
        <div className="w-full max-w-[330px] xl:max-w-[360px] 2xl:max-w-[380px]">
          <h1 className="text-[35px] leading-[40px] font-bold tracking-[-0.035em] text-white xl:text-[38px] xl:leading-[42px] 2xl:text-[40px] 2xl:leading-[44px]">
            <span className="block">{t('marketingTitleLine1')}</span>
            <span className="block font-medium text-[#a78bfa] italic">
              {t('marketingTitleAccent')}
            </span>
          </h1>
          <p className="mt-5 max-w-[330px] text-[13px] leading-[20px] text-[#c8c4e1] xl:max-w-[360px] xl:text-[14px] xl:leading-[22px] 2xl:max-w-[380px]">
            {t('marketingDescription')}
          </p>
        </div>
      </div>

      <p className="absolute bottom-10 left-[46px] text-[10px] font-medium text-[#777384] xl:left-[52px] 2xl:bottom-12 2xl:left-[56px]">
        {t('marketingCopyright')}
      </p>
    </section>
  );
}

function LoginBrand({
  inverted = false,
  className = '',
}: {
  inverted?: boolean;
  className?: string;
}) {
  return (
    <div className={`flex items-center gap-3.5 ${className}`}>
      <ArchitechMark className="ml-[3px] h-5 w-7 shrink-0 xl:h-6 xl:w-8" />
      <div>
        <p
          className={`text-[11px] leading-none font-semibold tracking-[0.14em] uppercase xl:text-[12px] ${
            inverted ? 'text-white' : 'text-[#18142d]'
          }`}
        >
          Architech Labs
        </p>
        <p
          className={`mt-1 text-[10px] leading-none font-medium xl:text-[11px] ${
            inverted ? 'text-[#aaa6ba]' : 'text-[#777384]'
          }`}
        >
          WhatsApp Desk
        </p>
      </div>
    </div>
  );
}

function ArchitechMark({ className }: { className?: string }) {
  const gradientId = useId().replace(/:/g, '');

  return (
    <svg
      viewBox="0 0 164 118"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id={gradientId}
          x1="18"
          y1="112"
          x2="143"
          y2="8"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#6d28d9" />
          <stop offset="0.52" stopColor="#7c3aed" />
          <stop offset="1" stopColor="#a78bfa" />
        </linearGradient>
      </defs>
      <path d="M82 0H107L30 118H0L82 0Z" fill={`url(#${gradientId})`} />
      <path d="M82 77L99 118H64L82 77Z" fill={`url(#${gradientId})`} />
      <path
        d="M107 49L122 63L164 118H134L99 64L107 49Z"
        fill={`url(#${gradientId})`}
      />
    </svg>
  );
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 18 18" className="size-4" aria-hidden="true">
      <path
        fill="#4285f4"
        d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844c-.209 1.125-.843 2.078-1.796 2.717v2.258h2.908c1.702-1.567 2.684-3.874 2.684-6.615z"
      />
      <path
        fill="#34a853"
        d="M9 18c2.43 0 4.467-.806 5.956-2.184l-2.908-2.258c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332C2.438 15.983 5.482 18 9 18z"
      />
      <path
        fill="#fbbc05"
        d="M3.964 10.707c-.18-.54-.282-1.117-.282-1.707s.102-1.167.282-1.707V4.961H.957C.347 6.175 0 7.548 0 9s.348 2.825.957 4.039l3.007-2.332z"
      />
      <path
        fill="#ea4335"
        d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0 5.482 0 2.438 2.017.957 4.961l3.007 2.332C4.672 5.166 6.656 3.58 9 3.58z"
      />
    </svg>
  );
}

function LoginForm() {
  const searchParams = useSearchParams();
  // Forwarded from `/join/<token>` when the visitor already has an
  // account. After a successful sign-in we send them to the join
  // page to accept rather than to /dashboard.
  const inviteToken = searchParams.get('invite');
  const t = useTranslations('LoginPage');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const supabase = createClient();

  const handleGoogleLogin = async () => {
    setError(null);
    setGoogleLoading(true);
    try {
      await startGoogleSignIn(supabase, window.location.origin, inviteToken);
    } catch {
      setError(
        'Google sign-in is unavailable. Try email and password, or ask your administrator to configure the Google provider.'
      );
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error) {
        setError(error.message);
        setLoading(false);
        return;
      }

      // Full-page navigation (not router.push) so the browser issues a
      // fresh top-level request that carries the just-written Supabase
      // auth cookies to the middleware gating /dashboard. A soft
      // client-side navigation can reach the protected route before the
      // server observes the new session, so the middleware bounces it
      // back to /login — which looks like the page "just refreshing"
      // instead of signing in (issue #365). Mirrors the deliberate full
      // reload the invite-accept flow already uses in join/[token].
      window.location.href = loginDestination(inviteToken);
    } catch {
      setError(
        'Sign-in could not complete. Check your connection and try again.'
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <h2 className="text-[21px] leading-[28px] font-bold tracking-[-0.03em] text-[#17142c] xl:text-[23px] xl:leading-[30px]">
        {inviteToken ? t('titleAccept') : t('titleWelcome')}
      </h2>
      <p className="mt-1 text-[11px] leading-[15px] text-[#7d7991] xl:text-[12px] xl:leading-[16px]">
        {inviteToken ? t('descAccept') : t('descWelcome')}
      </p>

      <Button
        type="button"
        variant="outline"
        className="mt-3.5 h-[34px] w-full rounded-[6px] border-[#e2dfec] bg-white text-[11px] font-semibold text-[#29243d] shadow-none hover:bg-[#faf9fd] focus-visible:border-[#8b5cf6] focus-visible:ring-2 focus-visible:ring-[#8b5cf6]/20 xl:mt-4 xl:h-10 xl:text-[12px]"
        disabled={loading || googleLoading}
        onClick={handleGoogleLogin}
      >
        <GoogleIcon />
        {googleLoading ? t('openingGoogle') : t('continueWithGoogle')}
      </Button>

      {searchParams.get('auth_error') === 'oauth' && !error && (
        <p
          role="alert"
          className="mt-4 rounded-md border border-[#f3c2c7] bg-[#fff5f6] px-3 py-2 text-[12px] text-[#b4232e]"
        >
          Google sign-in could not complete. Please try again or use email and
          password.
        </p>
      )}

      <div className="relative my-[18px] flex items-center justify-center xl:my-5">
        <span className="absolute inset-x-0 top-1/2 h-px bg-[#e8e5f0]" />
        <span className="relative bg-white px-3 text-[9px] leading-none text-[#858197] xl:text-[10px]">
          {t('orSignInWithEmail')}
        </span>
      </div>

      <form onSubmit={handleLogin} className="flex flex-col gap-3">
        {error && (
          <div className="rounded-md border border-[#f3c2c7] bg-[#fff5f6] px-3 py-2 text-[12px] text-[#b4232e]">
            {error}
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <Label
            htmlFor="email"
            className="text-[10px] leading-[13px] font-semibold text-[#29243d] xl:text-[11px] xl:leading-[14px]"
          >
            {t('emailLabel')}
          </Label>
          <Input
            id="email"
            type="email"
            placeholder={t('emailPlaceholder')}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="h-[34px] rounded-[6px] border-[#e2dfec] bg-white px-3 text-[11px] text-[#29243d] shadow-none placeholder:text-[#aaa6b8] focus-visible:border-[#8b5cf6] focus-visible:ring-2 focus-visible:ring-[#8b5cf6]/15 xl:h-10 xl:text-[12px]"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <Label
              htmlFor="password"
              className="text-[10px] leading-[13px] font-semibold text-[#29243d] xl:text-[11px] xl:leading-[14px]"
            >
              {t('passwordLabel')}
            </Label>
            <Link
              href="/forgot-password"
              className="text-[10px] font-medium text-[#7c3aed] hover:text-[#6d28d9] xl:text-[11px]"
            >
              {t('forgotPassword')}
            </Link>
          </div>
          <Input
            id="password"
            type="password"
            placeholder={t('passwordPlaceholder')}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className="h-[34px] rounded-[6px] border-[#e2dfec] bg-white px-3 text-[11px] text-[#29243d] shadow-none placeholder:text-[#aaa6b8] focus-visible:border-[#8b5cf6] focus-visible:ring-2 focus-visible:ring-[#8b5cf6]/15 xl:h-10 xl:text-[12px]"
          />
        </div>

        <Button
          type="submit"
          disabled={loading || googleLoading}
          className="h-[34px] w-full rounded-[6px] bg-[#7c3aed] text-[11px] font-semibold text-white hover:bg-[#6d28d9] focus-visible:border-[#7c3aed] focus-visible:ring-2 focus-visible:ring-[#7c3aed]/25 disabled:opacity-50 xl:h-10 xl:text-[12px]"
        >
          {loading ? t('signingIn') : t('signIn')}
        </Button>
      </form>

      <p className="mt-5 text-center text-[10px] leading-none text-[#817d93] xl:text-[11px]">
        {t('noAccount')}{' '}
        <Link
          href={
            inviteToken
              ? `/signup?invite=${encodeURIComponent(inviteToken)}`
              : '/signup'
          }
          className="font-semibold text-[#7c3aed] hover:text-[#6d28d9]"
        >
          {t('createAccount')}
        </Link>
      </p>
    </>
  );
}
