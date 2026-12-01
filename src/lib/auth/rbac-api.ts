import { NextResponse } from 'next/server';
import { toErrorResponse } from './account';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';

export function rbacMutationLimit(request: Request, userId: string) {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) {
    return NextResponse.json(
      { error: 'Cross-origin mutation refused' },
      { status: 403 }
    );
  }
  const result = checkRateLimit(`rbac:${userId}`, RATE_LIMITS.adminAction);
  return result.success ? null : rateLimitResponse(result);
}

export async function readRbacBody(
  request: Request
): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('Invalid body');
  let bytes = 0;
  const parts: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 65536) {
        await reader.cancel();
        throw new Error('Body too large');
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const buffer = new Uint8Array(bytes);
  let offset = 0;
  for (const part of parts) {
    buffer.set(part, offset);
    offset += part.length;
  }
  const body: unknown = JSON.parse(new TextDecoder().decode(buffer));
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new Error('Invalid body');
  return body as Record<string, unknown>;
}

export function rpcResult(
  data: unknown,
  error: { code: string; message: string } | null
) {
  if (!error)
    return NextResponse.json(
      { data },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  const status =
    error.code === '42501'
      ? 403
      : ['22023', '22P02', '23514', '23502'].includes(error.code)
        ? 400
        : ['23505', '23503', '23001', '40001'].includes(error.code)
          ? 409
          : 500;
  const message =
    status === 403
      ? error.message
      : status === 400
        ? 'Invalid access change'
        : status === 409
          ? error.code === '40001'
            ? error.message
            : 'This change conflicts with an existing assignment'
          : 'Access operation failed';
  return NextResponse.json({ error: message }, { status });
}

export function rbacError(error: unknown) {
  if (
    error instanceof SyntaxError ||
    (error instanceof Error &&
      ['Invalid body', 'Body too large'].includes(error.message))
  ) {
    return NextResponse.json(
      { error: 'Invalid JSON body (maximum 64 KiB)' },
      { status: 400 }
    );
  }
  return toErrorResponse(error);
}

export function pagination(url: URL) {
  const limit = Number(url.searchParams.get('limit') ?? '100');
  const offset = Number(url.searchParams.get('offset') ?? '0');
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 200 ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > 100000
  )
    return null;
  return { p_limit: limit, p_offset: offset };
}
