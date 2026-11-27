// =====================================================================
// WhatsApp chat export parser + irrigation data extraction.
// Produces CANDIDATES for administrator review — nothing is ever imported
// automatically, and no missing value is ever invented.
// Supports iPhone ("[19/11/2026, 06:05:12] Levy: …") and Android
// ("19/11/2026, 06:05 - Levy: …") export formats.
// =====================================================================

export interface ChatMessage {
  lineNo: number;          // 1-based line in the exported file
  sentAtText: string;      // exactly as exported
  date: string;            // YYYY-MM-DD
  time: string;            // HH:MM(:SS)
  sender: string;
  body: string;
  attachment: string | null;
}

const IOS = /^‎?\[(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?)\s*([AaPp][Mm])?\]\s([^:]+):\s?([\s\S]*)$/;
const ANDROID = /^‎?(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?)\s*([AaPp][Mm])?\s[-–]\s([^:]+):\s?([\s\S]*)$/;
const ATTACH = [
  /<attached:\s*([^>]+)>/i,                       // iPhone
  /([\w-]+\.(?:jpe?g|png|heic|webp|mp4|opus|pdf))\s*\(file attached\)/i,  // Android
  /([\w-]+\.(?:jpe?g|png|heic|webp))/i,
];

interface RawHead { lineNo: number; a: string; b: string; c: string; time: string; ampm?: string; sender: string; body: string; text: string }

export function parseChat(text: string): ChatMessage[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const heads: RawHead[] = [];
  lines.forEach((line, i) => {
    const clean = line.replace(/[‎‏‪-‮]/g, '');
    const m = clean.match(IOS) ?? clean.match(ANDROID);
    if (m) {
      const tsEnd = clean.indexOf(m[6]);
      heads.push({ lineNo: i + 1, a: m[1], b: m[2], c: m[3], time: m[4], ampm: m[5], sender: m[6].trim(), body: m[7], text: clean.slice(0, tsEnd).replace(/[-–]\s*$/, '').trim() });
    } else if (heads.length) {
      heads[heads.length - 1].body += '\n' + clean;   // continuation of a multi-line message
    }
  });

  // Decide day/month order from the whole file; South African default is D/M/Y.
  let order: 'DMY' | 'MDY' | 'YMD' = 'DMY';
  if (heads.some((h) => h.a.length === 4)) order = 'YMD';
  else if (heads.some((h) => Number(h.b) > 12) && !heads.some((h) => Number(h.a) > 12)) order = 'MDY';

  return heads.map((h) => {
    let y: string, mo: string, d: string;
    if (order === 'YMD') [y, mo, d] = [h.a, h.b, h.c];
    else if (order === 'MDY') [mo, d, y] = [h.a, h.b, h.c];
    else [d, mo, y] = [h.a, h.b, h.c];
    if (y.length === 2) y = '20' + y;
    let [hh, mm, ss] = h.time.split(':');
    if (h.ampm) {
      const pm = h.ampm.toLowerCase() === 'pm';
      let n = Number(hh) % 12; if (pm) n += 12; hh = String(n);
    }
    const time = [hh.padStart(2, '0'), mm, ss].filter(Boolean).join(':');
    let attachment: string | null = null;
    for (const re of ATTACH) { const a = h.body.match(re); if (a) { attachment = a[1].trim(); break; } }
    return {
      lineNo: h.lineNo, sentAtText: h.text, date: `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`, time,
      sender: h.sender, body: h.body.trim(), attachment,
    };
  });
}

// ---------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------
export interface ExtractedCandidate {
  kind: 'irrigation' | 'rainfall' | 'instruction' | 'problem';
  farm_date: string | null;
  opening_reading: number | null;
  closing_reading: number | null;
  minutes_per_block: number | null;
  blocks_count: number | null;
  block_codes: string[] | null;
  rainfall_mm: number | null;
  text_value: string | null;
  confidence: 'unverified' | 'estimated';
  issues: string[];
  lineNos: number[];
  attachments: string[];
  source_ref: string;
}

const NUM = String.raw`(\d{1,3}(?:[ ,]\d{3})+(?:[.,]\d+)?|\d{3,7}(?:[.,]\d+)?)`;
const OPEN_RE = new RegExp(String.raw`\b(?:open(?:ing)?|start(?:ing|ed)?|begin|oop|begin\w*)\b[^\d\n]{0,20}` + NUM, 'i');
const CLOSE_RE = new RegExp(String.raw`\b(?:clos(?:e|ing|ed)|end(?:ing|ed)?|stop(?:ped)?|finish(?:ed)?|toe)\b[^\d\n]{0,20}` + NUM, 'i');
const RANGE_RE = new RegExp(NUM + String.raw`\s*(?:-|–|to|tot|>|→)\s*` + NUM);
const MIN_RE = /(\d{1,3})\s*(?:min(?:ute)?s?|mins?)\b(?:\s*(?:per|each|a|\/)\s*block)?/i;
const HOURS_RE = /(\d(?:[.,]\d)?)\s*(?:h|hr|hrs|hours?)\b\s*(?:per|each|a|\/)\s*block/i;
const ALL_BLOCKS_RE = /\ball\s*(?:12|twelve)?\s*blocks?\b|\b12\s*blocks?\b|\balle blokke\b/i;
const N_BLOCKS_RE = /\b(\d{1,2})\s*blocks?\b/i;
const BLOCK_LIST_RE = /\bblocks?\s*((?:\d{1,2}\s*(?:,|&|and|-|to)\s*)*\d{1,2})\b/i;
const RAIN_RE = /(?:\brain(?:fall)?\b|\breën\b|\bgauge\b)[^\d\n]{0,15}(\d{1,3}(?:[.,]\d)?)\s*mm|(\d{1,3}(?:[.,]\d)?)\s*mm\b(?:[^\n]{0,15}\b(?:rain|reën)\b)?/i;
const ESTIMATE_RE = /\b(?:approx|about|around|estimate[ds]?|±|~|ongeveer|plus minus)\b/i;
const PROBLEM_WORDS: [RegExp, string][] = [
  [/\bleak|lek\b/i, 'pipe_leak'], [/\bblock(?:ed)? (?:mister|sprinkler)|clogged|verstop/i, 'blocked_mister'],
  [/\bbroken (?:mister|sprinkler)|stukkend/i, 'broken_mister'], [/\blow pressure|pressure (?:is )?low|druk/i, 'low_pressure'],
  [/\bpump (?:fail|broke|not working|down)|pomp/i, 'pump_failure'], [/\bno (?:power|electricity)|load ?shedding|eskom|power (?:cut|failure)/i, 'electricity_failure'],
  [/\bno water|water shortage/i, 'water_shortage'], [/\bdam (?:is )?(?:low|empty)/i, 'dam_level_low'], [/\bmeter (?:broken|stuck|problem)/i, 'meter_problem'],
];
const INSTRUCTION_RE = /\b(?:please|pls|irrigate|water (?:all|the)|run (?:all|the)|today we|tomorrow)\b/i;

export const toNumber = (s: string) => {
  const t = s.replace(/\s/g, '');
  if (/^\d{1,3}(,\d{3})+([.]\d+)?$/.test(t)) return Number(t.replace(/,/g, ''));
  if (/^\d+,\d{1,2}$/.test(t)) return Number(t.replace(',', '.'));
  return Number(t.replace(/,/g, ''));
};

function parseBlockList(s: string): string[] {
  const out = new Set<number>();
  for (const part of s.split(/,|&|and/i)) {
    const r = part.match(/(\d{1,2})\s*(?:-|to)\s*(\d{1,2})/);
    if (r) for (let i = Number(r[1]); i <= Number(r[2]); i++) out.add(i);
    else { const n = part.match(/\d{1,2}/); if (n) out.add(Number(n[0])); }
  }
  return [...out].filter((n) => n >= 1 && n <= 99).sort((a, b) => a - b).map((n) => `B${String(n).padStart(2, '0')}`);
}

export interface ExtractOptions {
  operatorNames?: string[];   // senders whose messages are readings (e.g. ['Levy'])
  managerNames?: string[];    // senders whose messages may be instructions
  sourceName?: string;
}

export function extractCandidates(messages: ChatMessage[], opt: ExtractOptions = {}): ExtractedCandidate[] {
  const isOp = (s: string) => !opt.operatorNames?.length || opt.operatorNames.some((n) => s.toLowerCase().includes(n.toLowerCase()));
  const isMgr = (s: string) => !!opt.managerNames?.some((n) => s.toLowerCase().includes(n.toLowerCase()));
  const src = opt.sourceName ?? 'WhatsApp export';
  const out: ExtractedCandidate[] = [];

  // --- readings, grouped by date -------------------------------------
  const byDate = new Map<string, ChatMessage[]>();
  for (const m of messages) byDate.set(m.date, [...(byDate.get(m.date) ?? []), m]);

  for (const [date, msgs] of byDate) {
    const opens: { v: number; m: ChatMessage }[] = [];
    const closes: { v: number; m: ChatMessage }[] = [];
    let minutes: number | null = null; let blocksCount: number | null = null; let blockCodes: string[] | null = null;
    let estimate = false; const lines: number[] = []; const photos: string[] = [];
    const issues: string[] = [];

    for (const m of msgs) {
      const body = m.body;
      if (m.attachment && /\.(jpe?g|png|heic|webp)$/i.test(m.attachment) && isOp(m.sender)) photos.push(m.attachment);
      if (!isOp(m.sender) && !isMgr(m.sender)) continue;
      let hit = false;
      const o = body.match(OPEN_RE); const c = body.match(CLOSE_RE);
      if (o) { opens.push({ v: toNumber(o[1]), m }); hit = true; }
      if (c) { closes.push({ v: toNumber(c[1]), m }); hit = true; }
      if (!o && !c) {
        const r = body.match(RANGE_RE);
        if (r && !/mm\b/i.test(body)) {
          const a = toNumber(r[1]); const b = toNumber(r[2]);
          if (a >= 1000 && b >= 1000) { opens.push({ v: a, m }); closes.push({ v: b, m }); hit = true; }
        }
      }
      const looksIrrigation = hit || /\b(?:irrigat|meter|block|mister|sprinkler|natlei|besproei)/i.test(body);
      if (looksIrrigation) {
        const mi = body.match(MIN_RE); const hr = body.match(HOURS_RE);
        if (mi) { minutes = Number(mi[1]); hit = true; }
        else if (hr) { minutes = Math.round(Number(hr[1].replace(',', '.')) * 60); hit = true; }
        if (ALL_BLOCKS_RE.test(body)) { blocksCount = 12; hit = true; }
        else {
          const bl = body.match(BLOCK_LIST_RE);
          if (bl && /[,&-]|and|to/.test(bl[1])) { blockCodes = parseBlockList(bl[1]); blocksCount = blockCodes.length; hit = true; }
          else { const nb = body.match(N_BLOCKS_RE); if (nb) { blocksCount = Number(nb[1]); hit = true; } }
        }
      }
      if (hit) { lines.push(m.lineNo); if (ESTIMATE_RE.test(body)) estimate = true; }
    }

    // Remove repeats of the same value (e.g. Levy re-sending the message)
    const uniq = (xs: { v: number; m: ChatMessage }[]) => xs.filter((x, i) => xs.findIndex((y) => y.v === x.v) === i);
    const O = uniq(opens); const C = uniq(closes);
    if (opens.length > O.length || closes.length > C.length) issues.push('Same reading sent more than once (merged)');
    if (!O.length && !C.length) continue;

    const pairs = Math.max(O.length, C.length);
    for (let i = 0; i < pairs; i++) {
      const op = O[i]?.v ?? null; const cl = C[i]?.v ?? null;
      const iss = [...issues];
      if (op === null) iss.push('Opening reading not found in messages — not invented');
      if (cl === null) iss.push('Closing reading not found in messages — not invented');
      if (op !== null && cl !== null && cl < op) iss.push('CONFLICT: closing reading lower than opening reading');
      if (op !== null && cl !== null && cl - op > 500) iss.push('Unusually large consumption — check readings');
      if (pairs > 1) iss.push(`Multiple readings on this date (${O.length} opening, ${C.length} closing) — check pairing`);
      if (minutes === null) iss.push('Minutes per block not stated');
      if (blocksCount === null) iss.push('Number of blocks not stated');
      if (!photos.length) iss.push('No meter photograph found for this date');
      out.push({
        kind: 'irrigation', farm_date: date, opening_reading: op, closing_reading: cl,
        minutes_per_block: minutes, blocks_count: blocksCount, block_codes: blockCodes, rainfall_mm: null, text_value: null,
        confidence: estimate ? 'estimated' : 'unverified', issues: iss, lineNos: lines, attachments: photos,
        source_ref: `${src}, lines ${lines.join(', ')}`,
      });
    }
  }

  // --- rainfall, problems, instructions --------------------------------
  for (const m of messages) {
    const rain = m.body.match(RAIN_RE);
    if (rain && /rain|reën|gauge|mm/i.test(m.body) && (/rain|reën|gauge/i.test(m.body))) {
      const mm = Number((rain[1] ?? rain[2]).replace(',', '.'));
      out.push({ kind: 'rainfall', farm_date: m.date, opening_reading: null, closing_reading: null, minutes_per_block: null, blocks_count: null, block_codes: null,
        rainfall_mm: mm, text_value: m.body, confidence: ESTIMATE_RE.test(m.body) ? 'estimated' : 'unverified',
        issues: mm > 150 ? ['Very high rainfall — check'] : [], lineNos: [m.lineNo], attachments: m.attachment ? [m.attachment] : [], source_ref: `${src}, line ${m.lineNo}` });
    }
    for (const [re, cat] of PROBLEM_WORDS) {
      if (re.test(m.body)) {
        out.push({ kind: 'problem', farm_date: m.date, opening_reading: null, closing_reading: null, minutes_per_block: null, blocks_count: null, block_codes: null,
          rainfall_mm: null, text_value: `[${cat}] ${m.body}`, confidence: 'unverified', issues: [], lineNos: [m.lineNo],
          attachments: m.attachment ? [m.attachment] : [], source_ref: `${src}, line ${m.lineNo}` });
        break;
      }
    }
    if (isMgr(m.sender) && INSTRUCTION_RE.test(m.body) && /block|min|irrigat|water/i.test(m.body)) {
      out.push({ kind: 'instruction', farm_date: m.date, opening_reading: null, closing_reading: null,
        minutes_per_block: m.body.match(MIN_RE) ? Number(m.body.match(MIN_RE)![1]) : null, blocks_count: ALL_BLOCKS_RE.test(m.body) ? 12 : null, block_codes: null,
        rainfall_mm: null, text_value: m.body, confidence: 'unverified', issues: [], lineNos: [m.lineNo], attachments: [], source_ref: `${src}, line ${m.lineNo}` });
    }
  }

  // --- cross-date checks ------------------------------------------------
  const irr = out.filter((c) => c.kind === 'irrigation' && c.opening_reading !== null)
    .sort((a, b) => (a.opening_reading! - b.opening_reading!));
  for (let i = 1; i < irr.length; i++) {
    const prev = irr[i - 1]; const cur = irr[i];
    if (prev.closing_reading !== null && cur.opening_reading !== null) {
      if (cur.opening_reading < prev.closing_reading)
        cur.issues.push(`CONFLICT: overlaps previous record (${prev.farm_date} closed at ${prev.closing_reading})`);
      else if (cur.opening_reading > prev.closing_reading)
        cur.issues.push(`Gap in meter history since ${prev.farm_date}: ${prev.closing_reading} → ${cur.opening_reading} (not allocated to any date)`);
    }
    if (prev.farm_date && cur.farm_date && cur.farm_date < prev.farm_date)
      cur.issues.push('CONFLICT: meter reading order does not match date order');
  }
  return out;
}

/** Detect overlap of a candidate meter range with existing records. */
export function overlapsExisting(c: { opening_reading: number | null; closing_reading: number | null },
  existing: { opening_reading: number; closing_reading: number | null; farm_date: string }[]): string | null {
  if (c.opening_reading === null || c.closing_reading === null) return null;
  const hit = existing.find((e) => e.closing_reading !== null && e.opening_reading < c.closing_reading! && e.closing_reading > c.opening_reading!);
  if (!hit) return null;
  return hit.opening_reading === c.opening_reading && hit.closing_reading === c.closing_reading
    ? `DUPLICATE of existing record on ${hit.farm_date}`
    : `CONFLICT: overlaps existing record on ${hit.farm_date} (${hit.opening_reading}–${hit.closing_reading})`;
}
