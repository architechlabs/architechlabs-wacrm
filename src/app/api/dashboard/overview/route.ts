import { NextResponse } from 'next/server';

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
import { supabaseAdmin } from '@/lib/flows/admin-client';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLA_TARGET_MINUTES = 5;
const OVERDUE_MINUTES = 15;
const PAGE_SIZE = 1000;
const MAX_RT_PAGES = 10;

function istMondayDow(iso: string): number {
  const ist = new Date(new Date(iso).getTime() + 330 * 60_000);
  const utcDay = ist.getUTCDay(); // 0=Sun..6=Sat
  return (utcDay + 6) % 7; // 0=Mon..6=Sun
}

/**
 * GET /api/dashboard/overview[?whatsapp_config_id=<uuid>]
 *
 * Uses supabaseAdmin() over HTTPS (reliable on both Cloudflare Workers and
 * local dev without requiring SUPABASE_DB_URL / raw TCP sockets) while
 * strictly enforcing account_id, lineGrants, and sticky-routing visibility.
 */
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
    const todayStartMs = new Date(todayStart).getTime();
    const fourteenDaysAgoMs = new Date(fourteenDaysAgo).getTime();
    const thisWeekStartMs = daysAgoStart(mondayIndex(now)).getTime();
    const lastWeekStartMs = daysAgoStart(mondayIndex(now) + 7).getTime();
    const overdueCutoffMs = now.getTime() - OVERDUE_MINUTES * 60_000;

    const admin = supabaseAdmin();

    // 1. Contacts & Deals (always workspace-scoped)
    let contactsTodayQ = admin
      .from('contacts')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', ctx.accountId)
      .gte('created_at', todayStart);
    let contactsYestQ = admin
      .from('contacts')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', ctx.accountId)
      .gte('created_at', yesterdayStart)
      .lt('created_at', todayStart);
    if (lineParam) {
      contactsTodayQ = contactsTodayQ.eq('whatsapp_config_id', lineParam);
      contactsYestQ = contactsYestQ.eq('whatsapp_config_id', lineParam);
    }

    const [contactsTodayRes, contactsYestRes, dealsRes] = await Promise.all([
      contactsTodayQ,
      contactsYestQ,
      admin
        .from('deals')
        .select('value')
        .eq('account_id', ctx.accountId)
        .eq('status', 'open'),
    ]);

    const openDealsRows = (dealsRes.data ?? []) as Array<{ value: number | null }>;
    const openDealsValue = openDealsRows.reduce(
      (sum, d) => sum + Number(d.value ?? 0),
      0
    );

    if (noInboxAccess) {
      const empty: DashboardOverview = {
        metrics: {
          activeConversations: { current: 0, previous: 0 },
          newContactsToday: {
            current: contactsTodayRes.count ?? 0,
            previous: contactsYestRes.count ?? 0,
          },
          openDealsValue,
          openDealsCount: openDealsRows.length,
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
      return NextResponse.json(
        { data: empty },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // supabase-js filter methods mutate the builder instance and return
    // `this`, so we can apply scopes without re-assigning the chain and
    // return the original query object with its precise generic type
    // intact. Wrapping the chain in a generic helper that re-binds the
    // builder's own type parameters trips TS2589 (excessively deep
    // instantiation) on supabase-js v2.
    interface ChainBuilder {
      eq(column: string, value: unknown): ChainBuilder;
      in(column: string, values: readonly unknown[]): ChainBuilder;
      or(
        filters: string,
        options?: { referencedTable?: string }
      ): ChainBuilder;
    }

    const applyConvScope = <Q>(q: Q): Q => {
      const b = q as unknown as ChainBuilder;
      b.eq('account_id', ctx.accountId);
      if (lineParam) {
        b.eq('whatsapp_config_id', lineParam);
      } else if (!isAdminTier) {
        b.in('whatsapp_config_id', lineGrants);
      }
      if (!canManageInbox) {
        b.or(`assigned_agent_id.is.null,assigned_agent_id.eq.${ctx.userId}`);
      }
      return q;
    };

    const applyMsgConvScope = <Q>(q: Q): Q => {
      const b = q as unknown as ChainBuilder;
      b.eq('conversations.account_id', ctx.accountId);
      if (lineParam) {
        b.eq('conversations.whatsapp_config_id', lineParam);
      } else if (!isAdminTier) {
        b.in('conversations.whatsapp_config_id', lineGrants);
      }
      if (!canManageInbox) {
        b.or(`assigned_agent_id.is.null,assigned_agent_id.eq.${ctx.userId}`, {
          referencedTable: 'conversations',
        });
      }
      return q;
    };

    // 2. Exact KPI & Inbox Health counts in parallel
    const [
      openTotalRes,
      openTodayRes,
      openYestRes,
      unreadRes,
      unassignedRes,
      sentTodayRes,
      sentYestRes,
      stSentRes,
      stDeliveredRes,
      stReadRes,
      stFailedRes,
    ] = await Promise.all([
      applyConvScope(
        admin
          .from('conversations')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'open')
      ),
      applyConvScope(
        admin
          .from('conversations')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'open')
          .gte('created_at', todayStart)
      ),
      applyConvScope(
        admin
          .from('conversations')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'open')
          .gte('created_at', yesterdayStart)
          .lt('created_at', todayStart)
      ),
      applyConvScope(
        admin
          .from('conversations')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'open')
          .gt('unread_count', 0)
      ),
      applyConvScope(
        admin
          .from('conversations')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'open')
          .is('assigned_agent_id', null)
      ),
      applyMsgConvScope(
        admin
          .from('messages')
          .select('id, conversations!inner(account_id)', {
            count: 'exact',
            head: true,
          })
          .in('sender_type', ['agent', 'bot'])
          .in('status', ['sent', 'delivered', 'read'])
          .gte('created_at', todayStart)
      ),
      applyMsgConvScope(
        admin
          .from('messages')
          .select('id, conversations!inner(account_id)', {
            count: 'exact',
            head: true,
          })
          .in('sender_type', ['agent', 'bot'])
          .in('status', ['sent', 'delivered', 'read'])
          .gte('created_at', yesterdayStart)
          .lt('created_at', todayStart)
      ),
      applyMsgConvScope(
        admin
          .from('messages')
          .select('id, conversations!inner(account_id)', {
            count: 'exact',
            head: true,
          })
          .in('sender_type', ['agent', 'bot'])
          .eq('status', 'sent')
          .gte('created_at', todayStart)
      ),
      applyMsgConvScope(
        admin
          .from('messages')
          .select('id, conversations!inner(account_id)', {
            count: 'exact',
            head: true,
          })
          .in('sender_type', ['agent', 'bot'])
          .eq('status', 'delivered')
          .gte('created_at', todayStart)
      ),
      applyMsgConvScope(
        admin
          .from('messages')
          .select('id, conversations!inner(account_id)', {
            count: 'exact',
            head: true,
          })
          .in('sender_type', ['agent', 'bot'])
          .eq('status', 'read')
          .gte('created_at', todayStart)
      ),
      applyMsgConvScope(
        admin
          .from('messages')
          .select('id, conversations!inner(account_id)', {
            count: 'exact',
            head: true,
          })
          .in('sender_type', ['agent', 'bot'])
          .eq('status', 'failed')
          .gte('created_at', todayStart)
      ),
    ]);

    // 3. Paginated 14-day messages for accurate Response Time, SLA, Pending/Overdue
    type MsgRow = {
      conversation_id: string;
      sender_type: string;
      created_at: string;
      status: string | null;
      conversations:
        | { status?: string; whatsapp_config_id?: string | null; assigned_agent_id?: string | null }
        | Array<{ status?: string; whatsapp_config_id?: string | null; assigned_agent_id?: string | null }>;
    };

    const rtMessages: MsgRow[] = [];
    for (let page = 0; page < MAX_RT_PAGES; page++) {
      const q = applyMsgConvScope(
        admin
          .from('messages')
          .select(
            'conversation_id, sender_type, created_at, status, conversations!inner(account_id, status, whatsapp_config_id, assigned_agent_id)'
          )
          .gte('created_at', fourteenDaysAgo)
          .order('created_at', { ascending: true })
          .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1)
      );
      const { data: rows, error } = await q;
      if (error) throw error;
      if (!rows || rows.length === 0) break;
      rtMessages.push(...(rows as unknown as MsgRow[]));
      if (rows.length < PAGE_SIZE) break;
    }

    const byConv = new Map<
      string,
      {
        status: string;
        assignedAgentId: string | null;
        lineId: string | null;
        msgs: Array<{ sender_type: string; created_at: string; status: string | null }>;
      }
    >();

    for (const m of rtMessages) {
      const convMeta = Array.isArray(m.conversations)
        ? m.conversations[0]
        : m.conversations;
      let entry = byConv.get(m.conversation_id);
      if (!entry) {
        entry = {
          status: convMeta?.status ?? 'open',
          assignedAgentId: convMeta?.assigned_agent_id ?? null,
          lineId: convMeta?.whatsapp_config_id ?? null,
          msgs: [],
        };
        byConv.set(m.conversation_id, entry);
      }
      entry.msgs.push({
        sender_type: m.sender_type,
        created_at: m.created_at,
        status: m.status,
      });
    }

    const byDow = new Map<number, number[]>();
    for (let i = 0; i < 7; i++) byDow.set(i, []);
    const thisWeekMins: number[] = [];
    const lastWeekMins: number[] = [];
    let totalSamples = 0;
    let withinTarget = 0;
    let pendingReply = 0;
    let overdue = 0;

    const repliesTodayByAgent = new Map<string, number>();
    const msgsTodayByLine = new Map<string, { total: number; failed: number }>();

    for (const conv of byConv.values()) {
      let pendingCustomerMs: number | null = null;
      let pendingCustomerIso: string | null = null;
      for (const m of conv.msgs) {
        const ms = new Date(m.created_at).getTime();
        if (ms >= todayStartMs) {
          if (m.sender_type === 'agent' && conv.assignedAgentId) {
            repliesTodayByAgent.set(
              conv.assignedAgentId,
              (repliesTodayByAgent.get(conv.assignedAgentId) ?? 0) + 1
            );
          }
          if (conv.lineId) {
            const cur = msgsTodayByLine.get(conv.lineId) ?? {
              total: 0,
              failed: 0,
            };
            cur.total += 1;
            if (m.status === 'failed') cur.failed += 1;
            msgsTodayByLine.set(conv.lineId, cur);
          }
        }

        if (m.sender_type === 'customer') {
          if (pendingCustomerMs === null) {
            pendingCustomerMs = ms;
            pendingCustomerIso = m.created_at;
          }
        } else if (pendingCustomerMs !== null && pendingCustomerIso !== null) {
          const diffMin = (ms - pendingCustomerMs) / 60_000;
          if (diffMin >= 0 && diffMin <= 10080) {
            totalSamples += 1;
            if (diffMin <= SLA_TARGET_MINUTES) withinTarget += 1;
            byDow.get(istMondayDow(pendingCustomerIso))!.push(diffMin);
            if (pendingCustomerMs >= thisWeekStartMs) {
              thisWeekMins.push(diffMin);
            } else if (
              pendingCustomerMs >= lastWeekStartMs &&
              pendingCustomerMs < thisWeekStartMs
            ) {
              lastWeekMins.push(diffMin);
            }
          }
          pendingCustomerMs = null;
          pendingCustomerIso = null;
        }
      }

      if (conv.status === 'open' && conv.msgs.length > 0) {
        const last = conv.msgs[conv.msgs.length - 1];
        if (last.sender_type === 'customer') {
          pendingReply += 1;
          if (new Date(last.created_at).getTime() <= overdueCutoffMs) {
            overdue += 1;
          }
        }
      }
    }

    const avg = (arr: number[]) =>
      arr.length === 0 ? null : arr.reduce((a, b) => a + b, 0) / arr.length;

    const buckets: ResponseTimeBucket[] = Array.from({ length: 7 }, (_, dow) => {
      const list = byDow.get(dow) ?? [];
      return { dow, avgMinutes: avg(list), samples: list.length };
    });

    // 4. Team Performance (admin/owner) & Line Comparison (All Lines view)
    const [teamPerformance, lineComparison] = await Promise.all([
      isAdminTier
        ? (async (): Promise<TeamMemberPerformance[]> => {
            const [membersRes, assignedConvsRes] = await Promise.all([
              admin
                .from('account_members')
                .select('user_id, profiles(full_name, email)')
                .eq('account_id', ctx.accountId),
              applyConvScope(
                admin
                  .from('conversations')
                  .select('assigned_agent_id, status, updated_at')
                  .not('assigned_agent_id', 'is', null)
              ).limit(5000),
            ]);
            const stats = new Map<
              string,
              { open: number; resolved: number }
            >();
            for (const c of (assignedConvsRes.data ?? []) as Array<{
              assigned_agent_id: string | null;
              status: string;
              updated_at: string | null;
            }>) {
              if (!c.assigned_agent_id) continue;
              const cur = stats.get(c.assigned_agent_id) ?? {
                open: 0,
                resolved: 0,
              };
              if (c.status === 'open') cur.open += 1;
              else if (
                (c.status === 'closed' || c.status === 'resolved') &&
                c.updated_at &&
                new Date(c.updated_at).getTime() >= fourteenDaysAgoMs
              ) {
                cur.resolved += 1;
              }
              stats.set(c.assigned_agent_id, cur);
            }
            return (
              (membersRes.data ?? []) as unknown as Array<{
                user_id: string;
                profiles:
                  | { full_name?: string | null; email?: string | null }
                  | Array<{ full_name?: string | null; email?: string | null }>
                  | null;
              }>
            )
              .map((m) => {
                const prof = Array.isArray(m.profiles)
                  ? m.profiles[0]
                  : m.profiles;
                const st = stats.get(m.user_id) ?? { open: 0, resolved: 0 };
                return {
                  userId: m.user_id,
                  name:
                    prof?.full_name?.trim() || prof?.email || 'Team Member',
                  email: prof?.email ?? null,
                  openAssigned: st.open,
                  repliesToday: repliesTodayByAgent.get(m.user_id) ?? 0,
                  resolvedCount: st.resolved,
                  avgResponseMinutes: null,
                };
              })
              .sort(
                (a, b) =>
                  b.openAssigned - a.openAssigned ||
                  b.repliesToday - a.repliesToday
              )
              .slice(0, 12);
          })()
        : Promise.resolve([]),
      !lineParam
        ? (async (): Promise<LineComparisonRow[]> => {
            let linesQ = admin
              .from('whatsapp_config')
              .select('id, verified_name, display_phone_number')
              .eq('account_id', ctx.accountId);
            if (!isAdminTier) linesQ = linesQ.in('id', lineGrants);
            const [linesRes, openConvsRes] = await Promise.all([
              linesQ,
              applyConvScope(
                admin
                  .from('conversations')
                  .select('whatsapp_config_id, unread_count')
                  .eq('status', 'open')
                  .not('whatsapp_config_id', 'is', null)
              ).limit(5000),
            ]);
            const convByLine = new Map<
              string,
              { open: number; unread: number }
            >();
            for (const c of (openConvsRes.data ?? []) as Array<{
              whatsapp_config_id: string | null;
              unread_count: number | null;
            }>) {
              if (!c.whatsapp_config_id) continue;
              const cur = convByLine.get(c.whatsapp_config_id) ?? {
                open: 0,
                unread: 0,
              };
              cur.open += 1;
              if ((c.unread_count ?? 0) > 0) cur.unread += 1;
              convByLine.set(c.whatsapp_config_id, cur);
            }
            return (
              (linesRes.data ?? []) as Array<{
                id: string;
                verified_name: string | null;
                display_phone_number: string | null;
              }>
            )
              .map((line) => {
                const cs = convByLine.get(line.id) ?? { open: 0, unread: 0 };
                const ms = msgsTodayByLine.get(line.id) ?? {
                  total: 0,
                  failed: 0,
                };
                return {
                  id: line.id,
                  label:
                    line.verified_name?.trim() ||
                    line.display_phone_number ||
                    'WhatsApp Line',
                  displayPhone: line.display_phone_number,
                  openConversations: cs.open,
                  unreadConversations: cs.unread,
                  messagesToday: ms.total,
                  failedToday: ms.failed,
                };
              })
              .sort(
                (a, b) =>
                  b.messagesToday - a.messagesToday ||
                  b.openConversations - a.openConversations
              );
          })()
        : Promise.resolve([]),
    ]);

    const statusSent = stSentRes.count ?? 0;
    const statusDelivered = stDeliveredRes.count ?? 0;
    const statusRead = stReadRes.count ?? 0;
    const statusFailed = stFailedRes.count ?? 0;
    const totalOutbound =
      statusSent + statusDelivered + statusRead + statusFailed;
    const deliveredOrRead = statusDelivered + statusRead;
    const unassignedCount = unassignedRes.count ?? 0;

    const alerts: SmartAlert[] = [];
    if (statusFailed > 0) {
      alerts.push({
        id: 'failed-messages',
        severity: statusFailed >= 5 ? 'critical' : 'warning',
        title: `${statusFailed} failed outbound ${statusFailed === 1 ? 'message' : 'messages'} today`,
        detail:
          'Check template approvals, recipient opt-ins, or Meta delivery errors in Inbox.',
        href: '/inbox',
      });
    }
    if (overdue > 0) {
      alerts.push({
        id: 'overdue-replies',
        severity: overdue >= 5 ? 'critical' : 'warning',
        title: `${overdue} overdue unreplied ${overdue === 1 ? 'conversation' : 'conversations'}`,
        detail: `Customers waiting more than ${OVERDUE_MINUTES} minutes without a reply.`,
        href: '/inbox',
      });
    }
    if (unassignedCount >= 5) {
      alerts.push({
        id: 'unassigned-backlog',
        severity: 'info',
        title: `${unassignedCount} unassigned open conversations`,
        detail:
          'Assign conversations to agents to keep response times within SLA.',
        href: '/inbox',
      });
    }

    const overview: DashboardOverview = {
      metrics: {
        activeConversations: {
          current: openTotalRes.count ?? 0,
          previous: (openTodayRes.count ?? 0) - (openYestRes.count ?? 0),
        },
        newContactsToday: {
          current: contactsTodayRes.count ?? 0,
          previous: contactsYestRes.count ?? 0,
        },
        openDealsValue,
        openDealsCount: openDealsRows.length,
        messagesSentToday: {
          current: sentTodayRes.count ?? 0,
          previous: sentYestRes.count ?? 0,
        },
      },
      inboxHealth: {
        unread: unreadRes.count ?? 0,
        unassigned: unassignedCount,
        pendingReply,
        overdue,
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
        thisWeekAvg: avg(thisWeekMins),
        lastWeekAvg: avg(lastWeekMins),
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

    return NextResponse.json(
      { data: overview },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}
