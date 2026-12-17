import { NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { hasSessionPermission } from '@/lib/auth/permission-model';
import { kolkataDayStart } from '@/lib/dashboard/date-utils';
import type {
  ConversationsSeriesPoint,
  PeakHourPoint,
} from '@/lib/dashboard/types';
import { withDb } from '@/lib/db';

const ALLOWED_RANGES = new Set([7, 30, 90]);
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type AggregateRow = {
  day: string;
  incoming: number | string | bigint;
  outgoing: number | string | bigint;
};

type HourRow = {
  hour: number | string;
  incoming: number | string | bigint;
  outgoing: number | string | bigint;
};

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

/**
 * GET /api/dashboard/conversations-series?range=30[&whatsapp_config_id=<uuid>]
 *
 * Server-side aggregate for the dashboard line chart + 24-hour IST peak-hour
 * distribution. Strictly enforces workspace tenancy, line grants, and
 * sticky-routing visibility.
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
      return NextResponse.json({ error: 'Invalid whatsapp_config_id' }, { status: 400 });
    }

    const series = zeroFilledSeries(rangeDays);
    const emptyHours = zeroFilledHours();
    if (!hasSessionPermission(ctx.access, 'inbox.view')) {
      return NextResponse.json({ data: series, peakHours: emptyHours });
    }

    const start = kolkataDayStart(new Date(), rangeDays - 1).toISOString();
    const isAdminTier = ['owner', 'admin'].includes(
      ctx.access.membership?.membership_role ?? ''
    );
    const canManageInbox = hasSessionPermission(ctx.access, 'inbox.manage');
    const lineGrants = Array.from(new Set(ctx.access.lineGrants ?? [])).filter(
      (id) => UUID_RE.test(id)
    );

    if (!isAdminTier && lineGrants.length === 0) {
      return NextResponse.json({ data: series, peakHours: emptyHours });
    }
    if (lineParam && !isAdminTier && !lineGrants.includes(lineParam)) {
      return NextResponse.json({ data: series, peakHours: emptyHours });
    }

    const lineCondition = lineParam
      ? sql`and c.whatsapp_config_id = ${lineParam}::uuid`
      : isAdminTier
        ? sql``
        : sql`and c.whatsapp_config_id in (${sql.join(
            lineGrants.map((id) => sql`${id}::uuid`),
            sql`, `
          )})`;

    const agentCondition = canManageInbox
      ? sql``
      : sql`and (c.assigned_agent_id is null or c.assigned_agent_id = ${ctx.userId}::uuid)`;

    const { dailyRows, hourRows } = await withDb(async (db) => {
      const [dailyRes, hourRes] = await Promise.all([
        db.execute(sql`
          with accessible_conversations as (
            select c.id
            from public.conversations c
            where c.account_id = ${ctx.accountId}::uuid
              ${lineCondition}
              ${agentCondition}
          )
          select
            to_char(timezone('Asia/Kolkata', m.created_at), 'YYYY-MM-DD') as day,
            count(*) filter (where m.sender_type = 'customer')::integer as incoming,
            count(*) filter (where m.sender_type <> 'customer')::integer as outgoing
          from public.messages m
          join accessible_conversations ac on ac.id = m.conversation_id
          where m.created_at >= ${start}::timestamptz
          group by 1
        `),
        db.execute(sql`
          with accessible_conversations as (
            select c.id
            from public.conversations c
            where c.account_id = ${ctx.accountId}::uuid
              ${lineCondition}
              ${agentCondition}
          )
          select
            extract(hour from timezone('Asia/Kolkata', m.created_at))::integer as hour,
            count(*) filter (where m.sender_type = 'customer')::integer as incoming,
            count(*) filter (where m.sender_type <> 'customer')::integer as outgoing
          from public.messages m
          join accessible_conversations ac on ac.id = m.conversation_id
          where m.created_at >= ${start}::timestamptz
          group by 1
        `),
      ]);
      return {
        dailyRows: dailyRes as unknown as AggregateRow[],
        hourRows: hourRes as unknown as HourRow[],
      };
    });

    const byDay = new Map(
      dailyRows.map((row) => [
        row.day,
        { incoming: Number(row.incoming), outgoing: Number(row.outgoing) },
      ])
    );
    const data = series.map((point) => ({
      ...point,
      incoming: byDay.get(point.day)?.incoming ?? 0,
      outgoing: byDay.get(point.day)?.outgoing ?? 0,
    }));

    const byHour = new Map(
      hourRows.map((row) => [
        Number(row.hour),
        { incoming: Number(row.incoming), outgoing: Number(row.outgoing) },
      ])
    );
    const peakHours = emptyHours.map((h) => {
      const hit = byHour.get(h.hour);
      const incoming = hit?.incoming ?? 0;
      const outgoing = hit?.outgoing ?? 0;
      return { hour: h.hour, incoming, outgoing, total: incoming + outgoing };
    });

    return NextResponse.json(
      { data, peakHours },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}
