import { NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { hasSessionPermission } from '@/lib/auth/permission-model';
import { kolkataDayStart } from '@/lib/dashboard/date-utils';
import type { ConversationsSeriesPoint } from '@/lib/dashboard/types';
import { withDb } from '@/lib/db';

const ALLOWED_RANGES = new Set([7, 30, 90]);

type AggregateRow = {
  day: string;
  incoming: number | string | bigint;
  outgoing: number | string | bigint;
};

function zeroFilledSeries(rangeDays: number): ConversationsSeriesPoint[] {
  return Array.from({ length: rangeDays }, (_, index) => {
    const day = kolkataDayStart(new Date(), rangeDays - index - 1);
    // Same key formula as the client-side aggregation this replaces:
    // midnight boundaries are Asia/Kolkata, serialized as YYYY-MM-DD.
    const key = new Date(day.getTime() + 330 * 60_000).toISOString().slice(0, 10);
    return { day: key, incoming: 0, outgoing: 0 };
  });
}

/**
 * GET /api/dashboard/conversations-series?range=30
 *
 * Server-side aggregate for the dashboard line chart. The previous
 * client-side implementation downloaded every message in the window through
 * the RLS-heavy messages policies, which became slow enough to fail once
 * several dashboard widgets queried messages concurrently. This route keeps
 * the same visibility rules but executes one grouped query:
 *
 * - account is always the caller's current account/workspace, never a query param;
 * - admins/platform workspace see every line, regular members only granted lines;
 * - unassigned conversations are visible on an accessible line;
 * - assigned conversations are visible to the assignee or inbox.manage holders.
 */
export async function GET(request: Request) {
  try {
    const ctx = await getCurrentAccount();
    const url = new URL(request.url);
    const rangeDays = Number(url.searchParams.get('range') ?? '30');
    if (!ALLOWED_RANGES.has(rangeDays)) {
      return NextResponse.json({ error: 'Invalid range' }, { status: 400 });
    }

    const series = zeroFilledSeries(rangeDays);
    if (!hasSessionPermission(ctx.access, 'inbox.view')) {
      // Mirrors the old RLS result for users who can open the dashboard but
      // cannot read inbox messages: an empty chart, not a dashboard failure.
      return NextResponse.json({ data: series });
    }

    const start = kolkataDayStart(new Date(), rangeDays - 1).toISOString();
    const isAdminTier = ['owner', 'admin'].includes(ctx.access.membership?.membership_role ?? '');
    const canManageInbox = hasSessionPermission(ctx.access, 'inbox.manage');
    const lineGrants = Array.from(new Set(ctx.access.lineGrants ?? []));

    // No line access means no visible conversations. Regular members with no
    // grants short-circuit here instead of running a needlessly broad query.
    if (!isAdminTier && lineGrants.length === 0) {
      return NextResponse.json({ data: series });
    }

    const rows = await withDb(async (db) => {
      const result = await db.execute(sql`
        with accessible_conversations as (
          select c.id
          from public.conversations c
          where c.account_id = ${ctx.accountId}::uuid
            and (
              ${isAdminTier}
              or c.whatsapp_config_id = any(${lineGrants}::uuid[])
            )
            and (
              c.assigned_agent_id is null
              or c.assigned_agent_id = ${ctx.userId}::uuid
              or ${canManageInbox}
            )
        )
        select
          to_char(timezone('Asia/Kolkata', m.created_at), 'YYYY-MM-DD') as day,
          count(*) filter (where m.sender_type = 'customer')::integer as incoming,
          count(*) filter (where m.sender_type <> 'customer')::integer as outgoing
        from public.messages m
        join accessible_conversations ac on ac.id = m.conversation_id
        where m.created_at >= ${start}::timestamptz
        group by 1
      `);
      return result as unknown as AggregateRow[];
    });

    const byDay = new Map(
      rows.map((row) => [
        row.day,
        { incoming: Number(row.incoming), outgoing: Number(row.outgoing) },
      ])
    );
    const data = series.map((point) => ({
      ...point,
      incoming: byDay.get(point.day)?.incoming ?? 0,
      outgoing: byDay.get(point.day)?.outgoing ?? 0,
    }));

    return NextResponse.json(
      { data },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}
