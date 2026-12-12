import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  createGroup,
  listActiveGroups,
  getGroupInfo,
  updateGroupSettings,
  deleteGroup,
  getGroupInviteLink,
  resetGroupInviteLink,
  removeGroupParticipants,
  getGroupJoinRequests,
  approveGroupJoinRequests,
  rejectGroupJoinRequests,
} from './groups-api'

describe('groups-api', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('creates a group via POST /{phoneNumberId}/groups', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ id: 'grp_123', invite_link: 'https://chat.whatsapp.com/abc' }),
        { status: 200 }
      )
    )

    const res = await createGroup({
      phoneNumberId: '12345',
      accessToken: 'tok',
      subject: '  VIP Support  ',
      description: 'Priority customers',
      joinApprovalMode: 'approval_required',
    })

    expect(res).toEqual({
      id: 'grp_123',
      invite_link: 'https://chat.whatsapp.com/abc',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toContain('/12345/groups')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({
      messaging_product: 'whatsapp',
      subject: 'VIP Support',
      description: 'Priority customers',
      join_approval_mode: 'approval_required',
    })
  })

  it('lists active groups and returns nextCursor when present', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            groups: [{ id: 'grp_1', subject: 'Team A' }],
            paging: {
              cursors: { after: 'cur_2' },
              next: 'https://graph.facebook.com/next',
            },
          },
        }),
        { status: 200 }
      )
    )

    const res = await listActiveGroups({
      phoneNumberId: '12345',
      accessToken: 'tok',
    })
    expect(res.groups).toEqual([{ id: 'grp_1', subject: 'Team A' }])
    expect(res.nextCursor).toBe('cur_2')
  })

  it('fetches group info, updates settings, and deletes group', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ id: 'grp_1', subject: 'Team A', total_participant_count: 3 }),
        { status: 200 }
      )
    )
    const info = await getGroupInfo({ groupId: 'grp_1', accessToken: 'tok' })
    expect(info.subject).toBe('Team A')

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true }), { status: 200 })
    )
    await updateGroupSettings({
      groupId: 'grp_1',
      accessToken: 'tok',
      subject: 'Team B',
    })
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      messaging_product: 'whatsapp',
      subject: 'Team B',
    })

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true }), { status: 200 })
    )
    await deleteGroup({ groupId: 'grp_1', accessToken: 'tok' })
    expect(fetchMock.mock.calls[2][1].method).toBe('DELETE')
  })

  it('gets and resets invite link', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ invite_link: 'https://chat.whatsapp.com/old' }), {
        status: 200,
      })
    )
    const got = await getGroupInviteLink({ groupId: 'grp_1', accessToken: 'tok' })
    expect(got.invite_link).toBe('https://chat.whatsapp.com/old')

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ invite_link: 'https://chat.whatsapp.com/new' }), {
        status: 200,
      })
    )
    const reset = await resetGroupInviteLink({ groupId: 'grp_1', accessToken: 'tok' })
    expect(reset.invite_link).toBe('https://chat.whatsapp.com/new')
  })

  it('removes participants and manages join requests', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true }), { status: 200 })
    )
    await removeGroupParticipants({
      groupId: 'grp_1',
      accessToken: 'tok',
      participants: ['919999999999'],
    })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      messaging_product: 'whatsapp',
      participants: [{ user: '919999999999' }],
    })

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ data: [{ join_request_id: 'jr_1', wa_id: '918888888888' }] }),
        { status: 200 }
      )
    )
    const reqs = await getGroupJoinRequests({ groupId: 'grp_1', accessToken: 'tok' })
    expect(reqs).toHaveLength(1)

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ approved_join_requests: ['jr_1'], failed_join_requests: [] }),
        { status: 200 }
      )
    )
    const approved = await approveGroupJoinRequests({
      groupId: 'grp_1',
      accessToken: 'tok',
      joinRequests: ['jr_1'],
    })
    expect(approved.approved_join_requests).toEqual(['jr_1'])

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ rejected_join_requests: ['jr_2'], failed_join_requests: [] }),
        { status: 200 }
      )
    )
    const rejected = await rejectGroupJoinRequests({
      groupId: 'grp_1',
      accessToken: 'tok',
      joinRequests: ['jr_2'],
    })
    expect(rejected.rejected_join_requests).toEqual(['jr_2'])
  })
})
