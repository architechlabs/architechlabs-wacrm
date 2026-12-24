import { relations } from "drizzle-orm/relations";
import { accounts, conversations, contacts, whatsapp_groups, usersInAuth, whatsapp_config, messages, broadcasts, conversation_sticky_routes, instagram_media, instagram_config, instagram_comments, message_templates, ai_configs, automation_pending_executions, automations, automation_logs, automation_steps, flow_runs, flows, flow_run_events, waba_onboarding_requests, profiles, phone_lines, instagram_contacts, instagram_conversations, instagram_messages, whatsapp_group_participants, whatsapp_group_join_requests, recording_destinations, line_payment_links, flow_nodes, api_keys, member_presence, notifications, webhook_endpoints, message_reactions, linkedin_config, linkedin_comments, linkedin_posts, linkedin_post_notes, linkedin_metrics_daily, linkedin_post_metrics, voice_calls, platform_owner, tags, custom_fields, pipelines, pipeline_stages, ai_knowledge_documents, ai_knowledge_chunks, ai_usage_log, contact_notes, contact_tags, contact_custom_values, deals, broadcast_recipients, quick_replies, organization_roles, audit_log, platform_org_session, account_invitations, permissions, role_permissions, account_members, member_line_grants, invitation_line_grants, member_permission_overrides, platform_permission_grants } from "./schema";

export const conversationsRelations = relations(conversations, ({one, many}) => ({
	account: one(accounts, {
		fields: [conversations.account_id],
		references: [accounts.id]
	}),
	contact: one(contacts, {
		fields: [conversations.contact_id],
		references: [contacts.id]
	}),
	whatsapp_group: one(whatsapp_groups, {
		fields: [conversations.group_id],
		references: [whatsapp_groups.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [conversations.user_id],
		references: [usersInAuth.id]
	}),
	whatsapp_config: one(whatsapp_config, {
		fields: [conversations.whatsapp_config_id],
		references: [whatsapp_config.id]
	}),
	messages: many(messages),
	conversation_sticky_routes: many(conversation_sticky_routes),
	flow_runs: many(flow_runs),
	notifications: many(notifications),
	message_reactions: many(message_reactions),
	voice_calls: many(voice_calls),
	ai_usage_logs: many(ai_usage_log),
	deals: many(deals),
}));

export const accountsRelations = relations(accounts, ({one, many}) => ({
	conversations: many(conversations),
	messages: many(messages),
	conversation_sticky_routes: many(conversation_sticky_routes),
	instagram_medias: many(instagram_media),
	instagram_comments: many(instagram_comments),
	message_templates: many(message_templates),
	ai_configs: many(ai_configs),
	automation_pending_executions: many(automation_pending_executions),
	flow_runs: many(flow_runs),
	waba_onboarding_requests: many(waba_onboarding_requests),
	profiles: many(profiles),
	phone_lines: many(phone_lines),
	instagram_configs: many(instagram_config),
	instagram_contacts: many(instagram_contacts),
	instagram_conversations: many(instagram_conversations),
	instagram_messages: many(instagram_messages),
	whatsapp_groups: many(whatsapp_groups),
	whatsapp_group_participants: many(whatsapp_group_participants),
	whatsapp_group_join_requests: many(whatsapp_group_join_requests),
	recording_destinations: many(recording_destinations),
	line_payment_links: many(line_payment_links),
	flows: many(flows),
	automation_logs: many(automation_logs),
	api_keys: many(api_keys),
	member_presences: many(member_presence),
	notifications: many(notifications),
	webhook_endpoints: many(webhook_endpoints),
	linkedin_configs: many(linkedin_config),
	linkedin_comments: many(linkedin_comments),
	linkedin_posts: many(linkedin_posts),
	linkedin_post_notes: many(linkedin_post_notes),
	linkedin_metrics_dailies: many(linkedin_metrics_daily),
	linkedin_post_metrics: many(linkedin_post_metrics),
	voice_calls: many(voice_calls),
	tags: many(tags),
	custom_fields: many(custom_fields),
	pipelines: many(pipelines),
	ai_knowledge_documents: many(ai_knowledge_documents),
	ai_knowledge_chunks: many(ai_knowledge_chunks),
	ai_usage_logs: many(ai_usage_log),
	contacts: many(contacts),
	contact_notes: many(contact_notes),
	deals: many(deals),
	broadcasts: many(broadcasts),
	automations: many(automations),
	usersInAuth: one(usersInAuth, {
		fields: [accounts.owner_user_id],
		references: [usersInAuth.id]
	}),
	quick_replies: many(quick_replies),
	organization_roles: many(organization_roles),
	audit_logs: many(audit_log),
	whatsapp_configs: many(whatsapp_config),
	platform_org_sessions: many(platform_org_session),
	account_invitations: many(account_invitations),
	account_members: many(account_members),
}));

export const contactsRelations = relations(contacts, ({one, many}) => ({
	conversations: many(conversations),
	conversation_sticky_routes: many(conversation_sticky_routes),
	automation_pending_executions: many(automation_pending_executions),
	flow_runs: many(flow_runs),
	whatsapp_group_participants: many(whatsapp_group_participants),
	automation_logs: many(automation_logs),
	notifications: many(notifications),
	voice_calls: many(voice_calls),
	account: one(accounts, {
		fields: [contacts.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [contacts.user_id],
		references: [usersInAuth.id]
	}),
	whatsapp_config: one(whatsapp_config, {
		fields: [contacts.whatsapp_config_id],
		references: [whatsapp_config.id]
	}),
	contact_notes: many(contact_notes),
	contact_tags: many(contact_tags),
	contact_custom_values: many(contact_custom_values),
	deals: many(deals),
	broadcast_recipients: many(broadcast_recipients),
}));

export const whatsapp_groupsRelations = relations(whatsapp_groups, ({one, many}) => ({
	conversations: many(conversations),
	account: one(accounts, {
		fields: [whatsapp_groups.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [whatsapp_groups.created_by_user_id],
		references: [usersInAuth.id]
	}),
	whatsapp_config: one(whatsapp_config, {
		fields: [whatsapp_groups.whatsapp_config_id],
		references: [whatsapp_config.id]
	}),
	whatsapp_group_participants: many(whatsapp_group_participants),
	whatsapp_group_join_requests: many(whatsapp_group_join_requests),
}));

export const usersInAuthRelations = relations(usersInAuth, ({many}) => ({
	conversations: many(conversations),
	messages: many(messages),
	conversation_sticky_routes: many(conversation_sticky_routes),
	message_templates: many(message_templates),
	ai_configs_created_by: many(ai_configs, {
		relationName: "ai_configs_created_by_usersInAuth_id"
	}),
	ai_configs_handoff_agent_id: many(ai_configs, {
		relationName: "ai_configs_handoff_agent_id_usersInAuth_id"
	}),
	automation_pending_executions: many(automation_pending_executions),
	flow_runs: many(flow_runs),
	waba_onboarding_requests: many(waba_onboarding_requests),
	profiles: many(profiles),
	instagram_configs: many(instagram_config),
	instagram_conversations: many(instagram_conversations),
	instagram_messages: many(instagram_messages),
	whatsapp_groups: many(whatsapp_groups),
	recording_destinations: many(recording_destinations),
	line_payment_links: many(line_payment_links),
	flows: many(flows),
	automation_logs: many(automation_logs),
	api_keys: many(api_keys),
	member_presences: many(member_presence),
	notifications_actor_user_id: many(notifications, {
		relationName: "notifications_actor_user_id_usersInAuth_id"
	}),
	notifications_user_id: many(notifications, {
		relationName: "notifications_user_id_usersInAuth_id"
	}),
	webhook_endpoints: many(webhook_endpoints),
	linkedin_configs: many(linkedin_config),
	linkedin_posts_assigned_to_user_id: many(linkedin_posts, {
		relationName: "linkedin_posts_assigned_to_user_id_usersInAuth_id"
	}),
	linkedin_posts_created_by_user_id: many(linkedin_posts, {
		relationName: "linkedin_posts_created_by_user_id_usersInAuth_id"
	}),
	linkedin_post_notes: many(linkedin_post_notes),
	voice_calls_answered_by_user_id: many(voice_calls, {
		relationName: "voice_calls_answered_by_user_id_usersInAuth_id"
	}),
	voice_calls_initiated_by_user_id: many(voice_calls, {
		relationName: "voice_calls_initiated_by_user_id_usersInAuth_id"
	}),
	voice_calls_recorded_by_user_id: many(voice_calls, {
		relationName: "voice_calls_recorded_by_user_id_usersInAuth_id"
	}),
	platform_owners: many(platform_owner),
	tags: many(tags),
	custom_fields: many(custom_fields),
	pipelines: many(pipelines),
	ai_knowledge_documents: many(ai_knowledge_documents),
	contacts: many(contacts),
	contact_notes: many(contact_notes),
	deals: many(deals),
	broadcasts: many(broadcasts),
	automations: many(automations),
	accounts: many(accounts),
	quick_replies: many(quick_replies),
	organization_roles: many(organization_roles),
	whatsapp_configs: many(whatsapp_config),
	platform_org_sessions: many(platform_org_session),
	account_invitations_accepted_by_user_id: many(account_invitations, {
		relationName: "account_invitations_accepted_by_user_id_usersInAuth_id"
	}),
	account_invitations_created_by_user_id: many(account_invitations, {
		relationName: "account_invitations_created_by_user_id_usersInAuth_id"
	}),
	platform_permission_grants: many(platform_permission_grants),
	account_members_invited_by: many(account_members, {
		relationName: "account_members_invited_by_usersInAuth_id"
	}),
	account_members_user_id: many(account_members, {
		relationName: "account_members_user_id_usersInAuth_id"
	}),
}));

export const whatsapp_configRelations = relations(whatsapp_config, ({one, many}) => ({
	conversations: many(conversations),
	conversation_sticky_routes: many(conversation_sticky_routes),
	message_templates: many(message_templates),
	whatsapp_groups: many(whatsapp_groups),
	line_payment_links: many(line_payment_links),
	voice_calls: many(voice_calls),
	contacts: many(contacts),
	broadcasts: many(broadcasts),
	account: one(accounts, {
		fields: [whatsapp_config.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [whatsapp_config.user_id],
		references: [usersInAuth.id]
	}),
}));

export const messagesRelations = relations(messages, ({one, many}) => ({
	account: one(accounts, {
		fields: [messages.admin_document_account_id],
		references: [accounts.id]
	}),
	broadcast: one(broadcasts, {
		fields: [messages.broadcast_id],
		references: [broadcasts.id]
	}),
	conversation: one(conversations, {
		fields: [messages.conversation_id],
		references: [conversations.id]
	}),
	message: one(messages, {
		fields: [messages.reply_to_message_id],
		references: [messages.id],
		relationName: "messages_reply_to_message_id_messages_id"
	}),
	messages: many(messages, {
		relationName: "messages_reply_to_message_id_messages_id"
	}),
	usersInAuth: one(usersInAuth, {
		fields: [messages.sent_by_user_id],
		references: [usersInAuth.id]
	}),
	conversation_sticky_routes: many(conversation_sticky_routes),
	flow_runs: many(flow_runs),
	message_reactions: many(message_reactions),
}));

export const broadcastsRelations = relations(broadcasts, ({one, many}) => ({
	messages: many(messages),
	conversation_sticky_routes: many(conversation_sticky_routes),
	account: one(accounts, {
		fields: [broadcasts.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [broadcasts.user_id],
		references: [usersInAuth.id]
	}),
	whatsapp_config: one(whatsapp_config, {
		fields: [broadcasts.whatsapp_config_id],
		references: [whatsapp_config.id]
	}),
	broadcast_recipients: many(broadcast_recipients),
}));

export const conversation_sticky_routesRelations = relations(conversation_sticky_routes, ({one}) => ({
	account: one(accounts, {
		fields: [conversation_sticky_routes.account_id],
		references: [accounts.id]
	}),
	contact: one(contacts, {
		fields: [conversation_sticky_routes.contact_id],
		references: [contacts.id]
	}),
	conversation: one(conversations, {
		fields: [conversation_sticky_routes.conversation_id],
		references: [conversations.id]
	}),
	broadcast: one(broadcasts, {
		fields: [conversation_sticky_routes.source_broadcast_id],
		references: [broadcasts.id]
	}),
	message: one(messages, {
		fields: [conversation_sticky_routes.source_message_id],
		references: [messages.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [conversation_sticky_routes.user_id],
		references: [usersInAuth.id]
	}),
	whatsapp_config: one(whatsapp_config, {
		fields: [conversation_sticky_routes.whatsapp_config_id],
		references: [whatsapp_config.id]
	}),
}));

export const instagram_mediaRelations = relations(instagram_media, ({one, many}) => ({
	account: one(accounts, {
		fields: [instagram_media.account_id],
		references: [accounts.id]
	}),
	instagram_config: one(instagram_config, {
		fields: [instagram_media.instagram_config_id],
		references: [instagram_config.id]
	}),
	instagram_comments: many(instagram_comments),
}));

export const instagram_configRelations = relations(instagram_config, ({one, many}) => ({
	instagram_medias: many(instagram_media),
	instagram_comments: many(instagram_comments),
	account: one(accounts, {
		fields: [instagram_config.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [instagram_config.user_id],
		references: [usersInAuth.id]
	}),
	instagram_conversations: many(instagram_conversations),
}));

export const instagram_commentsRelations = relations(instagram_comments, ({one}) => ({
	account: one(accounts, {
		fields: [instagram_comments.account_id],
		references: [accounts.id]
	}),
	instagram_config: one(instagram_config, {
		fields: [instagram_comments.instagram_config_id],
		references: [instagram_config.id]
	}),
	instagram_media: one(instagram_media, {
		fields: [instagram_comments.media_id],
		references: [instagram_media.id]
	}),
}));

export const message_templatesRelations = relations(message_templates, ({one}) => ({
	account: one(accounts, {
		fields: [message_templates.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [message_templates.user_id],
		references: [usersInAuth.id]
	}),
	whatsapp_config: one(whatsapp_config, {
		fields: [message_templates.whatsapp_config_id],
		references: [whatsapp_config.id]
	}),
}));

export const ai_configsRelations = relations(ai_configs, ({one}) => ({
	account: one(accounts, {
		fields: [ai_configs.account_id],
		references: [accounts.id]
	}),
	usersInAuth_created_by: one(usersInAuth, {
		fields: [ai_configs.created_by],
		references: [usersInAuth.id],
		relationName: "ai_configs_created_by_usersInAuth_id"
	}),
	usersInAuth_handoff_agent_id: one(usersInAuth, {
		fields: [ai_configs.handoff_agent_id],
		references: [usersInAuth.id],
		relationName: "ai_configs_handoff_agent_id_usersInAuth_id"
	}),
}));

export const automation_pending_executionsRelations = relations(automation_pending_executions, ({one}) => ({
	account: one(accounts, {
		fields: [automation_pending_executions.account_id],
		references: [accounts.id]
	}),
	automation: one(automations, {
		fields: [automation_pending_executions.automation_id],
		references: [automations.id]
	}),
	contact: one(contacts, {
		fields: [automation_pending_executions.contact_id],
		references: [contacts.id]
	}),
	automation_log: one(automation_logs, {
		fields: [automation_pending_executions.log_id],
		references: [automation_logs.id]
	}),
	automation_step: one(automation_steps, {
		fields: [automation_pending_executions.parent_step_id],
		references: [automation_steps.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [automation_pending_executions.user_id],
		references: [usersInAuth.id]
	}),
}));

export const automationsRelations = relations(automations, ({one, many}) => ({
	automation_pending_executions: many(automation_pending_executions),
	automation_logs: many(automation_logs),
	account: one(accounts, {
		fields: [automations.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [automations.user_id],
		references: [usersInAuth.id]
	}),
	automation_steps: many(automation_steps),
}));

export const automation_logsRelations = relations(automation_logs, ({one, many}) => ({
	automation_pending_executions: many(automation_pending_executions),
	account: one(accounts, {
		fields: [automation_logs.account_id],
		references: [accounts.id]
	}),
	automation: one(automations, {
		fields: [automation_logs.automation_id],
		references: [automations.id]
	}),
	contact: one(contacts, {
		fields: [automation_logs.contact_id],
		references: [contacts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [automation_logs.user_id],
		references: [usersInAuth.id]
	}),
}));

export const automation_stepsRelations = relations(automation_steps, ({one, many}) => ({
	automation_pending_executions: many(automation_pending_executions),
	automation: one(automations, {
		fields: [automation_steps.automation_id],
		references: [automations.id]
	}),
	automation_step: one(automation_steps, {
		fields: [automation_steps.parent_step_id],
		references: [automation_steps.id],
		relationName: "automation_steps_parent_step_id_automation_steps_id"
	}),
	automation_steps: many(automation_steps, {
		relationName: "automation_steps_parent_step_id_automation_steps_id"
	}),
}));

export const flow_runsRelations = relations(flow_runs, ({one, many}) => ({
	account: one(accounts, {
		fields: [flow_runs.account_id],
		references: [accounts.id]
	}),
	contact: one(contacts, {
		fields: [flow_runs.contact_id],
		references: [contacts.id]
	}),
	conversation: one(conversations, {
		fields: [flow_runs.conversation_id],
		references: [conversations.id]
	}),
	flow: one(flows, {
		fields: [flow_runs.flow_id],
		references: [flows.id]
	}),
	message: one(messages, {
		fields: [flow_runs.last_prompt_message_id],
		references: [messages.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [flow_runs.user_id],
		references: [usersInAuth.id]
	}),
	flow_run_events: many(flow_run_events),
}));

export const flowsRelations = relations(flows, ({one, many}) => ({
	flow_runs: many(flow_runs),
	account: one(accounts, {
		fields: [flows.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [flows.user_id],
		references: [usersInAuth.id]
	}),
	flow_nodes: many(flow_nodes),
}));

export const flow_run_eventsRelations = relations(flow_run_events, ({one}) => ({
	flow_run: one(flow_runs, {
		fields: [flow_run_events.flow_run_id],
		references: [flow_runs.id]
	}),
}));

export const waba_onboarding_requestsRelations = relations(waba_onboarding_requests, ({one}) => ({
	account: one(accounts, {
		fields: [waba_onboarding_requests.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [waba_onboarding_requests.created_by],
		references: [usersInAuth.id]
	}),
}));

export const profilesRelations = relations(profiles, ({one, many}) => ({
	account: one(accounts, {
		fields: [profiles.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [profiles.user_id],
		references: [usersInAuth.id]
	}),
	deals: many(deals),
}));

export const phone_linesRelations = relations(phone_lines, ({one, many}) => ({
	account: one(accounts, {
		fields: [phone_lines.account_id],
		references: [accounts.id]
	}),
	voice_calls: many(voice_calls),
}));

export const instagram_contactsRelations = relations(instagram_contacts, ({one, many}) => ({
	account: one(accounts, {
		fields: [instagram_contacts.account_id],
		references: [accounts.id]
	}),
	instagram_conversations: many(instagram_conversations),
}));

export const instagram_conversationsRelations = relations(instagram_conversations, ({one, many}) => ({
	account: one(accounts, {
		fields: [instagram_conversations.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [instagram_conversations.assigned_to],
		references: [usersInAuth.id]
	}),
	instagram_contact: one(instagram_contacts, {
		fields: [instagram_conversations.contact_id],
		references: [instagram_contacts.id]
	}),
	instagram_config: one(instagram_config, {
		fields: [instagram_conversations.instagram_config_id],
		references: [instagram_config.id]
	}),
	instagram_messages: many(instagram_messages),
}));

export const instagram_messagesRelations = relations(instagram_messages, ({one}) => ({
	account: one(accounts, {
		fields: [instagram_messages.account_id],
		references: [accounts.id]
	}),
	instagram_conversation: one(instagram_conversations, {
		fields: [instagram_messages.conversation_id],
		references: [instagram_conversations.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [instagram_messages.sent_by_user_id],
		references: [usersInAuth.id]
	}),
}));

export const whatsapp_group_participantsRelations = relations(whatsapp_group_participants, ({one}) => ({
	account: one(accounts, {
		fields: [whatsapp_group_participants.account_id],
		references: [accounts.id]
	}),
	contact: one(contacts, {
		fields: [whatsapp_group_participants.contact_id],
		references: [contacts.id]
	}),
	whatsapp_group: one(whatsapp_groups, {
		fields: [whatsapp_group_participants.group_id],
		references: [whatsapp_groups.id]
	}),
}));

export const whatsapp_group_join_requestsRelations = relations(whatsapp_group_join_requests, ({one}) => ({
	account: one(accounts, {
		fields: [whatsapp_group_join_requests.account_id],
		references: [accounts.id]
	}),
	whatsapp_group: one(whatsapp_groups, {
		fields: [whatsapp_group_join_requests.group_id],
		references: [whatsapp_groups.id]
	}),
}));

export const recording_destinationsRelations = relations(recording_destinations, ({one}) => ({
	account: one(accounts, {
		fields: [recording_destinations.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [recording_destinations.connected_by_user_id],
		references: [usersInAuth.id]
	}),
}));

export const line_payment_linksRelations = relations(line_payment_links, ({one}) => ({
	account: one(accounts, {
		fields: [line_payment_links.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [line_payment_links.created_by_user_id],
		references: [usersInAuth.id]
	}),
	whatsapp_config: one(whatsapp_config, {
		fields: [line_payment_links.whatsapp_config_id],
		references: [whatsapp_config.id]
	}),
}));

export const flow_nodesRelations = relations(flow_nodes, ({one}) => ({
	flow: one(flows, {
		fields: [flow_nodes.flow_id],
		references: [flows.id]
	}),
}));

export const api_keysRelations = relations(api_keys, ({one}) => ({
	account: one(accounts, {
		fields: [api_keys.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [api_keys.created_by],
		references: [usersInAuth.id]
	}),
}));

export const member_presenceRelations = relations(member_presence, ({one}) => ({
	account: one(accounts, {
		fields: [member_presence.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [member_presence.user_id],
		references: [usersInAuth.id]
	}),
}));

export const notificationsRelations = relations(notifications, ({one}) => ({
	account: one(accounts, {
		fields: [notifications.account_id],
		references: [accounts.id]
	}),
	usersInAuth_actor_user_id: one(usersInAuth, {
		fields: [notifications.actor_user_id],
		references: [usersInAuth.id],
		relationName: "notifications_actor_user_id_usersInAuth_id"
	}),
	contact: one(contacts, {
		fields: [notifications.contact_id],
		references: [contacts.id]
	}),
	conversation: one(conversations, {
		fields: [notifications.conversation_id],
		references: [conversations.id]
	}),
	usersInAuth_user_id: one(usersInAuth, {
		fields: [notifications.user_id],
		references: [usersInAuth.id],
		relationName: "notifications_user_id_usersInAuth_id"
	}),
}));

export const webhook_endpointsRelations = relations(webhook_endpoints, ({one}) => ({
	account: one(accounts, {
		fields: [webhook_endpoints.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [webhook_endpoints.created_by],
		references: [usersInAuth.id]
	}),
}));

export const message_reactionsRelations = relations(message_reactions, ({one}) => ({
	conversation: one(conversations, {
		fields: [message_reactions.conversation_id],
		references: [conversations.id]
	}),
	message: one(messages, {
		fields: [message_reactions.message_id],
		references: [messages.id]
	}),
}));

export const linkedin_configRelations = relations(linkedin_config, ({one, many}) => ({
	account: one(accounts, {
		fields: [linkedin_config.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [linkedin_config.connected_by_user_id],
		references: [usersInAuth.id]
	}),
	linkedin_comments: many(linkedin_comments),
	linkedin_posts: many(linkedin_posts),
	linkedin_metrics_dailies: many(linkedin_metrics_daily),
	linkedin_post_metrics: many(linkedin_post_metrics),
}));

export const linkedin_commentsRelations = relations(linkedin_comments, ({one}) => ({
	account: one(accounts, {
		fields: [linkedin_comments.account_id],
		references: [accounts.id]
	}),
	linkedin_config: one(linkedin_config, {
		fields: [linkedin_comments.linkedin_config_id],
		references: [linkedin_config.id]
	}),
	linkedin_post: one(linkedin_posts, {
		fields: [linkedin_comments.post_id],
		references: [linkedin_posts.id]
	}),
}));

export const linkedin_postsRelations = relations(linkedin_posts, ({one, many}) => ({
	linkedin_comments: many(linkedin_comments),
	account: one(accounts, {
		fields: [linkedin_posts.account_id],
		references: [accounts.id]
	}),
	usersInAuth_assigned_to_user_id: one(usersInAuth, {
		fields: [linkedin_posts.assigned_to_user_id],
		references: [usersInAuth.id],
		relationName: "linkedin_posts_assigned_to_user_id_usersInAuth_id"
	}),
	usersInAuth_created_by_user_id: one(usersInAuth, {
		fields: [linkedin_posts.created_by_user_id],
		references: [usersInAuth.id],
		relationName: "linkedin_posts_created_by_user_id_usersInAuth_id"
	}),
	linkedin_config: one(linkedin_config, {
		fields: [linkedin_posts.linkedin_config_id],
		references: [linkedin_config.id]
	}),
	linkedin_post_notes: many(linkedin_post_notes),
	linkedin_post_metrics: many(linkedin_post_metrics),
}));

export const linkedin_post_notesRelations = relations(linkedin_post_notes, ({one}) => ({
	account: one(accounts, {
		fields: [linkedin_post_notes.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [linkedin_post_notes.author_user_id],
		references: [usersInAuth.id]
	}),
	linkedin_post: one(linkedin_posts, {
		fields: [linkedin_post_notes.post_id],
		references: [linkedin_posts.id]
	}),
}));

export const linkedin_metrics_dailyRelations = relations(linkedin_metrics_daily, ({one}) => ({
	account: one(accounts, {
		fields: [linkedin_metrics_daily.account_id],
		references: [accounts.id]
	}),
	linkedin_config: one(linkedin_config, {
		fields: [linkedin_metrics_daily.linkedin_config_id],
		references: [linkedin_config.id]
	}),
}));

export const linkedin_post_metricsRelations = relations(linkedin_post_metrics, ({one}) => ({
	account: one(accounts, {
		fields: [linkedin_post_metrics.account_id],
		references: [accounts.id]
	}),
	linkedin_config: one(linkedin_config, {
		fields: [linkedin_post_metrics.linkedin_config_id],
		references: [linkedin_config.id]
	}),
	linkedin_post: one(linkedin_posts, {
		fields: [linkedin_post_metrics.post_id],
		references: [linkedin_posts.id]
	}),
}));

export const voice_callsRelations = relations(voice_calls, ({one}) => ({
	account: one(accounts, {
		fields: [voice_calls.account_id],
		references: [accounts.id]
	}),
	usersInAuth_answered_by_user_id: one(usersInAuth, {
		fields: [voice_calls.answered_by_user_id],
		references: [usersInAuth.id],
		relationName: "voice_calls_answered_by_user_id_usersInAuth_id"
	}),
	contact: one(contacts, {
		fields: [voice_calls.contact_id],
		references: [contacts.id]
	}),
	conversation: one(conversations, {
		fields: [voice_calls.conversation_id],
		references: [conversations.id]
	}),
	usersInAuth_initiated_by_user_id: one(usersInAuth, {
		fields: [voice_calls.initiated_by_user_id],
		references: [usersInAuth.id],
		relationName: "voice_calls_initiated_by_user_id_usersInAuth_id"
	}),
	phone_line: one(phone_lines, {
		fields: [voice_calls.phone_line_id],
		references: [phone_lines.id]
	}),
	usersInAuth_recorded_by_user_id: one(usersInAuth, {
		fields: [voice_calls.recorded_by_user_id],
		references: [usersInAuth.id],
		relationName: "voice_calls_recorded_by_user_id_usersInAuth_id"
	}),
	whatsapp_config: one(whatsapp_config, {
		fields: [voice_calls.whatsapp_config_id],
		references: [whatsapp_config.id]
	}),
}));

export const platform_ownerRelations = relations(platform_owner, ({one}) => ({
	usersInAuth: one(usersInAuth, {
		fields: [platform_owner.user_id],
		references: [usersInAuth.id]
	}),
}));

export const tagsRelations = relations(tags, ({one, many}) => ({
	account: one(accounts, {
		fields: [tags.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [tags.user_id],
		references: [usersInAuth.id]
	}),
	contact_tags: many(contact_tags),
}));

export const custom_fieldsRelations = relations(custom_fields, ({one, many}) => ({
	account: one(accounts, {
		fields: [custom_fields.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [custom_fields.user_id],
		references: [usersInAuth.id]
	}),
	contact_custom_values: many(contact_custom_values),
}));

export const pipelinesRelations = relations(pipelines, ({one, many}) => ({
	account: one(accounts, {
		fields: [pipelines.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [pipelines.user_id],
		references: [usersInAuth.id]
	}),
	pipeline_stages: many(pipeline_stages),
	deals: many(deals),
}));

export const pipeline_stagesRelations = relations(pipeline_stages, ({one, many}) => ({
	pipeline: one(pipelines, {
		fields: [pipeline_stages.pipeline_id],
		references: [pipelines.id]
	}),
	deals: many(deals),
}));

export const ai_knowledge_documentsRelations = relations(ai_knowledge_documents, ({one, many}) => ({
	account: one(accounts, {
		fields: [ai_knowledge_documents.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [ai_knowledge_documents.created_by],
		references: [usersInAuth.id]
	}),
	ai_knowledge_chunks: many(ai_knowledge_chunks),
}));

export const ai_knowledge_chunksRelations = relations(ai_knowledge_chunks, ({one}) => ({
	account: one(accounts, {
		fields: [ai_knowledge_chunks.account_id],
		references: [accounts.id]
	}),
	ai_knowledge_document: one(ai_knowledge_documents, {
		fields: [ai_knowledge_chunks.document_id],
		references: [ai_knowledge_documents.id]
	}),
}));

export const ai_usage_logRelations = relations(ai_usage_log, ({one}) => ({
	account: one(accounts, {
		fields: [ai_usage_log.account_id],
		references: [accounts.id]
	}),
	conversation: one(conversations, {
		fields: [ai_usage_log.conversation_id],
		references: [conversations.id]
	}),
}));

export const contact_notesRelations = relations(contact_notes, ({one}) => ({
	account: one(accounts, {
		fields: [contact_notes.account_id],
		references: [accounts.id]
	}),
	contact: one(contacts, {
		fields: [contact_notes.contact_id],
		references: [contacts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [contact_notes.user_id],
		references: [usersInAuth.id]
	}),
}));

export const contact_tagsRelations = relations(contact_tags, ({one}) => ({
	contact: one(contacts, {
		fields: [contact_tags.contact_id],
		references: [contacts.id]
	}),
	tag: one(tags, {
		fields: [contact_tags.tag_id],
		references: [tags.id]
	}),
}));

export const contact_custom_valuesRelations = relations(contact_custom_values, ({one}) => ({
	contact: one(contacts, {
		fields: [contact_custom_values.contact_id],
		references: [contacts.id]
	}),
	custom_field: one(custom_fields, {
		fields: [contact_custom_values.custom_field_id],
		references: [custom_fields.id]
	}),
}));

export const dealsRelations = relations(deals, ({one}) => ({
	account: one(accounts, {
		fields: [deals.account_id],
		references: [accounts.id]
	}),
	profile: one(profiles, {
		fields: [deals.assigned_to],
		references: [profiles.id]
	}),
	contact: one(contacts, {
		fields: [deals.contact_id],
		references: [contacts.id]
	}),
	conversation: one(conversations, {
		fields: [deals.conversation_id],
		references: [conversations.id]
	}),
	pipeline: one(pipelines, {
		fields: [deals.pipeline_id],
		references: [pipelines.id]
	}),
	pipeline_stage: one(pipeline_stages, {
		fields: [deals.stage_id],
		references: [pipeline_stages.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [deals.user_id],
		references: [usersInAuth.id]
	}),
}));

export const broadcast_recipientsRelations = relations(broadcast_recipients, ({one}) => ({
	broadcast: one(broadcasts, {
		fields: [broadcast_recipients.broadcast_id],
		references: [broadcasts.id]
	}),
	contact: one(contacts, {
		fields: [broadcast_recipients.contact_id],
		references: [contacts.id]
	}),
}));

export const quick_repliesRelations = relations(quick_replies, ({one}) => ({
	account: one(accounts, {
		fields: [quick_replies.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [quick_replies.user_id],
		references: [usersInAuth.id]
	}),
}));

export const organization_rolesRelations = relations(organization_roles, ({one, many}) => ({
	account: one(accounts, {
		fields: [organization_roles.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [organization_roles.created_by],
		references: [usersInAuth.id]
	}),
	account_invitations: many(account_invitations),
	role_permissions: many(role_permissions),
	account_members: many(account_members),
}));

export const audit_logRelations = relations(audit_log, ({one}) => ({
	account: one(accounts, {
		fields: [audit_log.account_id],
		references: [accounts.id]
	}),
}));

export const platform_org_sessionRelations = relations(platform_org_session, ({one}) => ({
	account: one(accounts, {
		fields: [platform_org_session.account_id],
		references: [accounts.id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [platform_org_session.user_id],
		references: [usersInAuth.id]
	}),
}));

export const account_invitationsRelations = relations(account_invitations, ({one, many}) => ({
	usersInAuth_accepted_by_user_id: one(usersInAuth, {
		fields: [account_invitations.accepted_by_user_id],
		references: [usersInAuth.id],
		relationName: "account_invitations_accepted_by_user_id_usersInAuth_id"
	}),
	account: one(accounts, {
		fields: [account_invitations.account_id],
		references: [accounts.id]
	}),
	usersInAuth_created_by_user_id: one(usersInAuth, {
		fields: [account_invitations.created_by_user_id],
		references: [usersInAuth.id],
		relationName: "account_invitations_created_by_user_id_usersInAuth_id"
	}),
	organization_role: one(organization_roles, {
		fields: [account_invitations.role_id],
		references: [organization_roles.id]
	}),
	invitation_line_grants: many(invitation_line_grants),
}));

export const role_permissionsRelations = relations(role_permissions, ({one}) => ({
	permission: one(permissions, {
		fields: [role_permissions.permission_key],
		references: [permissions.key]
	}),
	organization_role: one(organization_roles, {
		fields: [role_permissions.role_id],
		references: [organization_roles.id]
	}),
}));

export const permissionsRelations = relations(permissions, ({many}) => ({
	role_permissions: many(role_permissions),
	member_permission_overrides: many(member_permission_overrides),
	platform_permission_grants: many(platform_permission_grants),
}));

export const member_line_grantsRelations = relations(member_line_grants, ({one}) => ({
	account_member: one(account_members, {
		fields: [member_line_grants.account_id],
		references: [account_members.account_id]
	}),
}));

export const account_membersRelations = relations(account_members, ({one, many}) => ({
	member_line_grants: many(member_line_grants),
	member_permission_overrides: many(member_permission_overrides),
	platform_permission_grants: many(platform_permission_grants),
	account: one(accounts, {
		fields: [account_members.account_id],
		references: [accounts.id]
	}),
	usersInAuth_invited_by: one(usersInAuth, {
		fields: [account_members.invited_by],
		references: [usersInAuth.id],
		relationName: "account_members_invited_by_usersInAuth_id"
	}),
	organization_role: one(organization_roles, {
		fields: [account_members.role_id],
		references: [organization_roles.id]
	}),
	usersInAuth_user_id: one(usersInAuth, {
		fields: [account_members.user_id],
		references: [usersInAuth.id],
		relationName: "account_members_user_id_usersInAuth_id"
	}),
}));

export const invitation_line_grantsRelations = relations(invitation_line_grants, ({one}) => ({
	account_invitation: one(account_invitations, {
		fields: [invitation_line_grants.account_id],
		references: [account_invitations.id]
	}),
}));

export const member_permission_overridesRelations = relations(member_permission_overrides, ({one}) => ({
	account_member: one(account_members, {
		fields: [member_permission_overrides.account_id],
		references: [account_members.account_id]
	}),
	permission: one(permissions, {
		fields: [member_permission_overrides.permission_key],
		references: [permissions.key]
	}),
}));

export const platform_permission_grantsRelations = relations(platform_permission_grants, ({one}) => ({
	account_member: one(account_members, {
		fields: [platform_permission_grants.account_id],
		references: [account_members.account_id]
	}),
	usersInAuth: one(usersInAuth, {
		fields: [platform_permission_grants.granted_by],
		references: [usersInAuth.id]
	}),
	permission: one(permissions, {
		fields: [platform_permission_grants.permission_key],
		references: [permissions.key]
	}),
}));