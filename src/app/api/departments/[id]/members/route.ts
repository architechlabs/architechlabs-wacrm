// ============================================================
// /api/departments/[id]/members
//
//   POST   — add a member to a department, or change their level
//            (upsert on department_id + user_id). Body:
//            { user_id, level? } — level 1-3, default 1.
//   DELETE — remove a member: ?user_id=<uuid>.
//
// Write requires settings.manage. The department is verified to
// belong to the caller's account; the composite FK to
// account_members rejects users who are not in the organization.
// ============================================================

import { NextResponse } from 'next/server';

import { requirePermission, toErrorResponse } from '@/lib/auth/account';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function departmentInAccount(
  ctx: Awaited<ReturnType<typeof requirePermission>>,
  id: string
): Promise<boolean> {
  if (!UUID_PATTERN.test(id)) return false;
  const { data, error } = await ctx.supabase
    .from('departments')
    .select('id')
    .eq('id', id)
    .eq('account_id', ctx.accountId)
    .maybeSingle();
  return !error && Boolean(data);
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('settings.manage');
    const { id } = await params;

    const body = (await request.json().catch(() => null)) as {
      user_id?: unknown;
      level?: unknown;
    } | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json(
        { error: 'Request body must be a JSON object' },
        { status: 400 }
      );
    }

    const userId = typeof body.user_id === 'string' ? body.user_id : '';
    if (!UUID_PATTERN.test(userId)) {
      return NextResponse.json(
        { error: 'user_id must be a valid UUID' },
        { status: 400 }
      );
    }

    let level = 1;
    if (body.level !== undefined && body.level !== null) {
      if (
        typeof body.level !== 'number' ||
        !Number.isInteger(body.level) ||
        body.level < 1 ||
        body.level > 3
      ) {
        return NextResponse.json(
          { error: 'level must be 1, 2 or 3' },
          { status: 400 }
        );
      }
      level = body.level;
    }

    if (!(await departmentInAccount(ctx, id))) {
      return NextResponse.json(
        { error: 'Department not found' },
        { status: 404 }
      );
    }

    const { data, error } = await ctx.supabase
      .from('department_members')
      .upsert(
        {
          account_id: ctx.accountId,
          department_id: id,
          user_id: userId,
          level,
        },
        { onConflict: 'department_id,user_id' }
      )
      .select('department_id, user_id, level, created_at')
      .single();

    if (error) {
      if (error.code === '23503') {
        return NextResponse.json(
          { error: 'User is not a member of this organization' },
          { status: 400 }
        );
      }
      console.error(
        '[POST /api/departments/[id]/members] upsert error:',
        error
      );
      return NextResponse.json(
        { error: 'Failed to save department member' },
        { status: 500 }
      );
    }

    return NextResponse.json({ member: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requirePermission('settings.manage');
    const { id } = await params;

    const userId = new URL(request.url).searchParams.get('user_id') ?? '';
    if (!UUID_PATTERN.test(userId)) {
      return NextResponse.json(
        { error: 'user_id query parameter must be a valid UUID' },
        { status: 400 }
      );
    }

    if (!(await departmentInAccount(ctx, id))) {
      return NextResponse.json(
        { error: 'Department not found' },
        { status: 404 }
      );
    }

    const { data, error } = await ctx.supabase
      .from('department_members')
      .delete()
      .eq('department_id', id)
      .eq('user_id', userId)
      .eq('account_id', ctx.accountId)
      .select('user_id')
      .maybeSingle();

    if (error) {
      console.error(
        '[DELETE /api/departments/[id]/members] delete error:',
        error
      );
      return NextResponse.json(
        { error: 'Failed to remove department member' },
        { status: 500 }
      );
    }
    if (!data) {
      return NextResponse.json(
        { error: 'Department member not found' },
        { status: 404 }
      );
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
