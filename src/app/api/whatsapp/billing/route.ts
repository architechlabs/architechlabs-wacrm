import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { decrypt } from '@/lib/whatsapp/encryption';
import {
  getPricingAnalytics,
  getWabaBillingInfo,
  MetaApiError,
  type PricingAnalyticsPoint,
  type PricingMetricType,
} from '@/lib/whatsapp/meta-api';
import {
  buildLineAnalytics,
  buildOverview,
  extractTierProgress,
  stripCosts,
} from '@/lib/billing/aggregate';
import {
  billingResponseCacheKey,
  readBillingResponseCache,
  writeBillingResponseCache,
} from '@/lib/billing/response-cache';
import type {
  BillingResponse,
  LineBillingResult,
} from '@/lib/billing/types';
import {
  isActiveSession,
  type RbacSession,
} from '@/lib/auth/permission-model';

const DAY_SECONDS = 86400;
const VALID_RANGES = new Set([7, 30, 90]);

interface ConfigRow {
  id: string;
  phone_number_id: string;
  waba_id: string | null;
  access_token: string;
  display_phone_number: string | null;
  verified_name: string | null;
  is_default: boolean;
  status: string;
  billing_paused?: boolean;
  billing_pause_reason?: string | null;
}

/** Promise wrapper whose rejection is always handled, so a promise can
 *  be fired off in parallel and awaited (or abandoned) later without
 *  ever surfacing an unhandled rejection. */
function settle<T>(
  promise: Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  return promise.then(
    (value) => ({ ok: true as const, value }),
    (error) => ({ ok: false as const, error }),
  );
}

/**
 * Fetch everything Meta knows about one line's billing, then aggregate.
 *
 * Failure isolation contract: the DAILY pricing analytics call is the
 * critical one — if it fails the line gets an error state. The admin
 * extras (waba metadata, tier progress) are best-effort: their failure
 * just omits those keys, so a line with working analytics never goes
 * blank because a secondary field hiccuped.
 *
 * Latency contract: the admin extras are fired IMMEDIATELY in parallel
 * with the daily analytics, not awaited afterwards. Meta round trips
 * dominate this route's latency (1.5-2s each) and the COST→VOLUME
 * fallback already costs one serial retry, so serializing the extras
 * behind it pushed cold loads to 3 sequential round trips (5-7s).
 */
async function loadLineBilling(
  row: ConfigRow,
  isAdminTier: boolean,
  rangeDays: number,
  nowSeconds: number,
): Promise<LineBillingResult> {
  const line = {
    id: row.id,
    phoneNumberId: row.phone_number_id,
    wabaId: row.waba_id,
    displayPhoneNumber: row.display_phone_number,
    verifiedName: row.verified_name,
    isDefault: row.is_default,
    status: row.status,
    billingPaused: Boolean(row.billing_paused),
    billingPauseReason: row.billing_pause_reason ?? null,
  };

  if (!row.waba_id) {
    return {
      line,
      error: {
        reason: 'no_waba',
        message:
          'This line has no WhatsApp Business Account ID saved, so billing data is unavailable.',
      },
    };
  }

  let accessToken: string;
  try {
    accessToken = decrypt(row.access_token);
  } catch {
    return {
      line,
      error: {
        reason: 'token_error',
        message:
          'The stored access token could not be decrypted. Re-save the line credentials in Settings.',
      },
    };
  }

  // Admin extras fired NOW, in parallel with the daily analytics below
  // — see the latency contract in the function docblock. Wrapped in
  // settle() immediately so their rejections are always handled even
  // when the analytics path returns early with an error.
  const nowDate = new Date(nowSeconds * 1000);
  const monthStart = Math.floor(
    Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), 1) / 1000,
  );
  const wabaSettledP = isAdminTier
    ? settle(getWabaBillingInfo({ wabaId: row.waba_id, accessToken }))
    : null;
  const tierSettledP = isAdminTier
    ? settle(
        getPricingAnalytics({
          wabaId: row.waba_id,
          accessToken,
          start: monthStart,
          end: nowSeconds,
          granularity: 'MONTHLY',
          metricTypes: ['VOLUME'],
          dimensions: ['PRICING_CATEGORY', 'TIER', 'COUNTRY'],
        }),
      )
    : null;

  const start = nowSeconds - rangeDays * DAY_SECONDS;
  // Member-tier requests ask for VOLUME only — the least data needed for
  // their view. Even if Meta returned cost anyway, stripCosts() in the
  // route is the structural guarantee it never leaves the server.
  const metricTypes: PricingMetricType[] = isAdminTier
    ? ['COST', 'VOLUME']
    : ['VOLUME'];

  let points: PricingAnalyticsPoint[];
  let costUnavailable = false;
  try {
    points = await getPricingAnalytics({
      wabaId: row.waba_id,
      accessToken,
      start,
      end: nowSeconds,
      granularity: 'DAILY',
      metricTypes,
      dimensions: ['PRICING_CATEGORY', 'PRICING_TYPE', 'COUNTRY'],
    });
  } catch (err) {
    // Meta restricts COST on pricing_analytics for Tech Provider apps (error code 10).
    // Fall back to VOLUME-only so usage charts and breakdowns still render cleanly.
    if (isAdminTier && err instanceof MetaApiError && err.code === 10) {
      try {
        points = await getPricingAnalytics({
          wabaId: row.waba_id,
          accessToken,
          start,
          end: nowSeconds,
          granularity: 'DAILY',
          metricTypes: ['VOLUME'],
          dimensions: ['PRICING_CATEGORY', 'PRICING_TYPE', 'COUNTRY'],
        });
        costUnavailable = true;
      } catch (fallbackErr) {
        const message =
          fallbackErr instanceof Error ? fallbackErr.message : 'Meta API error';
        console.error(`[billing] analytics fallback failed for line ${row.id}:`, message);
        return {
          line,
          error: {
            reason: 'meta_error',
            message: 'Meta rejected the billing analytics request for this line.',
          },
        };
      }
    } else {
      const message = err instanceof Error ? err.message : 'Meta API error';
      console.error(`[billing] analytics failed for line ${row.id}:`, message);
      return {
        line,
        error: {
          reason: 'meta_error',
          message: 'Meta rejected the billing analytics request for this line.',
        },
      };
    }
  }

  const result: LineBillingResult = {
    line,
    analytics: buildLineAnalytics(points, rangeDays, nowSeconds),
    ...(costUnavailable ? { costUnavailable: true } : {}),
  };

  if (isAdminTier && wabaSettledP && tierSettledP) {
    // Best-effort extras — fired in parallel with the daily analytics
    // above; by now they've usually already resolved.
    const [wabaSettled, tierSettled] = await Promise.all([
      wabaSettledP,
      tierSettledP,
    ]);

    if (wabaSettled.ok) {
      const info = wabaSettled.value;
      result.waba = {
        name: info.name,
        currency: info.currency,
        timezoneId: info.timezone_id,
        accountReviewStatus: info.account_review_status,
        businessVerificationStatus: info.business_verification_status,
        ...(info.primary_funding_id !== undefined
          ? { hasPaymentMethod: !!info.primary_funding_id }
          : {}),
        ownerBusinessName: info.owner_business_info?.name,
        ownerBusinessId: info.owner_business_info?.id,
      };
    } else {
      console.error(
        `[billing] waba info failed for line ${row.id}:`,
        wabaSettled.error instanceof Error
          ? wabaSettled.error.message
          : 'unknown',
      );
    }

    if (tierSettled.ok) {
      result.tiers = extractTierProgress(tierSettled.value);
    } else {
      console.error(
        `[billing] tier analytics failed for line ${row.id}:`,
        tierSettled.error instanceof Error
          ? tierSettled.error.message
          : 'unknown',
      );
    }
  }

  return result;
}

/**
 * GET /api/whatsapp/billing?range=7|30|90
 *
 * Live-fetches per-line WhatsApp billing data from Meta. Access model:
 *   - owner/admin: every line, cost + volume, portfolio metadata, tiers
 *   - member:      granted lines only, volume-only (costs stripped)
 *
 * Row visibility is already enforced by whatsapp_config RLS
 * (migration 077 defers to can_access_line); the explicit lineGrants
 * filter below is belt-and-braces, not the primary control.
 */
export async function GET(request: Request) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { data: rbacData, error: rbacError } = await supabase.rpc(
      'get_rbac_context',
    );
    if (rbacError || !rbacData) {
      return NextResponse.json(
        { error: 'Could not resolve your access context.' },
        { status: 403 },
      );
    }
    const access = rbacData as RbacSession;
    if (!isActiveSession(access) || access.membership?.user_id !== user.id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const isAdminTier = ['owner', 'admin'].includes(
      access.membership?.membership_role ?? '',
    );

    const rangeParam = new URL(request.url).searchParams.get('range');
    const range = rangeParam ? Number(rangeParam) : 30;
    if (!VALID_RANGES.has(range)) {
      return NextResponse.json(
        { error: 'range must be one of 7, 30, 90' },
        { status: 400 },
      );
    }

    // Short-lived in-memory response cache — see response-cache.ts for
    // the keying contract (admins share per account+range, members are
    // per-user because line grants differ). A hit skips even the
    // whatsapp_config read; a miss is exactly today's behavior.
    const cacheKey = billingResponseCacheKey({
      isAdminTier,
      accountId: access.account!.id,
      userId: user.id,
      range,
    });
    const cached = readBillingResponseCache(cacheKey);
    if (cached) {
      return NextResponse.json(cached);
    }

    const { data: rows, error: configError } = await supabase
      .from('whatsapp_config')
      .select(
        'id, phone_number_id, waba_id, access_token, display_phone_number, verified_name, is_default, status, billing_paused, billing_pause_reason',
      )
      .eq('account_id', access.account!.id)
      .order('is_default', { ascending: false });

    if (configError) {
      console.error('[billing] whatsapp_config read failed:', configError);
      return NextResponse.json(
        { error: 'Could not load WhatsApp lines.' },
        { status: 503 },
      );
    }

    // Belt-and-braces member scoping — RLS already filtered these rows,
    // so a mismatch here means the policy regressed and we fail closed.
    let configs = (rows ?? []) as ConfigRow[];
    if (!isAdminTier) {
      const grants = new Set(access.lineGrants ?? []);
      configs = configs.filter((row) => grants.has(row.id));
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    const results = await Promise.all(
      configs.map((row) => loadLineBilling(row, isAdminTier, range, nowSeconds)),
    );

    const lines = isAdminTier
      ? results
      : results.map((result) => stripCosts(result));

    const response: BillingResponse = {
      viewerRole: isAdminTier ? 'admin' : 'member',
      range,
      generatedAt: nowSeconds,
      lines,
    };

    if (isAdminTier) {
      response.overview = buildOverview(
        results
          .filter((r) => r.analytics && r.waba?.currency)
          .map((r) => ({
            currency: r.waba!.currency,
            totalCost: r.analytics!.totalCost ?? 0,
            totalVolume: r.analytics!.totalVolume,
          })),
      );
    }

    // Cache the FINAL body — for members this is post-stripCosts, so
    // no cost fields can ever cross tier boundaries through the cache.
    writeBillingResponseCache(cacheKey, response);

    return NextResponse.json(response);
  } catch (error) {
    console.error('[billing] unexpected error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 },
    );
  }
}
