/**
 * Meta WhatsApp Cloud API — Groups API helpers.
 *
 * Uses named-parameter options objects matching `meta-api.ts` conventions.
 * Reference: Meta WhatsApp Cloud API Groups API
 *   POST   /{phoneNumberId}/groups
 *   GET    /{phoneNumberId}/groups
 *   GET    /{groupId}
 *   POST   /{groupId}
 *   DELETE /{groupId}
 *   GET    /{groupId}/invite_link
 *   POST   /{groupId}/invite_link
 *   DELETE /{groupId}/participants
 *   GET    /{groupId}/join_requests
 *   POST   /{groupId}/join_requests
 *   DELETE /{groupId}/join_requests
 */

import { graphApiBase, MetaApiError } from './meta-api'
import type { WhatsAppGroupJoinApprovalMode } from '@/types'

interface MetaErrorResponse {
  error?: { message?: string; code?: number; type?: string }
}

async function throwMetaGroupError(response: Response, fallback: string): Promise<never> {
  let message = fallback
  let code: number | undefined
  try {
    const data = (await response.json()) as MetaErrorResponse
    if (data.error?.message) message = data.error.message
    if (typeof data.error?.code === 'number') code = data.error.code
  } catch {
    // non-JSON response
  }
  throw new MetaApiError(message, code)
}

export interface CreateGroupArgs {
  phoneNumberId: string
  accessToken: string
  subject: string
  description?: string
  joinApprovalMode?: WhatsAppGroupJoinApprovalMode
}

export interface CreateGroupResult {
  id: string
  invite_link?: string
}

export async function createGroup(args: CreateGroupArgs): Promise<CreateGroupResult> {
  const { phoneNumberId, accessToken, subject, description, joinApprovalMode } = args
  const url = `${graphApiBase()}/${phoneNumberId}/groups`
  const body: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    subject: subject.trim(),
  }
  if (description !== undefined && description.trim().length > 0) {
    body.description = description.trim()
  }
  if (joinApprovalMode) {
    body.join_approval_mode = joinApprovalMode
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    await throwMetaGroupError(response, `Meta Groups API error: ${response.status}`)
  }
  const data = (await response.json()) as {
    id?: string
    group_id?: string
    invite_link?: string
  }
  const id = data.id ?? data.group_id
  if (!id) {
    throw new MetaApiError('Meta Groups API did not return a group id')
  }
  return { id, invite_link: data.invite_link }
}

export interface MetaGroupSummary {
  id: string
  subject: string
  created_timestamp?: string
}

export interface ListActiveGroupsArgs {
  phoneNumberId: string
  accessToken: string
  limit?: number
  after?: string
}

export interface ListActiveGroupsResult {
  groups: MetaGroupSummary[]
  nextCursor?: string
}

export async function listActiveGroups(
  args: ListActiveGroupsArgs
): Promise<ListActiveGroupsResult> {
  const { phoneNumberId, accessToken, limit = 50, after } = args
  const params = new URLSearchParams({ limit: String(limit) })
  if (after) params.set('after', after)
  const url = `${graphApiBase()}/${phoneNumberId}/groups?${params.toString()}`

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!response.ok) {
    await throwMetaGroupError(response, `Meta Groups API error: ${response.status}`)
  }
  const data = (await response.json()) as {
    data?: {
      groups?: MetaGroupSummary[]
      paging?: { cursors?: { after?: string }; next?: string }
    } | MetaGroupSummary[]
    groups?: MetaGroupSummary[]
    paging?: { cursors?: { after?: string }; next?: string }
  }

  const groups = Array.isArray(data.data)
    ? data.data
    : data.data?.groups ?? data.groups ?? []
  const paging = !Array.isArray(data.data) ? data.data?.paging ?? data.paging : data.paging
  const nextCursor = paging?.next ? paging.cursors?.after : undefined

  return { groups, nextCursor }
}

export interface MetaGroupParticipant {
  wa_id: string
  user?: string
}

export interface MetaGroupInfo {
  id: string
  subject?: string
  description?: string
  suspended?: boolean
  creation_timestamp?: number
  total_participant_count?: number
  participants?: MetaGroupParticipant[]
  join_approval_mode?: WhatsAppGroupJoinApprovalMode
  invite_link?: string
}

export interface GetGroupInfoArgs {
  groupId: string
  accessToken: string
  fields?: string[]
}

const DEFAULT_GROUP_INFO_FIELDS = [
  'subject',
  'description',
  'suspended',
  'creation_timestamp',
  'total_participant_count',
  'participants',
  'join_approval_mode',
]

export async function getGroupInfo(args: GetGroupInfoArgs): Promise<MetaGroupInfo> {
  const { groupId, accessToken, fields = DEFAULT_GROUP_INFO_FIELDS } = args
  const params = new URLSearchParams({ fields: fields.join(',') })
  const url = `${graphApiBase()}/${groupId}?${params.toString()}`

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!response.ok) {
    await throwMetaGroupError(response, `Meta Groups API error: ${response.status}`)
  }
  return (await response.json()) as MetaGroupInfo
}

export interface UpdateGroupSettingsArgs {
  groupId: string
  accessToken: string
  subject?: string
  description?: string
  profilePictureFile?: string
}

export async function updateGroupSettings(
  args: UpdateGroupSettingsArgs
): Promise<{ success: boolean }> {
  const { groupId, accessToken, subject, description, profilePictureFile } = args
  const url = `${graphApiBase()}/${groupId}`
  const body: Record<string, unknown> = {
    messaging_product: 'whatsapp',
  }
  if (subject !== undefined) body.subject = subject.trim()
  if (description !== undefined) body.description = description.trim()
  if (profilePictureFile !== undefined) body.profile_picture_file = profilePictureFile

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    await throwMetaGroupError(response, `Meta Groups API error: ${response.status}`)
  }
  return { success: true }
}

export interface DeleteGroupArgs {
  groupId: string
  accessToken: string
}

export async function deleteGroup(args: DeleteGroupArgs): Promise<{ success: boolean }> {
  const { groupId, accessToken } = args
  const url = `${graphApiBase()}/${groupId}`
  const response = await fetch(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!response.ok) {
    await throwMetaGroupError(response, `Meta Groups API error: ${response.status}`)
  }
  return { success: true }
}

export interface GroupInviteLinkArgs {
  groupId: string
  accessToken: string
}

export interface GroupInviteLinkResult {
  invite_link: string
}

export async function getGroupInviteLink(
  args: GroupInviteLinkArgs
): Promise<GroupInviteLinkResult> {
  const { groupId, accessToken } = args
  const url = `${graphApiBase()}/${groupId}/invite_link`
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!response.ok) {
    await throwMetaGroupError(response, `Meta Groups API error: ${response.status}`)
  }
  const data = (await response.json()) as { invite_link?: string }
  if (!data.invite_link) {
    throw new MetaApiError('Meta Groups API did not return an invite_link')
  }
  return { invite_link: data.invite_link }
}

export async function resetGroupInviteLink(
  args: GroupInviteLinkArgs
): Promise<GroupInviteLinkResult> {
  const { groupId, accessToken } = args
  const url = `${graphApiBase()}/${groupId}/invite_link`
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ messaging_product: 'whatsapp' }),
  })
  if (!response.ok) {
    await throwMetaGroupError(response, `Meta Groups API error: ${response.status}`)
  }
  const data = (await response.json()) as { invite_link?: string }
  if (!data.invite_link) {
    throw new MetaApiError('Meta Groups API did not return a reset invite_link')
  }
  return { invite_link: data.invite_link }
}

export interface RemoveGroupParticipantsArgs {
  groupId: string
  accessToken: string
  participants: string[]
}

export async function removeGroupParticipants(
  args: RemoveGroupParticipantsArgs
): Promise<{ success: boolean }> {
  const { groupId, accessToken, participants } = args
  const url = `${graphApiBase()}/${groupId}/participants`
  const response = await fetch(url, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      participants: participants.map((user) => ({ user })),
    }),
  })
  if (!response.ok) {
    await throwMetaGroupError(response, `Meta Groups API error: ${response.status}`)
  }
  return { success: true }
}

export interface MetaJoinRequest {
  join_request_id: string
  wa_id: string
  creation_timestamp?: number
}

export interface GetGroupJoinRequestsArgs {
  groupId: string
  accessToken: string
}

export async function getGroupJoinRequests(
  args: GetGroupJoinRequestsArgs
): Promise<MetaJoinRequest[]> {
  const { groupId, accessToken } = args
  const url = `${graphApiBase()}/${groupId}/join_requests`
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!response.ok) {
    await throwMetaGroupError(response, `Meta Groups API error: ${response.status}`)
  }
  const data = (await response.json()) as { data?: MetaJoinRequest[] }
  return data.data ?? []
}

export interface ManageGroupJoinRequestsArgs {
  groupId: string
  accessToken: string
  joinRequests: string[]
}

export async function approveGroupJoinRequests(
  args: ManageGroupJoinRequestsArgs
): Promise<{ approved_join_requests: string[]; failed_join_requests: unknown[] }> {
  const { groupId, accessToken, joinRequests } = args
  const url = `${graphApiBase()}/${groupId}/join_requests`
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      join_requests: joinRequests,
    }),
  })
  if (!response.ok) {
    await throwMetaGroupError(response, `Meta Groups API error: ${response.status}`)
  }
  const data = (await response.json()) as {
    approved_join_requests?: string[]
    failed_join_requests?: unknown[]
  }
  return {
    approved_join_requests: data.approved_join_requests ?? [],
    failed_join_requests: data.failed_join_requests ?? [],
  }
}

export async function rejectGroupJoinRequests(
  args: ManageGroupJoinRequestsArgs
): Promise<{ rejected_join_requests: string[]; failed_join_requests: unknown[] }> {
  const { groupId, accessToken, joinRequests } = args
  const url = `${graphApiBase()}/${groupId}/join_requests`
  const response = await fetch(url, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      join_requests: joinRequests,
    }),
  })
  if (!response.ok) {
    await throwMetaGroupError(response, `Meta Groups API error: ${response.status}`)
  }
  const data = (await response.json()) as {
    rejected_join_requests?: string[]
    failed_join_requests?: unknown[]
  }
  return {
    rejected_join_requests: data.rejected_join_requests ?? [],
    failed_join_requests: data.failed_join_requests ?? [],
  }
}
