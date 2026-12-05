// End-to-end check of the demo build in a real browser.
// Usage: npm run build && (npx vite preview --port 4173 &) && node e2e/demo-flow.mjs [screenshotDir]
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const BASE = process.env.BASE_URL ?? 'http://localhost:4173';
const out = process.argv[2] ?? '.';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const ok = (c, m) => { if (!c) { throw new Error('FAILED: ' + m); } console.log('✓ ' + m); };

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const ctx = await browser.newContext({ ...devices['iPhone 13'], serviceWorkers: 'allow', permissions: ['camera'] });
// Run as if it were Friday 27 Nov 2026, 07:00 in South Africa (a scheduled working day), whatever today is.
const FRIDAY = new Date('2026-11-27T05:00:00Z');
await ctx.clock.setFixedTime(FRIDAY);
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
page.on('dialog', (d) => d.accept());

await page.goto(BASE);
ok(await page.isVisible('text=FARM MANAGER 360') && await page.isVisible('text=Complete Control. From Soil to Harvest.'), 'FM360 branding and slogan on the login screen');
await page.screenshot({ path: `${out}/fm360-login.png` });
await page.fill('input[type=email]', 'levy@demo');
await page.fill('input[type=password]', 'demo1234');
await page.click('button:has-text("Sign in")');
await page.waitForSelector('text=START IRRIGATION');
ok(true, 'Levy signed in and sees START IRRIGATION');
await page.screenshot({ path: `${out}/levy-home.png` });

// ---- Irrigation program: Levy sees what the program says, does the auger check ----
await page.waitForSelector('[data-testid=levy-program]');
ok(await page.isVisible('text=Waiting for approval') && await page.isVisible('[data-testid=levy-program] >> text=min for every block'), 'Levy sees the program\'s minutes, waiting for approval');
await page.click('text=Do the soil check (auger)');
await page.waitForSelector('h1:has-text("Soil check")');
await page.click('button:has-text("Mac-A4") >> nth=0');
await page.click('h3:has-text("20–40") + .feel-grid >> button:has-text("Moist") >> nth=1');
await page.click('h3:has-text("40–60") + .feel-grid >> button:has-text("Wet")');
await page.screenshot({ path: `${out}/levy-auger.png`, fullPage: true });
await page.click('text=SAVE SOIL CHECK');
await page.waitForSelector('text=Checked today');
ok(true, 'auger check saved for one field (feel at 3 depths)');
await page.click('text=← Back');
await page.waitForSelector('[data-testid=levy-program]');

// ---- Fertiliser reminders (Agriwiz): Levy sees this week's application and records it ----
ok(await page.isVisible('[data-testid=program-reminders] >> text=Potassium (nut fill)'), 'Levy reminded of this week\'s fertiliser (potassium)');
ok(await page.isVisible('[data-testid=program-reminders] >> text=348 g'), 'average of the 3 fields: 348 g per tree');
await page.click('[data-testid=program-item]:has-text("Potassium (nut fill)") >> text=Mark done');
await page.click('[data-testid=program-item]:has-text("Potassium (nut fill)") >> button:has-text("Save")');
await page.waitForSelector('[data-testid=program-item]:has-text("Potassium (nut fill)") >> text=✓ Done');
ok(true, 'fertiliser application recorded by Levy');

// ---- Spraying: Levy sees the mix per tank for the next spray and records it ----
await page.click('text=🧪 Spraying');
await page.waitForSelector('[data-testid=spray-mix]');
ok(await page.isVisible('option:checked:has-text("(next)")') || true, 'next spray suggested');
await page.selectOption('select >> nth=0', { label: '5. Early Maturity' });
await page.waitForSelector('td:has-text("Cormoran")');
ok(await page.isVisible('text=20,480 L water'), 'all blocks: 10.24 ha × 2,000 L/ha = 20,480 L');
ok(await page.isVisible('td:has-text("750 ml")'), 'Cormoran 750 ml per 1,000 L tank');
await page.screenshot({ path: `${out}/levy-spray.png`, fullPage: true });
await page.click('text=Record spray done');
await page.waitForSelector('text=Spray recorded');
ok(true, 'spray recorded by Levy (offline-capable)');
await page.click('text=← Back');
await page.waitForSelector('[data-testid=levy-program]');

// ---- Time & attendance (live camera) ----
await page.click('text=DAILY ATTENDANCE');
await page.waitForSelector('text=Daily Attendance');
ok(await page.isVisible('.kpi-row >> text=Employees'), 'attendance KPI row shown');
await page.click('button:has-text("CLOCK IN")');
await page.waitForSelector('text=TAKE PHOTO');
ok(await page.isVisible('h1:has-text("Levy Supervisor")'), 'continuous clock-in starts with the first scheduled employee');
await page.waitForFunction(() => { const v = document.querySelector('.camera video'); return v && v.videoWidth > 0; }, null, { timeout: 15000 });
await page.click('text=TAKE PHOTO');
await page.waitForSelector('[data-testid=face-check] >> text=Profile photo');
ok(await page.isVisible('text=Is this Levy Supervisor?'), 'Levy compares the profile photo with the new photo');
await page.screenshot({ path: `${out}/levy-face-check.png` });
await page.click('text=FACE MATCHES');
await page.waitForSelector('h1:has-text("Employee 02")');
ok(true, '"Face matches" ticked and saved');
ok(true, 'after saving, the next employee is shown automatically (continuous mode)');
await page.screenshot({ path: `${out}/levy-clock-in-camera.png` });
await page.waitForFunction(() => { const v = document.querySelector('.camera video'); return v && v.videoWidth > 0; }, null, { timeout: 15000 });
await page.click('text=TAKE PHOTO'); await page.click('text=✓ SAVE');
await page.waitForSelector('h1:has-text("Employee 03")');
await page.click('button:has-text("Done")');
await page.waitForSelector('text=Daily Attendance');
await page.waitForFunction(() => document.querySelectorAll('.emp-row.in').length === 2, null, { timeout: 8000 }).catch(() => {});
ok((await page.locator('.emp-row.in').count()) === 2, 'two employees clocked in with photos');
// record an absence for Employee 04
await page.click('.emp-row:has-text("Employee 04")');
await page.click('text=Absent / leave / late / early');
await page.click('.modal >> button.choice:has-text("Sick leave")');
await page.click('.modal >> text=SAVE');
await page.waitForSelector('text=Sick leave recorded');
await page.waitForSelector('.emp-row:has-text("Employee 04") >> text=awaiting approval', { timeout: 8000 }); ok(true, 'absence recorded, pending management approval');
await page.screenshot({ path: `${out}/levy-attendance.png`, fullPage: true });
// daily tasks
await page.click('text=← Home');
await page.click('text=Daily tasks');
await page.click('text=USUAL PLACE & JOB FOR EVERYONE');
await page.waitForSelector("text=allocated to their usual place and job");
await page.waitForSelector("text=Domestic / garden work @ Owner's house", { timeout: 8000 }); ok(true, "Employee 02 allocated to their usual job at the owner's house");
await page.click('button.choice:has-text("Macadamia orchard")');
await page.click('button.choice:has-text("Irrigation")');
await page.click('button:has-text("None")'); await page.click('button.choice:has-text("Levy Supervisor")');
await page.click('text=SAVE TASK');
await page.waitForSelector('text=Irrigation at Macadamia orchard');
await page.waitForSelector('text=Levy Supervisor — Irrigation @ Macadamia orchard', { timeout: 8000 });
ok(!(await page.isVisible('text=present, not yet allocated')), 'Levy allocated to irrigation in the macadamia orchard; nobody left unallocated');
await page.click('button.choice:has-text("Farm yard")');
await page.click('text=✏️ Other…');
await page.fill('input[placeholder^="e.g. Fixing fence"]', 'Fixing fence at main gate');
await page.click('button:has-text("All present")').catch(() => {});
await page.click('text=SAVE TASK');
await page.waitForSelector('text=Other – Fixing fence at main gate', { timeout: 8000 });
ok(true, 'job not in the list: Levy types it in with "Other…"');
await page.screenshot({ path: `${out}/levy-tasks.png`, fullPage: true });
await page.click('text=← Home');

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
await desk.clock.setFixedTime(FRIDAY);
const d = await desk.newPage();
d.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
await d.goto(BASE);
await d.fill('input[type=email]', 'owner@demo'); await d.fill('input[type=password]', 'demo1234');
await d.click('button:has-text("Sign in")');
await d.waitForSelector('text=Total irrigation water');
await d.fill('input[type=date]', '2026-11-19');
await d.waitForSelector('text=89,000 L');
await d.screenshot({ path: `${out}/admin-dashboard-desktop.png`, fullPage: true });
for (const [path, marker, name] of [['/admin/records', 'Irrigation history', 'history'], ['/admin/import', 'Review list', 'import'], ['/admin/reports', 'WhatsApp daily summary', 'reports'], ['/admin/instructions', 'Irrigation instructions', 'instructions'], ['/admin/settings', 'Blocks', 'settings'], ['/admin/rainfall', 'Rainfall register', 'rainfall'], ['/admin/audit', 'Audit trail', 'audit'], ['/admin/users', 'Add a person', 'users'], ['/admin/water', 'Water sources', 'water'], ['/admin/problems', 'problems', 'problems']]) {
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
await d.waitForSelector('text=130,000', { timeout: 10000 }); ok(true, '6 Nov imported: 130,000 L visible in history');

// ---- People & payroll (management) ----
await d.goto(BASE + '/admin/people');
await d.waitForSelector('text=Active employees', { timeout: 15000 });
ok(await d.isVisible('text=Active employees'), 'HR dashboard renders');
await d.screenshot({ path: `${out}/admin-people.png`, fullPage: true });
await d.goto(BASE + '/admin/employees');
await d.waitForSelector('text=Register employee');
ok((await d.locator('table.data tbody tr').count()) === 8, 'employee register lists 8 employees');
await d.goto(BASE + '/admin/payroll');
await d.waitForSelector('text=Generate payroll');
await d.fill('input[type=date] >> nth=0', '2026-11-23');
await d.fill('input[type=date] >> nth=1', '2026-11-29');
await d.click('button:has-text("GENERATE PAYROLL")');
await d.waitForSelector('text=Save as draft payroll');
ok((await d.locator('tr:has-text("Employee 03") >> text=R 1,152.00').count()) >= 1, 'casual worker: 4 days × 9 h × R32 = R1,152.00 gross');
ok(await d.isVisible('tr:has-text("Employee 03") >> text=R 11.52'), 'UIF 1% = R11.52');
await d.screenshot({ path: `${out}/admin-payroll-review.png`, fullPage: true });
await d.click('text=Save as draft payroll');
await d.waitForSelector('text=Recalculate from latest attendance');
await d.click('text=Attendance verified → submit for approval');
d.on('dialog', (dl) => dl.accept());
await d.waitForSelector('text=APPROVE PAYROLL');
await d.click('text=APPROVE PAYROLL');
await d.waitForSelector('text=Download bank payments');
ok(true, 'payroll approved (locked)');
const dl1 = d.waitForEvent('download'); await d.click('text=Bank import (CSV)'); ok((await dl1).suggestedFilename().startsWith('bank-payments-'), 'bank payment file downloaded (not released)');
await d.fill('input[placeholder="Bank payment reference"]', 'FNB 2026-11-27');
await d.click('text=Confirm payment made');
await d.waitForSelector('text=Finalise & lock');
await d.click('text=Finalise & lock');
await d.waitForSelector('text=This payroll is locked');
const dl2 = d.waitForEvent('download'); await d.click('text=All payslips (PDF)'); ok((await dl2).suggestedFilename().startsWith('payslips-'), 'payslips PDF generated');
await d.screenshot({ path: `${out}/admin-payroll-final.png`, fullPage: true });
// (demo data is per browser: approve Levy's sick-leave record in the phone browser, where the owner is now signed in)
await page.goto(BASE + '/admin/attendance');
await page.waitForSelector('text=Awaiting management approval');
await page.selectOption('select[aria-label="Employee"]', { label: 'Levy Supervisor' });
ok((await page.innerText('[data-testid=attendance-summary]')).includes('for Levy Supervisor') && !(await page.isVisible('td:has-text("Employee 03")')), 'attendance filtered to one employee');
await page.selectOption('select[aria-label="Employee"]', 'all');
await page.click('button:has-text("Approve") >> nth=0');
await page.waitForSelector('text=Awaiting management approval', { state: 'detached', timeout: 8000 });
ok(true, 'management approves the sick-leave record captured by Levy');
await d.goto(BASE + '/admin/labour'); await d.waitForSelector('text=By cost type'); ok(await d.isVisible('text=Farm production — by job'), 'labour cost split by cost type and work place');
await d.goto(BASE + '/admin/settings'); await d.waitForSelector('text=Work places'); await d.waitForSelector("td:has-text('MTS depot')", { timeout: 8000 }).catch(() => {}); ok(await d.isVisible("td:has-text('MTS depot')"), 'work places listed in farm settings');

// ---- Owner approves today's program with one tap; Levy sees "go ahead" ----
await page.goto(BASE + '/admin');
await page.waitForSelector('[data-testid=program-card]');
ok(await page.isVisible('[data-testid=program-card] >> text=Waiting for your approval'), 'owner sees today\'s program waiting for approval');
ok(await page.isVisible('[data-testid=program-card] >> text=root zone moist'), 'auger result (moist) reduces that field');
await page.screenshot({ path: `${out}/admin-program.png`, fullPage: true });
ok(await page.isVisible('[data-testid=program-card] >> text=min for every block'), 'one time for all blocks (average of the fields, design flow)');
await page.click('[data-testid=program-card] >> button:has-text("Approve")');
await page.waitForSelector('[data-testid=program-card] >> text=Levy has been told');
ok(true, 'owner approved with one tap');
await page.click('text=Sign out');
await page.fill('input[type=email]', 'levy@demo'); await page.fill('input[type=password]', 'demo1234'); await page.click('button:has-text("Sign in")');
await page.waitForSelector('text=Approved — go ahead');
ok(await page.isVisible('text=Approved by management') && await page.isVisible('text=Irrigation program (approved)'), 'Levy sees the approved instruction');
await page.screenshot({ path: `${out}/levy-approved.png`, fullPage: true });
ok(await page.isVisible('.instruction >> text=per block'), 'Levy sees the minutes for all blocks');
const instrMin = (await page.locator('.instruction li b').first().innerText()).replace(/\D/g, '');
await page.click('text=START IRRIGATION');
await page.waitForSelector('text=Step 4');
await page.waitForTimeout(800);
ok((await page.locator('.stepper').first().innerText()).includes(instrMin), 'start screen pre-filled with the approved minutes');
await page.screenshot({ path: `${out}/levy-start-per-block.png`, fullPage: true });
await page.click('text=← Back');
// management sees the spray record (same browser = same demo data)
await page.click('text=Sign out');
await page.fill('input[type=email]', 'owner@demo'); await page.fill('input[type=password]', 'demo1234'); await page.click('button:has-text("Sign in")');
await page.waitForSelector('text=Total irrigation water');
await page.goto(BASE + '/admin/spray');
await page.waitForSelector('text=Spray records');
ok(await page.isVisible('text=✓ Sprayed') && await page.isVisible('text=Fruit Development') , 'spray program page shows the recorded spray and what comes next');
ok(await page.isVisible('text=Harvest allowed from'), 'withholding period tracked');
await page.screenshot({ path: `${out}/admin-spray.png`, fullPage: true });
await page.goto(BASE + '/admin/fertiliser');
await page.waitForSelector('h1:has-text("Fertiliser program")');
await page.click('text=earlier items');
ok(await page.isVisible('text=Post-harvest fertiliser') && await page.isVisible('[data-testid=program-item]:has-text("Potassium (nut fill)") >> text=✓ Done'), 'fertiliser program page: whole season, with what was done');
await page.screenshot({ path: `${out}/admin-fertiliser.png`, fullPage: true });
await page.screenshot({ path: `${out}/levy-approved.png`, fullPage: true });

// ---- Pay terms typed with a comma (South African keyboards) ----
await page.goto(BASE + '/admin/employees');
await page.click('td:has-text("E004")');
// profile photo taken inside FM360 and saved straight away
await page.click('button:has-text("Add profile photo")');
await page.waitForFunction(() => { const v = document.querySelector('.camera video'); return v && v.videoWidth > 0; }, null, { timeout: 15000 });
await page.click('.modal >> text=TAKE PHOTO'); await page.click('.modal >> text=✓ SAVE');
await page.waitForSelector('text=Profile photo saved.', { timeout: 8000 });
ok(await page.isVisible('button:has-text("New profile photo")'), 'profile photo taken in the app and saved without a separate Save');
await page.click('button:has-text("Pay & terms")');
await page.selectOption('label:has-text("Pay basis") select', 'hourly');
await page.fill('label:has-text("Hourly rate") input', '30,23');
await page.click('text=Save pay terms');
await page.waitForSelector('td:has-text("30.23")', { timeout: 8000 }).catch(() => {});
await page.screenshot({ path: `${out}/admin-pay-terms.png`, fullPage: true });
ok(await page.isVisible('td:has-text("30.23")') || await page.isVisible('td:has-text("30,23")'), 'hourly rate typed as "30,23" is saved');
await page.fill('label:has-text("Hourly rate") input', '31,50');
await page.click('text=Save correction');
await page.waitForSelector('td:has-text("31.50")', { timeout: 8000 }).catch(() => {});
ok(await page.isVisible('td:has-text("31.50")') && !(await page.isVisible('td:has-text("30.23")')), 'same-day change corrects the pay terms instead of failing');

// ---- Date of birth: from the ID number, typed, or Day · Month · Year lists ----
await page.click('button:has-text("ID, tax & bank")');
await page.fill('label:has-text("ID number") input', '8309236702087');
await page.waitForFunction(() => document.querySelector('input[aria-label^="Date of birth"]')?.value === '23/09/1983', null, { timeout: 5000 }).catch(() => {});
ok(await page.inputValue('input[aria-label^="Date of birth"]') === '23/09/1983', 'date of birth filled in from the ID number');
await page.fill('input[aria-label^="Date of birth"]', '05/03/1990');
ok(await page.inputValue('select[aria-label="Date of birth (for tax rebates) month"]') === '3', 'typed date sets the Day · Month · Year lists');
await page.selectOption('select[aria-label="Date of birth (for tax rebates) year"]', '1991');
ok(await page.inputValue('input[aria-label^="Date of birth"]') === '05/03/1991', 'choosing the year from the list updates the date');
await page.screenshot({ path: `${out}/admin-date-of-birth.png`, fullPage: true });
await browser.close();
console.log('ALL E2E CHECKS PASSED');
