// ============================================================
// GET  /api/whatsapp/export?config_id=<line> | conversation_id=<id> [&tz=IANA]
// POST /api/whatsapp/export  { conversation_ids: string[], tz?: string }
//
// Chat-history export as a streaming .zip archive. Three scopes:
//
//   - config_id (GET)        → every conversation visible on that line
//   - conversation_id (GET)  → just that one thread
//   - conversation_ids (POST) → an explicit selection from the inbox
//                              (GET can't carry 50+ UUIDs of query string)
//
// Archive layout: `index.txt` at the root, then one numbered folder
// per conversation holding `chat.txt` plus whatever media files could
// be archived. Generation streams entry-by-entry so even a line with
// hundreds of media files never buffers more than one in memory.
//
// SECURITY MODEL: every query runs through the caller's RLS-scoped
// session client (getCurrentAccount) — never the service role — so the
// export can only contain what the caller already sees in the inbox:
// agents get their sticky-routed + unassigned threads on granted lines,
// managers/owners everything. A line the caller has no grant for doesn't
// even resolve, so the export of an invisible line is a clean 404 — and
// a crafted POST body can only ever select what RLS would show anyway.
// Platform-owner workspace impersonation inherits correct scoping from
// the same RLS context without any special-casing.
// ============================================================

import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';

import { getCurrentAccount, toErrorResponse, type AccountContext } from '@/lib/auth/account';
import { checkRateLimit, RATE_LIMITS, rateLimitResponse } from '@/lib/rate-limit';
import { decrypt } from '@/lib/whatsapp/encryption';
import { sanitizeFileName, type ExportConversationSection, type ExportMessageRow } from '@/lib/inbox/export-format';
import { createStreamingZip, writeExportZip } from '@/lib/inbox/export-zip';
import { makeExportMediaFetcher } from '@/lib/inbox/export-media';
import { parseExportSelectionBody } from './selection-validation';

export const dynamic = 'force-dynamic';

const CONVERSATION_PAGE = 500;
const MESSAGE_CHUNK = 150;
const MESSAGE_PAGE = 1000;
const MESSAGE_FETCH_CONCURRENCY = 4;

interface ContactEmbed {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  company?: string | null;
}

interface ConversationRow {
  id: string;
  status: string;
  created_at: string;
  whatsapp_config_id?: string | null;
  contacts?: ContactEmbed | ContactEmbed[] | null;
}

interface LineRow {
  id: string;
  display_phone_number?: string | null;
  verified_name?: string | null;
  access_token?: string | null;
}

const CONVERSATION_SELECT =
  'id, status, created_at, whatsapp_config_id, contacts(name, phone, email, company)';
const LINE_SELECT = 'id, display_phone_number, verified_name, access_token';

function embedOne<T>(embed: T | T[] | null | undefined): T | null {
  if (!embed) return null;
  return Array.isArray(embed) ? (embed[0] ?? null) : embed;
}

/** Paginate every visible conversation on a line in CONVERSATION_PAGE-sized slices. */
async function fetchLineConversations(
  supabase: SupabaseClient,
  configId: string
): Promise<ConversationRow[]> {
  const rows: ConversationRow[] = [];
  for (let from = 0; ; from += CONVERSATION_PAGE) {
    const { data, error } = await supabase
      .from('conversations')
      .select(CONVERSATION_SELECT)
      .eq('whatsapp_config_id', configId)
      .order('created_at', { ascending: true })
      .range(from, from + CONVERSATION_PAGE - 1);
    if (error) throw new Error(`Conversation read failed: ${error.message}`);
    rows.push(...((data ?? []) as ConversationRow[]));
    if ((data ?? []).length < CONVERSATION_PAGE) break;
  }
  return rows;
}

/**
 * Fetch every message for a set of conversations. `.in()` is chunked so
 * the query string stays well within PostgREST URL limits; each chunk is
 * range-paged since a busy chunk can exceed the server's row cap. Chunks
 * are independent, so a small concurrency pool overlaps their round
 * trips — strictly sequential fetching made a line export take ~16 s of
 * pure network latency even before media enters the picture.
 */
async function fetchMessagesForConversations(
  supabase: SupabaseClient,
  conversationIds: string[]
): Promise<Map<string, ExportMessageRow[]>> {
  const byConversation = new Map<string, ExportMessageRow[]>(
    conversationIds.map((id) => [id, []])
  );

  const chunks: string[][] = [];
  for (let i = 0; i < conversationIds.length; i += MESSAGE_CHUNK) {
    chunks.push(conversationIds.slice(i, i + MESSAGE_CHUNK));
  }

  const fetchChunk = async (chunk: string[]) => {
    for (let from = 0; ; from += MESSAGE_PAGE) {
      const { data, error } = await supabase
        .from('messages')
        // `*` rather than a column list: keeps working across schema
        // versions (sent_by_user_id only exists post-migration-081 —
        // environments still behind simply don't return the column).
        .select('*')
        .in('conversation_id', chunk)
        .order('created_at', { ascending: true })
        .range(from, from + MESSAGE_PAGE - 1);
      if (error) throw new Error(`Message read failed: ${error.message}`);
      for (const row of (data ?? []) as ExportMessageRow[] & { conversation_id: string }[]) {
        byConversation.get(row.conversation_id)?.push(row);
      }
      if ((data ?? []).length < MESSAGE_PAGE) break;
    }
  };

  let next = 0;
  const lanes = Array.from(
    { length: Math.min(MESSAGE_FETCH_CONCURRENCY, chunks.length) },
    async () => {
      while (next < chunks.length) {
        await fetchChunk(chunks[next++]);
      }
    }
  );
  await Promise.all(lanes);

  // Parallel lanes interleave chunk completion order, and a conversation's
  // messages can span pages — sort each bucket defensively.
  for (const rows of byConversation.values()) {
    rows.sort((a, b) => a.created_at.localeCompare(b.created_at));
  }
  return byConversation;
}

/** user-id → display name for every sender referenced in the export. */
async function fetchProfileNames(
  supabase: SupabaseClient,
  sections: ExportConversationSection[]
): Promise<Map<string, string>> {
  const ids = new Set<string>();
  for (const section of sections) {
    for (const message of section.messages) {
      const userId = message.sent_by_user_id ?? message.sender_id;
      if (userId) ids.add(userId);
    }
  }
  const names = new Map<string, string>();
  if (ids.size === 0) return names;

  const { data, error } = await supabase
    .from('profiles')
    .select('id, full_name, email')
    .in('id', [...ids]);
  if (error) {
    // Name resolution is cosmetic — a failure must not sink the export.
    console.warn('[export] profile lookup failed:', error.message);
    return names;
  }
  for (const profile of (data ?? []) as Array<{
    id: string;
    full_name?: string | null;
    email?: string | null;
  }>) {
    const display = profile.full_name?.trim() || profile.email?.trim();
    if (display) names.set(profile.id, display);
  }
  return names;
}

function lineLabelOf(line: {
  display_phone_number?: string | null;
  verified_name?: string | null;
}): string {
  const number = line.display_phone_number ?? 'unknown number';
  return line.verified_name ? `${number} (${line.verified_name})` : number;
}

/** Auth + per-user rate-limit prelude shared by GET and POST. Returns
 *  the account context, or a ready-to-return error response. */
async function guardExport(): Promise<AccountContext | NextResponse> {
  try {
    const ctx = await getCurrentAccount();
    // Per-user budget — an export costs dozens of DB round trips
    // plus a media fetch per attachment.
    const limit = checkRateLimit(`export:${ctx.userId}`, RATE_LIMITS.export);
    if (!limit.success) {
      return rateLimitResponse(limit);
    }
    return ctx;
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * Everything after the conversation set is known, identical across all
 * three scopes: fetch messages, shape sections, resolve sender names,
 * stream the zip. Media for Meta-proxy URLs needs a line access token —
 * selections are single-line in practice (the inbox shows one line at a
 * time), so the first token-bearing line covers it; a hand-crafted
 * cross-line POST degrades those files to 'unavailable' annotations,
 * never wrong data.
 */
async function respondWithZipExport(args: {
  ctx: AccountContext;
  conversations: ConversationRow[];
  lineRows: LineRow[];
  scopeLines: string[];
  filenameParts: Array<string | number | null>;
  tz: string | null;
}): Promise<Response> {
  const { ctx, conversations, lineRows, scopeLines, filenameParts, tz } = args;

  const convIds = conversations.map((c) => c.id);
  const messagesByConversation = await fetchMessagesForConversations(ctx.supabase, convIds);

  const sections: ExportConversationSection[] = conversations.map((conv) => {
    const contact = embedOne(conv.contacts);
    return {
      id: conv.id,
      status: conv.status,
      contactName: contact?.name || contact?.phone || 'Unknown',
      contactPhone: contact?.phone ?? null,
      contactEmail: contact?.email ?? null,
      contactCompany: contact?.company ?? null,
      messages: messagesByConversation.get(conv.id) ?? [],
    };
  });

  const profileNames = await fetchProfileNames(ctx.supabase, sections);

  // --------------------------------------------------------
  // Stream the archive. The producer runs detached — the response is
  // handed to the client immediately and zip bytes flow as they're
  // generated. Per-file media failures are annotated in transcripts;
  // a catastrophic failure aborts the stream mid-download.
  // --------------------------------------------------------
  const { stream, zip } = createStreamingZip();

  const tokenLine = lineRows.find((l) => l.access_token) ?? null;
  const fetchMedia = makeExportMediaFetcher(async () => {
    if (!tokenLine?.access_token) return null;
    try {
      return decrypt(tokenLine.access_token);
    } catch (err) {
      console.warn('[export] access token decrypt failed:', err);
      return null;
    }
  });

  void writeExportZip(zip, {
    sections,
    scopeLines,
    profileNames,
    timeZone: tz,
    fetchMedia,
  }).catch((err) => {
    console.error('[export] zip assembly failed:', err);
    zip.abort(err);
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${sanitizeFileName(filenameParts, undefined, 'zip')}"`,
      // Same posture as every other private response: never cacheable.
      'Cache-Control': 'no-store',
    },
  });
}

export async function GET(request: Request) {
  try {
    const guarded = await guardExport();
    if (guarded instanceof NextResponse) return guarded;
    const ctx = guarded;

    const url = new URL(request.url);
    const configId = url.searchParams.get('config_id');
    const conversationId = url.searchParams.get('conversation_id');
    const tz = url.searchParams.get('tz');

    if (!configId && !conversationId) {
      return NextResponse.json(
        { error: 'Pass config_id (line export) or conversation_id (single chat)' },
        { status: 400 }
      );
    }
    if (configId && conversationId) {
      return NextResponse.json(
        { error: 'config_id and conversation_id are mutually exclusive' },
        { status: 400 }
      );
    }

    // --------------------------------------------------------
    // Resolve the conversation set + scope header lines.
    // --------------------------------------------------------
    const scopeLines: string[] = [];
    let conversations: ConversationRow[];
    const filenameParts: Array<string | number | null> = [];
    const lineRows: LineRow[] = [];

    if (configId) {
      const { data, error: lineError } = await ctx.supabase
        .from('whatsapp_config')
        .select(LINE_SELECT)
        .eq('id', configId)
        .eq('account_id', ctx.accountId)
        .maybeSingle();
      if (lineError) throw new Error(`Line read failed: ${lineError.message}`);
      if (!data) {
        return NextResponse.json({ error: 'Line not found' }, { status: 404 });
      }
      const lineRow = data as LineRow;
      lineRows.push(lineRow);
      scopeLines.push(`Line: ${lineLabelOf(lineRow)}`);
      filenameParts.push('chat-export', (lineRow.display_phone_number ?? '').replace(/\D/g, '') || lineRow.id);

      conversations = await fetchLineConversations(ctx.supabase, configId);
    } else {
      const { data: conv, error: convError } = await ctx.supabase
        .from('conversations')
        .select(CONVERSATION_SELECT)
        .eq('id', conversationId)
        .eq('account_id', ctx.accountId)
        .maybeSingle();
      if (convError) throw new Error(`Conversation read failed: ${convError.message}`);
      if (!conv) {
        return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
      }
      conversations = [conv as ConversationRow];

      // Include the line in the header when the thread belongs to one —
      // useful context once the archive is detached from the app.
      if (conv.whatsapp_config_id) {
        const { data } = await ctx.supabase
          .from('whatsapp_config')
          .select(LINE_SELECT)
          .eq('id', conv.whatsapp_config_id)
          .maybeSingle();
        if (data) {
          const lineRow = data as LineRow;
          lineRows.push(lineRow);
          scopeLines.push(`Line: ${lineLabelOf(lineRow)}`);
        }
      }

      const sectionContact = embedOne(conversations[0].contacts);
      filenameParts.push(
        'chat',
        (sectionContact?.phone ?? '').replace(/\D/g, '') || conversations[0].id
      );
    }

    return await respondWithZipExport({
      ctx,
      conversations,
      lineRows,
      scopeLines,
      filenameParts,
      tz,
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('read failed')) {
      console.error('[export] generation failed:', error.message);
      return NextResponse.json({ error: 'Export generation failed' }, { status: 500 });
    }
    return toErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const guarded = await guardExport();
    if (guarded instanceof NextResponse) return guarded;
    const ctx = guarded;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Body must be valid JSON' }, { status: 400 });
    }

    const parsed = parseExportSelectionBody(body);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }

    // --------------------------------------------------------
    // Resolve the selected conversations. RLS decides visibility — ids
    // the caller can't see simply don't come back, and if nothing comes
    // back the selection is indistinguishable from nonexistent: 404.
    // The .in() is chunked for the same reason message fetching is:
    // 200 UUIDs in one filter put ~7.5 KB into the request URL, which
    // borders on proxy request-line limits — chunking keeps each query
    // comfortably small.
    // --------------------------------------------------------
    const RESOLVE_CHUNK = 100;
    const idChunks: string[][] = [];
    for (let i = 0; i < parsed.conversationIds.length; i += RESOLVE_CHUNK) {
      idChunks.push(parsed.conversationIds.slice(i, i + RESOLVE_CHUNK));
    }
    const resolved = await Promise.all(
      idChunks.map(async (chunk) => {
        const { data, error: convError } = await ctx.supabase
          .from('conversations')
          .select(CONVERSATION_SELECT)
          .in('id', chunk)
          .eq('account_id', ctx.accountId);
        if (convError) throw new Error(`Conversation read failed: ${convError.message}`);
        return (data ?? []) as ConversationRow[];
      })
    );
    // Chunks resolve independently — merge, then restore chronological
    // order across the whole selection.
    const conversations = resolved
      .flat()
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    if (conversations.length === 0) {
      return NextResponse.json({ error: 'No accessible conversations in selection' }, { status: 404 });
    }

    // Line rows for scope headers + the media token. Selections are
    // single-line in practice; distinct ids keep the header honest even
    // for a hand-crafted cross-line request.
    const lineIds = [
      ...new Set(
        conversations.map((c) => c.whatsapp_config_id).filter((id): id is string => Boolean(id))
      ),
    ];
    const lineRows: LineRow[] = [];
    const scopeLines: string[] = [];
    if (lineIds.length > 0) {
      const { data: lines } = await ctx.supabase
        .from('whatsapp_config')
        .select(LINE_SELECT)
        .in('id', lineIds);
      for (const line of (lines ?? []) as LineRow[]) {
        lineRows.push(line);
        scopeLines.push(`Line: ${lineLabelOf(line)}`);
      }
    }

    const firstLine = lineRows[0];
    const filenameParts: Array<string | number | null> = [
      'chat-selection',
      (firstLine?.display_phone_number ?? '').replace(/\D/g, '') || 'mixed',
    ];
    scopeLines.push('Export scope: selected conversations');

    return await respondWithZipExport({
      ctx,
      conversations,
      lineRows,
      scopeLines,
      filenameParts,
      tz: parsed.tz,
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('read failed')) {
      console.error('[export] generation failed:', error.message);
      return NextResponse.json({ error: 'Export generation failed' }, { status: 500 });
    }
    return toErrorResponse(error);
  }
}
