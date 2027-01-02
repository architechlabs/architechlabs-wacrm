import { pgTable, index, uniqueIndex, foreignKey, pgPolicy, check, uuid, text, timestamp, integer, boolean, jsonb, unique, date, doublePrecision, bigint, vector, numeric, primaryKey, pgEnum, smallint } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { authUsers as users } from "drizzle-orm/supabase"
export { users as usersInAuth }
import { tsvector } from "../lib/db/custom-types"

export const account_role_enum = pgEnum("account_role_enum", ['owner', 'admin', 'agent', 'viewer'])


export const conversations = pgTable("conversations", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	user_id: uuid().notNull(),
	contact_id: uuid(),
	status: text().default('open').notNull(),
	assigned_agent_id: uuid(),
	last_message_text: text(),
	last_message_at: timestamp({ withTimezone: true, mode: 'string' }),
	unread_count: integer().default(0),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	account_id: uuid().notNull(),
	ai_autoreply_disabled: boolean().default(false).notNull(),
	ai_reply_count: integer().default(0).notNull(),
	ai_handoff_summary: text(),
	whatsapp_config_id: uuid(),
	group_id: uuid(),
	department_id: uuid(),
}, (table) => [
	index("idx_conversations_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	uniqueIndex("idx_conversations_account_contact_unassigned").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), table.contact_id.asc().nullsLast().op("uuid_ops")).where(sql`(whatsapp_config_id IS NULL)`),
	uniqueIndex("idx_conversations_account_line_contact").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), table.whatsapp_config_id.asc().nullsLast().op("uuid_ops"), table.contact_id.asc().nullsLast().op("uuid_ops")).where(sql`(whatsapp_config_id IS NOT NULL)`),
	index("idx_conversations_account_recency").using("btree", table.account_id.asc().nullsLast().op("timestamptz_ops"), table.last_message_at.desc().nullsLast().op("timestamptz_ops"), table.id.desc().nullsFirst().op("uuid_ops")),
	index("idx_conversations_contact_id").using("btree", table.contact_id.asc().nullsLast().op("uuid_ops")),
	index("idx_conversations_group_id").using("btree", table.group_id.asc().nullsLast().op("uuid_ops")).where(sql`(group_id IS NOT NULL)`),
	uniqueIndex("idx_conversations_unique_group").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), table.whatsapp_config_id.asc().nullsLast().op("uuid_ops"), table.group_id.asc().nullsLast().op("uuid_ops")).where(sql`(group_id IS NOT NULL)`),
	index("idx_conversations_user_id").using("btree", table.user_id.asc().nullsLast().op("uuid_ops")),
	index("idx_conversations_whatsapp_config").using("btree", table.whatsapp_config_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "conversations_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.contact_id],
			foreignColumns: [contacts.id],
			name: "conversations_contact_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.group_id],
			foreignColumns: [whatsapp_groups.id],
			name: "conversations_group_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "conversations_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.whatsapp_config_id],
			foreignColumns: [whatsapp_config.id],
			name: "conversations_whatsapp_config_id_fkey"
		}).onDelete("restrict"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`(has_permission(account_id, 'inbox.manage'::text) AND can_access_line(account_id, whatsapp_config_id))` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("conversations_contact_or_group_xor", sql`(contact_id IS NOT NULL) <> (group_id IS NOT NULL)`),
	check("conversations_status_check", sql`status = ANY (ARRAY['open'::text, 'pending'::text, 'closed'::text])`),
]);

export const messages = pgTable("messages", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	conversation_id: uuid().notNull(),
	sender_type: text().notNull(),
	sender_id: uuid(),
	content_type: text().default('text').notNull(),
	content_text: text(),
	media_url: text(),
	template_name: text(),
	message_id: text(),
	status: text().default('sent').notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	reply_to_message_id: uuid(),
	interactive_reply_id: text(),
	ai_generated: boolean().default(false).notNull(),
	interactive_payload: jsonb(),
	media_type: text(),
	client_request_id: uuid(),
	failure_code: integer(),
	failure_reason: text(),
	admin_document_account_id: uuid(),
	admin_document_key: text(),
	admin_document_fingerprint: text(),
	admin_document_metadata: jsonb(),
	admin_document_state: text(),
	admin_document_media_id: text(),
	admin_document_claim_id: uuid(),
	broadcast_id: uuid(),
	sent_by_user_id: uuid(),
	sender_wa_id: text(),
	sender_name: text(),
}, (table) => [
	uniqueIndex("idx_messages_admin_document_key").using("btree", table.admin_document_account_id.asc().nullsLast().op("text_ops"), table.admin_document_key.asc().nullsLast().op("uuid_ops")).where(sql`(admin_document_key IS NOT NULL)`),
	index("idx_messages_broadcast_id").using("btree", table.broadcast_id.asc().nullsLast().op("uuid_ops")).where(sql`(broadcast_id IS NOT NULL)`),
	index("idx_messages_conversation").using("btree", table.conversation_id.asc().nullsLast().op("uuid_ops")),
	uniqueIndex("idx_messages_conversation_client_request").using("btree", table.conversation_id.asc().nullsLast().op("uuid_ops"), table.client_request_id.asc().nullsLast().op("uuid_ops")).where(sql`(client_request_id IS NOT NULL)`),
	index("idx_messages_conversation_created_id").using("btree", table.conversation_id.asc().nullsLast().op("timestamptz_ops"), table.created_at.desc().nullsFirst().op("timestamptz_ops"), table.id.desc().nullsFirst().op("timestamptz_ops")),
	uniqueIndex("idx_messages_conversation_message_id").using("btree", table.conversation_id.asc().nullsLast().op("text_ops"), table.message_id.asc().nullsLast().op("uuid_ops")),
	index("idx_messages_conversation_recency").using("btree", table.conversation_id.asc().nullsLast().op("uuid_ops"), table.created_at.desc().nullsLast().op("uuid_ops"), table.id.desc().nullsFirst().op("timestamptz_ops")),
	index("idx_messages_message_id").using("btree", table.message_id.asc().nullsLast().op("text_ops")),
	index("idx_messages_reply_to").using("btree", table.reply_to_message_id.asc().nullsLast().op("uuid_ops")).where(sql`(reply_to_message_id IS NOT NULL)`),
	index("idx_messages_sent_by_user_id").using("btree", table.sent_by_user_id.asc().nullsLast().op("uuid_ops")).where(sql`(sent_by_user_id IS NOT NULL)`),
	foreignKey({
			columns: [table.admin_document_account_id],
			foreignColumns: [accounts.id],
			name: "messages_admin_document_account_id_fkey"
		}),
	foreignKey({
			columns: [table.broadcast_id],
			foreignColumns: [broadcasts.id],
			name: "messages_broadcast_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.conversation_id],
			foreignColumns: [conversations.id],
			name: "messages_conversation_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.reply_to_message_id],
			foreignColumns: [table.id],
			name: "messages_reply_to_message_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.sent_by_user_id],
			foreignColumns: [users.id],
			name: "messages_sent_by_user_id_fkey"
		}).onDelete("set null"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`(EXISTS ( SELECT 1
   FROM conversations c
  WHERE ((c.id = messages.conversation_id) AND has_permission(c.account_id, 'inbox.manage'::text) AND can_access_line(c.account_id, c.whatsapp_config_id))))` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("messages_admin_document_shape", sql`((admin_document_key IS NULL) AND (admin_document_account_id IS NULL) AND (admin_document_fingerprint IS NULL) AND (admin_document_metadata IS NULL) AND (admin_document_state IS NULL) AND (admin_document_media_id IS NULL) AND (admin_document_claim_id IS NULL)) OR COALESCE(((admin_document_account_id IS NOT NULL) AND (admin_document_key ~ '^[0-9a-f]{64}$'::text) AND (admin_document_fingerprint ~ '^[0-9a-f]{64}$'::text) AND (admin_document_state = ANY (ARRAY['reserved'::text, 'accepted'::text, 'unknown'::text])) AND (jsonb_typeof(admin_document_metadata) = 'object'::text) AND (admin_document_metadata ?& ARRAY['kind'::text, 'documentNumber'::text, 'revision'::text, 'recipient'::text, 'pdfSha256'::text, 'filename'::text, 'apiKeyId'::text, 'consentConfirmedAt'::text, 'metaTemplateId'::text, 'language'::text]) AND ((admin_document_metadata - ARRAY['kind'::text, 'documentNumber'::text, 'revision'::text, 'recipient'::text, 'pdfSha256'::text, 'filename'::text, 'apiKeyId'::text, 'consentConfirmedAt'::text, 'metaTemplateId'::text, 'language'::text]) = '{}'::jsonb) AND ((admin_document_metadata ->> 'kind'::text) = ANY (ARRAY['quotation'::text, 'proforma'::text, 'tax'::text])) AND ((length((admin_document_metadata ->> 'documentNumber'::text)) >= 1) AND (length((admin_document_metadata ->> 'documentNumber'::text)) <= 40)) AND ((admin_document_metadata ->> 'recipient'::text) ~ '^\+[1-9][0-9]{7,14}$'::text) AND ((admin_document_metadata ->> 'pdfSha256'::text) ~ '^[0-9a-f]{64}$'::text) AND ((admin_document_metadata ->> 'filename'::text) ~ '^[A-Za-z0-9._-]+\.pdf$'::text) AND (length((admin_document_metadata ->> 'consentConfirmedAt'::text)) > 0) AND ((admin_document_metadata ->> 'metaTemplateId'::text) ~ '^[0-9]{1,40}$'::text) AND ((admin_document_metadata ->> 'language'::text) ~ '^[a-z]{2}(_[A-Z]{2})?$'::text) AND ((admin_document_media_id IS NULL) OR (admin_document_media_id ~ '^[0-9]{1,40}$'::text)) AND ((admin_document_state <> 'accepted'::text) OR ((message_id IS NOT NULL) AND (length(message_id) > 0) AND (admin_document_media_id IS NOT NULL))) AND (content_type = 'template'::text) AND (sender_type = 'agent'::text) AND (media_type = 'application/pdf'::text) AND (media_url = (('/api/document-deliveries/'::text || (id)::text) || '/pdf'::text)) AND (client_request_id IS NULL)), false)`),
	check("messages_content_type_check", sql`content_type = ANY (ARRAY['text'::text, 'image'::text, 'document'::text, 'audio'::text, 'video'::text, 'location'::text, 'template'::text, 'interactive'::text, 'unsupported'::text, 'sticker'::text])`),
	check("messages_sender_type_check", sql`sender_type = ANY (ARRAY['customer'::text, 'agent'::text, 'bot'::text])`),
	check("messages_status_check", sql`status = ANY (ARRAY['sending'::text, 'sent'::text, 'delivered'::text, 'read'::text, 'failed'::text])`),
]);

export const conversation_sticky_routes = pgTable("conversation_sticky_routes", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	whatsapp_config_id: uuid().notNull(),
	contact_id: uuid().notNull(),
	conversation_id: uuid(),
	user_id: uuid().notNull(),
	source: text().notNull(),
	source_broadcast_id: uuid(),
	source_message_id: uuid(),
	expires_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	uniqueIndex("idx_sticky_routes_account_line_contact").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), table.whatsapp_config_id.asc().nullsLast().op("uuid_ops"), table.contact_id.asc().nullsLast().op("uuid_ops")),
	index("idx_sticky_routes_account_line_user").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), table.whatsapp_config_id.asc().nullsLast().op("uuid_ops"), table.user_id.asc().nullsLast().op("uuid_ops")),
	index("idx_sticky_routes_conversation").using("btree", table.conversation_id.asc().nullsLast().op("uuid_ops")).where(sql`(conversation_id IS NOT NULL)`),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "conversation_sticky_routes_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.contact_id],
			foreignColumns: [contacts.id],
			name: "conversation_sticky_routes_contact_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.conversation_id],
			foreignColumns: [conversations.id],
			name: "conversation_sticky_routes_conversation_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.source_broadcast_id],
			foreignColumns: [broadcasts.id],
			name: "conversation_sticky_routes_source_broadcast_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.source_message_id],
			foreignColumns: [messages.id],
			name: "conversation_sticky_routes_source_message_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "conversation_sticky_routes_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.whatsapp_config_id],
			foreignColumns: [whatsapp_config.id],
			name: "conversation_sticky_routes_whatsapp_config_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`(has_permission(account_id, 'inbox.manage'::text) AND can_access_line(account_id, whatsapp_config_id))` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("conversation_sticky_routes_source_check", sql`source = ANY (ARRAY['broadcast'::text, 'direct'::text, 'manual'::text, 'reply_context'::text])`),
]);

export const instagram_media = pgTable("instagram_media", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	instagram_config_id: uuid().notNull(),
	ig_media_id: text().notNull(),
	media_product_type: text(),
	caption: text(),
	media_url: text(),
	thumbnail_url: text(),
	permalink: text(),
	media_timestamp: timestamp({ withTimezone: true, mode: 'string' }),
	last_comment_at: timestamp({ withTimezone: true, mode: 'string' }),
	last_comment_preview: text(),
	unread_count: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_instagram_media_account_activity").using("btree", table.account_id.asc().nullsLast().op("timestamptz_ops"), table.last_comment_at.desc().nullsLast().op("uuid_ops")),
	index("idx_instagram_media_config_id").using("btree", table.instagram_config_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "instagram_media_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.instagram_config_id],
			foreignColumns: [instagram_config.id],
			name: "instagram_media_instagram_config_id_fkey"
		}).onDelete("cascade"),
	unique("instagram_media_unique_per_config").on(table.instagram_config_id, table.ig_media_id),
	pgPolicy("instagram_media_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'instagram.manage'::text)` }),
	pgPolicy("instagram_media_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("instagram_media_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("instagram_media_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const instagram_comments = pgTable("instagram_comments", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	instagram_config_id: uuid().notNull(),
	media_id: uuid().notNull(),
	ig_comment_id: text().notNull(),
	parent_ig_comment_id: text(),
	from_igsid: text(),
	from_username: text(),
	text: text(),
	commented_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	is_own: boolean().default(false).notNull(),
	read_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_instagram_comments_account_id").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("idx_instagram_comments_media_time").using("btree", table.media_id.asc().nullsLast().op("timestamptz_ops"), table.commented_at.asc().nullsLast().op("uuid_ops")),
	index("idx_instagram_comments_parent").using("btree", table.parent_ig_comment_id.asc().nullsLast().op("text_ops")).where(sql`(parent_ig_comment_id IS NOT NULL)`),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "instagram_comments_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.instagram_config_id],
			foreignColumns: [instagram_config.id],
			name: "instagram_comments_instagram_config_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.media_id],
			foreignColumns: [instagram_media.id],
			name: "instagram_comments_media_id_fkey"
		}).onDelete("cascade"),
	unique("instagram_comments_unique_per_config").on(table.instagram_config_id, table.ig_comment_id),
	pgPolicy("instagram_comments_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'instagram.manage'::text)` }),
	pgPolicy("instagram_comments_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("instagram_comments_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("instagram_comments_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const message_templates = pgTable("message_templates", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	user_id: uuid().notNull(),
	name: text().notNull(),
	category: text().default('Marketing').notNull(),
	language: text().default('en_US'),
	header_type: text(),
	header_content: text(),
	body_text: text().notNull(),
	footer_text: text(),
	buttons: jsonb(),
	status: text().default('DRAFT'),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	sample_values: jsonb(),
	meta_template_id: text(),
	rejection_reason: text(),
	quality_score: text(),
	header_handle: text(),
	header_media_url: text(),
	submission_error: text(),
	last_submitted_at: timestamp({ withTimezone: true, mode: 'string' }),
	account_id: uuid().notNull(),
	waba_id: text(),
	meta_components: jsonb(),
	whatsapp_config_id: uuid(),
}, (table) => [
	index("idx_message_templates_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("idx_message_templates_meta_template_id").using("btree", table.meta_template_id.asc().nullsLast().op("text_ops")).where(sql`(meta_template_id IS NOT NULL)`),
	uniqueIndex("message_templates_account_waba_name_language_key").using("btree", table.account_id.asc().nullsLast().op("text_ops"), table.waba_id.asc().nullsLast().op("uuid_ops"), table.name.asc().nullsLast().op("text_ops"), table.language.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "message_templates_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "message_templates_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.whatsapp_config_id],
			foreignColumns: [whatsapp_config.id],
			name: "message_templates_whatsapp_config_id_fkey"
		}).onDelete("restrict"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'templates.delete'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("message_templates_buttons_shape_check", sql`(buttons IS NULL) OR ((jsonb_typeof(buttons) = 'array'::text) AND (jsonb_array_length(buttons) <= 10))`),
	check("message_templates_category_check", sql`category = ANY (ARRAY['Marketing'::text, 'Utility'::text, 'Authentication'::text])`),
	check("message_templates_header_type_check", sql`header_type = ANY (ARRAY['text'::text, 'image'::text, 'video'::text, 'document'::text])`),
	check("message_templates_quality_score_check", sql`(quality_score IS NULL) OR (quality_score = ANY (ARRAY['GREEN'::text, 'YELLOW'::text, 'RED'::text]))`),
	check("message_templates_status_meta_check", sql`status = ANY (ARRAY['DRAFT'::text, 'PENDING'::text, 'APPROVED'::text, 'REJECTED'::text, 'PAUSED'::text, 'DISABLED'::text, 'IN_APPEAL'::text, 'PENDING_DELETION'::text])`),
]);

export const ai_configs = pgTable("ai_configs", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	created_by: uuid(),
	provider: text().notNull(),
	model: text().notNull(),
	api_key: text().notNull(),
	system_prompt: text(),
	is_active: boolean().default(false).notNull(),
	auto_reply_enabled: boolean().default(false).notNull(),
	auto_reply_max_per_conversation: integer().default(3).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	embeddings_api_key: text(),
	handoff_agent_id: uuid(),
}, (table) => [
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "ai_configs_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.created_by],
			foreignColumns: [users.id],
			name: "ai_configs_created_by_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.handoff_agent_id],
			foreignColumns: [users.id],
			name: "ai_configs_handoff_agent_id_fkey"
		}).onDelete("set null"),
	unique("ai_configs_account_id_key").on(table.account_id),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'ai.configure'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("ai_configs_auto_reply_max_per_conversation_check", sql`(auto_reply_max_per_conversation >= 1) AND (auto_reply_max_per_conversation <= 20)`),
	check("ai_configs_provider_check", sql`provider = ANY (ARRAY['openai'::text, 'anthropic'::text])`),
]);

export const automation_pending_executions = pgTable("automation_pending_executions", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	automation_id: uuid().notNull(),
	user_id: uuid().notNull(),
	contact_id: uuid(),
	log_id: uuid(),
	parent_step_id: uuid(),
	branch: text(),
	next_step_position: integer().notNull(),
	context: jsonb().default({}).notNull(),
	status: text().default('pending').notNull(),
	run_at: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	account_id: uuid().notNull(),
}, (table) => [
	index("idx_automation_pending_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("idx_automation_pending_due").using("btree", table.run_at.asc().nullsLast().op("timestamptz_ops")).where(sql`(status = 'pending'::text)`),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "automation_pending_executions_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.automation_id],
			foreignColumns: [automations.id],
			name: "automation_pending_executions_automation_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.contact_id],
			foreignColumns: [contacts.id],
			name: "automation_pending_executions_contact_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.log_id],
			foreignColumns: [automation_logs.id],
			name: "automation_pending_executions_log_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.parent_step_id],
			foreignColumns: [automation_steps.id],
			name: "automation_pending_executions_parent_step_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "automation_pending_executions_user_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`false` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("automation_pending_executions_branch_check", sql`branch = ANY (ARRAY['yes'::text, 'no'::text])`),
	check("automation_pending_executions_status_check", sql`status = ANY (ARRAY['pending'::text, 'running'::text, 'done'::text, 'failed'::text])`),
]);

export const flow_runs = pgTable("flow_runs", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	flow_id: uuid().notNull(),
	user_id: uuid().notNull(),
	contact_id: uuid(),
	conversation_id: uuid(),
	status: text().default('active').notNull(),
	current_node_key: text(),
	last_prompt_message_id: uuid(),
	vars: jsonb().default({}).notNull(),
	reprompt_count: integer().default(0).notNull(),
	started_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	last_advanced_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	ended_at: timestamp({ withTimezone: true, mode: 'string' }),
	end_reason: text(),
	account_id: uuid().notNull(),
}, (table) => [
	index("idx_flow_runs_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("idx_flow_runs_active_advanced").using("btree", table.last_advanced_at.asc().nullsLast().op("timestamptz_ops")).where(sql`(status = 'active'::text)`),
	index("idx_flow_runs_flow_started").using("btree", table.flow_id.asc().nullsLast().op("timestamptz_ops"), table.started_at.desc().nullsFirst().op("timestamptz_ops")),
	uniqueIndex("idx_one_active_run_per_contact").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), table.contact_id.asc().nullsLast().op("uuid_ops")).where(sql`(status = 'active'::text)`),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "flow_runs_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.contact_id],
			foreignColumns: [contacts.id],
			name: "flow_runs_contact_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.conversation_id],
			foreignColumns: [conversations.id],
			name: "flow_runs_conversation_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.flow_id],
			foreignColumns: [flows.id],
			name: "flow_runs_flow_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.last_prompt_message_id],
			foreignColumns: [messages.id],
			name: "flow_runs_last_prompt_message_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "flow_runs_user_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`false` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("flow_runs_status_check", sql`status = ANY (ARRAY['active'::text, 'completed'::text, 'handed_off'::text, 'timed_out'::text, 'paused_by_agent'::text, 'failed'::text])`),
]);

export const flow_run_events = pgTable("flow_run_events", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	flow_run_id: uuid().notNull(),
	event_type: text().notNull(),
	node_key: text(),
	payload: jsonb().default({}).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_flow_run_events_run_time").using("btree", table.flow_run_id.asc().nullsLast().op("timestamptz_ops"), table.created_at.desc().nullsFirst().op("uuid_ops")),
	index("idx_flow_run_events_run_type").using("btree", table.flow_run_id.asc().nullsLast().op("uuid_ops"), table.event_type.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.flow_run_id],
			foreignColumns: [flow_runs.id],
			name: "flow_run_events_flow_run_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`false` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("flow_run_events_event_type_check", sql`event_type = ANY (ARRAY['started'::text, 'node_entered'::text, 'message_sent'::text, 'reply_received'::text, 'fallback_fired'::text, 'handoff'::text, 'timeout'::text, 'error'::text, 'completed'::text])`),
]);

export const waba_onboarding_requests = pgTable("waba_onboarding_requests", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid(),
	client_business_id: text(),
	waba_name: text(),
	contact_email: text(),
	status: text().default('awaiting_meta_acceptance').notNull(),
	waba_id: text(),
	owner_business_id: text(),
	created_by: uuid(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	resolved_at: timestamp({ withTimezone: true, mode: 'string' }),
}, (table) => [
	index("waba_onboarding_requests_business").using("btree", table.client_business_id.asc().nullsLast().op("text_ops")).where(sql`(client_business_id IS NOT NULL)`),
	index("waba_onboarding_requests_status").using("btree", table.status.asc().nullsLast().op("text_ops")),
	uniqueIndex("waba_onboarding_requests_waba_id_key").using("btree", table.waba_id.asc().nullsLast().op("text_ops")).where(sql`(waba_id IS NOT NULL)`),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "waba_onboarding_requests_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.created_by],
			foreignColumns: [users.id],
			name: "waba_onboarding_requests_created_by_fkey"
		}).onDelete("set null"),
	check("waba_onboarding_requests_status_check", sql`status = ANY (ARRAY['awaiting_meta_acceptance'::text, 'awaiting_number'::text, 'unassigned'::text, 'provisioned'::text, 'failed'::text, 'cancelled'::text])`),
]);

export const profiles = pgTable("profiles", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	user_id: uuid().notNull(),
	full_name: text().notNull(),
	email: text().notNull(),
	avatar_url: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	beta_features: text().array().default(["RAY"]).notNull(),
	account_id: uuid(),
}, (table) => [
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "profiles_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "profiles_user_id_fkey"
		}).onDelete("cascade"),
	unique("profiles_user_id_key").on(table.user_id),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`false` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const phone_lines = pgTable("phone_lines", {
	id: uuid().primaryKey().notNull(),
	account_id: uuid().notNull(),
	number: text().notNull(),
	kind: text().notNull(),
	inbound_media_route_id: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("phone_lines_account_idx").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "phone_lines_account_id_fkey"
		}).onDelete("cascade"),
	unique("phone_lines_inbound_media_route_id_key").on(table.inbound_media_route_id),
	pgPolicy("phone_lines_select", { as: "permissive", for: "select", to: ["authenticated"], using: sql`can_access_line(account_id, id)` }),
	check("phone_lines_kind_check", sql`kind = ANY (ARRAY['did'::text, 'sim'::text, 'whatsapp'::text])`),
]);

export const razorpay_webhook_events = pgTable("razorpay_webhook_events", {
	event_id: text().primaryKey().notNull(),
	event_type: text().notNull(),
	status: text().default('processing').notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	processed_at: timestamp({ withTimezone: true, mode: 'string' }),
}, (table) => [
	check("razorpay_webhook_events_status_check", sql`status = ANY (ARRAY['processing'::text, 'processed'::text])`),
]);

export const platform_settings = pgTable("platform_settings", {
	key: text().primaryKey().notNull(),
	value: text().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	check("platform_settings_key_check", sql`key = ANY (ARRAY['support_url'::text, 'maintenance_notice'::text])`),
	check("platform_settings_value_check", sql`length(value) <= 2000`),
]);

export const instagram_config = pgTable("instagram_config", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	user_id: uuid().notNull(),
	ig_user_id: text().notNull(),
	username: text(),
	name: text(),
	profile_picture_url: text(),
	access_token: text().notNull(),
	token_expires_at: timestamp({ withTimezone: true, mode: 'string' }),
	status: text().default('connected').notNull(),
	connected_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	subscribed_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_instagram_config_account_id").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "instagram_config_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "instagram_config_user_id_fkey"
		}).onDelete("cascade"),
	unique("instagram_config_account_id_key").on(table.account_id),
	unique("instagram_config_ig_user_id_key").on(table.ig_user_id),
	pgPolicy("instagram_config_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'instagram.manage'::text)` }),
	pgPolicy("instagram_config_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("instagram_config_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("instagram_config_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("instagram_config_status_check", sql`status = ANY (ARRAY['connected'::text, 'disconnected'::text, 'error'::text])`),
]);

export const instagram_contacts = pgTable("instagram_contacts", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	igsid: text().notNull(),
	username: text(),
	name: text(),
	profile_picture_url: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_instagram_contacts_account_id").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "instagram_contacts_account_id_fkey"
		}).onDelete("cascade"),
	unique("instagram_contacts_account_igsid_key").on(table.account_id, table.igsid),
	pgPolicy("instagram_contacts_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'instagram.manage'::text)` }),
	pgPolicy("instagram_contacts_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("instagram_contacts_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("instagram_contacts_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const instagram_conversations = pgTable("instagram_conversations", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	instagram_config_id: uuid().notNull(),
	contact_id: uuid().notNull(),
	status: text().default('open').notNull(),
	last_message_at: timestamp({ withTimezone: true, mode: 'string' }),
	last_message_preview: text(),
	last_inbound_at: timestamp({ withTimezone: true, mode: 'string' }),
	unread_count: integer().default(0).notNull(),
	assigned_to: uuid(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_instagram_conversations_account_last_msg").using("btree", table.account_id.asc().nullsLast().op("timestamptz_ops"), table.last_message_at.desc().nullsLast().op("uuid_ops")),
	index("idx_instagram_conversations_contact_id").using("btree", table.contact_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "instagram_conversations_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.assigned_to],
			foreignColumns: [users.id],
			name: "instagram_conversations_assigned_to_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.contact_id],
			foreignColumns: [instagram_contacts.id],
			name: "instagram_conversations_contact_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.instagram_config_id],
			foreignColumns: [instagram_config.id],
			name: "instagram_conversations_instagram_config_id_fkey"
		}).onDelete("cascade"),
	unique("instagram_conversations_unique_thread").on(table.account_id, table.instagram_config_id, table.contact_id),
	pgPolicy("instagram_conversations_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'instagram.manage'::text)` }),
	pgPolicy("instagram_conversations_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("instagram_conversations_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("instagram_conversations_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("instagram_conversations_status_check", sql`status = ANY (ARRAY['open'::text, 'closed'::text])`),
]);

export const instagram_messages = pgTable("instagram_messages", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	conversation_id: uuid().notNull(),
	ig_message_id: text(),
	direction: text().notNull(),
	content_type: text().default('text').notNull(),
	content_text: text(),
	media_url: text(),
	media_mime_type: text(),
	status: text().default('sent').notNull(),
	error_message: text(),
	sent_by_user_id: uuid(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_instagram_messages_account_id").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("idx_instagram_messages_conversation_created").using("btree", table.conversation_id.asc().nullsLast().op("timestamptz_ops"), table.created_at.asc().nullsLast().op("timestamptz_ops")),
	uniqueIndex("idx_instagram_messages_ig_message_id").using("btree", table.ig_message_id.asc().nullsLast().op("text_ops")).where(sql`(ig_message_id IS NOT NULL)`),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "instagram_messages_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.conversation_id],
			foreignColumns: [instagram_conversations.id],
			name: "instagram_messages_conversation_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.sent_by_user_id],
			foreignColumns: [users.id],
			name: "instagram_messages_sent_by_user_id_fkey"
		}).onDelete("set null"),
	pgPolicy("instagram_messages_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'instagram.manage'::text)` }),
	pgPolicy("instagram_messages_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("instagram_messages_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("instagram_messages_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("instagram_messages_content_type_check", sql`content_type = ANY (ARRAY['text'::text, 'image'::text, 'video'::text, 'audio'::text, 'file'::text, 'unsupported'::text])`),
	check("instagram_messages_direction_check", sql`direction = ANY (ARRAY['inbound'::text, 'outbound'::text])`),
	check("instagram_messages_status_check", sql`status = ANY (ARRAY['sent'::text, 'delivered'::text, 'read'::text, 'failed'::text])`),
]);

export const whatsapp_groups = pgTable("whatsapp_groups", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	whatsapp_config_id: uuid().notNull(),
	meta_group_id: text().notNull(),
	subject: text().notNull(),
	description: text(),
	invite_link: text(),
	join_approval_mode: text().default('auto_approve').notNull(),
	status: text().default('active').notNull(),
	profile_picture_url: text(),
	total_participant_count: integer().default(0).notNull(),
	created_by_user_id: uuid(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_whatsapp_groups_account_config").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), table.whatsapp_config_id.asc().nullsLast().op("uuid_ops")),
	index("idx_whatsapp_groups_meta_group_id").using("btree", table.meta_group_id.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "whatsapp_groups_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.created_by_user_id],
			foreignColumns: [users.id],
			name: "whatsapp_groups_created_by_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.whatsapp_config_id],
			foreignColumns: [whatsapp_config.id],
			name: "whatsapp_groups_whatsapp_config_id_fkey"
		}).onDelete("cascade"),
	unique("whatsapp_groups_unique_meta_id").on(table.account_id, table.whatsapp_config_id, table.meta_group_id),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`(has_permission(account_id, 'inbox.manage'::text) AND can_access_line(account_id, whatsapp_config_id))` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("whatsapp_groups_join_approval_mode_check", sql`join_approval_mode = ANY (ARRAY['approval_required'::text, 'auto_approve'::text])`),
	check("whatsapp_groups_status_check", sql`status = ANY (ARRAY['active'::text, 'suspended'::text, 'deleted'::text])`),
]);

export const whatsapp_group_participants = pgTable("whatsapp_group_participants", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	group_id: uuid().notNull(),
	account_id: uuid().notNull(),
	wa_id: text().notNull(),
	contact_id: uuid(),
	display_name: text(),
	role: text().default('member').notNull(),
	joined_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_whatsapp_group_participants_account_id").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("idx_whatsapp_group_participants_group_id").using("btree", table.group_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "whatsapp_group_participants_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.contact_id],
			foreignColumns: [contacts.id],
			name: "whatsapp_group_participants_contact_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.group_id],
			foreignColumns: [whatsapp_groups.id],
			name: "whatsapp_group_participants_group_id_fkey"
		}).onDelete("cascade"),
	unique("whatsapp_group_participants_unique_member").on(table.group_id, table.wa_id),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`(EXISTS ( SELECT 1
   FROM whatsapp_groups g
  WHERE ((g.id = whatsapp_group_participants.group_id) AND has_permission(g.account_id, 'inbox.manage'::text) AND can_access_line(g.account_id, g.whatsapp_config_id))))` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("whatsapp_group_participants_role_check", sql`role = ANY (ARRAY['admin'::text, 'member'::text])`),
]);

export const whatsapp_group_join_requests = pgTable("whatsapp_group_join_requests", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	group_id: uuid().notNull(),
	account_id: uuid().notNull(),
	request_id: text().notNull(),
	wa_id: text().notNull(),
	display_name: text(),
	status: text().default('pending').notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_whatsapp_group_join_requests_group_status").using("btree", table.group_id.asc().nullsLast().op("text_ops"), table.status.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "whatsapp_group_join_requests_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.group_id],
			foreignColumns: [whatsapp_groups.id],
			name: "whatsapp_group_join_requests_group_id_fkey"
		}).onDelete("cascade"),
	unique("whatsapp_group_join_requests_unique_req").on(table.group_id, table.request_id),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`(EXISTS ( SELECT 1
   FROM whatsapp_groups g
  WHERE ((g.id = whatsapp_group_join_requests.group_id) AND has_permission(g.account_id, 'inbox.manage'::text) AND can_access_line(g.account_id, g.whatsapp_config_id))))` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("whatsapp_group_join_requests_status_check", sql`status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'canceled'::text])`),
]);

export const recording_destinations = pgTable("recording_destinations", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	provider: text().notNull(),
	status: text().default('connected').notNull(),
	config: jsonb().default({}).notNull(),
	credentials: text(),
	connected_by_user_id: uuid(),
	last_error: text(),
	last_export_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "recording_destinations_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.connected_by_user_id],
			foreignColumns: [users.id],
			name: "recording_destinations_connected_by_user_id_fkey"
		}).onDelete("set null"),
	unique("recording_destinations_account_id_provider_key").on(table.account_id, table.provider),
	check("recording_destinations_provider_check", sql`provider = 'google_drive'::text`),
	check("recording_destinations_status_check", sql`status = ANY (ARRAY['connected'::text, 'error'::text, 'disabled'::text])`),
]);

export const line_payment_links = pgTable("line_payment_links", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	whatsapp_config_id: uuid().notNull(),
	razorpay_link_id: text().notNull(),
	short_url: text().notNull(),
	amount_paise: integer().notNull(),
	currency: text().default('INR').notNull(),
	description: text(),
	customer_name: text(),
	customer_phone: text(),
	customer_email: text(),
	status: text().default('created').notNull(),
	paid_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_by_user_id: uuid(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_line_payment_links_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("idx_line_payment_links_config_created").using("btree", table.whatsapp_config_id.asc().nullsLast().op("timestamptz_ops"), table.created_at.desc().nullsFirst().op("timestamptz_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "line_payment_links_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.created_by_user_id],
			foreignColumns: [users.id],
			name: "line_payment_links_created_by_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.whatsapp_config_id],
			foreignColumns: [whatsapp_config.id],
			name: "line_payment_links_whatsapp_config_id_fkey"
		}).onDelete("cascade"),
	unique("line_payment_links_razorpay_link_id_key").on(table.razorpay_link_id),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'settings.edit'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("line_payment_links_amount_paise_check", sql`amount_paise > 0`),
	check("line_payment_links_status_check", sql`status = ANY (ARRAY['created'::text, 'paid'::text, 'partially_paid'::text, 'expired'::text, 'cancelled'::text])`),
]);

export const flows = pgTable("flows", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	user_id: uuid().notNull(),
	name: text().notNull(),
	description: text(),
	status: text().default('draft').notNull(),
	trigger_type: text().notNull(),
	trigger_config: jsonb().default({}).notNull(),
	entry_node_id: text(),
	fallback_policy: jsonb().default({"on_exhaust":"handoff","max_reprompts":2,"on_timeout_hours":24,"on_unknown_reply":"reprompt"}).notNull(),
	execution_count: integer().default(0).notNull(),
	last_executed_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	account_id: uuid().notNull(),
}, (table) => [
	index("idx_flows_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("idx_flows_account_active").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")).where(sql`(status = 'active'::text)`),
	index("idx_flows_active_trigger").using("btree", table.user_id.asc().nullsLast().op("uuid_ops"), table.trigger_type.asc().nullsLast().op("text_ops")).where(sql`(status = 'active'::text)`),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "flows_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "flows_user_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'automations.delete'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("flows_status_check", sql`status = ANY (ARRAY['draft'::text, 'active'::text, 'archived'::text])`),
	check("flows_trigger_type_check", sql`trigger_type = ANY (ARRAY['keyword'::text, 'first_inbound_message'::text, 'manual'::text])`),
]);

export const flow_nodes = pgTable("flow_nodes", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	flow_id: uuid().notNull(),
	node_key: text().notNull(),
	node_type: text().notNull(),
	config: jsonb().default({}).notNull(),
	position_x: integer().default(0).notNull(),
	position_y: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_flow_nodes_flow").using("btree", table.flow_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.flow_id],
			foreignColumns: [flows.id],
			name: "flow_nodes_flow_id_fkey"
		}).onDelete("cascade"),
	unique("flow_nodes_flow_id_node_key_key").on(table.flow_id, table.node_key),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(( SELECT f.account_id
   FROM flows f
  WHERE (f.id = flow_nodes.flow_id)), 'automations.edit'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("flow_nodes_node_type_check", sql`node_type = ANY (ARRAY['start'::text, 'send_buttons'::text, 'send_list'::text, 'send_message'::text, 'send_media'::text, 'collect_input'::text, 'condition'::text, 'set_tag'::text, 'handoff'::text, 'http_fetch'::text, 'end'::text])`),
]);

export const automation_logs = pgTable("automation_logs", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	automation_id: uuid().notNull(),
	user_id: uuid().notNull(),
	contact_id: uuid(),
	trigger_event: text().notNull(),
	steps_executed: jsonb().default([]).notNull(),
	status: text().notNull(),
	error_message: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	account_id: uuid().notNull(),
}, (table) => [
	index("idx_automation_logs_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("idx_automation_logs_automation").using("btree", table.automation_id.asc().nullsLast().op("timestamptz_ops"), table.created_at.desc().nullsFirst().op("timestamptz_ops")),
	index("idx_automation_logs_user").using("btree", table.user_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "automation_logs_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.automation_id],
			foreignColumns: [automations.id],
			name: "automation_logs_automation_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.contact_id],
			foreignColumns: [contacts.id],
			name: "automation_logs_contact_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "automation_logs_user_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`false` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("automation_logs_status_check", sql`status = ANY (ARRAY['success'::text, 'partial'::text, 'failed'::text])`),
]);

export const api_keys = pgTable("api_keys", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	created_by: uuid(),
	name: text().notNull(),
	key_prefix: text().notNull(),
	key_hash: text().notNull(),
	scopes: text().array().default([""]).notNull(),
	last_used_at: timestamp({ withTimezone: true, mode: 'string' }),
	expires_at: timestamp({ withTimezone: true, mode: 'string' }),
	revoked_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("api_keys_account_id_idx").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("api_keys_key_hash_idx").using("btree", table.key_hash.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "api_keys_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.created_by],
			foreignColumns: [users.id],
			name: "api_keys_created_by_fkey"
		}).onDelete("set null"),
	unique("api_keys_key_hash_key").on(table.key_hash),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'api_keys.manage'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const member_presence = pgTable("member_presence", {
	user_id: uuid().primaryKey().notNull(),
	account_id: uuid().notNull(),
	status: text().default('online').notNull(),
	last_seen_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("member_presence_account_idx").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "member_presence_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "member_presence_user_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`false` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("member_presence_status_check", sql`status = ANY (ARRAY['online'::text, 'away'::text])`),
]);

export const notifications = pgTable("notifications", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	account_id: uuid().notNull(),
	user_id: uuid().notNull(),
	type: text().default('conversation_assigned').notNull(),
	conversation_id: uuid(),
	contact_id: uuid(),
	actor_user_id: uuid(),
	title: text().notNull(),
	body: text(),
	read_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_notifications_user_created").using("btree", table.user_id.asc().nullsLast().op("timestamptz_ops"), table.created_at.desc().nullsFirst().op("timestamptz_ops")),
	index("idx_notifications_user_unread").using("btree", table.user_id.asc().nullsLast().op("uuid_ops")).where(sql`(read_at IS NULL)`),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "notifications_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.actor_user_id],
			foreignColumns: [users.id],
			name: "notifications_actor_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.contact_id],
			foreignColumns: [contacts.id],
			name: "notifications_contact_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.conversation_id],
			foreignColumns: [conversations.id],
			name: "notifications_conversation_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "notifications_user_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`((user_id = auth.uid()) AND is_active_member(account_id))` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("notifications_type_check", sql`type = 'conversation_assigned'::text`),
]);

export const webhook_endpoints = pgTable("webhook_endpoints", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	created_by: uuid(),
	url: text().notNull(),
	secret: text().notNull(),
	events: text().array().default([""]).notNull(),
	is_active: boolean().default(true).notNull(),
	last_delivery_at: timestamp({ withTimezone: true, mode: 'string' }),
	failure_count: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("webhook_endpoints_account_id_idx").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "webhook_endpoints_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.created_by],
			foreignColumns: [users.id],
			name: "webhook_endpoints_created_by_fkey"
		}).onDelete("set null"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'settings.manage'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const message_reactions = pgTable("message_reactions", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	message_id: uuid().notNull(),
	conversation_id: uuid().notNull(),
	actor_type: text().notNull(),
	actor_id: uuid(),
	emoji: text().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_message_reactions_conversation").using("btree", table.conversation_id.asc().nullsLast().op("uuid_ops")),
	index("idx_message_reactions_message").using("btree", table.message_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.conversation_id],
			foreignColumns: [conversations.id],
			name: "message_reactions_conversation_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.message_id],
			foreignColumns: [messages.id],
			name: "message_reactions_message_id_fkey"
		}).onDelete("cascade"),
	unique("message_reactions_message_id_actor_type_actor_id_key").on(table.message_id, table.actor_type, table.actor_id),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`((actor_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM (messages m
     JOIN conversations c ON ((c.id = m.conversation_id)))
  WHERE ((m.id = message_reactions.message_id) AND has_permission(c.account_id, 'inbox.send'::text) AND can_access_line(c.account_id, c.whatsapp_config_id) AND can_access_conversation_route(c.account_id, c.assigned_agent_id)))))` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("message_reactions_actor_type_check", sql`actor_type = ANY (ARRAY['customer'::text, 'agent'::text])`),
]);

export const linkedin_config = pgTable("linkedin_config", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	connected_by_user_id: uuid(),
	member_urn: text(),
	member_name: text(),
	member_email: text(),
	organization_urn: text(),
	organization_id: text(),
	page_name: text(),
	vanity_name: text(),
	logo_url: text(),
	access_token: text(),
	refresh_token: text(),
	token_expires_at: timestamp({ withTimezone: true, mode: 'string' }),
	refresh_token_expires_at: timestamp({ withTimezone: true, mode: 'string' }),
	scopes: text().array().default([""]).notNull(),
	available_pages: jsonb().default([]).notNull(),
	status: text().default('selecting').notNull(),
	last_synced_at: timestamp({ withTimezone: true, mode: 'string' }),
	last_error: text(),
	connected_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	last_analytics_synced_at: timestamp({ withTimezone: true, mode: 'string' }),
}, (table) => [
	index("idx_linkedin_config_account_id").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "linkedin_config_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.connected_by_user_id],
			foreignColumns: [users.id],
			name: "linkedin_config_connected_by_user_id_fkey"
		}).onDelete("set null"),
	unique("linkedin_config_account_id_key").on(table.account_id),
	unique("linkedin_config_organization_urn_key").on(table.organization_urn),
	pgPolicy("linkedin_config_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'linkedin.manage'::text)` }),
	pgPolicy("linkedin_config_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("linkedin_config_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("linkedin_config_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("linkedin_config_connected_requires_page", sql`(status <> 'connected'::text) OR (organization_urn IS NOT NULL)`),
	check("linkedin_config_status_check", sql`status = ANY (ARRAY['selecting'::text, 'connected'::text, 'disconnected'::text, 'error'::text])`),
]);

export const linkedin_comments = pgTable("linkedin_comments", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	linkedin_config_id: uuid().notNull(),
	post_id: uuid().notNull(),
	comment_urn: text().notNull(),
	parent_comment_urn: text(),
	actor_urn: text(),
	actor_name: text(),
	text: text(),
	commented_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	is_own: boolean().default(false).notNull(),
	read_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_linkedin_comments_account_id").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("idx_linkedin_comments_parent").using("btree", table.parent_comment_urn.asc().nullsLast().op("text_ops")).where(sql`(parent_comment_urn IS NOT NULL)`),
	index("idx_linkedin_comments_post_time").using("btree", table.post_id.asc().nullsLast().op("timestamptz_ops"), table.commented_at.asc().nullsLast().op("timestamptz_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "linkedin_comments_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.linkedin_config_id],
			foreignColumns: [linkedin_config.id],
			name: "linkedin_comments_linkedin_config_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.post_id],
			foreignColumns: [linkedin_posts.id],
			name: "linkedin_comments_post_id_fkey"
		}).onDelete("cascade"),
	unique("linkedin_comments_unique_per_config").on(table.linkedin_config_id, table.comment_urn),
	pgPolicy("linkedin_comments_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'linkedin.manage'::text)` }),
	pgPolicy("linkedin_comments_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("linkedin_comments_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("linkedin_comments_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const linkedin_posts = pgTable("linkedin_posts", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	linkedin_config_id: uuid().notNull(),
	post_urn: text().notNull(),
	author_urn: text(),
	commentary: text(),
	content_type: text().default('text').notNull(),
	visibility: text(),
	permalink: text(),
	media_urn: text(),
	media_url: text(),
	lifecycle_state: text(),
	source: text().default('linkedin').notNull(),
	created_by_user_id: uuid(),
	published_at: timestamp({ withTimezone: true, mode: 'string' }),
	comment_count: integer().default(0).notNull(),
	last_comment_at: timestamp({ withTimezone: true, mode: 'string' }),
	last_comment_preview: text(),
	unread_count: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	assigned_to_user_id: uuid(),
	assigned_at: timestamp({ withTimezone: true, mode: 'string' }),
	deleted_at: timestamp({ withTimezone: true, mode: 'string' }),
}, (table) => [
	index("idx_linkedin_posts_account_activity").using("btree", table.account_id.asc().nullsLast().op("timestamptz_ops"), table.last_comment_at.desc().nullsLast().op("uuid_ops")),
	index("idx_linkedin_posts_account_assignee").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), table.assigned_to_user_id.asc().nullsLast().op("uuid_ops")),
	index("idx_linkedin_posts_config_active").using("btree", table.linkedin_config_id.asc().nullsLast().op("timestamptz_ops"), table.published_at.desc().nullsLast().op("uuid_ops")).where(sql`(deleted_at IS NULL)`),
	index("idx_linkedin_posts_config_id").using("btree", table.linkedin_config_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "linkedin_posts_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.assigned_to_user_id],
			foreignColumns: [users.id],
			name: "linkedin_posts_assigned_to_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.created_by_user_id],
			foreignColumns: [users.id],
			name: "linkedin_posts_created_by_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.linkedin_config_id],
			foreignColumns: [linkedin_config.id],
			name: "linkedin_posts_linkedin_config_id_fkey"
		}).onDelete("cascade"),
	unique("linkedin_posts_unique_per_config").on(table.linkedin_config_id, table.post_urn),
	pgPolicy("linkedin_posts_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'linkedin.manage'::text)` }),
	pgPolicy("linkedin_posts_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("linkedin_posts_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("linkedin_posts_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("linkedin_posts_content_type_check", sql`content_type = ANY (ARRAY['text'::text, 'image'::text, 'video'::text, 'document'::text, 'article'::text, 'multi_image'::text, 'poll'::text, 'unknown'::text])`),
	check("linkedin_posts_source_check", sql`source = ANY (ARRAY['linkedin'::text, 'crm'::text])`),
]);

export const linkedin_post_notes = pgTable("linkedin_post_notes", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	post_id: uuid().notNull(),
	author_user_id: uuid(),
	body: text().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_linkedin_post_notes_account_id").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("idx_linkedin_post_notes_post_created").using("btree", table.post_id.asc().nullsLast().op("timestamptz_ops"), table.created_at.asc().nullsLast().op("timestamptz_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "linkedin_post_notes_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.author_user_id],
			foreignColumns: [users.id],
			name: "linkedin_post_notes_author_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.post_id],
			foreignColumns: [linkedin_posts.id],
			name: "linkedin_post_notes_post_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("linkedin_post_notes_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`(((author_user_id = auth.uid()) AND has_permission(account_id, 'linkedin.comments'::text)) OR has_permission(account_id, 'linkedin.manage'::text))` }),
	pgPolicy("linkedin_post_notes_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("linkedin_post_notes_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("linkedin_post_notes_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("linkedin_post_notes_body_check", sql`btrim(body) <> ''::text`),
]);

export const linkedin_metrics_daily = pgTable("linkedin_metrics_daily", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	linkedin_config_id: uuid().notNull(),
	metric_date: date().notNull(),
	followers_total: integer(),
	follower_gain: integer().default(0).notNull(),
	page_views: integer().default(0).notNull(),
	unique_page_views: integer().default(0).notNull(),
	impressions: integer().default(0).notNull(),
	unique_impressions: integer().default(0).notNull(),
	clicks: integer().default(0).notNull(),
	likes: integer().default(0).notNull(),
	comments: integer().default(0).notNull(),
	shares: integer().default(0).notNull(),
	engagement: doublePrecision().default(0).notNull(),
	synced_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_linkedin_metrics_daily_account_date").using("btree", table.account_id.asc().nullsLast().op("date_ops"), table.metric_date.desc().nullsFirst().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "linkedin_metrics_daily_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.linkedin_config_id],
			foreignColumns: [linkedin_config.id],
			name: "linkedin_metrics_daily_linkedin_config_id_fkey"
		}).onDelete("cascade"),
	unique("linkedin_metrics_daily_unique").on(table.linkedin_config_id, table.metric_date),
	pgPolicy("linkedin_metrics_daily_select", { as: "permissive", for: "select", to: ["authenticated"], using: sql`(has_permission(account_id, 'linkedin.view'::text) OR has_permission(account_id, 'linkedin.manage'::text))` }),
]);

export const linkedin_post_metrics = pgTable("linkedin_post_metrics", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	linkedin_config_id: uuid().notNull(),
	post_id: uuid().notNull(),
	impressions: integer().default(0).notNull(),
	unique_impressions: integer().default(0).notNull(),
	clicks: integer().default(0).notNull(),
	likes: integer().default(0).notNull(),
	comments: integer().default(0).notNull(),
	shares: integer().default(0).notNull(),
	engagement: doublePrecision().default(0).notNull(),
	synced_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_linkedin_post_metrics_account_id").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "linkedin_post_metrics_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.linkedin_config_id],
			foreignColumns: [linkedin_config.id],
			name: "linkedin_post_metrics_linkedin_config_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.post_id],
			foreignColumns: [linkedin_posts.id],
			name: "linkedin_post_metrics_post_id_fkey"
		}).onDelete("cascade"),
	unique("linkedin_post_metrics_post_id_key").on(table.post_id),
	pgPolicy("linkedin_post_metrics_select", { as: "permissive", for: "select", to: ["authenticated"], using: sql`(has_permission(account_id, 'linkedin.view'::text) OR has_permission(account_id, 'linkedin.manage'::text))` }),
]);

export const permissions = pgTable("permissions", {
	key: text().primaryKey().notNull(),
	module: text().notNull(),
	action: text().notNull(),
	name: text().notNull(),
	description: text().notNull(),
	delegable: boolean().notNull(),
	platform_only: boolean().default(false).notNull(),
	platform_controlled: boolean().default(false).notNull(),
}, (table) => [
	pgPolicy("rbac_registry_read", { as: "permissive", for: "select", to: ["authenticated"], using: sql`((NOT platform_only) AND ((NOT platform_controlled) OR is_platform_owner()))` }),
	check("permissions_action_check", sql`btrim(action) <> ''::text`),
	check("permissions_check", sql`key = ((module || '.'::text) || action)`),
	check("permissions_check1", sql`(NOT platform_only) OR (NOT delegable)`),
	check("permissions_description_check", sql`btrim(description) <> ''::text`),
	check("permissions_module_check", sql`btrim(module) <> ''::text`),
	check("permissions_name_check", sql`btrim(name) <> ''::text`),
	check("permissions_platform_controlled_shape", sql`(NOT platform_controlled) OR ((NOT platform_only) AND (NOT delegable))`),
]);

export const simson_webhook_events = pgTable("simson_webhook_events", {
	event_id: uuid().primaryKey().notNull(),
	event_type: text().notNull(),
	run_id: uuid(),
	received_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
});

export const voice_calls = pgTable("voice_calls", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	whatsapp_config_id: uuid(),
	conversation_id: uuid(),
	contact_id: uuid(),
	initiated_by_user_id: uuid(),
	from_number: text().notNull(),
	to_number: text().notNull(),
	media_source: text().notNull(),
	simson_call_id: text(),
	state: text().default('queued').notNull(),
	failure_code: text(),
	started_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	answered_at: timestamp({ withTimezone: true, mode: 'string' }),
	ended_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	direction: text().default('outbound').notNull(),
	answered_by_user_id: uuid(),
	simson_media_session_id: text(),
	simson_media_route_id: text(),
	recording_path: text(),
	recording_mime: text(),
	// You can use { mode: "bigint" } if numbers are exceeding js number limitations
	recording_size_bytes: bigint({ mode: "number" }),
	recording_duration_seconds: integer(),
	recorded_by_user_id: uuid(),
	recorded_at: timestamp({ withTimezone: true, mode: 'string' }),
	export_status: text(),
	export_provider: text(),
	export_file_id: text(),
	export_url: text(),
	export_error: text(),
	exported_at: timestamp({ withTimezone: true, mode: 'string' }),
	phone_line_id: uuid(),
	department_id: uuid(),
	deeplink_payload: text(),
}, (table) => [
	index("idx_voice_calls_account_direction_state").using("btree", table.account_id.asc().nullsLast().op("text_ops"), table.direction.asc().nullsLast().op("uuid_ops"), table.state.asc().nullsLast().op("uuid_ops")).where(sql`(state = 'ringing'::text)`),
	index("idx_voice_calls_account_state").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), table.state.asc().nullsLast().op("text_ops")),
	index("idx_voice_calls_conversation_created").using("btree", table.conversation_id.asc().nullsLast().op("uuid_ops"), table.created_at.desc().nullsFirst().op("uuid_ops")),
	index("idx_voice_calls_export_pending").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")).where(sql`(export_status = 'pending'::text)`),
	index("idx_voice_calls_phone_line").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), table.created_at.desc().nullsFirst().op("uuid_ops")).where(sql`(phone_line_id IS NOT NULL)`),
	index("idx_voice_calls_simson_call_id").using("btree", table.simson_call_id.asc().nullsLast().op("text_ops")).where(sql`(simson_call_id IS NOT NULL)`),
	uniqueIndex("idx_voice_calls_simson_media_session_id").using("btree", table.simson_media_session_id.asc().nullsLast().op("text_ops")).where(sql`(simson_media_session_id IS NOT NULL)`),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "voice_calls_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.answered_by_user_id],
			foreignColumns: [users.id],
			name: "voice_calls_answered_by_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.contact_id],
			foreignColumns: [contacts.id],
			name: "voice_calls_contact_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.conversation_id],
			foreignColumns: [conversations.id],
			name: "voice_calls_conversation_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.initiated_by_user_id],
			foreignColumns: [users.id],
			name: "voice_calls_initiated_by_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.phone_line_id],
			foreignColumns: [phone_lines.id],
			name: "voice_calls_phone_line_id_fkey"
		}),
	foreignKey({
			columns: [table.recorded_by_user_id],
			foreignColumns: [users.id],
			name: "voice_calls_recorded_by_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.whatsapp_config_id],
			foreignColumns: [whatsapp_config.id],
			name: "voice_calls_whatsapp_config_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`(has_permission(account_id, 'inbox.send'::text) AND can_access_line(account_id, COALESCE(whatsapp_config_id, phone_line_id)) AND (phone_line_id IS NULL))` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	pgPolicy("voice_calls_recordings_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	check("voice_calls_direction_check", sql`direction = ANY (ARRAY['outbound'::text, 'inbound'::text])`),
	check("voice_calls_one_line", sql`num_nonnulls(whatsapp_config_id, phone_line_id) = 1`),
	check("voice_calls_state_check", sql`state = ANY (ARRAY['queued'::text, 'requesting'::text, 'ringing'::text, 'active'::text, 'ended'::text, 'rejected'::text, 'cancelled'::text, 'uncertain'::text])`),
]);

export const platform_owner = pgTable("platform_owner", {
	user_id: uuid().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "platform_owner_user_id_fkey"
		}).onDelete("restrict"),
	primaryKey({ columns: [table.user_id], name: "platform_owner_pkey"}),
]);

export const tags = pgTable("tags", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	user_id: uuid().notNull(),
	name: text().notNull(),
	color: text().default('#3b82f6').notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	account_id: uuid().notNull(),
}, (table) => [
	index("idx_tags_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "tags_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "tags_user_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'settings.manage'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const custom_fields = pgTable("custom_fields", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	user_id: uuid().notNull(),
	field_name: text().notNull(),
	field_type: text().default('text').notNull(),
	field_options: jsonb(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	account_id: uuid().notNull(),
}, (table) => [
	index("idx_custom_fields_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "custom_fields_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "custom_fields_user_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'settings.manage'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const pipelines = pgTable("pipelines", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	user_id: uuid().notNull(),
	name: text().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	account_id: uuid().notNull(),
}, (table) => [
	index("idx_pipelines_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "pipelines_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "pipelines_user_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'settings.manage'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const pipeline_stages = pgTable("pipeline_stages", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	pipeline_id: uuid().notNull(),
	name: text().notNull(),
	position: integer().default(0).notNull(),
	color: text().default('#3b82f6').notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
}, (table) => [
	index("idx_pipeline_stages_pipeline").using("btree", table.pipeline_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.pipeline_id],
			foreignColumns: [pipelines.id],
			name: "pipeline_stages_pipeline_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`(EXISTS ( SELECT 1
   FROM pipelines p
  WHERE ((p.id = pipeline_stages.pipeline_id) AND has_permission(p.account_id, 'settings.manage'::text))))` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const ai_knowledge_documents = pgTable("ai_knowledge_documents", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	created_by: uuid(),
	title: text().notNull(),
	content: text().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ai_knowledge_documents_account_id_idx").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "ai_knowledge_documents_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.created_by],
			foreignColumns: [users.id],
			name: "ai_knowledge_documents_created_by_fkey"
		}).onDelete("set null"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'ai.configure'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const ai_knowledge_chunks = pgTable("ai_knowledge_chunks", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	document_id: uuid().notNull(),
	account_id: uuid().notNull(),
	chunk_index: integer().default(0).notNull(),
	content: text().notNull(),
	fts: tsvector("fts").generatedAlwaysAs(sql`to_tsvector('simple'::regconfig, content)`),
	embedding: vector({ dimensions: 1536 }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("ai_knowledge_chunks_account_id_idx").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("ai_knowledge_chunks_document_id_idx").using("btree", table.document_id.asc().nullsLast().op("uuid_ops")),
	index("ai_knowledge_chunks_embedding_idx").using("hnsw", table.embedding.asc().nullsLast().op("vector_cosine_ops")),
	index("ai_knowledge_chunks_fts_idx").using("gin", table.fts.asc().nullsLast().op("tsvector_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "ai_knowledge_chunks_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.document_id],
			foreignColumns: [ai_knowledge_documents.id],
			name: "ai_knowledge_chunks_document_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'ai.configure'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const ai_usage_log = pgTable("ai_usage_log", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid().notNull(),
	conversation_id: uuid(),
	mode: text().notNull(),
	provider: text().notNull(),
	model: text().notNull(),
	prompt_tokens: integer().default(0).notNull(),
	completion_tokens: integer().default(0).notNull(),
	total_tokens: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_ai_usage_log_account_created").using("btree", table.account_id.asc().nullsLast().op("timestamptz_ops"), table.created_at.desc().nullsFirst().op("timestamptz_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "ai_usage_log_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.conversation_id],
			foreignColumns: [conversations.id],
			name: "ai_usage_log_conversation_id_fkey"
		}).onDelete("set null"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`false` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("ai_usage_log_mode_check", sql`mode = ANY (ARRAY['auto_reply'::text, 'draft'::text])`),
	check("ai_usage_log_provider_check", sql`provider = ANY (ARRAY['openai'::text, 'anthropic'::text])`),
]);

export const contacts = pgTable("contacts", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	user_id: uuid().notNull(),
	phone: text().notNull(),
	name: text(),
	email: text(),
	company: text(),
	avatar_url: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	account_id: uuid().notNull(),
	phone_normalized: text().generatedAlwaysAs(sql`regexp_replace(phone, '\D'::text, ''::text, 'g'::text)`),
	whatsapp_config_id: uuid(),
	manual_name: text(),
}, (table) => [
	index("idx_contacts_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	uniqueIndex("idx_contacts_account_line_phone").using("btree", table.account_id.asc().nullsLast().op("text_ops"), table.whatsapp_config_id.asc().nullsLast().op("uuid_ops"), table.phone_normalized.asc().nullsLast().op("text_ops")).where(sql`((phone_normalized <> ''::text) AND (whatsapp_config_id IS NOT NULL))`),
	uniqueIndex("idx_contacts_account_phone_unassigned").using("btree", table.account_id.asc().nullsLast().op("text_ops"), table.phone_normalized.asc().nullsLast().op("text_ops")).where(sql`((phone_normalized <> ''::text) AND (whatsapp_config_id IS NULL))`),
	index("idx_contacts_phone").using("btree", table.phone.asc().nullsLast().op("text_ops")),
	index("idx_contacts_user_id").using("btree", table.user_id.asc().nullsLast().op("uuid_ops")),
	index("idx_contacts_whatsapp_config").using("btree", table.whatsapp_config_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "contacts_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "contacts_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.whatsapp_config_id],
			foreignColumns: [whatsapp_config.id],
			name: "contacts_whatsapp_config_id_fkey"
		}).onDelete("restrict"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'contacts.delete'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const contact_notes = pgTable("contact_notes", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	contact_id: uuid().notNull(),
	user_id: uuid().notNull(),
	note_text: text().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	account_id: uuid().notNull(),
}, (table) => [
	index("idx_contact_notes_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "contact_notes_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.contact_id],
			foreignColumns: [contacts.id],
			name: "contact_notes_contact_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "contact_notes_user_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'contacts.edit'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const contact_tags = pgTable("contact_tags", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	contact_id: uuid().notNull(),
	tag_id: uuid().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
}, (table) => [
	index("idx_contact_tags_contact").using("btree", table.contact_id.asc().nullsLast().op("uuid_ops")),
	index("idx_contact_tags_tag").using("btree", table.tag_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.contact_id],
			foreignColumns: [contacts.id],
			name: "contact_tags_contact_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.tag_id],
			foreignColumns: [tags.id],
			name: "contact_tags_tag_id_fkey"
		}).onDelete("cascade"),
	unique("contact_tags_contact_id_tag_id_key").on(table.contact_id, table.tag_id),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(( SELECT c.account_id
   FROM (contacts c
     JOIN tags t ON (((t.id = contact_tags.tag_id) AND (t.account_id = c.account_id))))
  WHERE (c.id = contact_tags.contact_id)), 'contacts.edit'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const contact_custom_values = pgTable("contact_custom_values", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	contact_id: uuid().notNull(),
	custom_field_id: uuid().notNull(),
	value: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
}, (table) => [
	foreignKey({
			columns: [table.contact_id],
			foreignColumns: [contacts.id],
			name: "contact_custom_values_contact_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.custom_field_id],
			foreignColumns: [custom_fields.id],
			name: "contact_custom_values_custom_field_id_fkey"
		}).onDelete("cascade"),
	unique("contact_custom_values_contact_id_custom_field_id_key").on(table.contact_id, table.custom_field_id),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(( SELECT c.account_id
   FROM (contacts c
     JOIN custom_fields f ON (((f.id = contact_custom_values.custom_field_id) AND (f.account_id = c.account_id))))
  WHERE (c.id = contact_custom_values.contact_id)), 'contacts.edit'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const deals = pgTable("deals", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	user_id: uuid().notNull(),
	pipeline_id: uuid().notNull(),
	stage_id: uuid().notNull(),
	contact_id: uuid(),
	conversation_id: uuid(),
	title: text().notNull(),
	value: numeric({ precision: 12, scale:  2 }).default('0').notNull(),
	currency: text().default('USD'),
	notes: text(),
	expected_close_date: date(),
	status: text().default('open'),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	assigned_to: uuid(),
	account_id: uuid().notNull(),
}, (table) => [
	index("idx_deals_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("idx_deals_assigned_to").using("btree", table.assigned_to.asc().nullsLast().op("uuid_ops")),
	index("idx_deals_pipeline").using("btree", table.pipeline_id.asc().nullsLast().op("uuid_ops")),
	index("idx_deals_stage").using("btree", table.stage_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "deals_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.assigned_to],
			foreignColumns: [profiles.id],
			name: "deals_assigned_to_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.contact_id],
			foreignColumns: [contacts.id],
			name: "deals_contact_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.conversation_id],
			foreignColumns: [conversations.id],
			name: "deals_conversation_id_fkey"
		}),
	foreignKey({
			columns: [table.pipeline_id],
			foreignColumns: [pipelines.id],
			name: "deals_pipeline_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.stage_id],
			foreignColumns: [pipeline_stages.id],
			name: "deals_stage_id_fkey"
		}),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "deals_user_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'deals.delete'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("deals_status_check", sql`status = ANY (ARRAY['open'::text, 'won'::text, 'lost'::text])`),
]);

export const broadcasts = pgTable("broadcasts", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	user_id: uuid().notNull(),
	name: text().notNull(),
	template_name: text().notNull(),
	template_language: text().default('en_US').notNull(),
	template_variables: jsonb(),
	audience_filter: jsonb(),
	scheduled_at: timestamp({ withTimezone: true, mode: 'string' }),
	status: text().default('draft').notNull(),
	total_recipients: integer().default(0),
	sent_count: integer().default(0),
	delivered_count: integer().default(0),
	read_count: integer().default(0),
	replied_count: integer().default(0),
	failed_count: integer().default(0),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	account_id: uuid().notNull(),
	delivery_locked_at: timestamp({ withTimezone: true, mode: 'string' }),
	whatsapp_config_id: uuid(),
	idempotency_key: text(),
	delivery_paused_at: timestamp({ withTimezone: true, mode: 'string' }),
	delivery_pause_reason: text(),
	message_params: jsonb(),
}, (table) => [
	uniqueIndex("idx_broadcast_account_idempotency").using("btree", table.account_id.asc().nullsLast().op("text_ops"), table.idempotency_key.asc().nullsLast().op("text_ops")).where(sql`(idempotency_key IS NOT NULL)`),
	index("idx_broadcasts_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("idx_broadcasts_whatsapp_config").using("btree", table.whatsapp_config_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "broadcasts_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "broadcasts_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.whatsapp_config_id],
			foreignColumns: [whatsapp_config.id],
			name: "broadcasts_whatsapp_config_id_fkey"
		}).onDelete("restrict"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'campaigns.delete'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("broadcasts_status_check", sql`status = ANY (ARRAY['draft'::text, 'scheduled'::text, 'sending'::text, 'sent'::text, 'failed'::text])`),
]);

export const broadcast_recipients = pgTable("broadcast_recipients", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	broadcast_id: uuid().notNull(),
	contact_id: uuid(),
	status: text().default('pending').notNull(),
	sent_at: timestamp({ withTimezone: true, mode: 'string' }),
	delivered_at: timestamp({ withTimezone: true, mode: 'string' }),
	read_at: timestamp({ withTimezone: true, mode: 'string' }),
	replied_at: timestamp({ withTimezone: true, mode: 'string' }),
	error_message: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	whatsapp_message_id: text(),
	template_params: jsonb(),
	error_code: integer(),
	send_started_at: timestamp({ withTimezone: true, mode: 'string' }),
	delivery_outcome: text(),
	phone_e164: text(),
}, (table) => [
	uniqueIndex("idx_broadcast_recipient_phone_e164").using("btree", table.broadcast_id.asc().nullsLast().op("text_ops"), table.phone_e164.asc().nullsLast().op("uuid_ops")).where(sql`(phone_e164 IS NOT NULL)`),
	index("idx_broadcast_recipients_broadcast").using("btree", table.broadcast_id.asc().nullsLast().op("uuid_ops")),
	index("idx_broadcast_recipients_broadcast_status").using("btree", table.broadcast_id.asc().nullsLast().op("text_ops"), table.status.asc().nullsLast().op("text_ops")),
	uniqueIndex("idx_broadcast_recipients_wamid").using("btree", table.whatsapp_message_id.asc().nullsLast().op("text_ops")).where(sql`(whatsapp_message_id IS NOT NULL)`),
	foreignKey({
			columns: [table.broadcast_id],
			foreignColumns: [broadcasts.id],
			name: "broadcast_recipients_broadcast_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.contact_id],
			foreignColumns: [contacts.id],
			name: "broadcast_recipients_contact_id_fkey"
		}).onDelete("set null"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(( SELECT b.account_id
   FROM broadcasts b
  WHERE (b.id = broadcast_recipients.broadcast_id)), 'campaigns.delete'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("broadcast_recipients_status_check", sql`status = ANY (ARRAY['pending'::text, 'sent'::text, 'delivered'::text, 'read'::text, 'replied'::text, 'failed'::text])`),
]);

export const automations = pgTable("automations", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	user_id: uuid().notNull(),
	name: text().notNull(),
	description: text(),
	trigger_type: text().notNull(),
	trigger_config: jsonb().default({}).notNull(),
	is_active: boolean().default(false).notNull(),
	execution_count: integer().default(0).notNull(),
	last_executed_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	account_id: uuid().notNull(),
}, (table) => [
	index("idx_automations_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("idx_automations_account_active_trigger").using("btree", table.account_id.asc().nullsLast().op("text_ops"), table.trigger_type.asc().nullsLast().op("uuid_ops")).where(sql`(is_active = true)`),
	index("idx_automations_active_trigger").using("btree", table.trigger_type.asc().nullsLast().op("text_ops")).where(sql`(is_active = true)`),
	index("idx_automations_user_id").using("btree", table.user_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "automations_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "automations_user_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'automations.delete'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const automation_steps = pgTable("automation_steps", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	automation_id: uuid().notNull(),
	parent_step_id: uuid(),
	branch: text(),
	step_type: text().notNull(),
	step_config: jsonb().default({}).notNull(),
	position: integer().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_automation_steps_automation_id").using("btree", table.automation_id.asc().nullsLast().op("int4_ops"), table.position.asc().nullsLast().op("int4_ops")),
	index("idx_automation_steps_parent").using("btree", table.parent_step_id.asc().nullsLast().op("uuid_ops")).where(sql`(parent_step_id IS NOT NULL)`),
	foreignKey({
			columns: [table.automation_id],
			foreignColumns: [automations.id],
			name: "automation_steps_automation_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.parent_step_id],
			foreignColumns: [table.id],
			name: "automation_steps_parent_step_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(( SELECT a.account_id
   FROM automations a
  WHERE (a.id = automation_steps.automation_id)), 'automations.edit'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("automation_steps_branch_check", sql`branch = ANY (ARRAY['yes'::text, 'no'::text])`),
]);

export const accounts = pgTable("accounts", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	name: text().notNull(),
	owner_user_id: uuid(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	default_currency: text().default('USD').notNull(),
	status: text().default('active').notNull(),
}, (table) => [
	foreignKey({
			columns: [table.owner_user_id],
			foreignColumns: [users.id],
			name: "accounts_owner_user_id_fkey"
		}).onDelete("restrict"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`false` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("accounts_default_currency_format", sql`default_currency ~ '^[A-Z]{3}$'::text`),
	check("accounts_rbac_status_check", sql`status = ANY (ARRAY['active'::text, 'suspended'::text])`),
]);

export const quick_replies = pgTable("quick_replies", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	account_id: uuid().notNull(),
	user_id: uuid().notNull(),
	title: text().notNull(),
	kind: text().default('text').notNull(),
	content_text: text(),
	interactive_payload: jsonb(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_quick_replies_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "quick_replies_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "quick_replies_user_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'inbox.manage'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("quick_replies_kind_check", sql`kind = ANY (ARRAY['text'::text, 'interactive'::text])`),
]);

export const organization_roles = pgTable("organization_roles", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid(),
	name: text().notNull(),
	description: text().default('').notNull(),
	created_by: uuid(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	uniqueIndex("organization_roles_account_name_key").using("btree", sql`account_id`, sql`lower(name)`),
	uniqueIndex("organization_roles_preset_name_key").using("btree", sql`lower(name)`).where(sql`(account_id IS NULL)`),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "organization_roles_account_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.created_by],
			foreignColumns: [users.id],
			name: "organization_roles_created_by_fkey"
		}).onDelete("set null"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`false` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("organization_roles_name_check", sql`btrim(name) <> ''::text`),
]);

export const audit_log = pgTable("audit_log", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	account_id: uuid(),
	actor_id: uuid(),
	actor_kind: text().notNull(),
	action: text().notNull(),
	resource: text(),
	row_count: integer(),
	details: jsonb().default({}).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("audit_log_account_time_idx").using("btree", table.account_id.asc().nullsLast().op("timestamptz_ops"), table.created_at.desc().nullsFirst().op("timestamptz_ops")),
	index("audit_log_actor_time_idx").using("btree", table.actor_id.asc().nullsLast().op("uuid_ops"), table.created_at.desc().nullsFirst().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "audit_log_account_id_fkey"
		}).onDelete("restrict"),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`false` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("audit_log_action_check", sql`btrim(action) <> ''::text`),
	check("audit_log_actor_kind_check", sql`actor_kind = ANY (ARRAY['member'::text, 'platform_owner'::text, 'system'::text])`),
	check("audit_log_details_check", sql`jsonb_typeof(details) = 'object'::text`),
	check("audit_log_row_count_check", sql`row_count >= 0`),
]);

export const whatsapp_config = pgTable("whatsapp_config", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	user_id: uuid().notNull(),
	phone_number_id: text().notNull(),
	waba_id: text(),
	access_token: text().notNull(),
	verify_token: text(),
	status: text().default('disconnected').notNull(),
	connected_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	registered_at: timestamp({ withTimezone: true, mode: 'string' }),
	subscribed_apps_at: timestamp({ withTimezone: true, mode: 'string' }),
	last_registration_error: text(),
	account_id: uuid().notNull(),
	mirror_inbound_media: boolean().default(true).notNull(),
	display_phone_number: text(),
	verified_name: text(),
	is_on_biz_app: boolean().default(false).notNull(),
	is_default: boolean().default(false).notNull(),
	source: text().default('manual').notNull(),
	billing_paused: boolean().default(false).notNull(),
	billing_paused_at: timestamp({ withTimezone: true, mode: 'string' }),
	billing_pause_reason: text(),
	simson_inbound_media_route_id: text(),
}, (table) => [
	index("idx_whatsapp_config_account").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	index("idx_whatsapp_config_registered_at").using("btree", table.registered_at.asc().nullsLast().op("timestamptz_ops")).where(sql`(registered_at IS NULL)`),
	uniqueIndex("idx_whatsapp_config_simson_inbound_media_route").using("btree", table.simson_inbound_media_route_id.asc().nullsLast().op("text_ops")).where(sql`(simson_inbound_media_route_id IS NOT NULL)`),
	uniqueIndex("whatsapp_config_one_default").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")).where(sql`is_default`),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "whatsapp_config_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "whatsapp_config_user_id_fkey"
		}).onDelete("cascade"),
	unique("whatsapp_config_account_id_id_key").on(table.id, table.account_id),
	unique("whatsapp_config_phone_number_id_key").on(table.phone_number_id),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'whatsapp.manage'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("whatsapp_config_source_check", sql`source = ANY (ARRAY['manual'::text, 'embedded_signup'::text, 'auto'::text, 'partner_onboarding'::text])`),
	check("whatsapp_config_status_check", sql`status = ANY (ARRAY['connected'::text, 'disconnected'::text])`),
]);

export const platform_org_session = pgTable("platform_org_session", {
	user_id: uuid().primaryKey().notNull(),
	account_id: uuid().notNull(),
	entered_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "platform_org_session_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "platform_org_session_user_id_fkey"
		}).onDelete("cascade"),
]);

export const account_invitations = pgTable("account_invitations", {
	id: uuid().default(sql`uuid_generate_v4()`).primaryKey().notNull(),
	account_id: uuid().notNull(),
	token_hash: text().notNull(),
	created_by_user_id: uuid(),
	label: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	expires_at: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	accepted_at: timestamp({ withTimezone: true, mode: 'string' }),
	accepted_by_user_id: uuid(),
	role_id: uuid(),
	membership_role: text(),
	email: text(),
	revoked_at: timestamp({ withTimezone: true, mode: 'string' }),
	permission_snapshot: text().array(),
	legacy_role: text(),
	platform_created: boolean().default(false).notNull(),
}, (table) => [
	index("idx_account_invitations_account_pending").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), table.expires_at.asc().nullsLast().op("timestamptz_ops")).where(sql`(accepted_at IS NULL)`),
	foreignKey({
			columns: [table.accepted_by_user_id],
			foreignColumns: [users.id],
			name: "account_invitations_accepted_by_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "account_invitations_account_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.created_by_user_id],
			foreignColumns: [users.id],
			name: "account_invitations_created_by_user_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.role_id],
			foreignColumns: [organization_roles.id],
			name: "account_invitations_role_id_fkey"
		}).onDelete("restrict"),
	unique("account_invitations_account_id_id_key").on(table.id, table.account_id),
	unique("account_invitations_token_hash_key").on(table.token_hash),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`false` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
	check("account_invitations_membership_shape", sql`((membership_role IS NULL) AND (role_id IS NULL)) OR ((membership_role IS NOT NULL) AND (((membership_role = 'admin'::text) AND (role_id IS NULL)) OR (membership_role = 'member'::text) OR ((membership_role = 'owner'::text) AND (role_id IS NULL) AND platform_created)))`),
]);

export const role_permissions = pgTable("role_permissions", {
	role_id: uuid().notNull(),
	permission_key: text().notNull(),
}, (table) => [
	index("role_permissions_permission_idx").using("btree", table.permission_key.asc().nullsLast().op("text_ops"), table.role_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.permission_key],
			foreignColumns: [permissions.key],
			name: "role_permissions_permission_key_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.role_id],
			foreignColumns: [organization_roles.id],
			name: "role_permissions_role_id_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.role_id, table.permission_key], name: "role_permissions_pkey"}),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`false` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"] }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"] }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"] }),
]);

export const member_line_grants = pgTable("member_line_grants", {
	account_id: uuid().notNull(),
	user_id: uuid().notNull(),
	whatsapp_config_id: uuid().notNull(),
}, (table) => [
	index("member_line_grants_line_idx").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), table.whatsapp_config_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id, table.user_id],
			foreignColumns: [account_members.account_id, account_members.user_id],
			name: "member_line_grants_account_id_user_id_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.account_id, table.user_id, table.whatsapp_config_id], name: "member_line_grants_pkey"}),
	pgPolicy("rbac_line_grants_read", { as: "permissive", for: "select", to: ["authenticated"], using: sql`(((user_id = ( SELECT auth.uid() AS uid)) AND is_active_member(account_id)) OR has_permission(account_id, 'members.view'::text))` }),
]);

export const invitation_line_grants = pgTable("invitation_line_grants", {
	account_id: uuid().notNull(),
	invitation_id: uuid().notNull(),
	whatsapp_config_id: uuid().notNull(),
}, (table) => [
	index("invitation_line_grants_line_idx").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), table.whatsapp_config_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id, table.invitation_id],
			foreignColumns: [account_invitations.id, account_invitations.account_id],
			name: "invitation_line_grants_account_id_invitation_id_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.invitation_id, table.whatsapp_config_id], name: "invitation_line_grants_pkey"}),
	pgPolicy("rbac_invitation_grants_read", { as: "permissive", for: "select", to: ["authenticated"], using: sql`has_permission(account_id, 'members.view'::text)` }),
]);

export const member_permission_overrides = pgTable("member_permission_overrides", {
	account_id: uuid().notNull(),
	user_id: uuid().notNull(),
	permission_key: text().notNull(),
	effect: text().notNull(),
}, (table) => [
	index("member_overrides_permission_idx").using("btree", table.permission_key.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.account_id, table.user_id],
			foreignColumns: [account_members.account_id, account_members.user_id],
			name: "member_permission_overrides_account_id_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.permission_key],
			foreignColumns: [permissions.key],
			name: "member_permission_overrides_permission_key_fkey"
		}).onDelete("restrict"),
	primaryKey({ columns: [table.account_id, table.user_id, table.permission_key], name: "member_permission_overrides_pkey"}),
	pgPolicy("rbac_overrides_read", { as: "permissive", for: "select", to: ["authenticated"], using: sql`(((user_id = ( SELECT auth.uid() AS uid)) AND is_active_member(account_id)) OR has_permission(account_id, 'members.view'::text))` }),
	check("member_permission_overrides_effect_check", sql`effect = ANY (ARRAY['grant'::text, 'deny'::text])`),
]);

export const platform_permission_grants = pgTable("platform_permission_grants", {
	account_id: uuid().notNull(),
	user_id: uuid().notNull(),
	permission_key: text().notNull(),
	granted_by: uuid(),
	granted_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.account_id, table.user_id],
			foreignColumns: [account_members.account_id, account_members.user_id],
			name: "platform_permission_grants_account_id_user_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.granted_by],
			foreignColumns: [users.id],
			name: "platform_permission_grants_granted_by_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.permission_key],
			foreignColumns: [permissions.key],
			name: "platform_permission_grants_permission_key_fkey"
		}).onDelete("restrict"),
	primaryKey({ columns: [table.account_id, table.user_id, table.permission_key], name: "platform_permission_grants_pkey"}),
]);

export const account_members = pgTable("account_members", {
	account_id: uuid().notNull(),
	user_id: uuid().notNull(),
	membership_role: text().notNull(),
	status: text().default('active').notNull(),
	role_id: uuid(),
	effective_permissions: text().array().default([""]).notNull(),
	invited_by: uuid(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("account_members_admin_idx").using("btree", table.account_id.asc().nullsLast().op("text_ops"), table.membership_role.asc().nullsLast().op("text_ops"), table.status.asc().nullsLast().op("uuid_ops")),
	uniqueIndex("account_members_one_owner").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")).where(sql`(membership_role = 'owner'::text)`),
	index("account_members_role_idx").using("btree", table.role_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "account_members_account_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.invited_by],
			foreignColumns: [users.id],
			name: "account_members_invited_by_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.role_id],
			foreignColumns: [organization_roles.id],
			name: "account_members_role_id_fkey"
		}).onDelete("restrict"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [users.id],
			name: "account_members_user_id_fkey"
		}).onDelete("restrict"),
	primaryKey({ columns: [table.account_id, table.user_id], name: "account_members_pkey"}),
	unique("account_members_user_id_key").on(table.user_id),
	pgPolicy("rbac_members_read", { as: "permissive", for: "select", to: ["authenticated"], using: sql`(((user_id = ( SELECT auth.uid() AS uid)) AND is_active_member(account_id)) OR has_permission(account_id, 'members.view'::text))` }),
	check("account_members_check", sql`((membership_role = ANY (ARRAY['owner'::text, 'admin'::text])) AND (role_id IS NULL)) OR ((membership_role = 'member'::text) AND (role_id IS NOT NULL))`),
	check("account_members_membership_role_check", sql`membership_role = ANY (ARRAY['owner'::text, 'admin'::text, 'member'::text])`),
	check("account_members_status_check", sql`status = ANY (ARRAY['active'::text, 'deactivated'::text])`),
]);

export const departments = pgTable("departments", {
	id: uuid().default(sql`gen_random_uuid()`).primaryKey().notNull(),
	account_id: uuid().notNull(),
	name: text().notNull(),
	slug: text().notNull(),
	color: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_departments_account_id").using("btree", table.account_id.asc().nullsLast().op("uuid_ops")),
	uniqueIndex("departments_account_slug_key").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), sql`lower(slug)`),
	uniqueIndex("departments_account_name_key").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), sql`lower(name)`),
	foreignKey({
			columns: [table.account_id],
			foreignColumns: [accounts.id],
			name: "departments_account_id_fkey"
		}).onDelete("cascade"),
	unique("departments_account_id_id_key").on(table.account_id, table.id),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'settings.manage'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"], withCheck: sql`has_permission(account_id, 'settings.manage'::text)` }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"], using: sql`(has_permission(account_id, 'settings.view'::text) OR is_department_member(account_id, id))` }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"], using: sql`has_permission(account_id, 'settings.manage'::text)`, withCheck: sql`has_permission(account_id, 'settings.manage'::text)` }),
	check("departments_slug_shape", sql`slug ~ '^[a-z0-9][a-z0-9_-]{0,39}$'::text`),
]);

export const department_members = pgTable("department_members", {
	account_id: uuid().notNull(),
	department_id: uuid().notNull(),
	user_id: uuid().notNull(),
	level: smallint().default(1).notNull(),
	last_assigned_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_department_members_account_department").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), table.department_id.asc().nullsLast().op("uuid_ops")),
	index("idx_department_members_account_user").using("btree", table.account_id.asc().nullsLast().op("uuid_ops"), table.user_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.account_id, table.department_id],
			foreignColumns: [departments.account_id, departments.id],
			name: "department_members_account_id_department_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.account_id, table.user_id],
			foreignColumns: [account_members.account_id, account_members.user_id],
			name: "department_members_account_id_user_id_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.department_id, table.user_id], name: "department_members_pkey"}),
	pgPolicy("rbac_delete", { as: "permissive", for: "delete", to: ["authenticated"], using: sql`has_permission(account_id, 'settings.manage'::text)` }),
	pgPolicy("rbac_insert", { as: "permissive", for: "insert", to: ["authenticated"], withCheck: sql`has_permission(account_id, 'settings.manage'::text)` }),
	pgPolicy("rbac_select", { as: "permissive", for: "select", to: ["authenticated"], using: sql`(has_permission(account_id, 'settings.view'::text) OR is_department_member(account_id, department_id))` }),
	pgPolicy("rbac_update", { as: "permissive", for: "update", to: ["authenticated"], using: sql`has_permission(account_id, 'settings.manage'::text)`, withCheck: sql`has_permission(account_id, 'settings.manage'::text)` }),
	check("department_members_level_check", sql`level >= 1 AND level <= 3`),
]);
