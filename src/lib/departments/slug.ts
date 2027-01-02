/**
 * Department slug helpers.
 *
 * The slug is the stable, link-safe key for a department — later
 * phases match `?biz_payload=<slug>` call links against it. It must
 * satisfy the DB check `^[a-z0-9][a-z0-9_-]{0,39}$`.
 */

export const MAX_DEPARTMENT_SLUG_LENGTH = 40;

const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/** Lowercase, diacritic-free, hyphenated, trimmed to the DB limit. */
export function normalizeDepartmentSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_DEPARTMENT_SLUG_LENGTH)
    .replace(/-+$/g, '');
}

/** Auto slug for a new department, derived from its display name. */
export function departmentSlugFromName(name: string): string {
  return normalizeDepartmentSlug(name);
}

/** True when the slug matches the database CHECK constraint. */
export function isValidDepartmentSlug(slug: string): boolean {
  return SLUG_PATTERN.test(slug);
}
