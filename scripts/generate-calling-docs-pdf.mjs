/**
 * Generate docs/whatsapp-voice-calling-architecture.pdf from the matching .md file.
 * Two-pass layout so the Contents page has accurate page numbers.
 * Usage: node scripts/generate-calling-docs-pdf.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const ROOT = path.resolve(import.meta.dirname, '..');
const MD_PATH = path.join(ROOT, 'docs', 'whatsapp-voice-calling-architecture.md');
const OUT_PATH = path.join(ROOT, 'docs', 'whatsapp-voice-calling-architecture.pdf');

// ---------- text sanitization (pdf-lib standard fonts are WinAnsi/CP1252) ----------
const REPLACEMENTS = new Map([
  ['→', '->'], ['←', '<-'], ['⇅', '<->'], ['⇄', '<->'], ['⇒', '=>'],
  ['≥', '>='], ['≤', '<='], ['≠', '!='], ['×', 'x'], ['÷', '/'],
  ['✓', '[ok]'], ['✔', '[ok]'], ['✗', '[x]'], ['⚠', '[!]'],
  ['«', '<<'], ['»', '>>'], ['⟨', '<'], ['⟩', '>'],
  ['‑', '-'], ['‐', '-'], ['‒', '-'],
  ['　', ' '], ['​', ''],
]);
function buildAllowedSet() {
  const set = new Set();
  for (let i = 0x20; i <= 0x7e; i++) set.add(i); // ascii printable
  for (let i = 0xa0; i <= 0xff; i++) set.add(i); // latin-1 supplement
  for (const ch of ['•', '…', '—', '–', '‘', '’', '“', '”', '†', '‡', '‰', '‹', '›', '€', '™']) {
    set.add(ch.codePointAt(0));
  }
  return set;
}
const ALLOWED = buildAllowedSet();
function sanitize(text) {
  let out = '';
  for (const ch of text) {
    if (REPLACEMENTS.has(ch)) {
      out += REPLACEMENTS.get(ch);
    } else if (ALLOWED.has(ch.codePointAt(0))) {
      out += ch;
    }
  }
  return out;
}

// ---------- markdown loading ----------
const raw = fs.readFileSync(MD_PATH, 'utf8').replace(/\r\n/g, '\n');
let lines = raw.split('\n');
// skip the file header block (rendered on the cover page instead)
const startIdx = lines.findIndex((l) => l.startsWith('# 1.'));
lines = lines.slice(startIdx);

// ---------- layout constants ----------
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN_L = 54;
const MARGIN_R = 54;
const MARGIN_T = 58;
const MARGIN_B = 62;
const CONTENT_W = PAGE_W - MARGIN_L - MARGIN_R;

const C = {
  text: rgb(0.16, 0.16, 0.18),
  muted: rgb(0.42, 0.44, 0.48),
  h1: rgb(0.02, 0.45, 0.35),
  h2: rgb(0.1, 0.1, 0.12),
  accent: rgb(0.0, 0.66, 0.52),
  codeBg: rgb(0.955, 0.965, 0.97),
  codeText: rgb(0.18, 0.2, 0.24),
  footer: rgb(0.55, 0.57, 0.6),
  white: rgb(1, 1, 1),
};

const SIZE = { h1: 15, h2: 12, h3: 10.5, body: 9.4, code: 7.9, toc: 9.5 };
const LH = { h1: 20, h2: 16, h3: 14, body: 13.4, code: 10.2, toc: 15 };

// ---------- inline parsing: **bold** and `code` ----------
function parseInline(text) {
  const runs = [];
  let rest = text;
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/;
  while (rest.length) {
    const m = rest.match(re);
    if (!m) {
      runs.push({ text: rest, style: 'plain' });
      break;
    }
    const idx = m.index ?? 0;
    if (idx > 0) runs.push({ text: rest.slice(0, idx), style: 'plain' });
    const tok = m[0];
    if (tok.startsWith('**')) runs.push({ text: tok.slice(2, -2), style: 'bold' });
    else runs.push({ text: tok.slice(1, -1), style: 'code' });
    rest = rest.slice(idx + tok.length);
  }
  return runs;
}

async function buildPdf(tocEntries) {
  const doc = await PDFDocument.create();
  doc.setTitle('WhatsApp CRM Voice Calling — Technical Documentation');
  doc.setAuthor('Architech Labs');
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const helvB = await doc.embedFont(StandardFonts.HelveticaBold);
  const courier = await doc.embedFont(StandardFonts.Courier);
  const fontFor = (style) => (style === 'bold' ? helvB : style === 'code' ? courier : helv);

  const widthOf = (text, style, size) => fontFor(style).widthOfTextAtSize(text, size);

  const entries = [];
  let page = null;
  let y = 0;
  let pageNo = 0;

  const newPage = () => {
    page = doc.addPage([PAGE_W, PAGE_H]);
    pageNo += 1;
    y = PAGE_H - MARGIN_T;
  };

  const ensureSpace = (needed) => {
    if (y - needed < MARGIN_B) newPage();
  };

  // ---- cover page ----
  newPage();
  {
    page.drawRectangle({ x: 0, y: PAGE_H - 210, width: PAGE_W, height: 210, color: rgb(0.04, 0.1, 0.12) });
    page.drawRectangle({ x: 0, y: PAGE_H - 216, width: PAGE_W, height: 6, color: C.accent });
    page.drawText('WhatsApp CRM Voice Calling', {
      x: MARGIN_L, y: PAGE_H - 120, size: 26, font: helvB, color: C.white,
    });
    page.drawText('Technical Documentation — Architecture, Protocols & Operations', {
      x: MARGIN_L, y: PAGE_H - 148, size: 12, font: helv, color: rgb(0.75, 0.9, 0.85),
    });
    const meta = [
      ['Feature', 'Browser-based two-way WhatsApp voice calling (inbound + outbound)'],
      ['Stack', 'Next.js 16 (OpenNext) - Cloudflare Workers - Durable Objects - Supabase - Simson'],
      ['Production', 'https://whatsapp.architechlabs.in  (worker: architech-wacrm)'],
      ['Version', '1.0 - December 2026'],
    ];
    let my = PAGE_H - 300;
    for (const [k, v] of meta) {
      page.drawText(k.toUpperCase(), { x: MARGIN_L, y: my, size: 8, font: helvB, color: C.accent });
      page.drawText(sanitize(v), { x: MARGIN_L, y: my - 15, size: 10.5, font: helv, color: C.text });
      my -= 52;
    }
    const boxY = 210;
    const boxes = [
      ['WhatsApp user', 'Meta platform', 'Simson voice node'],
      ['Cloudflare Worker + Durable Objects', 'Browser CRM (mic / speaker)', 'Supabase (history + RLS)'],
    ];
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 3; c++) {
        const bx = MARGIN_L + c * (CONTENT_W / 3) + 4;
        const by = boxY - r * 78;
        const bw = CONTENT_W / 3 - 12;
        page.drawRectangle({ x: bx, y: by, width: bw, height: 52, color: r === 0 ? rgb(0.93, 0.97, 0.95) : rgb(0.94, 0.95, 0.98), borderColor: C.accent, borderWidth: 0.8 });
        const label = sanitize(boxes[r][c]);
        const tw = helvB.widthOfTextAtSize(label, 8.4);
        const words = label.split(' ');
        if (tw > bw - 10 && words.length > 1) {
          const mid = Math.ceil(words.length / 2);
          page.drawText(words.slice(0, mid).join(' '), { x: bx + 8, y: by + 30, size: 8.4, font: helvB, color: C.text });
          page.drawText(words.slice(mid).join(' '), { x: bx + 8, y: by + 17, size: 8.4, font: helvB, color: C.text });
        } else {
          page.drawText(label, { x: bx + 8, y: by + 23, size: 8.4, font: helvB, color: C.text });
        }
      }
    }
    page.drawText('End-to-end call path documentation: signaling, media, security, database, debugging history.', {
      x: MARGIN_L, y: 84, size: 9, font: helv, color: C.muted,
    });
  }

  // ---- contents page ----
  newPage();
  {
    y -= 6;
    page.drawText('Contents', { x: MARGIN_L, y, size: 17, font: helvB, color: C.h1 });
    y -= 26;
    if (tocEntries) {
      for (const e of tocEntries) {
        if (y < MARGIN_B + 20) break;
        const indent = e.level === 1 ? 0 : 16;
        const font = e.level === 1 ? helvB : helv;
        const label = sanitize(e.text);
        const num = String(e.page);
        const numW = font.widthOfTextAtSize(num, SIZE.toc);
        const maxLabelW = CONTENT_W - indent - numW - 24;
        let display = label;
        while (font.widthOfTextAtSize(display + '…', SIZE.toc) > maxLabelW && display.length > 4) {
          display = display.slice(0, -1);
        }
        if (display !== label) display += '…';
        page.drawText(display, { x: MARGIN_L + indent, y, size: SIZE.toc, font, color: C.text });
        const labelW = font.widthOfTextAtSize(display, SIZE.toc);
        const dotsStart = MARGIN_L + indent + labelW + 4;
        const dotsEnd = PAGE_W - MARGIN_R - numW - 4;
        if (dotsEnd > dotsStart + 8) {
          const dotW = helv.widthOfTextAtSize('.', SIZE.toc);
          const count = Math.floor((dotsEnd - dotsStart) / dotW);
          page.drawText('.'.repeat(count), { x: dotsStart, y, size: SIZE.toc, font: helv, color: rgb(0.75, 0.77, 0.8) });
        }
        page.drawText(num, { x: PAGE_W - MARGIN_R - numW, y, size: SIZE.toc, font, color: C.text });
        y -= LH.toc;
      }
    }
  }

  const recordHeading = (level, text) => {
    entries.push({ level, text: text.replace(/[`*]/g, ''), page: pageNo, raw: text });
  };

  const stripInlineMd = (text) => text.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');

  const wrapPlain = (text, size) => {
    const words = sanitize(text).split(/\s+/).filter(Boolean);
    const out = [];
    let cur = '';
    for (const w of words) {
      const trial = cur ? cur + ' ' + w : w;
      if (helvB.widthOfTextAtSize(trial, size) <= CONTENT_W) {
        cur = trial;
      } else {
        if (cur) out.push(cur);
        cur = w;
      }
    }
    if (cur) out.push(cur);
    return out;
  };

  // ---- inline word wrapping ----
  const drawWrapped = (runs, opts) => {
    const { size, lineHeight, indent = 0, bullet = null, color = C.text } = opts;
    const maxW = CONTENT_W - indent;
    const words = [];
    for (const run of runs) {
      const text = sanitize(run.text);
      const parts = text.split(/(\s+)/);
      for (const p of parts) {
        if (!p) continue;
        words.push({ text: p, style: run.style, space: /^\s+$/.test(p) });
      }
    }
    const linesOut = [];
    let cur = [];
    let curW = 0;
    const spaceW = (style) => widthOf(' ', style, size);
    const flush = () => {
      if (cur.length) {
        linesOut.push(cur);
        cur = [];
        curW = 0;
      }
    };
    for (const w of words) {
      if (w.space) {
        if (cur.length && !cur[cur.length - 1].trailingSpace) {
          curW += spaceW(w.style);
          cur.push({ ...w, trailingSpace: true });
        }
        continue;
      }
      let ww = widthOf(w.text, w.style, size);
      if (curW + ww > maxW && cur.length) {
        if (cur[cur.length - 1].trailingSpace) {
          curW -= spaceW(cur[cur.length - 1].style);
          cur.pop();
        }
        flush();
      }
      if (ww > maxW) {
        // hard-split very long tokens (URLs)
        let rest = w.text;
        while (rest.length) {
          let chunk = '';
          while (rest.length && widthOf(chunk + rest[0], w.style, size) <= maxW) {
            chunk += rest[0];
            rest = rest.slice(1);
          }
          if (!chunk) chunk = rest[0] ?? '';
          if (!chunk) break;
          rest = rest.slice(chunk.length);
          if (rest.length === 0) {
            cur.push({ text: chunk, style: w.style, space: false });
            curW += widthOf(chunk, w.style, size);
          } else {
            cur.push({ text: chunk, style: w.style, space: false });
            flush();
          }
        }
        continue;
      }
      cur.push({ text: w.text, style: w.style, space: false });
      curW += ww;
    }
    flush();

    for (const line of linesOut) {
      ensureSpace(lineHeight);
      let x = MARGIN_L + indent;
      if (bullet && line === linesOut[0]) {
        const bw = widthOf(bullet + ' ', 'plain', size);
        page.drawText(bullet, { x: MARGIN_L + indent - bw - 2, y, size, font: helv, color: C.accent });
      }
      for (const frag of line) {
        if (frag.trailingSpace) {
          x += spaceW(frag.style);
          continue;
        }
        page.drawText(frag.text, {
          x, y, size,
          font: fontFor(frag.style),
          color: frag.style === 'code' ? rgb(0.55, 0.16, 0.28) : color,
        });
        x += widthOf(frag.text, frag.style, size);
      }
      y -= lineHeight;
    }
  };

  const drawCodeBlock = (codeLines) => {
    const wrapped = [];
    for (const rawLine of codeLines) {
      const line = sanitize(rawLine).replace(/\t/g, '  ');
      if (courier.widthOfTextAtSize(line, SIZE.code) <= CONTENT_W - 16) {
        wrapped.push(line);
        continue;
      }
      let rest = line;
      while (rest.length) {
        let chunk = '';
        while (rest.length && courier.widthOfTextAtSize(chunk + rest[0], SIZE.code) <= CONTENT_W - 16) {
          chunk += rest[0];
          rest = rest.slice(1);
        }
        if (!chunk) break;
        if (rest.length) {
          // prefer breaking at the last space so words stay intact
          const lastSpace = chunk.lastIndexOf(' ');
          if (lastSpace > chunk.length * 0.4) {
            rest = chunk.slice(lastSpace + 1) + rest;
            chunk = chunk.slice(0, lastSpace);
          }
        }
        wrapped.push(chunk + (rest.length ? ' \\' : ''));
      }
    }
    ensureSpace(LH.code * Math.min(wrapped.length, 4) + 10);
    for (const line of wrapped) {
      ensureSpace(LH.code);
      page.drawRectangle({ x: MARGIN_L - 4, y: y - 2.5, width: CONTENT_W + 8, height: LH.code, color: C.codeBg });
      page.drawText(line, { x: MARGIN_L + 5, y, size: SIZE.code, font: courier, color: C.codeText });
      y -= LH.code;
    }
    y -= 5;
  };

  // ---- markdown body ----
  newPage();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (line.startsWith('```')) {
      const buf = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) {
        buf.push(lines[i]);
        i++;
      }
      i++;
      // drop leading/trailing blank code lines
      while (buf.length && buf[0].trim() === '') buf.shift();
      while (buf.length && buf[buf.length - 1].trim() === '') buf.pop();
      y -= 3;
      drawCodeBlock(buf);
      continue;
    }

    if (line.startsWith('|')) {
      const tbl = [];
      while (i < lines.length && lines[i].startsWith('|')) {
        tbl.push(lines[i]);
        i++;
      }
      const rows = tbl
        .filter((r) => !/^\|[\s\-|]+\|?$/.test(r.trim()))
        .map((r) => r.split('|').slice(1, -1).map((c) => c.trim()));
      if (rows.length) {
        const cols = Math.max(...rows.map((r) => r.length));
        const widths = Array.from({ length: cols }, (_, c) =>
          Math.max(...rows.map((r) => (r[c] ?? '').length)),
        );
        const textRows = rows.map((r) =>
          widths.map((w, c) => (r[c] ?? '').padEnd(w)).join('   ').replace(/\s+$/, ''),
        );
        y -= 3;
        drawCodeBlock(textRows);
      }
      continue;
    }

    if (line.startsWith('# ')) {
      const text = line.slice(2).trim();
      const hLines = wrapPlain(stripInlineMd(text), SIZE.h1);
      ensureSpace(46 + (hLines.length - 1) * 18);
      y -= 10;
      recordHeading(1, text);
      for (const hl of hLines) {
        page.drawText(hl, { x: MARGIN_L, y, size: SIZE.h1, font: helvB, color: C.h1 });
        y -= 17;
      }
      y += 10;
      page.drawLine({
        start: { x: MARGIN_L, y }, end: { x: MARGIN_L + CONTENT_W, y },
        thickness: 1.2, color: C.accent,
      });
      y -= LH.h1 - 8;
      i++;
      continue;
    }
    if (line.startsWith('## ')) {
      ensureSpace(34);
      y -= 7;
      const text = line.slice(3).trim();
      recordHeading(2, text);
      page.drawText(sanitize(stripInlineMd(text)), { x: MARGIN_L, y, size: SIZE.h2, font: helvB, color: C.h2 });
      y -= LH.h2;
      i++;
      continue;
    }
    if (line.startsWith('### ')) {
      ensureSpace(28);
      y -= 4;
      const text = line.slice(4).trim();
      page.drawText(sanitize(stripInlineMd(text)), { x: MARGIN_L, y, size: SIZE.h3, font: helvB, color: C.h2 });
      y -= LH.h3;
      i++;
      continue;
    }

    if (line.trim() === '---') {
      y -= 6;
      i++;
      continue;
    }

    if (/^\s*-\s+/.test(line)) {
      const indentLevel = line.match(/^\s*/)[0].length >= 2 ? 26 : 12;
      const content = line.replace(/^\s*-\s+/, '');
      drawWrapped(parseInline(content), {
        size: SIZE.body, lineHeight: LH.body, indent: indentLevel, bullet: '•',
      });
      i++;
      continue;
    }

    const numMatch = line.match(/^(\d+)\.\s+(.*)$/);
    if (numMatch) {
      drawWrapped(parseInline(numMatch[2]), {
        size: SIZE.body, lineHeight: LH.body, indent: 16, bullet: `${numMatch[1]}.`,
      });
      i++;
      continue;
    }

    if (line.trim() === '') {
      y -= 5;
      i++;
      continue;
    }

    // merge consecutive plain lines into one paragraph
    let para = line;
    while (
      i + 1 < lines.length &&
      lines[i + 1].trim() !== '' &&
      !lines[i + 1].startsWith('#') &&
      !lines[i + 1].startsWith('```') &&
      !lines[i + 1].startsWith('|') &&
      !/^\s*-\s+/.test(lines[i + 1]) &&
      !/^\d+\.\s+/.test(lines[i + 1]) &&
      lines[i + 1].trim() !== '---'
    ) {
      para += ' ' + lines[i + 1].trim();
      i++;
    }
    drawWrapped(parseInline(para), { size: SIZE.body, lineHeight: LH.body });
    i++;
  }

  // ---- footers on content pages ----
  const totalPages = doc.getPageCount();
  for (let p = 1; p < totalPages; p++) {
    const pg = doc.getPage(p);
    pg.drawLine({
      start: { x: MARGIN_L, y: 44 }, end: { x: PAGE_W - MARGIN_R, y: 44 },
      thickness: 0.5, color: rgb(0.85, 0.86, 0.88),
    });
    pg.drawText('WhatsApp CRM Voice Calling - Technical Documentation', {
      x: MARGIN_L, y: 32, size: 7.5, font: helv, color: C.footer,
    });
    const label = `Page ${p + 1}`;
    pg.drawText(label, {
      x: PAGE_W - MARGIN_R - helv.widthOfTextAtSize(label, 7.5), y: 32, size: 7.5, font: helv, color: C.footer,
    });
  }

  return { doc, entries };
}

const pass1 = await buildPdf(null);
const pass2 = await buildPdf(pass1.entries);
const bytes = await pass2.doc.save();
fs.writeFileSync(OUT_PATH, bytes);
console.log(`Wrote ${OUT_PATH} (${(bytes.length / 1024).toFixed(1)} KiB, ${pass2.doc.getPageCount()} pages)`);
