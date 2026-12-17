import { NextResponse } from 'next/server';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { hasSessionPermission } from '@/lib/auth/permission-model';
import { kolkataDayStart } from '@/lib/dashboard/date-utils';
import type {
  ConversationsSeriesPoint,
  PeakHourPoint,
} from '@/lib/dashboard/types';
import { supabaseAdmin } from '@/lib/flows/admin-client';

const ALLOWED_RANGES = new Set([7, 30, 90]);
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_SIZE = 1000;
const MAX_PAGES = 15;

function zeroFilledSeries(rangeDays: number): ConversationsSeriesPoint[] {
  return Array.from({ length: rangeDays }, (_, index) => {
    const day = kolkataDayStart(new Date(), rangeDays - index - 1);
    const key = new Date(day.getTime() + 330 * 60_000).toISOString().slice(0, 10);
    return { day: key, incoming: 0, outgoing: 0 };
  });
}

function zeroFilledHours(): PeakHourPoint[] {
  return Array.from({ length: 24 }, (_, hour) => ({
    hour,
    incoming: 0,
    outgoing: 0,
    total: 0,
  }));
}

function toKolkataParts(iso: string): { day: string; hour: number } {
  const ist = new Date(new Date(iso).getTime() + 330 * 60_000);
  return {
    day: ist.toISOString().slice(0, 10),
    hour: ist.getUTCHours(),
  };
}

/**
 * GET /api/dashboard/conversations-series?range=30[&whatsapp_config_id=<uuid>]
 *
 * Uses supabaseAdmin() over HTTPS (avoiding raw TCP postgres.js issues on
 * Cloudflare Workers) with explicit account, line-grant, and sticky-routing
 * filtering, paginated past PostgREST's 1,000-row cap.
 */
export async function GET(request: Request) {
  try {
    const ctx = await getCurrentAccount();
    const url = new URL(request.url);
    const rangeDays = Number(url.searchParams.get('range') ?? '30');
    if (!ALLOWED_RANGES.has(rangeDays)) {
      return NextResponse.json({ error: 'Invalid range' }, { status: 400 });
    }

    const lineParam = url.searchParams.get('whatsapp_config_id')?.trim() || null;
    if (lineParam && !UUID_RE.test(lineParam)) {
      return NextResponse.json(
        { error: 'Invalid whatsapp_config_id' },
        { status: 400 }
      );
    }

    const series = zeroFilledSeries(rangeDays);
    const hours = zeroFilledHours();
    if (!hasSessionPermission(ctx.access, 'inbox.view')) {
      return NextResponse.json({ data: series, peakHours: hours });
    }

    const isAdminTier = ['owner', 'admin'].includes(
      ctx.access.membership?.membership_role ?? ''
    );
    const canManageInbox = hasSessionPermission(ctx.access, 'inbox.manage');
    const lineGrants = Array.from(new Set(ctx.access.lineGrants ?? [])).filter(
      (id) => UUID_RE.test(id)
    );

    if (!isAdminTier && lineGrants.length === 0) {
      return NextResponse.json({ data: series, peakHours: hours });
    }
    if (lineParam && !isAdminTier && !lineGrants.includes(lineParam)) {
      return NextResponse.json({ data: series, peakHours: hours });
    }

    const start = kolkataDayStart(new Date(), rangeDays - 1).toISOString();
    const admin = supabaseAdmin();
    const byDay = new Map(series.map((p) => [p.day, p]));

    for (let page = 0; page < MAX_PAGES; page++) {
      let query = admin
        .from('messages')
        .select(
          'sender_type, created_at, conversations!inner(account_id, whatsapp_config_id, assigned_agent_id)'
        )
        .eq('conversations.account_id', ctx.accountId)
        .gte('created_at', start)
        .order('created_at', { ascending: false })
        .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);

      if (lineParam) {
        query = query.eq('conversations.whatsapp_config_id', lineParam);
      } else if (!isAdminTier) {
        query = query.in('conversations.whatsapp_config_id', lineGrants);
      }

      if (!canManageInbox) {
        query = query.or(
          `assigned_agent_id.is.null,assigned_agent_id.eq.${ctx.userId}`,
          { referencedTable: 'conversations' }
        );
      }

      const { data: rows, error } = await query;
      if (error) throw error;
      if (!rows || rows.length === 0) break;

      for (const row of rows as Array<{
        sender_type: string;
        created_at: string;
      }>) {
        const { day, hour } = toKolkataParts(row.created_at);
        const point = byDay.get(day);
        const hourBucket = hours[hour];
        if (row.sender_type === 'customer') {
          if (point) point.incoming += 1;
          if (hourBucket) {
            hourBucket.incoming += 1;
            hourBucket.total += 1;
          }
        } else {
          if (point) point.outgoing += 1;
          if (hourBucket) {
            hourBucket.outgoing += 1;
            hourBucket.total += 1;
          }
        }
      }

      if (rows.length < PAGE_SIZE) break;
    }

    return NextResponse.json(
      { data: series, peakHours: hours },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}
