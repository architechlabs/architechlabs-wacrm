import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AuditEventCard, WorkspaceGroupCard } from './platform-audit-trail';
import type {
  AuditRefs,
  AuditWorkspaceGroup,
  PlatformAuditEvent,
} from '@/lib/platform/audit-presentation';

const refs: AuditRefs = {
  lineLabels: { 'line-1': 'Support (+91 90000 00001)' },
  roleLabels: {},
};

const row: PlatformAuditEvent = {
  id: '123e4567-e89b-42d3-a456-426614174000',
  account_id: '323e4567-e89b-42d3-a456-426614174000',
  account_name: 'Architech Labs',
  actor_id: '423e4567-e89b-42d3-a456-426614174000',
  actor_kind: 'platform_owner',
  actor_name: 'Archit Gupta',
  actor_email: 'ag@architechlabs.in',
  action: 'overrides',
  resource: 'rbac',
  row_count: null,
  details: {
    target_id: '223e4567-e89b-42d3-a456-426614174000',
    before: { overrides: [] },
    after: {
      overrides: [{ permission_key: 'calls.make', effect: 'grant' }],
    },
  },
  created_at: '2026-12-18T10:00:00.000Z',
  target_kind: 'user',
  target_id: '223e4567-e89b-42d3-a456-426614174000',
  target_label: 'Nityy',
  target_email: 'apps@architechlabs.in',
};

describe('PlatformAuditTrail cards', () => {
  it('renders a readable event without exposing raw identifiers by default', () => {
    const html = renderToStaticMarkup(
      createElement(AuditEventCard, {
        row,
        refs,
        expanded: false,
        onToggle: () => {},
      })
    );

    expect(html).toContain('Archit Gupta');
    expect(html).toContain('changed permissions for Nityy');
    expect(html).toContain('Architech Labs');
    expect(html).toContain('Platform Owner');
    expect(html).toContain('Details');
    expect(html).not.toContain('123e4567-e89b-42d3-a456-426614174000');
    expect(html).not.toContain('223e4567-e89b-42d3-a456-426614174000');
    expect(html).not.toContain('>overrides<');
  });

  it('shows the readable diff and technical details when expanded', () => {
    const html = renderToStaticMarkup(
      createElement(AuditEventCard, {
        row,
        refs,
        expanded: true,
        onToggle: () => {},
      })
    );

    expect(html).toContain('What changed');
    expect(html).toContain('Granted Make Voice Calls (calls.make)');
    expect(html).toContain('Technical details');
    expect(html).toContain('123e4567-e89b-42d3-a456-426614174000');
  });

  it('renders a grouped workspace session with expandable children', () => {
    const child = (
      id: string,
      action: string,
      resource: string,
      createdAt: string
    ): PlatformAuditEvent => ({
      ...row,
      id,
      action,
      resource,
      created_at: createdAt,
      details:
        action === 'platform.workspace_write'
          ? { op: 'UPDATE', row_id: `row-${id}` }
          : { account_id: row.account_id },
      target_kind: null,
      target_id: null,
      target_label: null,
      target_email: null,
    });
    const group: AuditWorkspaceGroup = {
      kind: 'workspace',
      key: 'workspace:exit:enter',
      actorName: 'Archit Gupta',
      actorKind: 'platform_owner',
      actorEmail: 'ag@architechlabs.in',
      accountId: row.account_id,
      accountName: 'Architech Labs',
      rows: [
        child(
          'exit',
          'platform.workspace_exit',
          'platform_org_session',
          '2026-12-18T10:05:00.000Z'
        ),
        child(
          'write',
          'platform.workspace_write',
          'conversations',
          '2026-12-18T10:04:00.000Z'
        ),
        child(
          'enter',
          'platform.workspace_enter',
          'platform_org_session',
          '2026-12-18T10:02:00.000Z'
        ),
      ],
      start: '2026-12-18T10:02:00.000Z',
      end: '2026-12-18T10:05:00.000Z',
      changeCount: 1,
      hasEnter: true,
      hasExit: true,
      resourceCounts: [
        { resource: 'conversations', label: 'conversation', count: 1 },
      ],
    };

    const collapsed = renderToStaticMarkup(
      createElement(WorkspaceGroupCard, {
        group,
        refs,
        expanded: false,
        onToggle: () => {},
      })
    );
    expect(collapsed).toContain('worked in the Architech Labs workspace');
    expect(collapsed).toContain('1 change · 1 conversation');
    expect(collapsed).toContain('Show 3 events');
    expect(collapsed).not.toContain('exited the Architech Labs workspace');

    const expanded = renderToStaticMarkup(
      createElement(WorkspaceGroupCard, {
        group,
        refs,
        expanded: true,
        onToggle: () => {},
      })
    );
    expect(expanded).toContain('Hide activity');
    expect(expanded).toContain('entered the Architech Labs workspace');
    expect(expanded).toContain('updated a conversation');
    expect(expanded).toContain('exited the Architech Labs workspace');
  });
});
