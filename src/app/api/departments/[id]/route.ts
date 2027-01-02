// ============================================================
// /api/departments/[id]
//
//   PATCH  — rename a department / change its slug or color.
//   DELETE — remove a department (members cascade, conversations
//            and voice calls are unlinked via ON DELETE SET NULL).
//
// Write requires settings.manage. Every statement is scoped by
// account_id as well as id, so an admin can never touch another
// account's department by guessing a UUID.
// ============================================================

import { NextResponse } from 'next/server';

import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import {
  isValidDepartmentSlug,
  normalizeDepartmentSlug,
} from '@/lib/departments/slug';

const NAME_MAX = 60;
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('settings.manage');
    const { id } = await params;
    if (!UUID_PATTERN.test(id)) {
      return NextResponse.json(
        { error: 'Department not found' },
        { status: 404 }
      );
    }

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

    const updates: Record<string, unknown> = {};

    if (body.name !== undefined) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > NAME_MAX) {
        return NextResponse.json(
          { error: `Department name is required (1-${NAME_MAX} characters)` },
          { status: 400 }
        );
      }
      updates.name = name;
    }

    if (body.slug !== undefined) {
      const slug =
        typeof body.slug === 'string' ? normalizeDepartmentSlug(body.slug) : '';
      if (!isValidDepartmentSlug(slug)) {
        return NextResponse.json(
          {
            error:
              'Slug must be 1-40 characters of lowercase letters, digits, "-" or "_"',
          },
          { status: 400 }
        );
      }
      updates.slug = slug;
    }

    if (body.color !== undefined) {
      if (body.color === null || body.color === '') {
        updates.color = null;
      } else if (
        typeof body.color !== 'string' ||
        !COLOR_PATTERN.test(body.color)
      ) {
        return NextResponse.json(
          { error: 'Color must be a #rrggbb hex value' },
          { status: 400 }
        );
      } else {
        updates.color = body.color.toLowerCase();
      }
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json(
        { error: 'Provide at least one of name, slug or color' },
        { status: 400 }
      );
    }

    const { data, error } = await ctx.supabase
      .from('departments')
      .update(updates)
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select('id, name, slug, color, created_at')
      .maybeSingle();

    if (error) {
      if (error.code === '23505') {
        return NextResponse.json(
          { error: 'A department with that name or slug already exists' },
          { status: 409 }
        );
      }
      console.error('[PATCH /api/departments/[id]] update error:', error);
      return NextResponse.json(
        { error: 'Failed to update department' },
        { status: 500 }
      );
    }
    if (!data) {
      return NextResponse.json(
        { error: 'Department not found' },
        { status: 404 }
      );
    }

    return NextResponse.json({ department: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('settings.manage');
    const { id } = await params;
    if (!UUID_PATTERN.test(id)) {
      return NextResponse.json(
        { error: 'Department not found' },
        { status: 404 }
      );
    }

    const { data, error } = await ctx.supabase
      .from('departments')
      .delete()
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select('id')
      .maybeSingle();

    if (error) {
      console.error('[DELETE /api/departments/[id]] delete error:', error);
      return NextResponse.json(
        { error: 'Failed to delete department' },
        { status: 500 }
      );
    }
    if (!data) {
      return NextResponse.json(
        { error: 'Department not found' },
        { status: 404 }
      );
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
