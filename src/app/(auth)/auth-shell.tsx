'use client';

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

// Shared split-screen shell for the auth pages (login / signup /
// forgot-password): dark marketing panel on the left, form card on
// the right. Extracted from the login page so all three pages share
// one implementation.

export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <main className="min-h-screen bg-[#f6f5fb] lg:grid lg:grid-cols-2">
      <MarketingPanel />
      <section className="flex min-h-screen items-center justify-center bg-[#f6f5fb] px-4 py-10 sm:px-6">
        <div className="w-full max-w-[320px] xl:max-w-[360px] 2xl:max-w-[400px]">
          <LoginBrand className="mb-8 justify-center lg:hidden" />
          <div className="rounded-[12px] bg-white p-7 text-[#18142d] shadow-[0_24px_70px_rgba(75,54,139,0.14)] ring-1 ring-[#e7e3f2] xl:p-8">
            {children}
          </div>
        </div>
      </section>
    </main>
  );
}

export function MarketingPanel() {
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

export function LoginBrand({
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

export function ArchitechMark({ className }: { className?: string }) {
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

