// End-to-end check of the demo build in a real browser.
// Usage: npm run build && (npx vite preview --port 4173 &) && node e2e/demo-flow.mjs [screenshotDir]
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const BASE = process.env.BASE_URL ?? 'http://localhost:4173';
const out = process.argv[2] ?? '.';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const ok = (c, m) => { if (!c) { throw new Error('FAILED: ' + m); } console.log('✓ ' + m); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPhone 13'], serviceWorkers: 'allow' });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
page.on('dialog', (d) => d.accept());

await page.goto(BASE);
await page.fill('input[type=email]', 'levy@demo');
await page.fill('input[type=password]', 'demo1234');
await page.click('button:has-text("Sign in")');
await page.waitForSelector('text=START IRRIGATION');
ok(true, 'Levy signed in and sees START IRRIGATION');
await page.screenshot({ path: `${out}/levy-home.png` });

await page.click('text=START IRRIGATION');
await page.waitForSelector('text=Last closing reading');
await page.click('button:has-text("The meter shows the same")');
ok(await page.inputValue('.reading-input') === '20819', 'previous closing confirmed as opening');
await page.setInputFiles('input[type=file]', { name: 'm.png', mimeType: 'image/png', buffer: png });
ok(await page.isVisible('text=ALL 12 BLOCKS'), 'ALL 12 BLOCKS option shown');
ok(await page.isVisible('text=3 h 00 min'), '12 blocks × 30 min ÷ 2 = 3 h pump time');
await page.screenshot({ path: `${out}/levy-start.png`, fullPage: true });
await page.click('button.big-btn.start');
await page.waitForSelector('text=STOP IRRIGATION');
ok(true, 'session started — STOP button shown');

// Wrong closing reading is rejected
await page.click('text=STOP IRRIGATION');
await page.fill('.reading-input', '20800');
ok(await page.isVisible('text=LOWER than opening'), 'closing lower than opening is rejected');
await page.fill('.reading-input', '20 900');
ok(await page.isVisible('text=81,000 litres'), 'live preview 81,000 L');
await page.setInputFiles('input[type=file]', { name: 'm2.png', mimeType: 'image/png', buffer: png });
await page.click('button.big-btn.stop');
await page.waitForSelector('text=Daily summary');
await page.waitForSelector('text=81,000 L');
ok(await page.isVisible('text=81,000 L'), 'summary shows 81,000 L');
ok(await page.isVisible('text=25.96 L'), 'summary shows 25.96 L per tree');
await page.screenshot({ path: `${out}/levy-summary.png`, fullPage: true });
await page.click('text=SUBMIT DAILY REPORT');
await page.waitForSelector('text=Daily report saved');
ok(true, 'daily report submitted');

// Offline capture
await ctx.setOffline(true);
await page.click('text=Back to home');
await page.click('text=Rainfall');
await page.fill('.reading-input', '7.5');
await page.click('text=SAVE RAINFALL');
await page.waitForSelector('text=Rainfall saved');
ok(await page.isVisible('.sync-pill:has-text("Offline")'), 'offline indicator shows waiting records');
await page.screenshot({ path: `${out}/levy-offline.png` });
await ctx.setOffline(false);
await page.waitForSelector('.sync-pill:has-text("Synced")', { timeout: 15000 });
ok(true, 'records synchronised after reconnecting');

// Management dashboard
await page.click('text=Sign out');
await page.fill('input[type=email]', 'owner@demo');
await page.fill('input[type=password]', 'demo1234');
await page.click('button:has-text("Sign in")');
await page.waitForSelector('text=Total irrigation water');
await page.fill('input[type=date]', '2026-11-19');
await page.waitForSelector('text=89,000 L');
ok(await page.isVisible('text=28.53 L'), 'dashboard 19 Nov: 28.53 L/tree');
ok(await page.isVisible('text=71.3%'), 'dashboard 19 Nov: 71.3% of target');
ok(await page.isVisible('text=124,800 L'), 'dashboard 19 Nov: target 124,800 L');
ok(await page.isVisible('text=0.89 mm'), 'dashboard 19 Nov: 0.89 mm depth');
ok(await page.isVisible('text=12 / 12'), 'dashboard 19 Nov: 12/12 blocks');
await page.screenshot({ path: `${out}/admin-dashboard-phone.png`, fullPage: true });

const desk = await browser.newContext({ viewport: { width: 1366, height: 900 } });
const d = await desk.newPage();
d.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
await d.goto(BASE);
await d.fill('input[type=email]', 'owner@demo'); await d.fill('input[type=password]', 'demo1234');
await d.click('button:has-text("Sign in")');
await d.waitForSelector('text=Total irrigation water');
await d.fill('input[type=date]', '2026-11-19');
await d.waitForSelector('text=89,000 L');
await d.screenshot({ path: `${out}/admin-dashboard-desktop.png`, fullPage: true });
for (const [path, marker, name] of [['/admin/records', 'Irrigation history', 'history'], ['/admin/import', 'Review list', 'import'], ['/admin/reports', 'WhatsApp daily summary', 'reports'], ['/admin/instructions', 'Irrigation instructions', 'instructions'], ['/admin/settings', 'Blocks', 'settings'], ['/admin/rainfall', 'Rainfall register', 'rainfall'], ['/admin/audit', 'Audit trail', 'audit'], ['/admin/users', 'Add user', 'users'], ['/admin/water', 'Water sources', 'water'], ['/admin/problems', 'problems', 'problems']]) {
  await d.goto(BASE + path);
  await d.waitForSelector(`text=${marker}`);
  ok(true, `page ${path} renders`);
  if (['history', 'import'].includes(name)) await d.screenshot({ path: `${out}/admin-${name}.png`, fullPage: true });
}
// Approve a provisional import candidate (6 Nov) — then it appears in history
await d.goto(BASE + '/admin/import');
const card = d.locator('.card.flat', { hasText: '6 Nov 2026' });
await card.locator('input[placeholder^="Review note"]').fill('Checked against photo');
await card.locator('button:has-text("Approve & import")').click();
await d.waitForTimeout(500);
const dup = d.locator('.card.flat', { hasText: '19 Nov 2026' });
ok(await dup.locator('text=DUPLICATE of existing record').isVisible(), '19 Nov provisional record flagged as duplicate of existing record');
const undated = d.locator('.card.flat', { hasText: 'DATE UNKNOWN' });
await undated.locator('button:has-text("Approve & import")').click();
await d.waitForTimeout(300); ok(await undated.locator('.error', { hasText: 'Date must be confirmed' }).isVisible(), 'record without a date cannot be imported');
await d.goto(BASE + '/admin/records');
await d.waitForSelector('text=Irrigation history');
ok(await d.isVisible('text=130,000'), '6 Nov imported: 130,000 L visible in history');
await browser.close();
console.log('ALL E2E CHECKS PASSED');
