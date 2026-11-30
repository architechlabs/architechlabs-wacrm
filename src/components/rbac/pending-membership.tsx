'use client';
import { createClient } from '@/lib/supabase/client';
import { Button } from '@/components/ui/button';

export function PendingMembership() {
  return (
    <main className="bg-background flex min-h-screen items-center justify-center p-6">
      <section className="bg-card max-w-lg space-y-5 rounded-xl border p-8">
        <p className="text-muted-foreground text-xs tracking-widest uppercase">
          Account created
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">
          Waiting for your organization
        </h1>
        <p className="text-muted-foreground text-sm">
          Your sign-in is ready, but you do not have an organization membership
          yet. Ask an administrator for an invitation and open its link while
          signed in with your verified invited email.
        </p>
        <p className="text-muted-foreground text-sm">
          Signing up does not create an organization or grant access to customer
          data.
        </p>
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => window.location.assign('/dashboard')}>
            Check membership
          </Button>
          <Button
            variant="outline"
            onClick={async () => {
              await createClient().auth.signOut();
              window.location.assign('/login');
            }}
          >
            Sign out
          </Button>
        </div>
      </section>
    </main>
  );
}
