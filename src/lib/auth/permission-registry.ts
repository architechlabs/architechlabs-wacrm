// Additive RBAC v2 foundation. Existing role guards do not use this yet.
// Migration 062 is the immutable SQL snapshot; the SQL test checks parity.
const modules = {
  dashboard: {
    view: ['View Dashboard', 'View organization dashboard summaries.'],
  },
  inbox: {
    view: ['View Inbox', 'Read conversations and messages on granted lines.'],
    send: ['Send Messages', 'Send messages on granted WhatsApp lines.'],
    assign: ['Assign Conversations', 'Assign conversations on granted lines.'],
    manage: ['Manage Inbox', 'Manage conversation state on granted lines.'],
  },
  calls: {
    view: [
      'View Voice Calls',
      'Read call history and active call state on granted lines.',
    ],
    make: [
      'Make Voice Calls',
      'Start outbound WhatsApp voice calls on granted lines.',
    ],
    receive: [
      'Receive Voice Calls',
      'Answer incoming WhatsApp voice calls on granted lines.',
    ],
    recordings: [
      'Listen to Call Recordings',
      'Record, listen to and download recorded WhatsApp voice calls.',
    ],
    delete_recordings: [
      'Delete Call Recordings',
      'Delete recorded WhatsApp voice calls and their Google Drive copies. Only the Platform Owner can grant this permission.',
    ],
  },
  contacts: {
    view: [
      'View Contacts',
      'Read organization contacts and their CRM details.',
    ],
    create: ['Create Contacts', 'Add contacts to the organization.'],
    edit: [
      'Edit Contacts',
      'Edit organization contacts and their CRM details.',
    ],
    delete: ['Delete Contacts', 'Delete contacts from the organization.'],
    import: ['Import Contacts', 'Import contacts into the organization.'],
    export: ['Export Contacts', 'Export organization contact data.'],
  },
  deals: {
    view: ['View Deals', 'Read organization pipelines and deals.'],
    create: ['Create Deals', 'Create organization deals.'],
    edit: ['Edit Deals', 'Edit organization deals and their pipeline stages.'],
    delete: ['Delete Deals', 'Delete organization deals.'],
  },
  campaigns: {
    view: ['View Campaigns', 'Read organization broadcasts and recipients.'],
    create: ['Create Campaigns', 'Create organization broadcast campaigns.'],
    edit: ['Edit Campaigns', 'Edit organization broadcast campaigns.'],
    delete: ['Delete Campaigns', 'Delete organization broadcast campaigns.'],
    send: ['Send Campaigns', 'Launch organization broadcast campaigns.'],
  },
  automations: {
    view: ['View Automations', 'Read organization automations and flows.'],
    create: [
      'Create Automations',
      'Create organization automations and flows.',
    ],
    edit: ['Edit Automations', 'Edit organization automations and flows.'],
    delete: [
      'Delete Automations',
      'Delete organization automations and flows.',
    ],
  },
  templates: {
    view: ['View Templates', 'Read organization WhatsApp message templates.'],
    create: ['Create Templates', 'Create organization message templates.'],
    edit: ['Edit Templates', 'Edit organization message templates.'],
    delete: ['Delete Templates', 'Delete organization message templates.'],
    submit: ['Submit Templates', 'Submit organization templates for approval.'],
  },
  ai: {
    view: [
      'View AI Settings',
      'Read organization AI configuration and knowledge.',
    ],
    configure: [
      'Configure AI',
      'Manage organization AI settings and knowledge.',
    ],
  },
  whatsapp: {
    view: ['View WhatsApp Lines', 'Read organization WhatsApp line metadata.'],
    manage: [
      'Manage WhatsApp Lines',
      'Manage organization WhatsApp connections.',
    ],
  },
  instagram: {
    view: [
      'View Instagram Inbox',
      'Read Instagram DM conversations and messages.',
    ],
    send: ['Send Instagram Messages', 'Reply to Instagram DM conversations.'],
    manage: [
      'Manage Instagram Connection',
      'Connect or disconnect the organization Instagram account.',
    ],
  },
  linkedin: {
    view: [
      'View LinkedIn',
      'Read the connected LinkedIn page, posts and comments.',
    ],
    comments: [
      'Reply to LinkedIn Comments',
      'Reply publicly to comments on LinkedIn page posts.',
    ],
    publish: [
      'Publish LinkedIn Posts',
      'Publish text and image posts to the LinkedIn page.',
    ],
    manage: [
      'Manage LinkedIn Connection',
      'Connect, disconnect and select the organization LinkedIn page.',
    ],
  },
  reports: {
    view: ['View Reports', 'Read organization analytics and reports.'],
    export: ['Export Reports', 'Export organization analytics and reports.'],
  },
  settings: {
    view: ['View Settings', 'Read organization settings and audit history.'],
    manage: ['Manage Settings', 'Manage organization configuration.'],
  },
  api_keys: {
    manage: ['Manage API Keys', 'Create and revoke organization API keys.'],
  },
  members: {
    view: ['View Members', 'Read organization memberships and access grants.'],
    invite: [
      'Invite Members',
      'Invite users within the allowed delegation ceiling.',
    ],
    edit: [
      'Edit Members',
      'Edit organization member details within governance rules.',
    ],
    deactivate: [
      'Deactivate Members',
      'Change member status within governance rules.',
    ],
    permissions: [
      'Manage Member Permissions',
      'Manage roles and grants within the delegation ceiling.',
    ],
  },
  platform: {
    organizations: [
      'Manage Organizations',
      'Create, suspend and activate organizations through audited RPCs.',
    ],
    org_admins: [
      'Appoint Org Admins',
      'Appoint organization Admins through audited RPCs.',
    ],
    global_settings: [
      'Manage Global Settings',
      'Manage platform-wide configuration through audited RPCs.',
    ],
    registry: [
      'Manage Permission Registry',
      'Manage the platform permission registry through audited RPCs.',
    ],
    audit: [
      'View Platform Audit',
      'Read platform audit history through audited RPCs.',
    ],
  },
} as const;

export type PermissionModule = keyof typeof modules;
export type PermissionKey = {
  [M in PermissionModule]: `${M}.${keyof (typeof modules)[M] & string}`;
}[PermissionModule];

export type PermissionDefinition = {
  key: PermissionKey;
  module: PermissionModule;
  action: string;
  name: string;
  description: string;
  delegable: boolean;
  platform_only: boolean;
  platform_controlled: boolean;
};

const PLATFORM_CONTROLLED_KEYS: ReadonlySet<string> = new Set([
  'calls.delete_recordings',
]);

export const PERMISSIONS: readonly PermissionDefinition[] = Object.entries(
  modules
).flatMap(([module, actions]) =>
  Object.entries(actions).map(([action, [name, description]]) => {
    const key = `${module}.${action}` as PermissionKey;
    const platformControlled = PLATFORM_CONTROLLED_KEYS.has(key);
    return {
      key,
      module: module as PermissionModule,
      action,
      name,
      description,
      delegable: module !== 'platform' && !platformControlled,
      platform_only: module === 'platform',
      platform_controlled: platformControlled,
    };
  })
);

function matching(
  predicate: (permission: PermissionDefinition) => boolean
): PermissionKey[] {
  return PERMISSIONS.filter(
    (permission) =>
      !permission.platform_only &&
      !permission.platform_controlled &&
      predicate(permission)
  ).map((permission) => permission.key);
}

export const PRESET_ROLES: readonly {
  id: string;
  name: string;
  description: string;
  permissions: readonly PermissionKey[];
}[] = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Support Agent',
    description: 'Inbox support and basic contact editing.',
    permissions: [
      'dashboard.view',
      'inbox.view',
      'inbox.send',
      'inbox.assign',
      'contacts.view',
      'contacts.edit',
    ],
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    name: 'Sales Manager',
    description: 'Contacts, deals and sales conversations.',
    permissions: matching(
      (p) =>
        ['contacts', 'deals'].includes(p.module) ||
        ['inbox.view', 'inbox.send', 'campaigns.view'].includes(p.key)
    ),
  },
  {
    id: '00000000-0000-4000-8000-000000000003',
    name: 'Marketing Manager',
    description: 'Campaigns, templates, contact import and reports.',
    permissions: matching(
      (p) =>
        ['campaigns', 'templates', 'reports'].includes(p.module) ||
        ['contacts.view', 'contacts.import'].includes(p.key)
    ),
  },
  {
    id: '00000000-0000-4000-8000-000000000004',
    name: 'Viewer',
    description:
      'Read-only access, with inbox visibility requiring line grants.',
    permissions: matching((p) => p.action === 'view'),
  },
];
