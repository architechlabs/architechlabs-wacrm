'use client';

import { useCallback, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  hasSessionPermission,
  PAGE_PERMISSIONS,
} from '@/lib/auth/permission-model';
import { AuthProvider, useAuth } from '@/hooks/use-auth';
import { WhatsAppNumberProvider } from '@/hooks/use-whatsapp-number';
import {
  VoiceCallProvider,
  useVoiceCallContext,
} from '@/contexts/voice-call-context';
import { ActiveCallBar } from '@/components/inbox/active-call-bar';
import { IncomingCallModal } from '@/components/inbox/incoming-call-modal';
import { VoiceCallSetupBanner } from '@/components/inbox/voice-call-setup-banner';
import { Sidebar } from '@/components/layout/sidebar';
import { Header } from '@/components/layout/header';
import { AccountAccessAlert } from '@/components/layout/account-access-alert';
import { PresenceHeartbeat } from '@/components/presence/presence-heartbeat';

// Auth-gated dashboard shell. Extracted from the layout so the layout
// itself can stay a server component and export metadata (noindex) —
// client components can't export Next's metadata object.

function DashboardShellInner({ children }: { children: React.ReactNode }) {
  const { user, loading, profileLoading, accountStatus, signOut, access } =
    useAuth();
  const {
    activeCall,
    incomingCall,
    muted: callMuted,
    elapsedSeconds: callElapsedSeconds,
    recording: callRecording,
    answerCall,
    declineCall,
    endCall,
    toggleMute,
    startRecording,
    stopRecording,
    dismissCall,
  } = useVoiceCallContext();
  const router = useRouter();
  const pathname = usePathname();
  const permission = PAGE_PERMISSIONS[`/${pathname.split('/')[1]}`];

  // Sidebar drawer state — only used on mobile. On lg+ the sidebar is
  // always visible and this stays at `false` (ignored by the component).
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);

  useEffect(() => {
    if (!loading && !user) {
      router.push('/login');
    }
  }, [user, loading, router]);
  useEffect(() => {
    if (profileLoading) return;
    if (accountStatus === 'platform') router.replace('/platform');
    if (accountStatus === 'pending') router.replace('/waiting');
  }, [profileLoading, accountStatus, router]);

  if (loading) {
    return (
      <div className="bg-background flex h-screen items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="border-primary h-8 w-8 animate-spin rounded-full border-2 border-t-transparent" />
          <p className="text-muted-foreground text-sm">Loading...</p>
        </div>
      </div>
    );
  }

  if (!user) return null;
  if (
    profileLoading ||
    accountStatus === 'platform' ||
    accountStatus === 'pending'
  )
    return null;
  if (accountStatus === 'suspended' || accountStatus === 'deactivated') {
    return (
      <main className="mx-auto max-w-lg p-8">
        <h1 className="text-2xl font-semibold">Access paused</h1>
        <p className="my-4">
          Your organization or membership is inactive. Contact an administrator.
        </p>
        <button onClick={() => void signOut()} className="underline">
          Sign out
        </button>
      </main>
    );
  }

  return (
    <div className="bg-background flex h-screen overflow-hidden">
      {/* Reports this tab's online/away presence once we know a user is
          signed in. Headless — renders nothing. */}
      <PresenceHeartbeat />
      <Sidebar open={sidebarOpen} onClose={closeSidebar} />
      <div className="flex flex-1 flex-col overflow-hidden">
        {access?.impersonating && access.account && (
          <div className="flex flex-wrap items-center justify-center gap-3 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm">
            <span>
              Viewing <strong>{access.account.name}</strong> as Platform
              Owner — every action is audited.
            </span>
            <button
              type="button"
              className="cursor-pointer rounded-md px-2 py-0.5 font-medium underline underline-offset-2 transition-all duration-150 hover:bg-amber-500/20 hover:decoration-transparent active:translate-y-px active:bg-amber-500/30 focus-visible:ring-2 focus-visible:ring-amber-500/60 focus-visible:outline-none"
              onClick={async () => {
                await fetch('/api/platform/workspace', { method: 'DELETE' });
                window.location.assign('/platform');
              }}
            >
              Exit workspace
            </button>
          </div>
        )}
        <Header onOpenSidebar={() => setSidebarOpen(true)} />
        <VoiceCallSetupBanner />
        {activeCall && (
          <ActiveCallBar
            call={activeCall}
            muted={callMuted}
            elapsedSeconds={callElapsedSeconds}
            recording={callRecording}
            onToggleMute={toggleMute}
            onToggleRecording={callRecording ? stopRecording : startRecording}
            onEndCall={endCall}
            onDismiss={dismissCall}
          />
        )}
        {/* Thinner horizontal padding on mobile so cards have room to breathe. */}
        <main className="flex-1 overflow-y-auto p-4 sm:p-6">
          {/* Above every page: writes are being rejected and here's why.
              Renders nothing unless the account/role failed to resolve. */}
          <AccountAccessAlert />
          {permission && !hasSessionPermission(access, permission) ? (
            <section className="rounded-lg border p-6">
              <h1 className="text-xl font-semibold">Module access required</h1>
              <p className="text-muted-foreground mt-2 text-sm">
                Ask an organization administrator for the {permission}{' '}
                permission.
              </p>
            </section>
          ) : (
            children
          )}
        </main>
      </div>
      {incomingCall && (
        <IncomingCallModal
          call={incomingCall}
          onAccept={answerCall}
          onDecline={declineCall}
        />
      )}
    </div>
  );
}

export function DashboardShell({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider>
      <WhatsAppNumberProvider>
        <VoiceCallProvider>
          <DashboardShellInner>{children}</DashboardShellInner>
        </VoiceCallProvider>
      </WhatsAppNumberProvider>
    </AuthProvider>
  );
}
