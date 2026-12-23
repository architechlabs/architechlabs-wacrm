import { NextResponse } from 'next/server';
import {
  requireAnyPermission,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account';
import { hasMinRole } from '@/lib/auth/roles';
import type { PhoneNumbersView, PhoneOffer } from '@/lib/phone/types';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { SimsonApiError } from '@/lib/simson/client';
import {
  accountTrunkLines,
  buyTrunkLine,
  canBuyNumbers,
  canSavePhoneLines,
  getTrunkWallet,
  isTrunkUnavailable,
  listTrunkOffers,
  priceOffers,
  recordPurchase,
  savePhoneLines,
  type TrunkOffer,
} from '@/lib/simson/trunks';

const NO_STORE = { headers: { 'Cache-Control': 'private, no-store' } };

const HIDDEN: PhoneNumbersView = {
  enabled: false,
  isAdmin: false,
  numbers: [],
  offers: [],
  contactUs: false,
  canBuy: false,
  setupPending: false,
};

async function pricedOffers(offers: TrunkOffer[]): Promise<PhoneOffer[]> {
  if (!offers.length) return [];
  // Only the price per credit leaves this route: the wallet and its
  // balance belong to the operator and are shared by every account.
  return priceOffers(offers, await getTrunkWallet());
}

export async function GET() {
  try {
    const { supabase, accountId, role } = await requireAnyPermission([
      'calls.view',
      'calls.make',
      'calls.receive',
    ]);
    const isAdmin = hasMinRole(role, 'admin');

    let lines;
    let offers: TrunkOffer[] = [];
    try {
      lines = await accountTrunkLines(accountId);
      if (isAdmin) offers = await listTrunkOffers();
    } catch (error) {
      if (isTrunkUnavailable(error))
        return NextResponse.json({ ...HIDDEN, isAdmin }, NO_STORE);
      throw error;
    }
    // Nothing works before the database has the phone tables: say so.
    if (!(await canSavePhoneLines()))
      return NextResponse.json(
        {
          ...HIDDEN,
          enabled: isAdmin && lines.length + offers.length > 0,
          isAdmin,
          setupPending: true,
        } satisfies PhoneNumbersView,
        NO_STORE
      );
    const withoutRoute = await savePhoneLines(accountId, lines);

    const visible = await Promise.all(
      lines.map(async (line) => {
        const { data, error } = await supabase.rpc('can_access_line', {
          target_account_id: accountId,
          line_id: line.line_id,
        });
        if (error) throw error;
        return data === true;
      })
    );
    const numbers = lines
      .filter((_, index) => visible[index])
      .map((line) => ({
        id: line.line_id,
        number: line.number,
        kind: line.kind,
        paused: line.status !== 'assigned',
        incoming: line.incoming,
        canRingHere:
          Boolean(line.incoming_media_id) && !withoutRoute.has(line.line_id),
      }));
    const canBuy = canBuyNumbers(accountId, role);

    return NextResponse.json(
      {
        enabled: numbers.length > 0 || offers.length > 0,
        isAdmin,
        numbers,
        offers: canBuy ? await pricedOffers(offers) : [],
        contactUs: !canBuy && offers.length > 0,
        canBuy,
        setupPending: false,
      } satisfies PhoneNumbersView,
      NO_STORE
    );
  } catch (error) {
    if (error instanceof SimsonApiError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    return toErrorResponse(error);
  }
}

const UNAVAILABLE = 'That number is no longer available. Pick another one.';
const CANNOT_BUY = 'Numbers cannot be bought right now. Please contact us.';

// The shared wallet is the operator's, so its errors are not the customer's.
const BUY_ERRORS: Record<string, string> = {
  insufficient_credits: CANNOT_BUY,
  price_changed: 'The price changed. Please review it and try again.',
  line_unavailable: UNAVAILABLE,
};

export async function POST(request: Request) {
  try {
    const { accountId, userId, role } = await requireRole('admin');
    if (!canBuyNumbers(accountId, role))
      return NextResponse.json(
        { error: 'Contact us to get a number.' },
        { status: 403 }
      );
    const limit = checkRateLimit(
      `phone-number-buy:${userId}`,
      RATE_LIMITS.send
    );
    if (!limit.success) return rateLimitResponse(limit);

    const body = (await request.json().catch(() => null)) as {
      offer_id?: unknown;
      expected_credits?: unknown;
    } | null;
    if (
      typeof body?.offer_id !== 'string' ||
      typeof body.expected_credits !== 'number'
    )
      return NextResponse.json(
        { error: 'offer_id and expected_credits are required' },
        { status: 400 }
      );

    const offer = (await listTrunkOffers()).find(
      (item) => item.offer_id === body.offer_id
    );
    if (!offer) {
      // A repeat of a purchase that already went through is a success.
      const owned = (await accountTrunkLines(accountId)).find(
        (line) => line.offer_id === body.offer_id
      );
      if (!owned)
        return NextResponse.json({ error: UNAVAILABLE }, { status: 409 });
      await savePhoneLines(accountId, [owned]);
      await recordPurchase(accountId, userId, owned);
      return NextResponse.json({ id: owned.line_id, number: owned.number });
    }
    if (offer.assignment_credits !== body.expected_credits)
      return NextResponse.json(
        { error: BUY_ERRORS.price_changed },
        { status: 409 }
      );

    if (!(await canSavePhoneLines()))
      return NextResponse.json({ error: CANNOT_BUY }, { status: 503 });
    const line = await buyTrunkLine(
      accountId,
      offer.offer_id,
      offer.assignment_credits
    );
    await recordPurchase(accountId, userId, line);
    await savePhoneLines(accountId, [line]);
    return NextResponse.json({ id: line.line_id, number: line.number });
  } catch (error) {
    if (error instanceof SimsonApiError) {
      return NextResponse.json(
        { error: BUY_ERRORS[error.code] ?? error.message, code: error.code },
        { status: error.status }
      );
    }
    return toErrorResponse(error);
  }
}
