-- ============================================================
-- 110_conversation_scoped_access
--
-- Conversation-scoped access for assigned chats. Until now every
-- inbox read/write required line access (can_access_line), so
-- assigning a conversation to a member without a member_line_grants
-- row for that line was invisible to them — and the sticky-route
-- resolver cleared the assignment on the next inbound reply.
--
-- This migration keeps line grants exactly as they are and adds a
-- second, narrower rule: the assigned agent (conversations.
-- assigned_agent_id = auth.uid()) can access that single conversation
-- even without line access — its row, its messages and reactions,
-- and the ability to reply (still gated by inbox.view / inbox.send).
-- Unassigning removes the access automatically.
--
--   * can_access_conversation(account, conversation) — the current
--     user may access the conversation via line access OR assignment
--     (used by the conversations / messages / message_reactions RLS).
--   * can_user_access_conversation(account, conversation, user) —
--     the same rule for a specific user, used by the sticky-routing
--     resolver so replies keep routing to an assigned chat-only agent.
--
-- Conversations INSERT, message UPDATE/DELETE, and whatsapp_config
-- visibility remain line-scoped: chat-only access does not grant the
-- line, its queue, broadcasts, calls or new conversations.
-- ============================================================

CREATE OR REPLACE FUNCTION public.can_access_conversation(
  p_account_id uuid,
  p_conversation_id uuid
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.conversations c
    WHERE c.id = p_conversation_id
      AND c.account_id = p_account_id
      AND (
        public.can_access_line(p_account_id, c.whatsapp_config_id)
        OR (
          c.assigned_agent_id = (SELECT auth.uid())
          AND public.is_active_member(p_account_id)
        )
      )
  );
$$;

ALTER FUNCTION public.can_access_conversation(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.can_access_conversation(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_access_conversation(uuid, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.can_user_access_conversation(
  p_account_id uuid,
  p_conversation_id uuid,
  p_user_id uuid
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.conversations c
    WHERE c.id = p_conversation_id
      AND c.account_id = p_account_id
      AND (
        public.can_user_access_line(p_account_id, c.whatsapp_config_id, p_user_id)
        OR (
          c.assigned_agent_id = p_user_id
          AND EXISTS (
            SELECT 1 FROM public.account_members m
            JOIN public.accounts a ON a.id = m.account_id
            WHERE m.account_id = p_account_id
              AND m.user_id = p_user_id
              AND m.status = 'active'
              AND a.status = 'active'
          )
        )
      )
  );
$$;

ALTER FUNCTION public.can_user_access_conversation(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.can_user_access_conversation(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_user_access_conversation(uuid, uuid, uuid) TO service_role;

-- ------------------------------------------------------------
-- Inbox RLS: swap the line check for the conversation-aware check
-- on reads and on the reply path (messages INSERT + conversation
-- UPDATE). Conversations INSERT, message UPDATE/DELETE and the
-- message_reactions rules keep their line scope.
-- ------------------------------------------------------------
SELECT rbac_private.install('inbox', 'conversations',
  'public.has_permission(account_id, ''inbox.view'') AND public.can_access_conversation(account_id, id) AND public.can_access_conversation_route(account_id, assigned_agent_id)',
  'public.has_permission(account_id, ''inbox.send'') AND public.can_access_line(account_id, whatsapp_config_id)',
  '(public.has_permission(account_id, ''inbox.manage'') OR public.has_permission(account_id, ''inbox.assign'') OR public.has_permission(account_id, ''inbox.send'')) AND public.can_access_conversation(account_id, id) AND public.can_access_conversation_route(account_id, assigned_agent_id)',
  'public.has_permission(account_id, ''inbox.manage'') AND public.can_access_line(account_id, whatsapp_config_id)');

SELECT rbac_private.install('inbox', 'messages',
  'EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = messages.conversation_id AND public.has_permission(c.account_id, ''inbox.view'') AND public.can_access_conversation(c.account_id, c.id) AND public.can_access_conversation_route(c.account_id, c.assigned_agent_id))',
  'EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = messages.conversation_id AND public.has_permission(c.account_id, ''inbox.send'') AND public.can_access_conversation(c.account_id, c.id) AND public.can_access_conversation_route(c.account_id, c.assigned_agent_id))',
  'EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = messages.conversation_id AND public.has_permission(c.account_id, ''inbox.manage'') AND public.can_access_line(c.account_id, c.whatsapp_config_id))',
  'EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = messages.conversation_id AND public.has_permission(c.account_id, ''inbox.manage'') AND public.can_access_line(c.account_id, c.whatsapp_config_id))');

SELECT rbac_private.install('inbox', 'message_reactions',
  'EXISTS (SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE m.id = message_reactions.message_id AND public.has_permission(c.account_id, ''inbox.view'') AND public.can_access_conversation(c.account_id, c.id) AND public.can_access_conversation_route(c.account_id, c.assigned_agent_id))',
  'actor_id = auth.uid() AND EXISTS (SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE m.id = message_reactions.message_id AND public.has_permission(c.account_id, ''inbox.send'') AND public.can_access_conversation(c.account_id, c.id) AND public.can_access_conversation_route(c.account_id, c.assigned_agent_id))',
  'actor_id = auth.uid() AND EXISTS (SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE m.id = message_reactions.message_id AND public.has_permission(c.account_id, ''inbox.send'') AND public.can_access_conversation(c.account_id, c.id) AND public.can_access_conversation_route(c.account_id, c.assigned_agent_id))',
  'actor_id = auth.uid() AND EXISTS (SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE m.id = message_reactions.message_id AND public.has_permission(c.account_id, ''inbox.send'') AND public.can_access_conversation(c.account_id, c.id) AND public.can_access_conversation_route(c.account_id, c.assigned_agent_id))');

NOTIFY pgrst, 'reload schema';
