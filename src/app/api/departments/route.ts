// ============================================================
// /api/departments
//
//   GET  — list this account's departments with their members
//          (name + avatar + escalation level) and the account
//          roster for the member picker.
//   POST — create a department.
//
// Read requires settings.view, write requires settings.manage
// (also enforced by RLS on departments / department_members).
// ============================================================

import { NextResponse } from 'next/server';

import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import {
  departmentSlugFromName,
  isValidDepartmentSlug,
  normalizeDepartmentSlug,
} from '@/lib/departments/slug';

const NAME_MAX = 60;
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

interface ProfileRow {
  user_id: string;
  full_name: string | null;
  avatar_url: string | null;
}

interface DepartmentRow {
  id: string;
  name: string;
  slug: string;
  color: string | null;
  created_at: string;
}

interface DepartmentMemberRow {
  department_id: string;
  user_id: string;
  level: number;
}

interface MemberEntry {
  user_id: string;
  full_name: string | null;
  avatar_url: string | null;
  level: number;
}

const NO_STORE = { headers: { 'Cache-Control': 'private, no-store' } };

export async function GET() {
  try {
    const ctx = await requirePermission('settings.view');

    const [departmentsRes, membersRes, profilesRes] = await Promise.all([
      ctx.supabase
        .from('departments')
        .select('id, name, slug, color, created_at')
        .eq('account_id', ctx.accountId)
        .order('name', { ascending: true }),
      ctx.supabase
        .from('department_members')
        .select('department_id, user_id, level')
        .eq('account_id', ctx.accountId),
      ctx.supabase
        .from('profiles')
        .select('user_id, full_name, avatar_url')
        .eq('account_id', ctx.accountId),
    ]);

    if (departmentsRes.error || membersRes.error || profilesRes.error) {
      console.error(
        '[GET /api/departments] fetch error:',
        departmentsRes.error ?? membersRes.error ?? profilesRes.error
      );
      return NextResponse.json(
        { error: 'Failed to load departments' },
        { status: 500 }
      );
    }

    const profiles = new Map<string, ProfileRow>(
      ((profilesRes.data ?? []) as ProfileRow[]).map((p) => [p.user_id, p])
    );

    const membersByDepartment = new Map<string, MemberEntry[]>();
    for (const row of (membersRes.data ?? []) as DepartmentMemberRow[]) {
      const profile = profiles.get(row.user_id);
      const list = membersByDepartment.get(row.department_id) ?? [];
      list.push({
        user_id: row.user_id,
        full_name: profile?.full_name ?? null,
        avatar_url: profile?.avatar_url ?? null,
        level: row.level,
      });
      membersByDepartment.set(row.department_id, list);
    }

    const departments = ((departmentsRes.data ?? []) as DepartmentRow[]).map(
      (department) => ({
        ...department,
        members: (membersByDepartment.get(department.id) ?? []).sort((a, b) =>
          (a.full_name ?? '').localeCompare(b.full_name ?? '')
        ),
      })
    );

    const roster = [...profiles.values()]
      .map((p) => ({
        user_id: p.user_id,
        full_name: p.full_name,
        avatar_url: p.avatar_url,
      }))
      .sort((a, b) => (a.full_name ?? '').localeCompare(b.full_name ?? ''));

    return NextResponse.json({ departments, members: roster }, NO_STORE);
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requirePermission('settings.manage');

    const body = (await request.json().catch(() => null)) as {
      name?: unknown;
      slug?: unknown;
      color?: unknown;
    } | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json(
        { error: 'Request body must be a JSON object' },
        { status: 400 }
      );
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > NAME_MAX) {
      return NextResponse.json(
        { error: `Department name is required (1-${NAME_MAX} characters)` },
        { status: 400 }
      );
    }

    const slug =
      typeof body.slug === 'string' && body.slug.trim()
        ? normalizeDepartmentSlug(body.slug)
        : departmentSlugFromName(name);
    if (!isValidDepartmentSlug(slug)) {
      return NextResponse.json(
        {
          error:
            'Slug must be 1-40 characters of lowercase letters, digits, "-" or "_"',
        },
        { status: 400 }
      );
    }

    let color: string | null = null;
    if (body.color !== undefined && body.color !== null && body.color !== '') {
      if (typeof body.color !== 'string' || !COLOR_PATTERN.test(body.color)) {
        return NextResponse.json(
          { error: 'Color must be a #rrggbb hex value' },
          { status: 400 }
        );
      }
      color = body.color.toLowerCase();
    }

    const { data, error } = await ctx.supabase
      .from('departments')
      .insert({ account_id: ctx.accountId, name, slug, color })
      .select('id, name, slug, color, created_at')
      .single();

    if (error) {
      if (error.code === '23505') {
        return NextResponse.json(
          { error: 'A department with that name or slug already exists' },
          { status: 409 }
        );
      }
      console.error('[POST /api/departments] insert error:', error);
      return NextResponse.json(
        { error: 'Failed to create department' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { department: { ...data, members: [] } },
      { status: 201 }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
