'use client';

import { Suspense, useMemo, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { useAuth } from '@/hooks/use-auth';
import { usePermission } from '@/hooks/use-permission';
import { useTheme } from '@/hooks/use-theme';
import { SettingsRail } from '@/components/settings/settings-rail';
import { SettingsOverview } from '@/components/settings/settings-overview';
import { ProfileForm } from '@/components/settings/profile-form';
import { SecurityPanel } from '@/components/settings/security-panel';
import { AppearancePanel } from '@/components/settings/appearance-panel';
import { WhatsAppConfig } from '@/components/settings/whatsapp-config';
import { PhoneNumbersSettings } from '@/components/settings/phone-numbers-settings';
import { RecordingStorageSettings } from '@/components/settings/recording-storage';
import { InstagramConfig } from '@/components/settings/instagram-config';
import { LinkedInConfig } from '@/components/settings/linkedin-config';
import { TemplateManager } from '@/components/settings/template-manager';
import { QuickRepliesManager } from '@/components/settings/quick-replies-manager';
import { FieldsAndTagsPanel } from '@/components/settings/fields-and-tags-panel';
import { DealsSettings } from '@/components/settings/deals-settings';
import { MembersTab } from '@/components/settings/members-tab';
import { ApiKeysSettings } from '@/components/settings/api-keys-settings';
import {
  resolveSection,
  SETTINGS_SECTIONS,
  type SettingsSection,
} from '@/components/settings/settings-sections';

// `useSearchParams` opts this page out of static prerendering unless it
// sits under a Suspense boundary. Without one, the production build hits
// the "missing Suspense with CSR bailout" error and the whole page bails
// to client-side rendering — shipping a settings screen whose rail never
// wires up its click handlers. You land on the section the URL carried
// (the account-menu Settings link points at `?tab=whatsapp`) and can't
// navigate away. Mirror the login/signup split: a thin wrapper supplies
// the boundary; the inner component reads the query string.
export default function SettingsPage() {
  return (
    <Suspense fallback={null}>
      <SettingsPageInner />
    </Suspense>
  );
}

function SettingsPageInner() {
  const searchParams = useSearchParams();
  const { defaultCurrency } = useAuth();
  const canViewWhatsapp = usePermission('whatsapp.view');
  const canManageInstagram = usePermission('instagram.manage');
  const canManageLinkedIn = usePermission('linkedin.manage');
  const canViewTemplates = usePermission('templates.view');
  const canViewWorkspaceSettings = usePermission('settings.view');
  const canViewMembers = usePermission('members.view');
  const canManageApiKeys = usePermission('api_keys.manage');
  const canManageSettings = usePermission('settings.manage');
  const { mode } = useTheme();
  const t = useTranslations('Settings');

  // The URL (`?tab=`) is the single source of truth for the active
  // section — deep-linkable, and it keeps the existing links in the
  // app sidebar/header working. Legacy tab values (tags, custom-fields)
  // resolve onto their new home; unknown/empty → the Overview landing.
  const section = resolveSection(searchParams.get('tab'));

  const sectionAccess: Partial<Record<SettingsSection, boolean>> = {
    whatsapp: canViewWhatsapp,
    'phone-numbers': canManageSettings,
    'recording-storage': canManageSettings,
    instagram: canManageInstagram,
    linkedin: canManageLinkedIn,
    templates: canViewTemplates,
    'quick-replies': canViewWorkspaceSettings,
    fields: canViewWorkspaceSettings,
    deals: canViewWorkspaceSettings,
    members: canViewMembers,
    api: canManageApiKeys,
  };
  const canAccessSection = (value: SettingsSection) =>
    sectionAccess[value] ?? true;
  const visibleSections = SETTINGS_SECTIONS.filter(canAccessSection);

  const go = (next: SettingsSection) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set('tab', next);
    // Tab selection is entirely client-rendered. Sync the deep link without
    // waiting for another Worker auth/RSC request on each Settings click.
    window.history.replaceState(null, '', `/settings?${params.toString()}`);
  };

  // Cheap, fetch-free rail hints. The Overview landing carries the
  // full live status/counts; the rail just surfaces the two that are
  // already in context.
  const hints: Partial<Record<SettingsSection, ReactNode>> = useMemo(
    () => ({
      appearance: mode.charAt(0).toUpperCase() + mode.slice(1),
      deals: defaultCurrency,
    }),
    [mode, defaultCurrency]
  );

  const panel: Record<SettingsSection, ReactNode> = {
    overview: <SettingsOverview onSelect={go} />,
    profile: <ProfileForm />,
    security: <SecurityPanel />,
    appearance: <AppearancePanel />,
    whatsapp: <WhatsAppConfig />,
    'phone-numbers': <PhoneNumbersSettings />,
    'recording-storage': <RecordingStorageSettings />,
    instagram: <InstagramConfig />,
    linkedin: <LinkedInConfig />,
    templates: <TemplateManager />,
    'quick-replies': <QuickRepliesManager />,
    fields: <FieldsAndTagsPanel />,
    deals: <DealsSettings />,
    members: <MembersTab />,
    api: <ApiKeysSettings />,
  };

  return (
    <div>
      <div>
        <h1 className="text-foreground text-2xl font-bold tracking-tight">
          {t('pageTitle')}
        </h1>
        <p className="text-muted-foreground mt-1 text-sm">{t('pageDesc')}</p>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[236px_minmax(0,1fr)] lg:items-start">
        <SettingsRail
          active={section}
          onSelect={go}
          hints={hints}
          visibleSections={visibleSections}
        />
        <div className="min-w-0">
          {canAccessSection(section) ? (
            panel[section]
          ) : (
            <section className="rounded-lg border p-6">
              <h2 className="text-lg font-semibold">Settings access required</h2>
              <p className="text-muted-foreground mt-2 text-sm">
                Ask an organization Admin to enable this settings area for your
                user.
              </p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
