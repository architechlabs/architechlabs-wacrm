-- ============================================================
-- 105_contact_line_consistency
--
-- One-time cleanup for two production data bugs (both fixed in code
-- in the same change):
--
--   1. Legacy local-format phones. Manual entry paths accepted
--      10-digit Indian numbers without a country code, storing
--      "9999966633" next to Meta's wa_id form "919999966633" — a
--      format-variant twin that exact matching never found.
--   2. Cross-line conversations. findExistingContact ignored its
--      whatsappConfigId argument, so an inbound on line L could match
--      a contact belonging to line M and then open a conversation for
--      that foreign contact on line L (split chat history, wrong
--      24-hour-window banners, duplicate threads per person).
--
-- Runs in three ordered passes (idempotent — a re-run is a no-op):
--   A. Normalize non-conflicting 10-digit Indian contacts to
--      "91" + phone (the phone is on a +91 line).
--   B. Re-home every conversation whose line differs from its
--      contact's line: merge it into the line's own contact's
--      conversation, or create the missing line contact and re-point.
--   C. Merge the remaining same-line format conflicts (a legacy
--      10-digit contact with a 91-prefixed twin on the same line)
--      into the twin.
--
-- No message loss: conversations are merged (child rows re-pointed)
-- and duplicate contacts are folded with conflict-guarded re-points,
-- mirroring migrations 022 and 036.
-- ============================================================

-- ------------------------------------------------------------
-- Merge one conversation into a survivor on the same line,
-- re-pointing every conversation-scoped child first. Mirrors
-- merge_duplicate_conversations (036), extended for the tables added
-- since: voice_calls and conversation_sticky_routes.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.merge_conversation_into(
  p_survivor UUID,
  p_loser UUID,
  p_target_contact UUID
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_target_contact UUID := p_target_contact;
  v_unread INTEGER;
  v_lm RECORD;
BEGIN
  IF p_survivor IS NULL OR p_loser IS NULL OR p_survivor = p_loser THEN
    RETURN;
  END IF;

  IF v_target_contact IS NULL THEN
    SELECT contact_id INTO v_target_contact FROM conversations WHERE id = p_survivor;
  END IF;

  UPDATE messages           SET conversation_id = p_survivor WHERE conversation_id = p_loser;
  UPDATE message_reactions  SET conversation_id = p_survivor WHERE conversation_id = p_loser;
  UPDATE deals              SET conversation_id = p_survivor WHERE conversation_id = p_loser;
  UPDATE notifications      SET conversation_id = p_survivor, contact_id = v_target_contact WHERE conversation_id = p_loser;
  UPDATE ai_usage_log       SET conversation_id = p_survivor WHERE conversation_id = p_loser;
  UPDATE voice_calls        SET conversation_id = p_survivor, contact_id = v_target_contact WHERE conversation_id = p_loser;
  UPDATE conversation_sticky_routes SET conversation_id = p_survivor, updated_at = now() WHERE conversation_id = p_loser;

  -- Non-active flow runs follow the survivor's contact; an active run
  -- is only re-pointed when the target has no active run of its own
  -- (idx_one_active_run_per_contact is unique per contact).
  UPDATE flow_runs SET conversation_id = p_survivor, contact_id = v_target_contact
    WHERE conversation_id = p_loser AND status <> 'active';
  UPDATE flow_runs SET conversation_id = p_survivor
    WHERE conversation_id = p_loser;

  SELECT COALESCE(SUM(unread_count), 0) INTO v_unread
  FROM conversations WHERE id IN (p_survivor, p_loser);

  UPDATE conversations
  SET unread_count = v_unread, updated_at = now()
  WHERE id = p_survivor;

  SELECT content_text, created_at INTO v_lm
  FROM messages
  WHERE conversation_id = p_survivor
  ORDER BY created_at DESC
  LIMIT 1;

  IF FOUND THEN
    UPDATE conversations
    SET last_message_text = v_lm.content_text,
        last_message_at   = v_lm.created_at,
        updated_at        = now()
    WHERE id = p_survivor;
  END IF;

  DELETE FROM conversations WHERE id = p_loser;
END;
$$;

-- ------------------------------------------------------------
-- Fold a duplicate contact into its same-line twin (the 91-prefixed
-- one). Mirrors merge_duplicate_contacts (022), extended with the
-- tables added since: notifications, voice_calls, sticky routes,
-- group participants.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.merge_contact_into(
  p_target UUID,
  p_legacy UUID
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_legacy  contacts%ROWTYPE;
  v_target  contacts%ROWTYPE;
  v_target_conv UUID;
  v_legacy_conv UUID;
  v_route RECORD;
BEGIN
  IF p_target IS NULL OR p_legacy IS NULL OR p_target = p_legacy THEN
    RETURN;
  END IF;

  SELECT * INTO v_legacy FROM contacts WHERE id = p_legacy;
  SELECT * INTO v_target FROM contacts WHERE id = p_target;
  IF v_legacy.id IS NULL OR v_target.id IS NULL THEN RETURN; END IF;

  -- Keep the human name when the twin only carries its phone number.
  IF (v_target.name IS NULL OR v_target.name = ''
      OR regexp_replace(v_target.name, '\D', '', 'g') = v_target.phone_normalized)
     AND v_legacy.name IS NOT NULL AND v_legacy.name <> ''
     AND regexp_replace(v_legacy.name, '\D', '', 'g') <> v_legacy.phone_normalized THEN
    UPDATE contacts SET name = v_legacy.name, updated_at = now() WHERE id = p_target;
  END IF;

  -- Fold the legacy contact's conversation on this line into the twin's.
  SELECT id INTO v_target_conv
  FROM conversations
  WHERE account_id = v_target.account_id
    AND whatsapp_config_id = v_target.whatsapp_config_id
    AND contact_id = p_target
  LIMIT 1;

  SELECT id INTO v_legacy_conv
  FROM conversations
  WHERE account_id = v_target.account_id
    AND whatsapp_config_id = v_target.whatsapp_config_id
    AND contact_id = p_legacy
  LIMIT 1;

  IF v_legacy_conv IS NOT NULL THEN
    IF v_target_conv IS NOT NULL THEN
      PERFORM public.merge_conversation_into(v_target_conv, v_legacy_conv, p_target);
    ELSE
      UPDATE conversations SET contact_id = p_target, updated_at = now() WHERE id = v_legacy_conv;
    END IF;
  END IF;

  UPDATE contact_notes                  SET contact_id = p_target WHERE contact_id = p_legacy;
  UPDATE deals                          SET contact_id = p_target WHERE contact_id = p_legacy;
  UPDATE notifications                  SET contact_id = p_target WHERE contact_id = p_legacy;
  UPDATE broadcast_recipients           SET contact_id = p_target WHERE contact_id = p_legacy;
  UPDATE automation_logs                SET contact_id = p_target WHERE contact_id = p_legacy;
  UPDATE automation_pending_executions  SET contact_id = p_target WHERE contact_id = p_legacy;
  UPDATE voice_calls                    SET contact_id = p_target WHERE contact_id = p_legacy;
  UPDATE whatsapp_group_participants    SET contact_id = p_target WHERE contact_id = p_legacy;

  UPDATE contact_tags ct SET contact_id = p_target
    WHERE ct.contact_id = p_legacy
      AND NOT EXISTS (
        SELECT 1 FROM contact_tags s WHERE s.contact_id = p_target AND s.tag_id = ct.tag_id
      );
  DELETE FROM contact_tags WHERE contact_id = p_legacy;

  UPDATE contact_custom_values cv SET contact_id = p_target
    WHERE cv.contact_id = p_legacy
      AND NOT EXISTS (
        SELECT 1 FROM contact_custom_values s WHERE s.contact_id = p_target AND s.custom_field_id = cv.custom_field_id
      );
  DELETE FROM contact_custom_values WHERE contact_id = p_legacy;

  UPDATE flow_runs SET contact_id = p_target
    WHERE contact_id = p_legacy AND status <> 'active';
  UPDATE flow_runs SET contact_id = p_target
    WHERE contact_id = p_legacy AND status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM flow_runs f2
        WHERE f2.account_id = v_target.account_id AND f2.contact_id = p_target AND f2.status = 'active'
      );

  FOR v_route IN
    SELECT id FROM conversation_sticky_routes
    WHERE account_id = v_target.account_id
      AND whatsapp_config_id = v_target.whatsapp_config_id
      AND contact_id = p_legacy
  LOOP
    IF EXISTS (
      SELECT 1 FROM conversation_sticky_routes r2
      WHERE r2.account_id = v_target.account_id
        AND r2.whatsapp_config_id = v_target.whatsapp_config_id
        AND r2.contact_id = p_target
        AND r2.id <> v_route.id
    ) THEN
      DELETE FROM conversation_sticky_routes WHERE id = v_route.id;
    ELSE
      UPDATE conversation_sticky_routes SET contact_id = p_target, updated_at = now() WHERE id = v_route.id;
    END IF;
  END LOOP;

  -- Safety: never cascade-delete a conversation. Only drop the legacy
  -- contact once nothing points at it any more.
  IF NOT EXISTS (SELECT 1 FROM conversations WHERE contact_id = p_legacy) THEN
    DELETE FROM contacts WHERE id = p_legacy;
  END IF;
END;
$$;

DO $$
DECLARE
  r RECORD;
  v_target UUID;
  v_survivor UUID;
  v_new_contact UUID;
  v_route RECORD;
  v_norm INTEGER := 0;
  v_merged INTEGER := 0;
  v_repointed INTEGER := 0;
  v_created INTEGER := 0;
  v_merged_contacts INTEGER := 0;
BEGIN
  -- ------------------------------------------------------------
  -- A. Normalize non-conflicting 10-digit Indian phones.
  --    (+91 lines only; skip any that already have a 91-twin.)
  -- ------------------------------------------------------------
  UPDATE contacts c
  SET phone = '91' || c.phone_normalized,
      updated_at = now()
  FROM whatsapp_config w
  WHERE w.id = c.whatsapp_config_id
    AND length(c.phone_normalized) = 10
    AND left(c.phone_normalized, 1) IN ('6', '7', '8', '9')
    AND w.display_phone_number LIKE '+91%'
    AND NOT EXISTS (
      SELECT 1 FROM contacts t
      WHERE t.account_id = c.account_id
        AND t.whatsapp_config_id = c.whatsapp_config_id
        AND t.phone_normalized = '91' || c.phone_normalized
    );
  GET DIAGNOSTICS v_norm = ROW_COUNT;

  -- ------------------------------------------------------------
  -- B. Re-home conversations whose line differs from their contact.
  --    Snapshot first — the loop mutates conversations/contacts.
  -- ------------------------------------------------------------
  CREATE TEMP TABLE IF NOT EXISTS tmp_line_mismatch (
    conv_id UUID,
    account_id UUID,
    line_id UUID,
    contact_id UUID,
    phone_normalized TEXT
  ) ON COMMIT DROP;
  TRUNCATE tmp_line_mismatch;
  INSERT INTO tmp_line_mismatch
  SELECT cv.id, cv.account_id, cv.whatsapp_config_id, c.id, c.phone_normalized
  FROM conversations cv
  JOIN contacts c ON c.id = cv.contact_id
  WHERE cv.whatsapp_config_id IS NOT NULL
    AND cv.whatsapp_config_id IS DISTINCT FROM c.whatsapp_config_id;

  FOR r IN SELECT * FROM tmp_line_mismatch ORDER BY conv_id LOOP
    -- Find the conversation line's own contact for this phone.
    SELECT t.id INTO v_target
    FROM contacts t
    WHERE t.account_id = r.account_id
      AND t.whatsapp_config_id = r.line_id
      AND t.id <> r.contact_id
      AND (t.phone_normalized = r.phone_normalized
           OR right(t.phone_normalized, 8) = right(r.phone_normalized, 8))
    ORDER BY (t.phone_normalized = r.phone_normalized) DESC, t.created_at ASC
    LIMIT 1;

    IF v_target IS NULL THEN
      -- Create the line's own contact from the foreign contact's record.
      INSERT INTO contacts (account_id, user_id, phone, name, email, company, avatar_url, whatsapp_config_id, created_at, updated_at)
      SELECT c.account_id, c.user_id, c.phone, c.name, c.email, c.company, c.avatar_url, r.line_id, c.created_at, now()
      FROM contacts c
      WHERE c.id = r.contact_id
      RETURNING id INTO v_new_contact;
      v_target := v_new_contact;
      v_created := v_created + 1;
    END IF;

    -- Does the target already have a conversation on this line?
    SELECT cv2.id INTO v_survivor
    FROM conversations cv2
    WHERE cv2.account_id = r.account_id
      AND cv2.whatsapp_config_id = r.line_id
      AND cv2.contact_id = v_target
      AND cv2.id <> r.conv_id
    LIMIT 1;

    IF v_survivor IS NOT NULL THEN
      PERFORM public.merge_conversation_into(v_survivor, r.conv_id, v_target);
      v_merged := v_merged + 1;
    ELSE
      UPDATE conversations SET contact_id = v_target, updated_at = now() WHERE id = r.conv_id;
      UPDATE voice_calls SET contact_id = v_target WHERE conversation_id = r.conv_id;
      UPDATE notifications SET contact_id = v_target WHERE conversation_id = r.conv_id;
      UPDATE flow_runs SET contact_id = v_target WHERE conversation_id = r.conv_id AND status <> 'active';
      UPDATE flow_runs SET contact_id = v_target WHERE conversation_id = r.conv_id AND status = 'active'
        AND NOT EXISTS (
          SELECT 1 FROM flow_runs f2
          WHERE f2.account_id = r.account_id AND f2.contact_id = v_target AND f2.status = 'active'
        );
      v_repointed := v_repointed + 1;
    END IF;

    -- Sticky routes for the foreign contact on this line follow the
    -- line's own contact (drop duplicates when one already exists).
    FOR v_route IN
      SELECT id FROM conversation_sticky_routes
      WHERE account_id = r.account_id
        AND whatsapp_config_id = r.line_id
        AND contact_id = r.contact_id
    LOOP
      IF EXISTS (
        SELECT 1 FROM conversation_sticky_routes r2
        WHERE r2.account_id = r.account_id
          AND r2.whatsapp_config_id = r.line_id
          AND r2.contact_id = v_target
          AND r2.id <> v_route.id
      ) THEN
        DELETE FROM conversation_sticky_routes WHERE id = v_route.id;
      ELSE
        UPDATE conversation_sticky_routes SET contact_id = v_target, updated_at = now() WHERE id = v_route.id;
      END IF;
    END LOOP;
  END LOOP;

  -- ------------------------------------------------------------
  -- C. Merge same-line format conflicts (legacy 10-digit contact
  --    with a 91-prefixed twin on the same +91 line).
  -- ------------------------------------------------------------
  FOR r IN
    SELECT c.id AS legacy_id, t.id AS target_id
    FROM contacts c
    JOIN whatsapp_config w ON w.id = c.whatsapp_config_id
    JOIN contacts t
      ON t.account_id = c.account_id
     AND t.whatsapp_config_id = c.whatsapp_config_id
     AND t.phone_normalized = '91' || c.phone_normalized
     AND t.id <> c.id
    WHERE length(c.phone_normalized) = 10
      AND left(c.phone_normalized, 1) IN ('6', '7', '8', '9')
      AND w.display_phone_number LIKE '+91%'
    ORDER BY c.created_at ASC
  LOOP
    PERFORM public.merge_contact_into(r.target_id, r.legacy_id);
    v_merged_contacts := v_merged_contacts + 1;
  END LOOP;

  RAISE NOTICE 'contact line consistency: normalized=% repointed=% merged_convs=% created_contacts=% merged_contacts=%',
    v_norm, v_repointed, v_merged, v_created, v_merged_contacts;
END $$;
