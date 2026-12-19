import { NextResponse } from 'next/server';
import { requirePlatformOwner } from '@/lib/auth/permissions';
import { pagination, rbacError, rpcResult } from '@/lib/auth/rbac-api';
import {
  AUDIT_CATEGORIES,
  actionsForCategory,
  actionsMatchingSearch,
  includeReadsForCategory,
  type AuditCategory,
} from '@/lib/platform/audit-presentation';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTOR_KINDS = new Set(['member', 'platform_owner', 'system']);
const CATEGORY_IDS = new Set<string>(
  AUDIT_CATEGORIES.map((category) => category.id)
);

function parseDate(value: string | null): string | null | undefined {
  if (value === null || value.trim() === '') return null;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return undefined;
  return new Date(time).toISOString();
}

/**
 * GET /api/platform/audit — plain-language audit activity feed.
 * Platform Owner only. Filters are validated here so malformed input never
 * reaches the database; enrichment and filtering happen in platform_audit_read.
 */
export async function GET(request: Request) {
  try {
    const { supabase } = await requirePlatformOwner();
    const url = new URL(request.url);
    const page = pagination(url);
    if (!page) {
      return NextResponse.json(
        { error: 'Invalid pagination' },
        { status: 400 }
      );
    }

    const accountId = (url.searchParams.get('account_id') ?? '').trim();
    if (accountId && !UUID_RE.test(accountId)) {
      return NextResponse.json(
        { error: 'Invalid organization' },
        { status: 400 }
      );
    }

    const actorId = (url.searchParams.get('actor_id') ?? '').trim();
    if (actorId && !UUID_RE.test(actorId)) {
      return NextResponse.json(
        { error: 'Invalid person filter' },
        { status: 400 }
      );
    }

    const actorKind = (url.searchParams.get('actor_kind') ?? '').trim();
    if (actorKind && !ACTOR_KINDS.has(actorKind)) {
      return NextResponse.json(
        { error: 'Invalid actor kind' },
        { status: 400 }
      );
    }

    const categoryParam = (url.searchParams.get('category') ?? 'all').trim();
    const category = (categoryParam || 'all') as AuditCategory;
    if (!CATEGORY_IDS.has(category)) {
      return NextResponse.json({ error: 'Invalid category' }, { status: 400 });
    }

    const search = (url.searchParams.get('search') ?? '').trim();
    if (search.length > 100) {
      return NextResponse.json(
        { error: 'Search term too long' },
        { status: 400 }
      );
    }

    const from = parseDate(url.searchParams.get('from'));
    const to = parseDate(url.searchParams.get('to'));
    if (from === undefined || to === undefined) {
      return NextResponse.json(
        { error: 'Invalid date range' },
        { status: 400 }
      );
    }
    if (from && to && Date.parse(from) > Date.parse(to)) {
      return NextResponse.json(
        { error: 'Invalid date range' },
        { status: 400 }
      );
    }

    const actions = actionsForCategory(category);
    const searchActions = search ? actionsMatchingSearch(search) : [];

    const { data, error } = await supabase.rpc('platform_audit_read', {
      p_account: accountId || null,
      p_limit: page.p_limit,
      p_offset: page.p_offset,
      p_search: search || null,
      p_actions: actions,
      p_search_actions: searchActions.length > 0 ? searchActions : null,
      p_actor_id: actorId || null,
      p_actor_kind: actorKind || null,
      p_include_reads: includeReadsForCategory(category),
      p_from: from,
      p_to: to,
    });
    return rpcResult(data, error);
  } catch (error) {
    return rbacError(error);
  }
}
