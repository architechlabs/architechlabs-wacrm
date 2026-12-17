import { NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { hasSessionPermission } from '@/lib/auth/permission-model';
import {
  daysAgoStart,
  kolkataDayStart,
  mondayIndex,
} from '@/lib/dashboard/date-utils';
import type {
  DashboardOverview,
  LineComparisonRow,
  ResponseTimeBucket,
  SmartAlert,
  TeamMemberPerformance,
} from '@/lib/dashboard/types';
import { withDb } from '@/lib/db';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLA_TARGET_MINUTES = 5;
const OVERDUE_MINUTES = 15;

export async function GET(request: Request) {
  try {
    const ctx = await getCurrentAccount();
    const url = new URL(request.url);
    const lineParam = url.searchParams.get('whatsapp_config_id')?.trim() || null;
    if (lineParam && !UUID_RE.test(lineParam)) {
      return NextResponse.json(
        { error: 'Invalid whatsapp_config_id' },
        { status: 400 }
      );
    }

    const canViewInbox = hasSessionPermission(ctx.access, 'inbox.view');
    const isAdminTier = ['owner', 'admin'].includes(
      ctx.access.membership?.membership_role ?? ''
    );
    const canManageInbox = hasSessionPermission(ctx.access, 'inbox.manage');
    const lineGrants = Array.from(new Set(ctx.access.lineGrants ?? [])).filter(
      (id) => UUID_RE.test(id)
    );

    const noInboxAccess =
      !canViewInbox ||
      (!isAdminTier && lineGrants.length === 0) ||
      Boolean(lineParam && !isAdminTier && !lineGrants.includes(lineParam));

    const now = new Date();
    const todayStart = kolkataDayStart(now, 0).toISOString();
    const yesterdayStart = kolkataDayStart(now, 1).toISOString();
    const fourteenDaysAgo = daysAgoStart(13).toISOString();
    const thisWeekStart = daysAgoStart(mondayIndex(now)).toISOString();
    const lastWeekStart = daysAgoStart(mondayIndex(now) + 7).toISOString();
    const overdueCutoff = new Date(
      now.getTime() - OVERDUE_MINUTES * 60_000
    ).toISOString();

    const lineCondition = lineParam
      ? sql`and c.whatsapp_config_id = ${lineParam}::uuid`
      : isAdminTier
        ? sql``
        : sql`and c.whatsapp_config_id in (${sql.join(
            lineGrants.map((id) => sql`${id}::uuid`),
            sql`, `
          )})`;

    const contactLineCondition = lineParam
      ? sql`and whatsapp_config_id = ${lineParam}::uuid`
      : isAdminTier
        ? sql``
        : lineGrants.length > 0
          ? sql`and (whatsapp_config_id is null or whatsapp_config_id in (${sql.join(
              lineGrants.map((id) => sql`${id}::uuid`),
              sql`, `
            )}))`
          : sql`and false`;

    const agentCondition = canManageInbox
      ? sql``
      : sql`and (c.assigned_agent_id is null or c.assigned_agent_id = ${ctx.userId}::uuid)`;

    const overview = await withDb(async (db): Promise<DashboardOverview> => {
      const [contactsRes, dealsRes] = await Promise.all([
        db.execute(sql`
          select
            count(*) filter (where created_at >= ${todayStart}::timestamptz)::int as today,
            count(*) filter (where created_at >= ${yesterdayStart}::timestamptz and created_at < ${todayStart}::timestamptz)::int as yesterday
          from public.contacts
          where account_id = ${ctx.accountId}::uuid
            ${contactLineCondition}
        `),
        db.execute(sql`
          select
            count(*)::int as open_count,
            coalesce(sum(value), 0)::double precision as open_value
          from public.deals
          where account_id = ${ctx.accountId}::uuid
            and status = 'open'
        `),
      ]);

      const contactsRow = (
        contactsRes as unknown as Array<{ today: number; yesterday: number }>
      )[0] ?? { today: 0, yesterday: 0 };
      const dealsRow = (
        dealsRes as unknown as Array<{ open_count: number; open_value: number }>
      )[0] ?? { open_count: 0, open_value: 0 };

      if (noInboxAccess) {
        return {
          metrics: {
            activeConversations: { current: 0, previous: 0 },
            newContactsToday: {
              current: Number(contactsRow.today ?? 0),
              previous: Number(contactsRow.yesterday ?? 0),
            },
            openDealsValue: Number(dealsRow.open_value ?? 0),
            openDealsCount: Number(dealsRow.open_count ?? 0),
            messagesSentToday: { current: 0, previous: 0 },
          },
          inboxHealth: {
            unread: 0,
            unassigned: 0,
            pendingReply: 0,
            overdue: 0,
            slaMinutes: OVERDUE_MINUTES,
          },
          deliveryHealth: {
            sent: 0,
            delivered: 0,
            read: 0,
            failed: 0,
            totalOutbound: 0,
            deliveryRate: null,
            readRate: null,
          },
          responseTime: {
            buckets: Array.from({ length: 7 }, (_, dow) => ({
              dow,
              avgMinutes: null,
              samples: 0,
            })),
            thisWeekAvg: null,
            lastWeekAvg: null,
          },
          sla: {
            targetMinutes: SLA_TARGET_MINUTES,
            totalSamples: 0,
            withinTarget: 0,
            breaches: 0,
            complianceRate: null,
          },
          teamPerformance: [],
          lineComparison: [],
          alerts: [],
          generatedAt: now.toISOString(),
        };
      }

      const [convHealthRes, msgHealthRes, rtRes, teamRes, lineCompRes] =
        await Promise.all([
          db.execute(sql`
            with accessible as (
              select c.id, c.status, c.created_at, c.unread_count, c.assigned_agent_id
              from public.conversations c
              where c.account_id = ${ctx.accountId}::uuid
                ${lineCondition}
                ${agentCondition}
            ),
            latest_msg as (
              select distinct on (m.conversation_id)
                m.conversation_id,
                m.sender_type,
                m.created_at
              from public.messages m
              join accessible a on a.id = m.conversation_id
              where a.status = 'open'
              order by m.conversation_id, m.created_at desc
            )
            select
              count(*) filter (where a.status = 'open')::int as open_total,
              count(*) filter (where a.status = 'open' and a.created_at >= ${todayStart}::timestamptz)::int as open_today,
              count(*) filter (where a.status = 'open' and a.created_at >= ${yesterdayStart}::timestamptz and a.created_at < ${todayStart}::timestamptz)::int as open_yesterday,
              count(*) filter (where a.status = 'open' and coalesce(a.unread_count, 0) > 0)::int as unread,
              count(*) filter (where a.status = 'open' and a.assigned_agent_id is null)::int as unassigned,
              count(*) filter (where a.status = 'open' and lm.sender_type = 'customer')::int as pending_reply,
              count(*) filter (where a.status = 'open' and lm.sender_type = 'customer' and lm.created_at <= ${overdueCutoff}::timestamptz)::int as overdue
            from accessible a
            left join latest_msg lm on lm.conversation_id = a.id
          `),
          db.execute(sql`
            with accessible as (
              select c.id
              from public.conversations c
              where c.account_id = ${ctx.accountId}::uuid
                ${lineCondition}
                ${agentCondition}
            )
            select
              count(*) filter (where m.sender_type in ('agent', 'bot') and m.status in ('sent', 'delivered', 'read') and m.created_at >= ${todayStart}::timestamptz)::int as sent_today,
              count(*) filter (where m.sender_type in ('agent', 'bot') and m.status in ('sent', 'delivered', 'read') and m.created_at >= ${yesterdayStart}::timestamptz and m.created_at < ${todayStart}::timestamptz)::int as sent_yesterday,
              count(*) filter (where m.sender_type in ('agent', 'bot') and m.status = 'sent' and m.created_at >= ${todayStart}::timestamptz)::int as status_sent,
              count(*) filter (where m.sender_type in ('agent', 'bot') and m.status = 'delivered' and m.created_at >= ${todayStart}::timestamptz)::int as status_delivered,
              count(*) filter (where m.sender_type in ('agent', 'bot') and m.status = 'read' and m.created_at >= ${todayStart}::timestamptz)::int as status_read,
              count(*) filter (where m.sender_type in ('agent', 'bot') and m.status = 'failed' and m.created_at >= ${todayStart}::timestamptz)::int as status_failed
            from public.messages m
            join accessible a on a.id = m.conversation_id
            where m.created_at >= ${yesterdayStart}::timestamptz
          `),
          db.execute(sql`
            with accessible as (
              select c.id, c.assigned_agent_id
              from public.conversations c
              where c.account_id = ${ctx.accountId}::uuid
                ${lineCondition}
                ${agentCondition}
            ),
            ordered as (
              select
                m.conversation_id,
                m.sender_type,
                m.created_at,
                lag(m.sender_type) over (partition by m.conversation_id order by m.created_at) as prev_sender
              from public.messages m
              join accessible a on a.id = m.conversation_id
              where m.created_at >= ${fourteenDaysAgo}::timestamptz
            ),
            customer_starts as (
              select conversation_id, created_at as customer_at
              from ordered
              where sender_type = 'customer'
                and (prev_sender is null or prev_sender <> 'customer')
            ),
            pairs as (
              select
                cs.conversation_id,
                cs.customer_at,
                extract(epoch from (rep.reply_at - cs.customer_at)) / 60.0 as diff_min
              from customer_starts cs
              join lateral (
                select o.created_at as reply_at
                from ordered o
                where o.conversation_id = cs.conversation_id
                  and o.sender_type <> 'customer'
                  and o.created_at >= cs.customer_at
                order by o.created_at asc
                limit 1
              ) rep on true
              where extract(epoch from (rep.reply_at - cs.customer_at)) / 60.0 between 0 and 10080
            )
            select
              (extract(isodow from timezone('Asia/Kolkata', customer_at))::int - 1) as dow,
              avg(diff_min)::double precision as avg_min,
              count(*)::int as samples,
              count(*) filter (where diff_min <= ${SLA_TARGET_MINUTES})::int as within_target,
              avg(diff_min) filter (where customer_at >= ${thisWeekStart}::timestamptz)::double precision as this_week_avg,
              count(*) filter (where customer_at >= ${thisWeekStart}::timestamptz)::int as this_week_n,
              avg(diff_min) filter (where customer_at >= ${lastWeekStart}::timestamptz and customer_at < ${thisWeekStart}::timestamptz)::double precision as last_week_avg,
              count(*) filter (where customer_at >= ${lastWeekStart}::timestamptz and customer_at < ${thisWeekStart}::timestamptz)::int as last_week_n
            from pairs
            group by 1
          `),
          isAdminTier
            ? db.execute(sql`
                with members as (
                  select
                    am.user_id,
                    coalesce(nullif(trim(p.full_name), ''), p.email, 'Team Member') as name,
                    p.email
                  from public.account_members am
                  left join public.profiles p on p.id = am.user_id
                  where am.account_id = ${ctx.accountId}::uuid
                ),
                convs as (
                  select c.id, c.assigned_agent_id, c.status, c.updated_at
                  from public.conversations c
                  where c.account_id = ${ctx.accountId}::uuid
                    and c.assigned_agent_id is not null
                    ${lineCondition}
                ),
                replies as (
                  select c.assigned_agent_id as user_id, count(*)::int as replies_today
                  from public.messages m
                  join convs c on c.id = m.conversation_id
                  where m.sender_type = 'agent'
                    and m.created_at >= ${todayStart}::timestamptz
                  group by 1
                )
                select
                  m.user_id,
                  m.name,
                  m.email,
                  count(c.id) filter (where c.status = 'open')::int as open_assigned,
                  count(c.id) filter (where c.status in ('closed', 'resolved') and c.updated_at >= ${fourteenDaysAgo}::timestamptz)::int as resolved_count,
                  coalesce(max(r.replies_today), 0)::int as replies_today
                from members m
                left join convs c on c.assigned_agent_id = m.user_id
                left join replies r on r.user_id = m.user_id
                group by m.user_id, m.name, m.email
                order by open_assigned desc, replies_today desc
                limit 12
              `)
            : Promise.resolve([]),
          !lineParam
            ? db.execute(sql`
                with accessible_lines as (
                  select id, verified_name, display_phone_number
                  from public.whatsapp_config
                  where account_id = ${ctx.accountId}::uuid
                    ${
                      isAdminTier
                        ? sql``
                        : sql`and id in (${sql.join(
                            lineGrants.map((id) => sql`${id}::uuid`),
                            sql`, `
                          )})`
                    }
                ),
                conv_stats as (
                  select
                    c.whatsapp_config_id as line_id,
                    count(*) filter (where c.status = 'open')::int as open_conversations,
                    count(*) filter (where c.status = 'open' and coalesce(c.unread_count, 0) > 0)::int as unread_conversations
                  from public.conversations c
                  where c.account_id = ${ctx.accountId}::uuid
                    and c.whatsapp_config_id is not null
                    ${agentCondition}
                  group by 1
                ),
                msg_stats as (
                  select
                    c.whatsapp_config_id as line_id,
                    count(*)::int as messages_today,
                    count(*) filter (where m.status = 'failed')::int as failed_today
                  from public.messages m
                  join public.conversations c on c.id = m.conversation_id
                  where c.account_id = ${ctx.accountId}::uuid
                    and c.whatsapp_config_id is not null
                    and m.created_at >= ${todayStart}::timestamptz
                    ${agentCondition}
                  group by 1
                )
                select
                  al.id,
                  coalesce(nullif(trim(al.verified_name), ''), al.display_phone_number, 'WhatsApp Line') as label,
                  al.display_phone_number as display_phone,
                  coalesce(cs.open_conversations, 0)::int as open_conversations,
                  coalesce(cs.unread_conversations, 0)::int as unread_conversations,
                  coalesce(ms.messages_today, 0)::int as messages_today,
                  coalesce(ms.failed_today, 0)::int as failed_today
                from accessible_lines al
                left join conv_stats cs on cs.line_id = al.id
                left join msg_stats ms on ms.line_id = al.id
                order by messages_today desc, open_conversations desc
              `)
            : Promise.resolve([]),
        ]);

      const conv = (
        convHealthRes as unknown as Array<{
          open_total: number;
          open_today: number;
          open_yesterday: number;
          unread: number;
          unassigned: number;
          pending_reply: number;
          overdue: number;
        }>
      )[0] ?? {
        open_total: 0,
        open_today: 0,
        open_yesterday: 0,
        unread: 0,
        unassigned: 0,
        pending_reply: 0,
        overdue: 0,
      };

      const msg = (
        msgHealthRes as unknown as Array<{
          sent_today: number;
          sent_yesterday: number;
          status_sent: number;
          status_delivered: number;
          status_read: number;
          status_failed: number;
        }>
      )[0] ?? {
        sent_today: 0,
        sent_yesterday: 0,
        status_sent: 0,
        status_delivered: 0,
        status_read: 0,
        status_failed: 0,
      };

      const rtRows = rtRes as unknown as Array<{
        dow: number;
        avg_min: number | null;
        samples: number;
        within_target: number;
        this_week_avg: number | null;
        this_week_n: number;
        last_week_avg: number | null;
        last_week_n: number;
      }>;

      const byDow = new Map(rtRows.map((r) => [Number(r.dow), r]));
      const buckets: ResponseTimeBucket[] = Array.from({ length: 7 }, (_, dow) => {
        const hit = byDow.get(dow);
        return {
          dow,
          avgMinutes: hit?.avg_min != null ? Number(hit.avg_min) : null,
          samples: Number(hit?.samples ?? 0),
        };
      });

      let thisWeekWeighted = 0;
      let thisWeekN = 0;
      let lastWeekWeighted = 0;
      let lastWeekN = 0;
      let totalSamples = 0;
      let withinTarget = 0;

      for (const r of rtRows) {
        totalSamples += Number(r.samples ?? 0);
        withinTarget += Number(r.within_target ?? 0);
        if (r.this_week_avg != null && Number(r.this_week_n) > 0) {
          thisWeekWeighted += Number(r.this_week_avg) * Number(r.this_week_n);
          thisWeekN += Number(r.this_week_n);
        }
        if (r.last_week_avg != null && Number(r.last_week_n) > 0) {
          lastWeekWeighted += Number(r.last_week_avg) * Number(r.last_week_n);
          lastWeekN += Number(r.last_week_n);
        }
      }

      const statusSent = Number(msg.status_sent ?? 0);
      const statusDelivered = Number(msg.status_delivered ?? 0);
      const statusRead = Number(msg.status_read ?? 0);
      const statusFailed = Number(msg.status_failed ?? 0);
      const totalOutbound =
        statusSent + statusDelivered + statusRead + statusFailed;
      const deliveredOrRead = statusDelivered + statusRead;

      const teamPerformance: TeamMemberPerformance[] = (
        teamRes as unknown as Array<{
          user_id: string;
          name: string;
          email: string | null;
          open_assigned: number;
          resolved_count: number;
          replies_today: number;
        }>
      ).map((r) => ({
        userId: r.user_id,
        name: r.name,
        email: r.email,
        openAssigned: Number(r.open_assigned ?? 0),
        repliesToday: Number(r.replies_today ?? 0),
        resolvedCount: Number(r.resolved_count ?? 0),
        avgResponseMinutes: null,
      }));

      const lineComparison: LineComparisonRow[] = (
        lineCompRes as unknown as Array<{
          id: string;
          label: string;
          display_phone: string | null;
          open_conversations: number;
          unread_conversations: number;
          messages_today: number;
          failed_today: number;
        }>
      ).map((r) => ({
        id: r.id,
        label: r.label,
        displayPhone: r.display_phone,
        openConversations: Number(r.open_conversations ?? 0),
        unreadConversations: Number(r.unread_conversations ?? 0),
        messagesToday: Number(r.messages_today ?? 0),
        failedToday: Number(r.failed_today ?? 0),
      }));

      const alerts: SmartAlert[] = [];
      if (statusFailed > 0) {
        alerts.push({
          id: 'failed-messages',
          severity: statusFailed >= 5 ? 'critical' : 'warning',
          title: `${statusFailed} failed outbound ${statusFailed === 1 ? 'message' : 'messages'} today`,
          detail: 'Check template approvals, recipient opt-ins, or Meta delivery errors in Inbox.',
          href: '/inbox',
        });
      }
      if (Number(conv.overdue ?? 0) > 0) {
        alerts.push({
          id: 'overdue-replies',
          severity: Number(conv.overdue) >= 5 ? 'critical' : 'warning',
          title: `${Number(conv.overdue)} overdue unreplied ${Number(conv.overdue) === 1 ? 'conversation' : 'conversations'}`,
          detail: `Customers waiting more than ${OVERDUE_MINUTES} minutes without a reply.`,
          href: '/inbox',
        });
      }
      if (Number(conv.unassigned ?? 0) >= 5) {
        alerts.push({
          id: 'unassigned-backlog',
          severity: 'info',
          title: `${Number(conv.unassigned)} unassigned open conversations`,
          detail: 'Assign conversations to agents to keep response times within SLA.',
          href: '/inbox',
        });
      }

      return {
        metrics: {
          activeConversations: {
            current: Number(conv.open_total ?? 0),
            previous:
              Number(conv.open_today ?? 0) - Number(conv.open_yesterday ?? 0),
          },
          newContactsToday: {
            current: Number(contactsRow.today ?? 0),
            previous: Number(contactsRow.yesterday ?? 0),
          },
          openDealsValue: Number(dealsRow.open_value ?? 0),
          openDealsCount: Number(dealsRow.open_count ?? 0),
          messagesSentToday: {
            current: Number(msg.sent_today ?? 0),
            previous: Number(msg.sent_yesterday ?? 0),
          },
        },
        inboxHealth: {
          unread: Number(conv.unread ?? 0),
          unassigned: Number(conv.unassigned ?? 0),
          pendingReply: Number(conv.pending_reply ?? 0),
          overdue: Number(conv.overdue ?? 0),
          slaMinutes: OVERDUE_MINUTES,
        },
        deliveryHealth: {
          sent: statusSent,
          delivered: statusDelivered,
          read: statusRead,
          failed: statusFailed,
          totalOutbound,
          deliveryRate:
            totalOutbound > 0
              ? Math.round((deliveredOrRead / totalOutbound) * 100)
              : null,
          readRate:
            totalOutbound > 0
              ? Math.round((statusRead / totalOutbound) * 100)
              : null,
        },
        responseTime: {
          buckets,
          thisWeekAvg: thisWeekN > 0 ? thisWeekWeighted / thisWeekN : null,
          lastWeekAvg: lastWeekN > 0 ? lastWeekWeighted / lastWeekN : null,
        },
        sla: {
          targetMinutes: SLA_TARGET_MINUTES,
          totalSamples,
          withinTarget,
          breaches: Math.max(0, totalSamples - withinTarget),
          complianceRate:
            totalSamples > 0
              ? Math.round((withinTarget / totalSamples) * 100)
              : null,
        },
        teamPerformance,
        lineComparison,
        alerts,
        generatedAt: now.toISOString(),
      };
    });

    return NextResponse.json(
      { data: overview },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}
