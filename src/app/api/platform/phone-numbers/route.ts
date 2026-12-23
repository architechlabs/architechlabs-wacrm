import { NextResponse } from 'next/server';
import { requirePlatformOwner } from '@/lib/auth/permissions';
import {
  rbacError,
  rbacMutationLimit,
  readRbacBody,
} from '@/lib/auth/rbac-api';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import type { PlatformPhoneView } from '@/lib/phone/types';
import { SimsonApiError } from '@/lib/simson/client';
import {
  allTrunkLines,
  buyTrunkLine,
  canSavePhoneLines,
  getTrunkWallet,
  isTrunkUnavailable,
  listTrunkOffers,
  priceOffers,
  recordPurchase,
  savePhoneLines,
} from '@/lib/simson/trunks';

const UUID =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const NO_STORE = { headers: { 'Cache-Control': 'private, no-store' } };

const UNAVAILABLE =
  'That number is no longer available. It may already belong to another organization.';

// The platform owner runs the Simson wallet, so they get the real cause.
const ASSIGN_ERRORS: Record<string, string> = {
  insufficient_credits:
    'Not enough credit in the Simson wallet. Add credit in Simson, then try again.',
  price_changed: 'The price changed. Review it and try again.',
  line_unavailable: UNAVAILABLE,
};

function failure(error: unknown) {
  if (error instanceof SimsonApiError)
    return NextResponse.json(
      {
        error: ASSIGN_ERRORS[error.code] ?? error.message,
        code: error.code,
      },
      { status: error.status }
    );
  return rbacError(error);
}

const refuse = (error: string, status: number) =>
  NextResponse.json({ error }, { status });

/** Numbers that can be assigned, and who holds the rest. */
export async function GET() {
  try {
    await requirePlatformOwner();
    let offers, lines, wallet;
    try {
      [offers, lines, wallet] = await Promise.all([
        listTrunkOffers(),
        allTrunkLines(),
        getTrunkWallet(),
      ]);
    } catch (error) {
      if (!isTrunkUnavailable(error)) throw error;
      return NextResponse.json(
        {
          available: false,
          ready: false,
          currency: '',
          balance: 0,
          offers: [],
          lines: [],
        } satisfies PlatformPhoneView,
        NO_STORE
      );
    }
    return NextResponse.json(
      {
        available: true,
        ready: await canSavePhoneLines(),
        currency: wallet.currency,
        balance: wallet.balance * wallet.minor_per_credit,
        offers: priceOffers(offers, wallet),
        lines: lines.map((line) => ({
          id: line.line_id,
          number: line.number,
          kind: line.kind,
          accountId: line.customer_ref,
          paused: line.status !== 'assigned',
          canRingHere: Boolean(line.incoming_media_id),
        })),
      } satisfies PlatformPhoneView,
      NO_STORE
    );
  } catch (error) {
    return failure(error);
  }
}

/**
 * POST /api/platform/phone-numbers — give a number to an organization,
 * spending Simson credit. Body: { account_id, offer_id, expected_credits }.
 * Sending it again never charges twice.
 */
export async function POST(request: Request) {
  try {
    const { userId } = await requirePlatformOwner();
    const limited = rbacMutationLimit(request, userId);
    if (limited) return limited;
    const body = await readRbacBody(request);
    const { account_id: accountId, offer_id: offerId } = body;
    const credits = body.expected_credits;
    if (
      typeof accountId !== 'string' ||
      !UUID.test(accountId) ||
      typeof offerId !== 'string' ||
      !UUID.test(offerId) ||
      typeof credits !== 'number' ||
      !Number.isInteger(credits)
    )
      return refuse('Choose an organization and a number.', 400);

    // A mistyped id would spend credit on a number nobody can use.
    const { data: account, error } = await supabaseAdmin()
      .from('accounts')
      .select('id,status')
      .eq('id', accountId)
      .maybeSingle();
    if (error) throw error;
    if (!account) return refuse('Organization not found.', 404);
    if (account.status !== 'active')
      return refuse('Reactivate this organization first.', 409);

    const offer = (await listTrunkOffers()).find(
      (item) => item.offer_id === offerId
    );
    if (offer && offer.assignment_credits !== credits)
      return refuse(ASSIGN_ERRORS.price_changed, 409);
    // No longer offered: success only if this organization already has it.
    const owned = offer
      ? undefined
      : (await allTrunkLines()).find(
          (line) => line.offer_id === offerId && line.customer_ref === accountId
        );
    if (!offer && !owned) return refuse(UNAVAILABLE, 409);
    if (!(await canSavePhoneLines()))
      return refuse(
        'The database is not ready for phone numbers yet. Nothing was charged.',
        503
      );

    const line = owned ?? (await buyTrunkLine(accountId, offerId, credits));
    await recordPurchase(accountId, userId, line);
    await savePhoneLines(accountId, [line]);
    return NextResponse.json({ id: line.line_id, number: line.number });
  } catch (error) {
    return failure(error);
  }
}
