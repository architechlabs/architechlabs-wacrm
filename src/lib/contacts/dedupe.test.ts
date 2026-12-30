import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  dedupeByPhone,
  findExistingContact,
  isExactMatch,
  isPhonePlaceholderName,
  isUniqueViolation,
  matchContactByPhone,
  normalizeKey,
} from "./dedupe";

describe("normalizeKey", () => {
  it("strips every non-digit", () => {
    expect(normalizeKey("+1 (555) 123-4567")).toBe("15551234567");
    expect(normalizeKey("15551234567")).toBe("15551234567");
  });

  it("collapses different formats of the same number to one key", () => {
    expect(normalizeKey("+44 7911 123456")).toBe(normalizeKey("447911123456"));
  });
});

describe("isExactMatch", () => {
  it("treats different formatting of the same digits as exact", () => {
    expect(isExactMatch({ id: "1", phone: "+1 555-123-4567" }, "15551234567")).toBe(
      true,
    );
  });

  it("is false for a trunk-variant (fuzzy) match", () => {
    // last-8 match but not the same full number
    expect(isExactMatch({ id: "1", phone: "37063949836" }, "370063949836")).toBe(
      false,
    );
  });
});

describe("isUniqueViolation", () => {
  it("detects Postgres 23505", () => {
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
  });
  it("is false for other errors / non-objects", () => {
    expect(isUniqueViolation({ code: "23502" })).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
    expect(isUniqueViolation("boom")).toBe(false);
  });
});

describe("dedupeByPhone", () => {
  it("keeps the first occurrence and counts in-file duplicates", () => {
    const { unique, duplicates } = dedupeByPhone([
      { phone: "+1 555-1111", name: "A" },
      { phone: "15551111", name: "B" }, // same digits as #1
      { phone: "+1 555-2222", name: "C" },
    ]);
    expect(unique.map((r) => r.name)).toEqual(["A", "C"]);
    expect(duplicates).toBe(1);
  });

  it("drops rows with no digits", () => {
    const { unique, duplicates } = dedupeByPhone([
      { phone: "   " },
      { phone: "+1 555-3333" },
    ]);
    expect(unique).toHaveLength(1);
    expect(duplicates).toBe(1);
  });
});

describe("matchContactByPhone", () => {
  const rows = [
    { id: "other", phone: "+44 1212 345678" },
    { id: "exact", phone: "+91 1212 345678" },
  ];

  it("prefers an exact normalized match over fuzzy trunk variants", () => {
    expect(matchContactByPhone(rows, "911212345678")?.id).toBe("exact");
  });

  it("returns a sole trunk-variant match", () => {
    expect(
      matchContactByPhone([{ id: "c1", phone: "37063949836" }], "+370 063 949 836")?.id,
    ).toBe("c1");
  });

  it("refuses ambiguous fuzzy matches and empty input", () => {
    expect(matchContactByPhone(rows, "331212345678")).toBeNull();
    expect(matchContactByPhone(rows, "   ")).toBeNull();
  });
});

describe("isPhonePlaceholderName", () => {
  it("detects formatted and trunk-variant phone-number placeholders", () => {
    expect(isPhonePlaceholderName("+91 98765 43210", "919876543210")).toBe(true);
    expect(isPhonePlaceholderName("370063949836", "37063949836")).toBe(true);
  });

  it("does not treat real or blank names as placeholders", () => {
    expect(isPhonePlaceholderName("Ada Lovelace", "919876543210")).toBe(false);
    expect(isPhonePlaceholderName(null, "919876543210")).toBe(false);
    expect(isPhonePlaceholderName("   ", "919876543210")).toBe(false);
  });
});

describe("findExistingContact", () => {
  // Minimal SupabaseClient stub: resolves the .from().select().eq().like()
  // chain to a fixed candidate set, recording the .eq() filters applied.
  function stubDb(
    rows: Array<{ id: string; phone: string }>,
    filters: Array<[string, unknown]> = [],
  ): SupabaseClient {
    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => {
        filters.push([column, value]);
        return builder;
      },
      like: () => builder,
      order: () => Promise.resolve({ data: rows, error: null }),
    };
    return { from: () => builder } as unknown as SupabaseClient;
  }

  it("returns a trunk-variant match via phonesMatch", async () => {
    const db = stubDb([{ id: "c1", phone: "37063949836" }]);
    const hit = await findExistingContact(db, "acct", "+370 063 949 836");
    expect(hit?.id).toBe("c1");
  });

  it("scopes the lookup to the whatsapp line when a config id is given", async () => {
    const filters: Array<[string, unknown]> = [];
    const db = stubDb([{ id: "c1", phone: "919999966633" }], filters);
    const hit = await findExistingContact(db, "acct", "919999966633", "line-1");
    expect(hit?.id).toBe("c1");
    expect(filters).toContainEqual(["account_id", "acct"]);
    expect(filters).toContainEqual(["whatsapp_config_id", "line-1"]);
  });

  it("stays account-wide when no config id is given", async () => {
    const filters: Array<[string, unknown]> = [];
    const db = stubDb([{ id: "c1", phone: "919999966633" }], filters);
    await findExistingContact(db, "acct", "919999966633");
    expect(filters).toContainEqual(["account_id", "acct"]);
    expect(filters.some(([column]) => column === "whatsapp_config_id")).toBe(false);
  });

  it("returns null when no candidate matches", async () => {
    const db = stubDb([{ id: "c1", phone: "15559999999" }]);
    const hit = await findExistingContact(db, "acct", "+1 555-123-4567");
    expect(hit).toBeNull();
  });

  it("prefers an exact formatted match and refuses ambiguous fuzzy matches", async () => {
    const rows = [{ id: 'other', phone: '+44 1212 345678' }, { id: 'exact', phone: '+91 1212 345678' }];
    expect((await findExistingContact(stubDb(rows), 'acct', '911212345678'))?.id).toBe('exact');
    expect(await findExistingContact(stubDb(rows), 'acct', '331212345678')).toBeNull();
  });

  it("returns null for an empty phone without querying", async () => {
    const db = stubDb([{ id: "c1", phone: "15551234567" }]);
    expect(await findExistingContact(db, "acct", "   ")).toBeNull();
  });
});
