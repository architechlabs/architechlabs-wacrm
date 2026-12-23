/** Browser-safe shapes for the phone numbers (carrier trunk lines) feature. */

export type PhoneNumberKind = 'did' | 'sim' | 'whatsapp';

/** When an incoming call should ring in this app. */
export type IncomingChoice = 'always' | 'no_answer' | 'site';

export interface PhoneNumber {
  id: string;
  number: string;
  kind: PhoneNumberKind;
  paused: boolean;
  incoming: IncomingChoice;
  /** False when the number only rings office phones. */
  canRingHere: boolean;
}

/** A number this account may buy. Prices are in currency minor units. */
export interface PhoneOffer {
  offerId: string;
  number: string;
  kind: PhoneNumberKind;
  credits: number;
  currency: string;
  price: number;
  perOutgoingCall: number;
  perIncomingCall: number;
}

export interface PhoneNumbersView {
  /** False hides the whole feature. */
  enabled: boolean;
  isAdmin: boolean;
  numbers: PhoneNumber[];
  offers: PhoneOffer[];
  /** Numbers exist to sell, but this account cannot buy them itself. */
  contactUs: boolean;
  /** This admin may buy, whether or not anything is on offer right now. */
  canBuy: boolean;
  /** The database is not ready: nothing can be bought or called yet. */
  setupPending: boolean;
}

export interface TeamMember {
  userId: string;
  name: string;
  role: 'owner' | 'admin' | 'member';
  hasNumber: boolean;
  /** What their role allows on any number they can use. */
  canCall: boolean;
  canReceive: boolean;
  /** False for yourself, and for owners and admins who always have access. */
  editable: boolean;
}

export interface AssignedNumber {
  id: string;
  number: string;
  kind: PhoneNumberKind;
  accountId: string;
  paused: boolean;
  canRingHere: boolean;
}

export interface PlatformPhoneView {
  /** False when the Simson token cannot sell numbers. */
  available: boolean;
  /** False until the database has the phone tables. */
  ready: boolean;
  currency: string;
  /** Simson wallet balance in currency minor units. */
  balance: number;
  offers: PhoneOffer[];
  lines: AssignedNumber[];
}

export const PHONE_KIND_LABEL: Record<PhoneNumberKind, string> = {
  did: 'Business number',
  sim: 'Mobile SIM number',
  whatsapp: 'WhatsApp number',
};
