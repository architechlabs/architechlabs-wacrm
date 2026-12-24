/**
 * Phone numbers sold as Simson "trunk lines".
 *
 * One Simson token and wallet serve the whole CRM deployment, so Simson
 * cannot tell CRM accounts apart. Every line is tagged with the CRM
 * account id as `customer_ref`, and nothing here returns or acts on a
 * line without matching it. Never accept a line, route, number or price
 * from the browser without going through these helpers.
 */
import crypto from 'node:crypto';
import { hasMinRole, type AccountRole } from '@/lib/auth/roles';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import type {
  IncomingChoice,
  PhoneNumberKind,
  PhoneOffer,
} from '@/lib/phone/types';
import { SimsonApiError, simsonFetch, type SimsonRun } from './client';

export interface TrunkOffer {
  offer_id: string;
  kind: PhoneNumberKind;
  number: string;
  assignment_credits: number;
  outbound_credits: number;
  inbound_credits: number;
  sms_credits?: number | null;
}

export interface TrunkLine extends TrunkOffer {
  line_id: string;
  route_id: string;
  customer_ref: string;
  incoming_media_id?: string | null;
  incoming: IncomingChoice;
  revision: number;
  status: 'assigned' | 'suspended';
}

export interface TrunkWallet {
  balance: number;
  currency: string;
  minor_per_credit: number;
}

const BASE = '/v1/developer/trunks';

const items = <T>(response: { items?: T[] }) =>
  Array.isArray(response.items) ? response.items : [];

export async function listTrunkOffers() {
  return items(
    await simsonFetch<{ items?: TrunkOffer[] }>(`${BASE}/offers`, {
      method: 'GET',
    })
  );
}

export function getTrunkWallet() {
  return simsonFetch<TrunkWallet>(`${BASE}/wallet`, { method: 'GET' });
}

/** Every account's lines. For the platform owner's screens only. */
export async function allTrunkLines() {
  return items(
    await simsonFetch<{ items?: TrunkLine[] }>(`${BASE}/lines`, {
      method: 'GET',
    })
  );
}

export async function accountTrunkLines(accountId: string) {
  const all = await allTrunkLines();
  return all.filter((line) => line.customer_ref === accountId);
}

export function priceOffers(
  offers: TrunkOffer[],
  { currency, minor_per_credit: unit }: TrunkWallet
): PhoneOffer[] {
  return offers.map((offer) => ({
    offerId: offer.offer_id,
    number: offer.number,
    kind: offer.kind,
    credits: offer.assignment_credits,
    currency,
    price: offer.assignment_credits * unit,
    perOutgoingCall: offer.outbound_credits * unit,
    perIncomingCall: offer.inbound_credits * unit,
  }));
}

const notFound = () =>
  new SimsonApiError('Phone number not found.', {
    status: 404,
    code: 'line_not_found',
  });

/** Another account's line is indistinguishable from an unknown one. */
export async function accountTrunkLine(accountId: string, lineId: string) {
  const line = (await accountTrunkLines(accountId)).find(
    (item) => item.line_id === lineId
  );
  if (!line) throw notFound();
  return line;
}

// A line's route and owner never change, so call progress polls and
// hang-up do not need to list every line again.
const routes = new Map<string, { accountId: string; routeId: string }>();

export async function lineRouteId(accountId: string, lineId: string) {
  let known = routes.get(lineId);
  if (!known) {
    const line = await accountTrunkLine(accountId, lineId);
    known = { accountId, routeId: line.route_id };
    routes.set(lineId, known);
  }
  if (known.accountId !== accountId) throw notFound();
  return known.routeId;
}

/**
 * Buying spends the operator's credits: admins only, opt-in per account,
 * or `*` for every account.
 */
export function canBuyNumbers(
  accountId: string,
  role: AccountRole,
  allowed = process.env.SIMSON_NUMBER_ACCOUNTS
) {
  const listed = (allowed ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  return (
    hasMinRole(role, 'admin') &&
    (listed.includes('*') || listed.includes(accountId))
  );
}

/**
 * Idempotency key derived from the command itself, so a double click or a
 * retry after a lost response replays instead of repeating it.
 */
export function commandKey(...parts: (string | number)[]) {
  const hex = crypto
    .createHash('sha256')
    .update(JSON.stringify(parts))
    .digest('hex');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// The wallet and the lines are the operator's to fix, not the customer's.
export const PLAIN_ERRORS: Record<string, string> = {
  insufficient_credits:
    'Calling from phone numbers is paused right now. Please contact us.',
  line_unavailable:
    'This number is not available right now. Please try again, or contact us.',
};

async function command<T>(path: string, key: string, body: unknown) {
  try {
    return await simsonFetch<T>(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(body),
    });
  } catch (error) {
    if (error instanceof SimsonApiError && PLAIN_ERRORS[error.code])
      error.message = PLAIN_ERRORS[error.code];
    throw error;
  }
}

export async function buyTrunkLine(
  accountId: string,
  offerId: string,
  credits: number
) {
  const line = await command<TrunkLine>(
    `${BASE}/lines`,
    commandKey('buy', accountId, offerId, credits),
    { offer_id: offerId, customer_ref: accountId, expected_credits: credits }
  );
  if (line.customer_ref !== accountId) throw notFound();
  return line;
}

/** `line` must come from accountTrunkLine. */
export function setTrunkRouting(line: TrunkLine, incoming: IncomingChoice) {
  return command<TrunkLine>(
    `${BASE}/lines/${encodeURIComponent(line.line_id)}/routing`,
    commandKey('routing', line.line_id, line.revision, incoming),
    { expected_revision: line.revision, incoming }
  );
}

/** `lineId` must come from accountTrunkLine. */
export function startTrunkCall(runId: string, lineId: string, to: string) {
  return command<SimsonRun>(
    `${BASE}/lines/${encodeURIComponent(lineId)}/calls`,
    runId,
    { to }
  );
}

const runPath = (routeId: string, runId: string) =>
  `/v1/developer/routes/${encodeURIComponent(routeId)}/runs/${encodeURIComponent(runId)}`;

export function getTrunkRun(routeId: string, runId: string) {
  return simsonFetch<SimsonRun>(runPath(routeId, runId), { method: 'GET' });
}

export function endTrunkRun(routeId: string, runId: string) {
  return simsonFetch<SimsonRun>(runPath(routeId, runId), { method: 'DELETE' });
}

/** Checked before a purchase, so nothing is charged that cannot be saved. */
export async function canSavePhoneLines() {
  const { error } = await supabaseAdmin()
    .from('phone_lines')
    .select('id')
    .limit(1);
  if (error) console.error('[phone] phone_lines unreadable', error.message);
  return !error;
}

/** Audit who spent what. Logged once per line, however often it is retried. */
export async function recordPurchase(
  accountId: string,
  userId: string,
  line: TrunkLine
) {
  const details = {
    number: line.number,
    credits: line.assignment_credits,
    offer_id: line.offer_id,
  };
  const { error } = await supabaseAdmin().rpc('record_phone_purchase', {
    p_account: accountId,
    p_actor: userId,
    p_line: line.line_id,
    p_details: details,
  });
  // The number is already bought: keep the evidence in the server log.
  if (error)
    console.error('[phone] Could not audit a number purchase', {
      accountId,
      userId,
      lineId: line.line_id,
      ...details,
      error: error.message,
    });
}

/**
 * Mirror the account's lines into `phone_lines`, which call history, line
 * access grants and incoming calls read. Service role only.
 *
 * Returns the ids saved without their incoming media route.
 */
export async function savePhoneLines(accountId: string, lines: TrunkLine[]) {
  const own = lines.filter((line) => line.customer_ref === accountId);
  const withoutRoute = new Set<string>();
  const save = (row: Record<string, unknown>) =>
    supabaseAdmin().from('phone_lines').upsert(row, { onConflict: 'id' });
  for (const line of own) {
    const row = {
      id: line.line_id,
      account_id: accountId,
      number: line.number,
      kind: line.kind,
      inbound_media_route_id: line.incoming_media_id ?? null,
      updated_at: new Date().toISOString(),
    };
    let { error } = await save(row);
    // Migration 100 refuses a media route another account holds. Keep the
    // number, without incoming calls, rather than lose what was paid for.
    if (error?.code === '23505') {
      console.error('[phone] Incoming media route already in use', row.id);
      withoutRoute.add(row.id);
      ({ error } = await save({ ...row, inbound_media_route_id: null }));
    }
    if (error)
      throw new Error(`Could not save phone numbers: ${error.message}`);
  }
  return withoutRoute;
}

/** The token has no trunk access (or no token): hide the feature. */
export function isTrunkUnavailable(error: unknown) {
  return (
    error instanceof SimsonApiError &&
    ([401, 403, 404].includes(error.status) ||
      error.code === 'simson_not_configured')
  );
}
