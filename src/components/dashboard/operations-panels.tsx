"use client"

import Link from 'next/link'
import {
  AlertTriangle,
  CheckCheck,
  Clock,
  Inbox,
  Phone,
  Send,
  ShieldAlert,
  UserX,
  Users,
} from 'lucide-react'
import type {
  DeliveryHealth,
  InboxHealth,
  LineComparisonRow,
  SmartAlert,
  TeamMemberPerformance,
} from '@/lib/dashboard/types'
import { Skeleton } from './skeleton'
import { cn } from '@/lib/utils'

export function SmartAlertsBanner({ alerts }: { alerts: SmartAlert[] }) {
  if (alerts.length === 0) return null
  return (
    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
      {alerts.map((alert) => {
        const tone =
          alert.severity === 'critical'
            ? 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-200'
            : alert.severity === 'warning'
              ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200'
              : 'border-blue-500/40 bg-blue-500/10 text-blue-800 dark:text-blue-200'
        const body = (
          <div
            className={cn(
              'flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs transition-colors',
              tone,
              alert.href && 'hover:opacity-90',
            )}
          >
            {alert.severity === 'critical' ? (
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            )}
            <div className="min-w-0">
              <p className="font-semibold">{alert.title}</p>
              <p className="mt-0.5 opacity-85">{alert.detail}</p>
            </div>
          </div>
        )
        return alert.href ? (
          <Link key={alert.id} href={alert.href}>
            {body}
          </Link>
        ) : (
          <div key={alert.id}>{body}</div>
        )
      })}
    </div>
  )
}

export function InboxAndDeliveryPanels({
  inboxHealth,
  deliveryHealth,
  loading,
}: {
  inboxHealth: InboxHealth | null
  deliveryHealth: DeliveryHealth | null
  loading: boolean
}) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {/* Inbox Health */}
      <section className="rounded-xl border border-border bg-card">
        <header className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-foreground">Inbox Health</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Live open-conversation backlog and reply urgency
            </p>
          </div>
          <Link
            href="/inbox"
            className="text-xs font-medium text-primary hover:underline"
          >
            Open Inbox
          </Link>
        </header>
        <div className="grid grid-cols-2 gap-3 p-5 sm:grid-cols-4">
          {loading || !inboxHealth ? (
            Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-16 w-full" />
            ))
          ) : (
            <>
              <StatTile
                icon={Inbox}
                label="Unread"
                value={inboxHealth.unread}
                highlight={inboxHealth.unread > 0 ? 'blue' : undefined}
              />
              <StatTile
                icon={UserX}
                label="Unassigned"
                value={inboxHealth.unassigned}
                highlight={inboxHealth.unassigned >= 5 ? 'amber' : undefined}
              />
              <StatTile
                icon={Clock}
                label="Waiting reply"
                value={inboxHealth.pendingReply}
              />
              <StatTile
                icon={AlertTriangle}
                label={`Overdue (>${inboxHealth.slaMinutes}m)`}
                value={inboxHealth.overdue}
                highlight={inboxHealth.overdue > 0 ? 'rose' : undefined}
              />
            </>
          )}
        </div>
      </section>

      {/* Message Delivery Health */}
      <section className="rounded-xl border border-border bg-card">
        <header className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              Message Delivery Health
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Today&apos;s outbound WhatsApp delivery and read performance
            </p>
          </div>
          {deliveryHealth && deliveryHealth.deliveryRate != null && (
            <span className="rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-300 tabular-nums">
              {deliveryHealth.deliveryRate}% delivered
              {deliveryHealth.readRate != null
                ? ` · ${deliveryHealth.readRate}% read`
                : ''}
            </span>
          )}
        </header>
        <div className="grid grid-cols-2 gap-3 p-5 sm:grid-cols-4">
          {loading || !deliveryHealth ? (
            Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-16 w-full" />
            ))
          ) : (
            <>
              <StatTile icon={Send} label="Sent" value={deliveryHealth.sent} />
              <StatTile
                icon={CheckCheck}
                label="Delivered"
                value={deliveryHealth.delivered}
                highlight="emerald"
              />
              <StatTile
                icon={CheckCheck}
                label="Read"
                value={deliveryHealth.read}
                highlight="blue"
              />
              <StatTile
                icon={ShieldAlert}
                label="Failed"
                value={deliveryHealth.failed}
                highlight={deliveryHealth.failed > 0 ? 'rose' : undefined}
              />
            </>
          )}
        </div>
      </section>
    </div>
  )
}

export function TeamAndLinesPanels({
  team,
  lines,
  loading,
  onSelectLine,
}: {
  team: TeamMemberPerformance[]
  lines: LineComparisonRow[]
  loading: boolean
  onSelectLine?: (lineId: string) => void
}) {
  if (!loading && team.length === 0 && lines.length === 0) return null
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {/* Team Performance */}
      {(loading || team.length > 0) && (
        <section className="rounded-xl border border-border bg-card">
          <header className="flex items-center justify-between border-b border-border px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-muted-foreground" />
              <div>
                <h2 className="text-sm font-semibold text-foreground">
                  Team Performance
                </h2>
                <p className="text-xs text-muted-foreground">
                  Agent workload, replies today, and resolved chats (14d)
                </p>
              </div>
            </div>
          </header>
          <div className="overflow-x-auto p-3">
            {loading ? (
              <Skeleton className="h-32 w-full" />
            ) : (
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th className="px-2 py-2 font-medium">Agent</th>
                    <th className="px-2 py-2 text-right font-medium">Open</th>
                    <th className="px-2 py-2 text-right font-medium">Replies today</th>
                    <th className="px-2 py-2 text-right font-medium">Resolved (14d)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {team.map((member) => (
                    <tr key={member.userId} className="hover:bg-muted/40">
                      <td className="px-2 py-2 font-medium text-foreground">
                        {member.name}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {member.openAssigned.toLocaleString()}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {member.repliesToday.toLocaleString()}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {member.resolvedCount.toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      )}

      {/* WhatsApp Line Comparison */}
      {(loading || lines.length > 0) && (
        <section className="rounded-xl border border-border bg-card">
          <header className="flex items-center justify-between border-b border-border px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Phone className="h-4 w-4 text-muted-foreground" />
              <div>
                <h2 className="text-sm font-semibold text-foreground">
                  WhatsApp Line Comparison
                </h2>
                <p className="text-xs text-muted-foreground">
                  Click any line to filter the dashboard
                </p>
              </div>
            </div>
          </header>
          <div className="overflow-x-auto p-3">
            {loading ? (
              <Skeleton className="h-32 w-full" />
            ) : (
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th className="px-2 py-2 font-medium">Line</th>
                    <th className="px-2 py-2 text-right font-medium">Open</th>
                    <th className="px-2 py-2 text-right font-medium">Unread</th>
                    <th className="px-2 py-2 text-right font-medium">Msgs today</th>
                    <th className="px-2 py-2 text-right font-medium">Failed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {lines.map((line) => (
                    <tr
                      key={line.id}
                      onClick={() => onSelectLine?.(line.id)}
                      className={cn(
                        'transition-colors hover:bg-muted/40',
                        onSelectLine && 'cursor-pointer',
                      )}
                    >
                      <td className="px-2 py-2">
                        <div className="font-medium text-foreground">
                          {line.displayPhone || line.label}
                        </div>
                        {line.displayPhone && line.label !== line.displayPhone && (
                          <div className="text-[11px] text-muted-foreground">
                            {line.label}
                          </div>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {line.openConversations.toLocaleString()}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {line.unreadConversations.toLocaleString()}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {line.messagesToday.toLocaleString()}
                      </td>
                      <td
                        className={cn(
                          'px-2 py-2 text-right tabular-nums',
                          line.failedToday > 0 && 'font-semibold text-rose-500',
                        )}
                      >
                        {line.failedToday.toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      )}
    </div>
  )
}

function StatTile({
  icon: Icon,
  label,
  value,
  highlight,
}: {
  icon: React.ComponentType<{ className?: string }>
  label: string
  value: number
  highlight?: 'blue' | 'amber' | 'rose' | 'emerald'
}) {
  const accent =
    highlight === 'rose'
      ? 'text-rose-500'
      : highlight === 'amber'
        ? 'text-amber-500'
        : highlight === 'emerald'
          ? 'text-emerald-500'
          : highlight === 'blue'
            ? 'text-blue-500'
            : 'text-foreground'
  return (
    <div className="rounded-lg border border-border/70 bg-muted/30 p-3">
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Icon className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{label}</span>
      </div>
      <div className={cn('mt-1.5 text-xl font-bold tabular-nums', accent)}>
        {value.toLocaleString()}
      </div>
    </div>
  )
}
