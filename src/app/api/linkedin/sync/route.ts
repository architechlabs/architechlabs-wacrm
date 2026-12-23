import { NextResponse } from 'next/server';
import {
  requireAnyPermission,
  toErrorResponse,
} from '@/lib/auth/account';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { LinkedInApiError } from '@/lib/linkedin/api';
import { linkedinAdmin } from '@/lib/linkedin/admin-client';
import { syncLinkedInAccount } from '@/lib/linkedin/sync';
import {
  LinkedInReauthRequiredError,
  type LinkedInStoredConfig,
} from '@/lib/linkedin/tokens';

const MIN_SYNC_INTERVAL_MS = 30_000;

export async function POST() {
  try {
    const { accountId, userId } = await requireAnyPermission([
      'linkedin.view',
      'linkedin.manage',
    ]);

    const limit = checkRateLimit(
      `linkedin-sync:${userId}`,
      RATE_LIMITS.linkedinSync
    );
    if (!limit.success) {
      return rateLimitResponse(limit);
    }

    const admin = linkedinAdmin();
    const { data: config, error: configError } = await admin
      .from('linkedin_config')
      .select('*')
      .eq('account_id', accountId)
      .maybeSingle();

    if (configError || !config || config.status !== 'connected') {
      return NextResponse.json(
        { error: 'LinkedIn is not connected' },
        { status: 400 }
      );
    }

    const lastSyncedAt = config.last_synced_at
      ? Date.parse(config.last_synced_at)
      : 0;
    if (lastSyncedAt && Date.now() - lastSyncedAt < MIN_SYNC_INTERVAL_MS) {
      return NextResponse.json(
        {
          error:
            'Sync was run recently. Please wait a moment before syncing again.',
        },
        { status: 429 }
      );
    }

    const result = await syncLinkedInAccount(
      admin,
      config as LinkedInStoredConfig
    );
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof LinkedInReauthRequiredError) {
      return NextResponse.json({ error: err.message }, { status: 401 });
    }
    if (err instanceof LinkedInApiError) {
      const status =
        err.status === 429
          ? 429
          : err.status >= 400 && err.status < 500
            ? err.status
            : 502;
      return NextResponse.json({ error: err.message }, { status });
    }
    return toErrorResponse(err);
  }
}
