/**
 * Shared formatting + color helpers for the Payment & Billing widgets.
 * Cost amounts are always in the WABA's own currency — never the
 * account default — because client lines can be billed in different
 * currencies within one workspace.
 */

/** Approximate-cost amounts: 2 fraction digits, falling back gracefully for unknown ISO codes. */
export function formatMoney(amount: number, currency: string | undefined): string {
  if (!currency) return amount.toFixed(2);
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      // Tiny per-message charges (paisa-scale) need the extra precision
      // or a month of utility messages rounds to "₹0.00".
      minimumFractionDigits: 2,
      maximumFractionDigits: amount !== 0 && Math.abs(amount) < 1 ? 4 : 2,
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

/** Delivered-message counts: compact for large tiers, exact for small numbers. */
export function formatVolume(volume: number): string {
  return new Intl.NumberFormat(undefined, {
    notation: volume >= 100000 ? 'compact' : 'standard',
    maximumFractionDigits: 0,
  }).format(volume);
}

export function formatVolumeExact(volume: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(volume);
}

/**
 * Stable color per pricing category. Chosen to read well on the dark
 * card surfaces and to be distinguishable when stacked in one bar:
 * marketing = amber, utility = blue, authentication = violet,
 * service (free) = emerald, unknown = gray.
 */
export function categoryColor(category: string): string {
  switch (category) {
    case 'MARKETING':
      return '#f59e0b';
    case 'MARKETING_LITE':
      return '#fbbf24';
    case 'UTILITY':
      return '#3b82f6';
    case 'AUTHENTICATION':
      return '#8b5cf6';
    case 'AUTHENTICATION_INTERNATIONAL':
      return '#a78bfa';
    case 'SERVICE':
      return '#10b981';
    case 'REFERRAL_CONVERSION':
      return '#34d399';
    default:
      return '#6b7280';
  }
}

/** Fixed ordering so charts, legends and tables agree with each other. */
export function orderedCategories(categories: string[]): string[] {
  const order = [
    'MARKETING',
    'MARKETING_LITE',
    'UTILITY',
    'AUTHENTICATION',
    'AUTHENTICATION_INTERNATIONAL',
    'SERVICE',
    'REFERRAL_CONVERSION',
  ];
  const known = order.filter((c) => categories.includes(c));
  const rest = categories
    .filter((c) => !order.includes(c))
    .sort((a, b) => a.localeCompare(b));
  return [...known, ...rest];
}

/**
 * Resolve a pricing category to its translated label. Meta can add
 * categories without warning — anything the catalogue doesn't know
 * falls back to the raw API token instead of a broken keypath.
 */
export function categoryLabel(
  tCat: { (key: string): string; has: (key: string) => boolean },
  category: string,
): string {
  return tCat.has(category) ? tCat(category) : category;
}
