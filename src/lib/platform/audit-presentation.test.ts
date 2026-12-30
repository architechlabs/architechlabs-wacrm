import { describe, expect, it } from 'vitest';
import {
  actionsForCategory,
  actionsMatchingSearch,
  categoryCounts,
  categoryForAction,
  describeAuditEvent,
  describeWorkspaceGroup,
  groupAuditEvents,
  includeReadsForCategory,
  permissionDisplay,
  rangeToBounds,
  type AuditRefs,
  type PlatformAuditEvent,
} from './audit-presentation';

const refs: AuditRefs = {
  lineLabels: {
    'line-1': 'Support (+91 90000 00001)',
    'line-2': 'Sales (+91 90000 00002)',
    'line-3': 'Ops (+91 90000 00003)',
  },
  roleLabels: {
    'role-1': 'User',
  },
};

function event(
  overrides: Partial<PlatformAuditEvent> = {}
): PlatformAuditEvent {
  return {
    id: 'evt-1',
    account_id: 'account-1',
    account_name: 'Architech Labs',
    actor_id: 'actor-1',
    actor_kind: 'platform_owner',
    actor_name: 'Archit Gupta',
    actor_email: 'ag@architechlabs.in',
    action: 'platform.read',
    resource: 'organizations',
    row_count: null,
    details: {},
    created_at: '2026-12-18T10:00:00.000Z',
    target_kind: null,
    target_id: null,
    target_label: null,
    target_email: null,
    ...overrides,
  };
}

describe('describeAuditEvent', () => {
  it('says who got which phone number and what it cost', () => {
    const result = describeAuditEvent(
      event({
        action: 'phone_number.purchase',
        actor_kind: 'platform_owner',
        resource: 'phone_lines',
        details: { number: '+918000000002', credits: 100 },
      })
    );
    expect(result.headline).toContain('added phone number +918000000002');
    expect(result.changes).toEqual([{ kind: 'info', text: 'Cost: 100 credits' }]);
  });

  it('describes permission override changes with friendly permission names', () => {
    const result = describeAuditEvent(
      event({
        action: 'overrides',
        actor_kind: 'member',
        actor_name: 'Muskan Yadav',
        resource: 'rbac',
        target_kind: 'user',
        target_label: 'Nityy',
        details: {
          before: {
            overrides: [
              { permission_key: 'calls.view', effect: 'grant' },
              { permission_key: 'inbox.send', effect: 'deny' },
            ],
          },
          after: {
            overrides: [
              { permission_key: 'calls.view', effect: 'grant' },
              { permission_key: 'calls.make', effect: 'grant' },
              { permission_key: 'inbox.send', effect: 'grant' },
            ],
          },
        },
      }),
      refs
    );

    expect(result.actorName).toBe('Muskan Yadav');
    expect(result.headline).toBe('changed permissions for Nityy');
    expect(result.summary).toBe('1 permission added, 1 permission changed');
    expect(result.changes).toEqual(
      expect.arrayContaining([
        { kind: 'added', text: 'Granted Make Voice Calls (calls.make)' },
        {
          kind: 'changed',
          text: 'Changed Send Messages (inbox.send) from Denied to Granted',
        },
      ])
    );
    expect(result.headline).not.toContain('overrides');
  });

  it('describes removed overrides and unknown permission keys', () => {
    const result = describeAuditEvent(
      event({
        action: 'overrides',
        target_label: 'Nityy',
        details: {
          before: {
            overrides: [
              { permission_key: 'inbox.send', effect: 'deny' },
              { permission_key: 'custom.thing', effect: 'grant' },
            ],
          },
          after: { overrides: [] },
        },
      }),
      refs
    );

    expect(result.summary).toBe('2 permissions removed');
    expect(result.changes).toEqual(
      expect.arrayContaining([
        {
          kind: 'removed',
          text: 'Removed denial of Send Messages (inbox.send)',
        },
        { kind: 'removed', text: 'Removed grant of Custom thing' },
      ])
    );
  });

  it('describes WhatsApp line access changes with resolved line labels', () => {
    const result = describeAuditEvent(
      event({
        action: 'lines',
        target_label: 'Nityy',
        details: {
          before: { line_ids: ['line-1', 'line-2'] },
          after: { line_ids: ['line-1', 'line-3'] },
        },
      }),
      refs
    );

    expect(result.headline).toBe('updated WhatsApp line access for Nityy');
    expect(result.summary).toBe('1 line added, 1 line removed');
    expect(result.changes).toEqual([
      { kind: 'added', text: 'Ops (+91 90000 00003)' },
      { kind: 'removed', text: 'Sales (+91 90000 00002)' },
    ]);
  });

  it('falls back to a short id when a line is missing from labels', () => {
    const result = describeAuditEvent(
      event({
        action: 'lines',
        target_label: 'Nityy',
        details: {
          before: { line_ids: [] },
          after: { line_ids: ['abcdef12-3456-4789-abcd-ef1234567890'] },
        },
      }),
      refs
    );

    expect(result.changes[0]?.text).toBe('WhatsApp line abcdef12');
  });

  it('describes member invitations', () => {
    const result = describeAuditEvent(
      event({
        action: 'invite',
        actor_kind: 'member',
        actor_name: 'Muskan Yadav',
        resource: 'rbac',
        target_kind: 'invitation',
        target_email: 'jp3832779@gmail.com',
        details: {
          before: null,
          after: {
            email: 'jp3832779@gmail.com',
            membership_role: 'member',
            role_id: 'role-1',
            line_ids: ['line-1'],
            permissions: ['inbox.view'],
          },
        },
      }),
      refs
    );

    expect(result.headline).toBe(
      'invited jp3832779@gmail.com to join Architech Labs as Member (User)'
    );
    expect(result.changes).toEqual(
      expect.arrayContaining([
        { kind: 'info', text: 'Role: Member (User)' },
        { kind: 'info', text: 'WhatsApp lines: Support (+91 90000 00001)' },
      ])
    );
  });

  it('describes revoked and redeemed invitations', () => {
    const revoked = describeAuditEvent(
      event({
        action: 'revoke_invitation',
        target_kind: 'invitation',
        target_email: 'jp3832779@gmail.com',
      }),
      refs
    );
    expect(revoked.headline).toBe(
      'revoked the invitation for jp3832779@gmail.com'
    );

    const redeemed = describeAuditEvent(
      event({
        action: 'invitation.redeemed',
        actor_kind: 'member',
        actor_name: 'Pratyaksh',
        resource: 'membership',
        account_name: 'Client',
        details: { invitation_id: 'inv-1', bootstrap: true },
      }),
      refs
    );
    expect(redeemed.headline).toBe(
      'accepted their invitation and joined Client'
    );
    expect(redeemed.changes).toEqual([
      {
        kind: 'info',
        text: 'Created the organization and became its Owner',
      },
    ]);
  });

  it('describes role changes and skips misleading permission diffs for admins', () => {
    const result = describeAuditEvent(
      event({
        action: 'role',
        actor_kind: 'member',
        actor_name: 'Muskan Yadav',
        target_label: 'Nityy',
        details: {
          before: {
            membership_role: 'member',
            role_id: 'role-1',
            permissions: ['contacts.view'],
          },
          after: {
            membership_role: 'admin',
            role_id: null,
            permissions: [],
          },
        },
      }),
      refs
    );

    expect(result.headline).toBe(
      "changed Nityy's role from Member (User) to Admin"
    );
    expect(result.changes).toEqual([
      { kind: 'changed', text: 'Role: Member (User) → Admin' },
    ]);
    expect(result.summary).toBeUndefined();
  });

  it('describes custom role permission changes', () => {
    const result = describeAuditEvent(
      event({
        action: 'role',
        target_label: 'Nityy',
        details: {
          before: {
            membership_role: 'member',
            role_id: 'role-1',
            permissions: ['contacts.view'],
          },
          after: {
            membership_role: 'member',
            role_id: 'role-1',
            permissions: ['contacts.view', 'inbox.send'],
          },
        },
      }),
      refs
    );

    expect(result.headline).toBe("set Nityy's role to Member (User)");
    expect(result.summary).toBe('1 permission added');
    expect(result.changes).toEqual(
      expect.arrayContaining([
        { kind: 'changed', text: 'Role: Member (User)' },
        { kind: 'added', text: 'Send Messages (inbox.send)' },
      ])
    );
  });

  it('describes renames, status changes and removals', () => {
    const renamed = describeAuditEvent(
      event({
        action: 'rename_member',
        target_label: 'Roby Singh',
        details: {
          before: { full_name: 'Roby' },
          after: { full_name: 'Roby Singh' },
        },
      }),
      refs
    );
    expect(renamed.headline).toBe('renamed Roby to Roby Singh');
    expect(renamed.changes).toEqual([
      { kind: 'changed', text: 'Name: Roby → Roby Singh' },
    ]);

    const deactivated = describeAuditEvent(
      event({
        action: 'status',
        target_label: 'Nityy',
        details: {
          before: { status: 'active' },
          after: { status: 'deactivated' },
        },
      }),
      refs
    );
    expect(deactivated.headline).toBe('deactivated Nityy');
    expect(deactivated.tone).toBe('warning');
    expect(deactivated.changes).toEqual([
      { kind: 'changed', text: 'Status: Active → Deactivated' },
    ]);

    const reactivated = describeAuditEvent(
      event({
        action: 'status',
        target_label: 'Nityy',
        details: {
          before: { status: 'deactivated' },
          after: { status: 'active' },
        },
      }),
      refs
    );
    expect(reactivated.headline).toBe('reactivated Nityy');
    expect(reactivated.tone).toBe('positive');

    const removed = describeAuditEvent(
      event({
        action: 'remove_member',
        target_label: 'Srobysingh',
        details: {
          before: {
            membership_role: 'member',
            role_id: 'role-1',
            status: 'active',
          },
          after: null,
        },
      }),
      refs
    );
    expect(removed.headline).toBe('removed Srobysingh from Architech Labs');
    expect(removed.changes).toEqual([
      { kind: 'info', text: 'Was Member (User)' },
    ]);
  });

  it('describes custom role create, update and delete', () => {
    const created = describeAuditEvent(
      event({
        action: 'save_role',
        resource: 'rbac',
        target_kind: 'role',
        target_label: 'Ops',
        details: {
          before: null,
          after: {
            name: 'Ops',
            description: 'Ops team',
            permissions: ['inbox.view', 'calls.make'],
          },
        },
      }),
      refs
    );
    expect(created.headline).toBe('created the role "Ops"');
    expect(created.summary).toBe('2 permissions added');
    expect(created.changes).toEqual(
      expect.arrayContaining([
        { kind: 'info', text: 'Description: Ops team' },
        { kind: 'added', text: 'Make Voice Calls (calls.make)' },
      ])
    );

    const updated = describeAuditEvent(
      event({
        action: 'save_role',
        resource: 'rbac',
        target_label: 'Ops',
        details: {
          before: { name: 'Ops', permissions: ['inbox.view'] },
          after: {
            name: 'Ops',
            description: '',
            permissions: ['inbox.view', 'calls.make'],
          },
        },
      }),
      refs
    );
    expect(updated.headline).toBe('updated the role "Ops"');
    expect(updated.summary).toBe('1 permission added');

    const deleted = describeAuditEvent(
      event({
        action: 'delete_role',
        resource: 'rbac',
        target_kind: 'role',
        target_label: 'Ops',
        details: {
          before: {
            name: 'Ops',
            permissions: ['inbox.view', 'calls.make'],
          },
          after: null,
        },
      }),
      refs
    );
    expect(deleted.headline).toBe('deleted the role "Ops"');
    expect(deleted.summary).toBe('2 permissions removed');
  });

  it('describes ownership transfers', () => {
    const result = describeAuditEvent(
      event({
        action: 'transfer_ownership',
        actor_kind: 'member',
        actor_name: 'Muskan Yadav',
        target_label: 'Archit Gupta',
        details: {
          before: { owner: 'actor-1' },
          after: { owner: 'actor-2' },
        },
      }),
      refs
    );

    expect(result.headline).toBe(
      'transferred ownership of Architech Labs to Archit Gupta'
    );
    expect(result.changes).toEqual([
      { kind: 'changed', text: 'Owner: Muskan Yadav → Archit Gupta' },
    ]);
  });

  it('describes platform organization actions', () => {
    const created = describeAuditEvent(
      event({
        action: 'platform.create_organization',
        resource: 'platform',
        account_name: 'Client',
        target_kind: 'user',
        target_label: 'Pratyaksh',
        details: { target_id: 'user-1', name: 'Client' },
      }),
      refs
    );
    expect(created.headline).toBe(
      'created the organization Client for Pratyaksh'
    );

    const invited = describeAuditEvent(
      event({
        action: 'platform.invite_organization',
        resource: 'platform',
        account_name: 'Client',
        target_kind: 'invitation',
        target_email: 'owner@client.com',
        details: { name: 'Client', email: 'owner@client.com' },
      }),
      refs
    );
    expect(invited.headline).toBe(
      'created the organization Client and invited owner@client.com to own it'
    );

    const suspended = describeAuditEvent(
      event({
        action: 'platform.status',
        resource: 'platform',
        account_name: 'Client',
        details: { status: 'suspended' },
      }),
      refs
    );
    expect(suspended.headline).toBe('suspended the organization Client');
    expect(suspended.tone).toBe('warning');
    expect(suspended.changes).toEqual([
      { kind: 'changed', text: 'Status: Suspended' },
    ]);

    const legacyStatus = describeAuditEvent(
      event({
        action: 'platform.status',
        resource: 'platform',
        account_name: 'Client',
        details: {},
      }),
      refs
    );
    expect(legacyStatus.headline).toBe(
      'changed the status of the organization Client'
    );
    expect(legacyStatus.changes).toEqual([]);
  });

  it('describes platform admin, registry and settings actions', () => {
    const appointed = describeAuditEvent(
      event({
        action: 'platform.appoint_admin',
        resource: 'platform',
        target_label: 'Nityy',
        details: { target_id: 'user-2' },
      }),
      refs
    );
    expect(appointed.headline).toBe(
      'appointed Nityy as an organization Admin in Architech Labs'
    );

    const deactivated = describeAuditEvent(
      event({
        action: 'platform.admin_status',
        resource: 'platform',
        target_label: 'Nityy',
        details: { status: 'deactivated' },
      }),
      refs
    );
    expect(deactivated.headline).toBe('deactivated Admin Nityy');

    const converted = describeAuditEvent(
      event({
        action: 'platform.admin_status',
        resource: 'platform',
        target_label: 'Nityy',
        details: { status: 'member' },
      }),
      refs
    );
    expect(converted.headline).toBe('converted Admin Nityy to a User');
    expect(converted.changes).toEqual([
      { kind: 'changed', text: 'Role: Admin → User' },
    ]);

    const registry = describeAuditEvent(
      event({
        action: 'platform.registry',
        resource: 'platform',
        account_name: null,
        account_id: null,
        details: { key: 'calls.make', name: 'Make Voice Calls' },
      }),
      refs
    );
    expect(registry.headline).toBe(
      'updated the permission "Make Voice Calls (calls.make)" in the permission registry'
    );

    const setting = describeAuditEvent(
      event({
        action: 'platform.settings',
        resource: 'platform',
        account_name: null,
        account_id: null,
        details: {
          key: 'maintenance_notice',
          value: 'Down for maintenance',
          previous_value: 'Back soon',
        },
      }),
      refs
    );
    expect(setting.headline).toBe(
      'updated the global setting "Maintenance notice"'
    );
    expect(setting.changes).toEqual([
      {
        kind: 'changed',
        text: 'Value: "Back soon" → "Down for maintenance"',
      },
    ]);
  });

  it('describes assigning a pending user to an organization', () => {
    const asMember = describeAuditEvent(
      event({
        action: 'platform.assign_member',
        resource: 'platform',
        target_label: 'Akshat Krishan',
        target_email: 'akshat.krishan@architechlabs.in',
        details: { membership_role: 'member' },
      }),
      refs
    );
    expect(asMember.headline).toBe(
      'assigned Akshat Krishan to Architech Labs as a User'
    );
    expect(asMember.changes).toEqual([{ kind: 'info', text: 'Role: User' }]);
    expect(asMember.tone).toBe('positive');

    const asAdmin = describeAuditEvent(
      event({
        action: 'platform.assign_member',
        resource: 'platform',
        target_label: 'Akshat Krishan',
        details: { membership_role: 'admin' },
      }),
      refs
    );
    expect(asAdmin.headline).toBe(
      'assigned Akshat Krishan to Architech Labs as an organization Admin'
    );
    expect(asAdmin.changes).toEqual([{ kind: 'info', text: 'Role: Admin' }]);
  });

  it('describes workspace enter, exit and record writes', () => {
    const enter = describeAuditEvent(
      event({
        action: 'platform.workspace_enter',
        resource: 'platform_org_session',
        details: { account_id: 'account-1' },
      }),
      refs
    );
    expect(enter.headline).toBe('entered the Architech Labs workspace');

    const exit = describeAuditEvent(
      event({
        action: 'platform.workspace_exit',
        resource: 'platform_org_session',
        details: { account_id: 'account-1' },
      }),
      refs
    );
    expect(exit.headline).toBe('exited the Architech Labs workspace');

    const updated = describeAuditEvent(
      event({
        action: 'platform.workspace_write',
        resource: 'conversations',
        details: { op: 'UPDATE', row_id: 'row-1' },
      }),
      refs
    );
    expect(updated.headline).toBe('updated a conversation');

    const inserted = describeAuditEvent(
      event({
        action: 'platform.workspace_write',
        resource: 'contacts',
        details: { op: 'INSERT', row_id: 'row-2' },
      }),
      refs
    );
    expect(inserted.headline).toBe('created a contact');

    const deleted = describeAuditEvent(
      event({
        action: 'platform.workspace_write',
        resource: 'automations',
        details: { op: 'DELETE', row_id: 'row-3' },
      }),
      refs
    );
    expect(deleted.headline).toBe('deleted an automation');
  });

  it('describes platform permission grants and recording deletions', () => {
    const granted = describeAuditEvent(
      event({
        action: 'platform.set_platform_permission',
        resource: 'platform',
        target_kind: 'user',
        target_label: 'Nityy',
        details: {
          permission_key: 'calls.delete_recordings',
          granted: true,
        },
      }),
      refs
    );
    expect(granted.headline).toBe(
      'granted Delete Call Recordings to Nityy'
    );
    expect(granted.tone).toBe('positive');
    expect(granted.changes).toEqual([
      { kind: 'added', text: 'Delete Call Recordings: granted' },
    ]);

    const revoked = describeAuditEvent(
      event({
        action: 'platform.set_platform_permission',
        resource: 'platform',
        target_kind: 'user',
        target_label: 'Nityy',
        details: {
          permission_key: 'calls.delete_recordings',
          granted: false,
        },
      }),
      refs
    );
    expect(revoked.headline).toBe(
      'revoked Delete Call Recordings from Nityy'
    );
    expect(revoked.tone).toBe('warning');

    const deletedRecording = describeAuditEvent(
      event({
        action: 'recording.delete',
        actor_kind: 'member',
        resource: 'voice_calls',
        details: { run_id: 'run-1', had_drive_export: true },
      }),
      refs
    );
    expect(deletedRecording.headline).toBe('deleted a call recording');
    expect(deletedRecording.changes).toEqual([
      { kind: 'info', text: 'Google Drive copy deleted' },
    ]);
  });

  it('describes WhatsApp line disconnects and WABA actions', () => {
    const disconnect = describeAuditEvent(
      event({
        action: 'platform.line_disconnect',
        resource: 'whatsapp_config',
        target_kind: 'line',
        target_label: 'Support (+91 90000 00001)',
        details: { config_id: 'line-1', result: { removed: true } },
      }),
      refs
    );
    expect(disconnect.headline).toBe(
      'disconnected the WhatsApp line Support (+91 90000 00001)'
    );
    expect(disconnect.changes).toEqual([
      { kind: 'info', text: 'Unused line removed' },
    ]);

    const request = describeAuditEvent(
      event({
        action: 'platform.request_waba_onboarding',
        resource: 'platform',
        account_name: 'Client',
        details: {
          request_id: 'req-1',
          client_business_id: '123456789',
          waba_name: 'Acme Support',
          contact_email: 'ops@client.com',
        },
      }),
      refs
    );
    expect(request.headline).toBe(
      'recorded a client WABA onboarding request for Client'
    );
    expect(request.changes).toEqual(
      expect.arrayContaining([
        { kind: 'info', text: 'Client Business ID: 123456789' },
        { kind: 'info', text: 'WABA name: Acme Support' },
        { kind: 'info', text: 'Contact email: ops@client.com' },
      ])
    );

    const assign = describeAuditEvent(
      event({
        action: 'platform.assign_waba_onboarding',
        resource: 'platform',
        account_name: 'Client',
        target_kind: 'waba_request',
        target_label: 'Acme Support',
        details: { request_id: 'req-1' },
      }),
      refs
    );
    expect(assign.headline).toBe('assigned the WABA Acme Support to Client');

    const cancel = describeAuditEvent(
      event({
        action: 'platform.cancel_waba_onboarding',
        resource: 'platform',
        target_kind: 'waba_request',
        target_label: 'Acme Support',
        details: { request_id: 'req-1' },
      }),
      refs
    );
    expect(cancel.headline).toBe(
      'cancelled the WABA onboarding request for Acme Support'
    );

    const provision = describeAuditEvent(
      event({
        action: 'platform.waba_provision',
        resource: 'waba_onboarding_requests',
        target_kind: 'waba_request',
        target_label: 'Acme Support',
        details: {
          request_id: 'req-1',
          waba_id: 'waba-1',
          sync_status: 'synced',
          provisioned: ['phone-1', 'phone-2'],
        },
      }),
      refs
    );
    expect(provision.headline).toBe(
      'provisioned 2 WhatsApp numbers from Acme Support'
    );
    expect(provision.changes).toEqual(
      expect.arrayContaining([
        { kind: 'info', text: 'WABA ID: waba-1' },
        { kind: 'info', text: 'Sync result: Synced' },
      ])
    );
  });

  it('describes platform owner assignment, transfers and page views', () => {
    const assigned = describeAuditEvent(
      event({
        action: 'platform.owner_assigned',
        actor_kind: 'system',
        actor_id: null,
        actor_name: null,
        actor_email: null,
        resource: 'platform_owner',
        account_id: null,
        account_name: null,
        target_label: 'Archit Gupta',
        details: { user_id: 'actor-1' },
      }),
      refs
    );
    expect(assigned.actorName).toBe('System');
    expect(assigned.headline).toBe(
      'assigned the Platform Owner role to Archit Gupta'
    );

    const transferred = describeAuditEvent(
      event({
        action: 'platform.owner_transferred',
        resource: 'platform_owner',
        account_id: null,
        account_name: null,
        target_label: 'Archit Gupta',
        details: { user_id: 'actor-1' },
      }),
      refs
    );
    expect(transferred.headline).toBe(
      'transferred Platform Owner to Archit Gupta'
    );

    const removed = describeAuditEvent(
      event({
        action: 'platform.owner_removed',
        resource: 'platform_owner',
        account_id: null,
        account_name: null,
        target_label: 'Platform Dummy',
        details: { user_id: 'actor-2' },
      }),
      refs
    );
    expect(removed.headline).toBe(
      'removed the Platform Owner role from Platform Dummy'
    );
    expect(removed.tone).toBe('warning');

    const view = describeAuditEvent(
      event({
        action: 'platform.read',
        resource: 'organizations',
        row_count: 2,
      }),
      refs
    );
    expect(view.headline).toBe('viewed the Organizations list');
    expect(view.summary).toBe('2 records returned');
    expect(view.tone).toBe('info');
  });

  it('falls back gracefully for unknown actions and malformed details', () => {
    const unknown = describeAuditEvent(
      event({
        action: 'custom.event',
        resource: 'widgets',
        details: null as unknown as Record<string, unknown>,
      }),
      refs
    );
    expect(unknown.headline).toBe('performed custom event');
    expect(unknown.changes).toEqual([
      { kind: 'info', text: 'Resource: Widgets' },
    ]);
    expect(unknown.technical).toEqual(
      expect.arrayContaining([
        { label: 'Action', value: 'custom.event' },
        { label: 'Raw details', value: '{}' },
      ])
    );

    const malformed = describeAuditEvent(
      event({
        action: 'overrides',
        target_label: 'Nityy',
        details: { before: 'oops', after: { overrides: 'not-an-array' } },
      }),
      refs
    );
    expect(malformed.headline).toBe('changed permissions for Nityy');
    expect(malformed.changes).toEqual([]);
    expect(malformed.summary).toBeUndefined();
  });

  it('keeps raw identifiers out of headlines and changes', () => {
    const result = describeAuditEvent(
      event({
        id: '123e4567-e89b-42d3-a456-426614174000',
        action: 'overrides',
        target_id: '223e4567-e89b-42d3-a456-426614174000',
        target_label: 'Nityy',
        details: {
          before: { overrides: [] },
          after: {
            overrides: [{ permission_key: 'calls.make', effect: 'grant' }],
          },
        },
      }),
      refs
    );
    expect(result.headline).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/i);
    expect(result.changes.map((change) => change.text).join(' ')).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}/i
    );
    expect(JSON.stringify(result.technical)).toContain(
      '223e4567-e89b-42d3-a456-426614174000'
    );
  });
});

describe('categories and search', () => {
  it('maps actions to categories and exposes category action lists', () => {
    expect(categoryForAction('overrides')).toBe('people');
    expect(categoryForAction('platform.create_organization')).toBe(
      'organizations'
    );
    expect(categoryForAction('platform.line_disconnect')).toBe('whatsapp');
    expect(categoryForAction('platform.workspace_write')).toBe('workspace');
    expect(categoryForAction('platform.registry')).toBe('platform');
    expect(categoryForAction('platform.set_platform_permission')).toBe(
      'people'
    );
    expect(categoryForAction('platform.read')).toBe('views');
    expect(categoryForAction('unknown.action')).toBe('other');

    expect(actionsForCategory('all')).toBeNull();
    expect(actionsForCategory('views')).toEqual(['platform.read']);
    expect(actionsForCategory('people')).toContain('overrides');
    expect(includeReadsForCategory('views')).toBe(true);
    expect(includeReadsForCategory('all')).toBe(false);
  });

  it('computes category counts with reads separated from all activity', () => {
    const counts = categoryCounts({
      overrides: 2,
      invite: 1,
      'platform.workspace_write': 3,
      'platform.read': 5,
      'unknown.action': 1,
    });
    expect(counts.all).toBe(7);
    expect(counts.people).toBe(3);
    expect(counts.workspace).toBe(3);
    expect(counts.views).toBe(5);
    expect(counts.organizations).toBe(0);
  });

  it('matches natural-language search terms to actions', () => {
    expect(actionsMatchingSearch('invited')).toContain('invite');
    expect(actionsMatchingSearch('suspended')).toContain('platform.status');
    expect(actionsMatchingSearch('voice calls')).toEqual(
      expect.arrayContaining(['overrides', 'role'])
    );
    expect(actionsMatchingSearch('whatsapp line')).toContain(
      'platform.line_disconnect'
    );
    expect(actionsMatchingSearch('   ')).toEqual([]);
  });
});

describe('workspace grouping', () => {
  const workspace = (
    id: string,
    action: string,
    createdAt: string,
    overrides: Partial<PlatformAuditEvent> = {}
  ) =>
    event({
      id,
      action,
      created_at: createdAt,
      resource:
        action === 'platform.workspace_write'
          ? 'conversations'
          : 'platform_org_session',
      details:
        action === 'platform.workspace_write'
          ? { op: 'UPDATE', row_id: `row-${id}` }
          : { account_id: 'account-1' },
      ...overrides,
    });

  it('groups consecutive workspace activity for the same actor and account', () => {
    const rows = [
      event({
        id: 'other-1',
        action: 'invite',
        created_at: '2026-12-18T10:10:00.000Z',
      }),
      workspace('exit', 'platform.workspace_exit', '2026-12-18T10:05:00.000Z'),
      workspace(
        'write-2',
        'platform.workspace_write',
        '2026-12-18T10:04:00.000Z',
        {
          resource: 'contacts',
        }
      ),
      workspace(
        'write-1',
        'platform.workspace_write',
        '2026-12-18T10:03:00.000Z'
      ),
      workspace(
        'enter',
        'platform.workspace_enter',
        '2026-12-18T10:02:00.000Z'
      ),
      workspace(
        'single',
        'platform.workspace_write',
        '2026-12-18T09:00:00.000Z'
      ),
    ];

    const items = groupAuditEvents(rows);
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ kind: 'event', key: 'other-1' });

    const group = items[1];
    expect(group.kind).toBe('workspace');
    if (group.kind !== 'workspace') throw new Error('expected group');
    expect(group.rows.map((row) => row.id)).toEqual([
      'exit',
      'write-2',
      'write-1',
      'enter',
    ]);
    expect(group.changeCount).toBe(2);
    expect(group.hasEnter).toBe(true);
    expect(group.hasExit).toBe(true);
    expect(group.start).toBe('2026-12-18T10:02:00.000Z');
    expect(group.end).toBe('2026-12-18T10:05:00.000Z');
    expect(group.resourceCounts).toEqual([
      { resource: 'contacts', label: 'contact', count: 1 },
      { resource: 'conversations', label: 'conversation', count: 1 },
    ]);

    const description = describeWorkspaceGroup(group);
    expect(description.actorName).toBe('Archit Gupta');
    expect(description.headline).toBe('worked in the Architech Labs workspace');
    expect(description.summary).toBe('2 changes · 1 contact · 1 conversation');
    expect(items[2]).toMatchObject({ kind: 'event', key: 'single' });
  });

  it('splits workspace activity across gaps, actors and accounts', () => {
    const rows = [
      workspace('exit', 'platform.workspace_exit', '2026-12-18T10:01:00.000Z'),
      workspace(
        'write-late',
        'platform.workspace_write',
        '2026-12-18T10:00:00.000Z'
      ),
      workspace(
        'write-early',
        'platform.workspace_write',
        '2026-12-18T09:01:00.000Z'
      ),
      workspace(
        'enter',
        'platform.workspace_enter',
        '2026-12-18T09:00:00.000Z'
      ),
      workspace(
        'other-actor',
        'platform.workspace_write',
        '2026-12-18T08:59:00.000Z',
        {
          actor_id: 'actor-2',
          actor_name: 'Muskan Yadav',
        }
      ),
      workspace(
        'other-account',
        'platform.workspace_write',
        '2026-12-18T08:58:00.000Z',
        {
          account_id: 'account-2',
          account_name: 'Client',
        }
      ),
    ];

    const items = groupAuditEvents(rows);
    expect(items.map((item) => item.kind)).toEqual([
      'workspace',
      'workspace',
      'event',
      'event',
    ]);
    const first = items[0];
    const second = items[1];
    if (first.kind !== 'workspace' || second.kind !== 'workspace') {
      throw new Error('expected groups');
    }
    expect(first.rows.map((row) => row.id)).toEqual(['exit', 'write-late']);
    expect(first.changeCount).toBe(1);
    expect(first.hasExit).toBe(true);
    expect(first.hasEnter).toBe(false);
    expect(second.rows.map((row) => row.id)).toEqual(['write-early', 'enter']);
    expect(second.hasEnter).toBe(true);
    expect(second.hasExit).toBe(false);
  });

  it('keeps a lone workspace write as a normal event', () => {
    const items = groupAuditEvents([
      workspace(
        'write',
        'platform.workspace_write',
        '2026-12-18T10:00:00.000Z'
      ),
    ]);
    expect(items).toEqual([
      {
        kind: 'event',
        key: 'write',
        row: expect.objectContaining({ id: 'write' }),
      },
    ]);
  });

  it('summarises a workspace session with no writes', () => {
    const items = groupAuditEvents([
      workspace('exit', 'platform.workspace_exit', '2026-12-18T10:01:00.000Z'),
      workspace(
        'enter',
        'platform.workspace_enter',
        '2026-12-18T10:00:00.000Z'
      ),
    ]);
    const group = items[0];
    if (group.kind !== 'workspace') throw new Error('expected group');
    const description = describeWorkspaceGroup(group);
    expect(description.headline).toBe(
      'entered and exited the Architech Labs workspace'
    );
    expect(description.summary).toBe('No record changes');
  });
});

describe('date ranges and permission labels', () => {
  it('converts range presets to ISO bounds', () => {
    const now = new Date(2026, 11, 19, 15, 30, 0);
    expect(rangeToBounds('all', now)).toEqual({ from: null, to: null });

    const today = rangeToBounds('today', now);
    expect(today.from).toBe(new Date(2026, 11, 19, 0, 0, 0).toISOString());
    expect(today.to).toBe(now.toISOString());

    expect(rangeToBounds('7d', now).from).toBe(
      new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString()
    );
    expect(rangeToBounds('30d', now).from).toBe(
      new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString()
    );
  });

  it('formats known and unknown permission keys', () => {
    expect(permissionDisplay('calls.make')).toBe(
      'Make Voice Calls (calls.make)'
    );
    expect(permissionDisplay('custom.thing')).toBe('Custom thing');
  });
});
