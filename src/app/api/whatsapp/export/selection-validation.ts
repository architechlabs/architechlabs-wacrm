// ============================================================
// Validation for the selective-export POST body. Pure and exported
// separately from the route so the rules are unit-testable without
// standing up a Next.js request cycle.
// ============================================================

/** Upper bound on one selection — past this, the right tool is the
 *  line-wide export, and the cap keeps a single request's worst-case
 *  work (messages + media fetches) bounded. */
export const EXPORT_SELECTION_MAX = 200;

/** Loose UUID shape — 36 chars of hex and dashes. Version/variant bits
 *  are deliberately unchecked: the database is the authority on whether
 *  the id exists, this regex only rejects input that could never be one. */
const UUID_SHAPE = /^[0-9a-f-]{36}$/i;

export type ParsedExportSelection =
  | { ok: true; conversationIds: string[]; tz: string | null }
  | { ok: false; error: string };

/**
 * Validate the POSTed selection body. Accepts
 * `{ conversation_ids: string[], tz?: string }`; rejects anything
 * malformed with a caller-readable reason. Duplicate ids collapse —
 * exporting the same chat twice would be a client bug, not a choice.
 */
export function parseExportSelectionBody(body: unknown): ParsedExportSelection {
  if (typeof body !== 'object' || body === null) {
    return { ok: false, error: 'Body must be a JSON object' };
  }

  const { conversation_ids: ids, tz } = body as {
    conversation_ids?: unknown;
    tz?: unknown;
  };

  if (!Array.isArray(ids) || ids.length === 0) {
    return { ok: false, error: 'conversation_ids must be a non-empty array' };
  }
  if (ids.length > EXPORT_SELECTION_MAX) {
    return {
      ok: false,
      error: `Too many conversations — select at most ${EXPORT_SELECTION_MAX} (use the line-wide export for more)`,
    };
  }
  for (const id of ids) {
    if (typeof id !== 'string' || !UUID_SHAPE.test(id)) {
      return { ok: false, error: 'conversation_ids must contain only conversation ids' };
    }
  }
  if (tz !== undefined && tz !== null && typeof tz !== 'string') {
    return { ok: false, error: 'tz must be a string when present' };
  }

  return {
    ok: true,
    conversationIds: [...new Set(ids as string[])],
    tz: typeof tz === 'string' ? tz : null,
  };
}
