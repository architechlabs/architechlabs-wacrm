// Shared result shapes the dashboard components consume. Centralised
// here so each component stays thin and the page-level loader wires
// them up without type gymnastics.

export interface MetricDelta {
  current: number
  previous: number
}

export interface MetricsBundle {
  activeConversations: MetricDelta
  newContactsToday: MetricDelta
  openDealsValue: number
  openDealsCount: number
  messagesSentToday: MetricDelta
}

export interface ConversationsSeriesPoint {
  day: string // YYYY-MM-DD local
  incoming: number
  outgoing: number
}

export interface PeakHourPoint {
  /** 0..23 in Asia/Kolkata (IST) */
  hour: number
  incoming: number
  outgoing: number
  total: number
}

export interface ConversationsSeriesResult {
  data: ConversationsSeriesPoint[]
  peakHours: PeakHourPoint[]
}

export interface InboxHealth {
  unread: number
  unassigned: number
  pendingReply: number
  overdue: number
  slaMinutes: number
}

export interface DeliveryHealth {
  sent: number
  delivered: number
  read: number
  failed: number
  totalOutbound: number
  deliveryRate: number | null
  readRate: number | null
}

export interface SlaSummary {
  targetMinutes: number
  totalSamples: number
  withinTarget: number
  breaches: number
  complianceRate: number | null
}

export interface TeamMemberPerformance {
  userId: string
  name: string
  email: string | null
  openAssigned: number
  repliesToday: number
  resolvedCount: number
  avgResponseMinutes: number | null
}

export interface LineComparisonRow {
  id: string
  label: string
  displayPhone: string | null
  openConversations: number
  unreadConversations: number
  messagesToday: number
  failedToday: number
}

export interface SmartAlert {
  id: string
  severity: 'warning' | 'critical' | 'info'
  title: string
  detail: string
  href?: string
}

export interface DashboardOverview {
  metrics: MetricsBundle
  inboxHealth: InboxHealth
  deliveryHealth: DeliveryHealth
  responseTime: ResponseTimeSummary
  sla: SlaSummary
  teamPerformance: TeamMemberPerformance[]
  lineComparison: LineComparisonRow[]
  alerts: SmartAlert[]
  generatedAt: string
}

export interface PipelineStageSlice {
  id: string
  name: string
  color: string
  dealCount: number
  totalValue: number
}

export interface PipelineDonutData {
  stages: PipelineStageSlice[]
  totalValue: number
}

export interface ResponseTimeBucket {
  /** 0 = Mon … 6 = Sun (Monday-first). */
  dow: number
  /** Average first-response time in minutes. Null means no samples. */
  avgMinutes: number | null
  samples: number
}

export interface ResponseTimeSummary {
  buckets: ResponseTimeBucket[]
  thisWeekAvg: number | null
  lastWeekAvg: number | null
}

export type ActivityKind =
  | 'message'
  | 'deal'
  | 'broadcast'
  | 'automation'
  | 'contact'

export interface ActivityItem {
  id: string
  kind: ActivityKind
  /** Primary line of text rendered in the feed. Pre-formatted. */
  text: string
  /** ISO timestamp the item happened at, drives relative-time + sort. */
  at: string
  /** Optional deep-link for the whole row (not all items have a target). */
  href?: string
}
