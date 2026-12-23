import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { SimsonApiError } from '@/lib/simson/client';
import {
  accountTrunkLine,
  PLAIN_ERRORS,
  setTrunkRouting,
} from '@/lib/simson/trunks';

const CHOICES = ['always', 'no_answer', 'site'] as const;

/** Change when incoming calls on one of the account's numbers ring here. */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ lineId: string }> }
) {
  try {
    const { accountId } = await requireRole('admin');
    const { lineId } = await context.params;
    const body = (await request.json().catch(() => null)) as {
      incoming?: unknown;
    } | null;
    const incoming = CHOICES.find((choice) => choice === body?.incoming);
    if (!incoming)
      return NextResponse.json(
        { error: 'Choose when this number should ring in the app.' },
        { status: 400 }
      );

    const line = await accountTrunkLine(accountId, lineId);
    if (incoming !== 'site' && !line.incoming_media_id)
      return NextResponse.json(
        {
          error:
            'This number is not set up to ring in this app. Please contact us.',
        },
        { status: 409 }
      );
    if (incoming !== line.incoming) await setTrunkRouting(line, incoming);
    return NextResponse.json({ incoming });
  } catch (error) {
    if (error instanceof SimsonApiError) {
      return NextResponse.json(
        {
          error:
            error.status === 409 && !PLAIN_ERRORS[error.code]
              ? 'This setting just changed. Reload and try again.'
              : error.message,
          code: error.code,
        },
        { status: error.status }
      );
    }
    return toErrorResponse(error);
  }
}
