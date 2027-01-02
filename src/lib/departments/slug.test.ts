import { describe, expect, it } from 'vitest';
import {
  departmentSlugFromName,
  isValidDepartmentSlug,
  MAX_DEPARTMENT_SLUG_LENGTH,
  normalizeDepartmentSlug,
} from './slug';

describe('department slug helpers', () => {
  it('derives a slug from a display name', () => {
    expect(departmentSlugFromName('Sales')).toBe('sales');
    expect(departmentSlugFromName('Customer Support')).toBe('customer-support');
    expect(departmentSlugFromName('  Product & Engineering  ')).toBe(
      'product-engineering'
    );
  });

  it('strips diacritics and collapses punctuation', () => {
    expect(normalizeDepartmentSlug('Café — Ops!')).toBe('cafe-ops');
    expect(normalizeDepartmentSlug('R&D / Labs')).toBe('r-d-labs');
  });

  it('returns an empty slug for an empty or punctuation-only name', () => {
    expect(departmentSlugFromName('')).toBe('');
    expect(departmentSlugFromName('   ')).toBe('');
    expect(departmentSlugFromName('!!!')).toBe('');
  });

  it('caps the slug at the DB limit without a trailing hyphen', () => {
    const slug = departmentSlugFromName('A'.repeat(60));
    expect(slug.length).toBe(MAX_DEPARTMENT_SLUG_LENGTH);
    expect(slug).toBe('a'.repeat(MAX_DEPARTMENT_SLUG_LENGTH));

    const long = departmentSlugFromName('customer-success-and-support-team-x');
    expect(long.length).toBeLessThanOrEqual(MAX_DEPARTMENT_SLUG_LENGTH);
    expect(long.endsWith('-')).toBe(false);
  });

  it('validates slugs against the DB shape', () => {
    expect(isValidDepartmentSlug('sales')).toBe(true);
    expect(isValidDepartmentSlug('customer-support')).toBe(true);
    expect(isValidDepartmentSlug('level_1')).toBe(true);
    expect(isValidDepartmentSlug('')).toBe(false);
    expect(isValidDepartmentSlug('-sales')).toBe(false);
    expect(isValidDepartmentSlug('Sales')).toBe(false);
    expect(isValidDepartmentSlug('has space')).toBe(false);
    expect(isValidDepartmentSlug('a'.repeat(MAX_DEPARTMENT_SLUG_LENGTH + 1))).toBe(
      false
    );
  });
});
