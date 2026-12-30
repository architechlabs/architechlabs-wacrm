/**
 * Sanitize phone number for Meta WhatsApp API.
 * Meta requires digits only — no + prefix, no spaces, no dashes.
 * e.g. "+370 63949836" → "37063949836"
 */
export function sanitizePhoneForMeta(phone: string): string {
  if (!phone) return ''
  return phone.replace(/\D/g, '')
}

/**
 * Normalize phone number by removing all non-digit characters.
 * Used for comparing phone numbers in different formats.
 */
export function normalizePhone(phone: string): string {
  if (!phone) return ''
  return phone.replace(/\D/g, '')
}

/**
 * Compare two phone numbers accounting for trunk prefix differences.
 * e.g. "370063949836" (with trunk 0) matches "37063949836" (without trunk 0)
 * by comparing the last 8 digits.
 */
export function phonesMatch(phone1: string, phone2: string): boolean {
  const n1 = normalizePhone(phone1)
  const n2 = normalizePhone(phone2)
  if (n1 === n2) return true
  if (n1.length >= 8 && n2.length >= 8) {
    return n1.slice(-8) === n2.slice(-8)
  }
  return false
}

/**
 * Validate phone number is E.164-like format (7-15 digits starting with non-zero).
 * Accepts with or without + prefix.
 */
export function isValidE164(phone: string): boolean {
  return /^\+?[1-9]\d{6,14}$/.test(phone)
}

/**
 * Extract the country-code digits from a Meta display phone number
 * (e.g. "+91 74282 22333" → "91", "+1 555-941-2684" → "1").
 * Returns '' when the string doesn't start with "+CC ".
 */
export function countryCodeFromDisplayNumber(
  displayPhoneNumber: string | null | undefined,
): string {
  if (!displayPhoneNumber) return ''
  const match = displayPhoneNumber.trim().match(/^\+\s*(\d{1,3})(?:\s|$)/)
  return match ? match[1] : ''
}

/**
 * Normalize a phone number typed by a human: strip to digits and, when
 * the input is a bare local number (10 digits, no leading "+"), prefix
 * the line's country code so it becomes full international digits
 * (e.g. "9999966633" on a +91 line → "919999966633").
 *
 * Explicitly international input ("+" prefix, or already starting with
 * the country code) is left untouched — this is what keeps contacts
 * from splitting into "9999966633" vs "919999966633" duplicates.
 */
export function normalizeLocalPhoneInput(
  phone: string,
  defaultCountryCode?: string | null,
): string {
  const raw = (phone ?? '').trim()
  const sanitized = sanitizePhoneForMeta(raw)
  if (!sanitized) return ''
  const cc = sanitizePhoneForMeta(defaultCountryCode ?? '')
  if (!cc || raw.startsWith('+')) return sanitized
  if (sanitized.length === 10 && !sanitized.startsWith(cc)) {
    return cc + sanitized
  }
  return sanitized
}

/**
 * Compose the full international digits for a number typed next to a
 * country-code selector: "98765 43210" with +91 → "919876543210".
 *
 * A leading "+" means the input is already international and wins
 * (returned as digits). Without "+", digits that already begin with
 * the selected country code and are long enough to be a complete
 * international number are kept as-is (so pasting "919876543210" with
 * +91 selected is not double-prefixed); anything else is prefixed
 * with the selected country code.
 */
export function composePhoneWithCountryCode(
  localInput: string,
  countryCode: string,
): string {
  const raw = (localInput ?? '').trim()
  const digits = sanitizePhoneForMeta(raw)
  if (!digits) return ''
  const cc = sanitizePhoneForMeta(countryCode ?? '')
  if (!cc || raw.startsWith('+')) return digits
  if (digits.startsWith(cc) && digits.length >= cc.length + 9) return digits
  return cc + digits
}

/**
 * Generate plausible phone number variants for retry when Meta's
 * sandbox rejects a number with error #131030 ("not in allowed list").
 *
 * Many countries use a "trunk prefix" 0 for domestic dialing that is
 * meant to be dropped in international format (e.g. Lithuanian
 * "+370 063 949 836" domestically → "+370 63 949 836" international).
 * But some sandboxes register the number with the trunk 0 included,
 * causing sends to the correct international format to fail.
 *
 * This helper yields up to 3 variants:
 *   1. The original sanitized number (first attempt)
 *   2. With a trunk 0 inserted after the country code
 *   3. With a trunk 0 removed after the country code
 *
 * Country-code lengths of 1, 2, and 3 digits are tried because we
 * don't know the user's country ahead of time.
 *
 * @param sanitized - digits-only phone number (from sanitizePhoneForMeta)
 * @returns deduplicated list of variants, original first
 */
export function phoneVariants(sanitized: string): string[] {
  if (!sanitized) return []
  const seen = new Set<string>()
  const push = (v: string) => {
    if (v && !seen.has(v)) seen.add(v)
  }

  // 1. Original
  push(sanitized)

  // 2. Insert a 0 after each plausible country-code length
  for (const ccLen of [1, 2, 3]) {
    if (sanitized.length <= ccLen) continue
    const cc = sanitized.slice(0, ccLen)
    const rest = sanitized.slice(ccLen)
    if (!rest.startsWith('0')) {
      push(cc + '0' + rest)
    }
  }

  // 3. Remove a leading 0 after each plausible country-code length
  for (const ccLen of [1, 2, 3]) {
    if (sanitized.length <= ccLen + 1) continue
    const cc = sanitized.slice(0, ccLen)
    const rest = sanitized.slice(ccLen)
    if (rest.startsWith('0')) {
      push(cc + rest.slice(1))
    }
  }

  return [...seen]
}

/**
 * Format a phone number for display in the UI.
 * e.g. "918796778485" or "+918796778485" -> "+91 87967 78485"
 * e.g. "917428222333" -> "+91 74282 22333"
 */
export function formatDisplayPhone(phone: string): string {
  if (!phone) return '';
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  }
  if (digits.length === 11 && digits.startsWith('1')) {
    return `+1 ${digits.slice(1, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
  }
  if (phone.startsWith('+')) {
    return phone;
  }
  if (digits.length > 0) {
    return `+${digits}`;
  }
  return phone;
}

/**
 * Returns true when the Meta API error indicates the recipient
 * phone number isn't in the allowed list (sandbox restriction).
 * Detected via error code 131030 or the standard error text.
 */
export function isRecipientNotAllowedError(message: string): boolean {
  return /131030|not in allowed list|not in the allowed list/i.test(message)
}
