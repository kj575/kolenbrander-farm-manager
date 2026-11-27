import { describe, expect, it } from 'vitest';
import { extractCandidates, overlapsExisting, parseChat } from './whatsapp';

const IOS_EXPORT = `[19/11/2026, 06:02:11] Levy: Good morning boss. Opening meter 20 730
[19/11/2026, 06:02:40] Levy: ‎<attached: 00000045-PHOTO-2026-11-19-06-02-40.jpg>
[19/11/2026, 06:03:05] Owner: Thanks. Please irrigate all 12 blocks, 30 min per block, two at a time
[19/11/2026, 09:10:30] Levy: Finished all blocks 30 min each
Closing 20819
[19/11/2026, 09:10:59] Levy: ‎<attached: 00000046-PHOTO-2026-11-19-09-10-59.jpg>
[19/11/2026, 09:11:20] Levy: Closing 20819
[20/11/2026, 07:00:00] Levy: Rain 12 mm this morning
[21/11/2026, 06:15:00] Levy: Leak at block 4 valve
[22/11/2026, 06:00:00] Levy: 20819 - 20930 blocks 1-6 40 minutes
[23/11/2026, 06:00:00] Levy: opening 20900`;

const ANDROID_EXPORT = `06/11/2026, 05:58 - Levy: Opening 19926
06/11/2026, 05:58 - Levy: IMG-20261106-WA0003.jpg (file attached)
06/11/2026, 09:20 - Levy: closing 20056 , 45 min per block all blocks
13/11/2026, 18:00 - Levy: about 15mm rain today`;

describe('parseChat', () => {
  it('parses iPhone exports including multi-line messages and attachments', () => {
    const msgs = parseChat(IOS_EXPORT);
    expect(msgs).toHaveLength(10);
    expect(msgs[0]).toMatchObject({ date: '2026-11-19', time: '06:02:11', sender: 'Levy', lineNo: 1 });
    expect(msgs[1].attachment).toBe('00000045-PHOTO-2026-11-19-06-02-40.jpg');
    expect(msgs[3].body).toContain('Closing 20819');      // continuation line kept
    expect(msgs[3].lineNo).toBe(4);
    expect(msgs[0].sentAtText).toBe('[19/11/2026, 06:02:11]');
  });
  it('parses Android exports', () => {
    const msgs = parseChat(ANDROID_EXPORT);
    expect(msgs).toHaveLength(4);
    expect(msgs[1].attachment).toBe('IMG-20261106-WA0003.jpg');
    expect(msgs[3].date).toBe('2026-11-13');
  });
  it('handles US month/day order when the file proves it', () => {
    const msgs = parseChat('11/19/26, 6:02 AM - Levy: Opening 20730\n11/20/26, 6:02 PM - Levy: hi');
    expect(msgs[0].date).toBe('2026-11-19');
    expect(msgs[1].time).toBe('18:02');
  });
});

describe('extractCandidates', () => {
  const c = extractCandidates(parseChat(IOS_EXPORT), { operatorNames: ['Levy'], managerNames: ['Owner'], sourceName: 'chat.txt' });
  const irr = c.filter((x) => x.kind === 'irrigation');

  it('extracts the 19 November readings, minutes, blocks and photos', () => {
    const d = irr.find((x) => x.farm_date === '2026-11-19')!;
    expect(d.opening_reading).toBe(20730);
    expect(d.closing_reading).toBe(20819);
    expect(d.minutes_per_block).toBe(30);
    expect(d.blocks_count).toBe(12);
    expect(d.attachments).toHaveLength(2);
    expect(d.issues).toContain('Same reading sent more than once (merged)');
    expect(d.source_ref).toContain('chat.txt');
  });

  it('reads "opening – closing" ranges and block lists', () => {
    const d = irr.find((x) => x.farm_date === '2026-11-22')!;
    expect([d.opening_reading, d.closing_reading]).toEqual([20819, 20930]);
    expect(d.block_codes).toEqual(['B01', 'B02', 'B03', 'B04', 'B05', 'B06']);
    expect(d.minutes_per_block).toBe(40);
    expect(d.issues.some((i) => i.startsWith('CONFLICT'))).toBe(false);   // follows 19 Nov's 20819 exactly
    const next = irr.find((x) => x.farm_date === '2026-11-23')!;           // opens at 20900, inside 22 Nov's range
    expect(next.issues.some((i) => i.startsWith('CONFLICT: overlaps'))).toBe(true);
  });

  it('never invents a missing closing reading', () => {
    const d = irr.find((x) => x.farm_date === '2026-11-23')!;
    expect(d.closing_reading).toBeNull();
    expect(d.issues).toContain('Closing reading not found in messages — not invented');
  });

  it('extracts rainfall, problems and management instructions', () => {
    expect(c.find((x) => x.kind === 'rainfall')).toMatchObject({ farm_date: '2026-11-20', rainfall_mm: 12 });
    expect(c.find((x) => x.kind === 'problem')!.text_value).toContain('pipe_leak');
    expect(c.find((x) => x.kind === 'instruction')).toMatchObject({ minutes_per_block: 30, blocks_count: 12 });
  });

  it('marks approximate values as estimates', () => {
    const a = extractCandidates(parseChat(ANDROID_EXPORT), { operatorNames: ['Levy'] });
    expect(a.find((x) => x.kind === 'rainfall')).toMatchObject({ rainfall_mm: 15, confidence: 'estimated' });
    const i = a.find((x) => x.kind === 'irrigation')!;
    expect(i).toMatchObject({ opening_reading: 19926, closing_reading: 20056, minutes_per_block: 45, blocks_count: 12, confidence: 'unverified' });
  });

  it('flags duplicates and conflicts against existing database records', () => {
    const existing = [{ opening_reading: 20730, closing_reading: 20819, farm_date: '2026-11-19' }];
    expect(overlapsExisting({ opening_reading: 20730, closing_reading: 20819 }, existing)).toMatch(/^DUPLICATE/);
    expect(overlapsExisting({ opening_reading: 20800, closing_reading: 20850 }, existing)).toMatch(/^CONFLICT/);
    expect(overlapsExisting({ opening_reading: 20819, closing_reading: 20900 }, existing)).toBeNull();
  });
});
