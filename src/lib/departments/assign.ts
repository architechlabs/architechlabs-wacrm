import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Department routing helpers — shared by the automation engine's
 * `assign_department` step (and later the flow handoff extension).
 *
 * Round-robin semantics: candidates are the department's ACTIVE members
 * at the lowest populated escalation level — L1 is first-line, L2/L3 are
 * escalation targets and only enter the rotation when no lower level
 * exists. Within the candidates the member whose `last_assigned_at`
 * cursor is oldest (never-assigned first) goes next, and the cursor is
 * stamped as part of the pick. Two concurrent picks can theoretically
 * choose the same member (read-modify-write race) — harmless at CRM
 * scale, and documented rather than locked.
 */

interface MemberRow {
  user_id: string;
  level: number;
  last_assigned_at: string | null;
  created_at: string;
}

/** Pick the next round-robin member of a department, or null when the
    department has no active members. Stamps the winner's cursor. */
export async function pickNextDepartmentMember(
  db: SupabaseClient,
  accountId: string,
  departmentId: string,
): Promise<string | null> {
  const { data: memberRows, error } = await db
    .from('department_members')
    .select('user_id, level, last_assigned_at, created_at')
    .eq('account_id', accountId)
    .eq('department_id', departmentId);
  if (error || !memberRows?.length) return null;

  const { data: activeRows } = await db
    .from('account_members')
    .select('user_id')
    .eq('account_id', accountId)
    .eq('status', 'active');
  const activeIds = new Set(
    ((activeRows ?? []) as Array<{ user_id: string }>).map((r) => r.user_id),
  );

  const candidates = (memberRows as MemberRow[]).filter((r) =>
    activeIds.has(r.user_id),
  );
  if (!candidates.length) return null;

  // First-line first: only members at the lowest populated level rotate.
  const minLevel = Math.min(...candidates.map((r) => Number(r.level)));
  const rotation = candidates.filter((r) => Number(r.level) === minLevel);

  rotation.sort((a, b) => {
    // Never-assigned (NULL) members go first, then oldest-assigned.
    const at = a.last_assigned_at ? new Date(a.last_assigned_at).getTime() : 0;
    const bt = b.last_assigned_at ? new Date(b.last_assigned_at).getTime() : 0;
    if (at !== bt) return at - bt;
    const ac = new Date(a.created_at).getTime();
    const bc = new Date(b.created_at).getTime();
    if (ac !== bc) return ac - bc;
    return a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0;
  });

  const winner = rotation[0];
  await db
    .from('department_members')
    .update({ last_assigned_at: new Date().toISOString() })
    .eq('account_id', accountId)
    .eq('department_id', departmentId)
    .eq('user_id', winner.user_id);
  return winner.user_id;
}

export type DepartmentAssignMode = 'round_robin' | 'none';

export interface ApplyDepartmentResult {
  /** The agent the conversation was assigned to — null in 'none' mode
      or when the department has no active members to rotate to. */
  assignedAgentId: string | null;
}

/**
 * Route conversation(s) into a department. Sets `department_id` always;
 * in `round_robin` mode also assigns the next rotating member. Returns
 * null when the department does not belong to the account (defense in
 * depth — service-role callers bypass RLS) or when no target scope was
 * given.
 */
export async function applyDepartmentToConversation(
  db: SupabaseClient,
  args: {
    accountId: string;
    departmentId: string;
    mode: DepartmentAssignMode;
    /** Preferred scope — the exact conversation. */
    conversationId?: string | null;
    /** Fallback scope — every conversation of this contact in the account
        (mirrors the assign_conversation automation step). */
    contactId?: string | null;
  },
): Promise<ApplyDepartmentResult | null> {
  const { accountId, departmentId, mode, conversationId, contactId } = args;
  if (!conversationId && !contactId) return null;

  const { data: department } = await db
    .from('departments')
    .select('id')
    .eq('id', departmentId)
    .eq('account_id', accountId)
    .maybeSingle();
  if (!department) return null;

  const agentId =
    mode === 'round_robin'
      ? await pickNextDepartmentMember(db, accountId, departmentId)
      : null;

  const update: Record<string, unknown> = {
    department_id: departmentId,
    updated_at: new Date().toISOString(),
  };
  if (agentId) update.assigned_agent_id = agentId;

  let query = db
    .from('conversations')
    .update(update)
    .eq('account_id', accountId);
  if (conversationId) {
    query = query.eq('id', conversationId);
  } else {
    query = query.eq('contact_id', contactId as string);
  }
  await query;

  return { assignedAgentId: agentId };
}
