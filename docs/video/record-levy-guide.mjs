// Records "FM360 for Levy" training video from the demo build, with captions and narration timing.
// Usage: node record.mjs <outDir>   (FM360 demo build served on http://localhost:4173)
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const require = createRequire('/home/user/kolenbrander-farm-manager/app/package.json');
const { chromium, devices } = require('playwright');
const OUT = process.argv[2];
const BASE = 'http://localhost:4173';
const meter = fs.readFileSync(`${OUT}/meter.jpg`);
const meterOpen = fs.readFileSync(`${OUT}/meter_open.jpg`);

const scenes = [];   // { at: seconds from video start, wav }
let t0 = 0; let n = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function tts(text) {
  const wav = `${OUT}/s${String(++n).padStart(2, '0')}.wav`;
  // natural voice (Piper, en-US lessac), a little slower than normal
  execFileSync('python3', ['-I', '-m', 'piper', '--model', process.env.PIPER_MODEL, '--length_scale', '1.12', '--sentence_silence', '0.25', '--output_file', wav], { input: text });
  const d = parseFloat(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav]).toString());
  return { wav, d };
}

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const ctx = await browser.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 2, permissions: ['camera'], recordVideo: { dir: OUT, size: { width: 780, height: 1688 } } });
await ctx.clock.setFixedTime(new Date('2026-11-27T05:00:00Z'));   // Friday 07:00 on the farm
const page = await ctx.newPage();
t0 = Date.now();
page.on('dialog', (d) => d.accept());
page.on('load', () => { css(); });

const CSS = `
  .demo-banner { display: none !important; }
  #fm-cap { position: fixed; left: 8px; right: 8px; bottom: 10px; z-index: 99999; background: rgba(20,61,34,.94); color: #fff;
    font: 700 19px/1.3 system-ui, Arial; padding: 12px 14px; border-radius: 14px; box-shadow: 0 6px 20px rgba(0,0,0,.35); pointer-events: none; }
  #fm-cap small { display: block; font-weight: 600; font-size: 13px; color: #b9e3c4; margin-bottom: 3px; letter-spacing: .04em; }
  #fm-tap { position: fixed; z-index: 99998; width: 56px; height: 56px; margin: -28px 0 0 -28px; border-radius: 50%; border: 5px solid #ff5a36;
    background: rgba(255,90,54,.25); pointer-events: none; animation: fmtap .9s ease-out; }
  @keyframes fmtap { from { transform: scale(.4); opacity: 1 } to { transform: scale(1.2); opacity: .9 } }
  #fm-title { position: fixed; inset: 0; z-index: 100000; background: linear-gradient(160deg,#143d22,#1e5631 60%,#2b3034); color: #fff;
    display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; font-family: system-ui, Arial; padding: 24px; }
  #fm-title h1 { font-size: 44px; margin: 0 0 6px; color: #fff; } #fm-title h1 b { color: #4aa3ff; }
  #fm-title p { font-size: 21px; margin: 6px 0; line-height: 1.35; }`;
async function css() { await page.addStyleTag({ content: CSS }).catch(() => {}); }
async function caption(step, text) {
  await css();
  await page.evaluate(([step, text]) => {
    let c = document.getElementById('fm-cap'); if (!c) { c = document.createElement('div'); c.id = 'fm-cap'; document.body.appendChild(c); }
    c.innerHTML = (step ? `<small>${step}</small>` : '') + text;
  }, [step, text]);
}
async function hideCaption() { await page.evaluate(() => document.getElementById('fm-cap')?.remove()); }
async function title(html, ms) {
  await css();
  await page.evaluate((h) => { const d = document.createElement('div'); d.id = 'fm-title'; d.innerHTML = h; document.body.appendChild(d); }, html);
  await sleep(ms);
  await page.evaluate(() => document.getElementById('fm-title')?.remove());
}
/** A scene: caption + narration; `actions` run while the narration plays; waits for whichever is longer. */
async function scene(step, text, narration, actions = async () => {}) {
  const { wav, d } = tts(narration);
  await caption(step, text);
  scenes.push({ at: (Date.now() - t0) / 1000, wav });
  const start = Date.now();
  await actions();
  const left = d * 1000 + 700 - (Date.now() - start);
  if (left > 0) await sleep(left);
}
async function tap(sel, opts = {}) {
  const loc = page.locator(sel).first();
  await loc.scrollIntoViewIfNeeded().catch(() => {});
  await sleep(250);
  const b = await loc.boundingBox();
  if (b) {
    await page.evaluate(([x, y]) => { document.getElementById('fm-tap')?.remove(); const t = document.createElement('div'); t.id = 'fm-tap'; t.style.left = x + 'px'; t.style.top = y + 'px'; document.body.appendChild(t); setTimeout(() => t.remove(), 1100); }, [b.x + b.width / 2, b.y + b.height / 2]);
    await sleep(650);
  }
  await loc.click(opts);
  await sleep(500);
}
async function type(sel, text) { await tap(sel); await page.locator(sel).first().fill(''); await page.locator(sel).first().type(text, { delay: 90 }); }
async function scrollTo(sel) { await page.locator(sel).first().scrollIntoViewIfNeeded().catch(() => {}); await sleep(400); }
const camReady = () => page.waitForFunction(() => { const v = document.querySelector('.camera video'); return v && v.videoWidth > 0; }, null, { timeout: 15000 });

// ---------------------------------------------------------------- the video
await page.goto(BASE);
await page.waitForSelector('text=FARM MANAGER 360');
const intro = tts('Hello Levy. This short video shows you how to use F M three sixty every day: the soil check, clocking in the workers, daily tasks, irrigation, rain, problems, spraying and fertiliser.');
scenes.push({ at: (Date.now() - t0) / 1000, wav: intro.wav });
await title('<h1>FM<b>360</b></h1><p><b>Daily guide for Levy</b></p><p>Farm Kolenbrander</p><p style="font-size:17px;opacity:.85;margin-top:30px">Soil check · Clock-in · Tasks · Irrigation<br>Rain · Problems · Spraying · Fertiliser</p>', intro.d * 1000 + 600);

await scene('STEP 1 · SIGN IN', 'Open FM360 and sign in with your email and password.', 'Step one. Open F M three sixty on your phone and sign in with your email and password. You only do this once.', async () => {
  await type('input[type=email]', 'levy@demo');
  await type('input[type=password]', 'demo1234');
  await tap('button:has-text("Sign in")');
  await page.waitForSelector('text=START IRRIGATION');
});

await scene('YOUR HOME SCREEN', 'At the top: what the irrigation program says for today. It waits for management to approve it.', 'This is your home screen. At the top you see what the irrigation program says for today. Management must approve it first.', async () => {
  await page.waitForSelector('[data-testid=levy-program]');
});

await scene('STEP 2 · SOIL CHECK', 'Every morning: drill with the auger next to a sprinkler. Tap “Do the soil check”.', 'Step two. Every morning, do the soil check. Drill with the hand auger next to a sprinkler, then tap, do the soil check.', async () => {
  await tap('text=Do the soil check (auger)');
  await page.waitForSelector('h1:has-text("Soil check")');
});
await scene('STEP 2 · SOIL CHECK', 'Choose the field. Feel the soil at each depth and tap: Dry, Slightly moist, Moist or Wet.', 'Choose the field. Then feel the soil at each depth, and tap dry, slightly moist, moist, or wet.', async () => {
  await tap('button:has-text("Mac-A4") >> nth=0');
  await tap('h3:has-text("0–20") + .feel-grid >> button:has-text("Dry")');
  await tap('h3:has-text("20–40") + .feel-grid >> button:has-text("Slightly moist")');
  await tap('h3:has-text("40–60") + .feel-grid >> button:has-text("Moist") >> nth=1');
});
await scene('STEP 2 · SOIL CHECK', 'Add a photo if you like, then tap SAVE SOIL CHECK. Do the other fields too.', 'You can add a photo. Then tap, save soil check. Do the same for the other fields.', async () => {
  await scrollTo('text=SAVE SOIL CHECK');
  await tap('text=SAVE SOIL CHECK');
  await page.waitForSelector('text=Checked today');
  await sleep(600);
  await tap('text=← Back');
});

await scene('STEP 3 · CLOCK IN', 'Tap DAILY ATTENDANCE, then CLOCK IN. The camera opens for each worker in turn.', 'Step three. Clock in the workers. Tap daily attendance, then clock in. The camera opens for each worker, one after the other.', async () => {
  await tap('text=DAILY ATTENDANCE');
  await page.waitForSelector('text=Daily Attendance');
  await tap('button:has-text("CLOCK IN")');
  await page.waitForSelector('text=TAKE PHOTO');
  await camReady();
});
await scene('STEP 3 · CLOCK IN', 'Point the camera at the worker’s face and tap TAKE PHOTO.', 'Point the camera at the worker\'s face, and tap, take photo.', async () => {
  await tap('text=TAKE PHOTO');
  await page.waitForSelector('[data-testid=face-check]');
});
await scene('STEP 3 · FACE CHECK', 'Compare with the profile photo. Same person? Tap ✓ FACE MATCHES — SAVE.', 'Now compare the new photo with the profile photo. If it is the same person, tap, face matches, save. If not, tap retake, or does not match.', async () => {
  await scrollTo('text=FACE MATCHES');
  await sleep(1500);
  await tap('text=FACE MATCHES');
  await page.waitForSelector('h1:has-text("Employee 02")');
  await camReady();
});
await scene('STEP 3 · CLOCK IN', 'The next worker comes up by itself. No profile photo yet? Just tap ✓ SAVE.', 'The next worker comes up by itself. If a worker has no profile photo yet, just tap save.', async () => {
  await tap('text=TAKE PHOTO');
  await tap('text=✓ SAVE');
  await page.waitForSelector('h1:has-text("Employee 03")');
  await sleep(500);
  await tap('button:has-text("Done")');
  await page.waitForSelector('text=Daily Attendance');
});
await scene('STEP 3 · SOMEONE IS NOT HERE', 'Someone absent, sick or late? Tap their name → “Absent / leave / late / early”.', 'If someone is absent, sick, or late, tap their name, then absent, leave, late, early, and choose the reason. Management approves it.', async () => {
  await tap('.emp-row:has-text("Employee 04")');
  await tap('text=Absent / leave / late / early');
  await tap('.modal >> button.choice:has-text("Sick leave")');
  await tap('.modal >> text=SAVE');
  await page.waitForSelector('text=Sick leave recorded');
  await sleep(500);
  await tap('text=← Home');
});

await scene('STEP 4 · DAILY TASKS', 'Tap Daily tasks. One tap puts everyone at their usual place and job.', 'Step four. Daily tasks. Tap daily tasks. The big button puts everyone at their usual place and job with one tap.', async () => {
  await tap('text=Daily tasks');
  await tap('text=USUAL PLACE & JOB FOR EVERYONE');
  await page.waitForSelector('text=allocated to their usual place and job');
});
await scene('STEP 4 · DAILY TASKS', 'Different work today? Choose WHERE, WHAT JOB and WHO, then SAVE TASK.', 'For different work, choose where, what job, and who. Then tap, save task. If the job is not in the list, choose other, and type it.', async () => {
  await tap('button.choice:has-text("Macadamia orchard")');
  await tap('button.choice:has-text("Irrigation")');
  await tap('button:has-text("None")');
  await tap('button.choice:has-text("Levy Supervisor")');
  await tap('text=SAVE TASK');
  await page.waitForSelector('text=Irrigation at Macadamia orchard');
  await sleep(400);
  await tap('text=← Home');
});

// management approves on another page (not shown), then Levy's screen turns green
{
  const p2 = await ctx.newPage();
  await p2.goto(BASE); await p2.click('text=Sign out').catch(() => {});
  await p2.waitForSelector('input[type=email]');
  await p2.fill('input[type=email]', 'owner@demo'); await p2.fill('input[type=password]', 'demo1234'); await p2.click('button:has-text("Sign in")');
  await p2.goto(BASE + '/admin'); await p2.waitForSelector('[data-testid=program-card] >> button:has-text("Approve")');
  await p2.click('[data-testid=program-card] >> button:has-text("Approve")');
  await p2.waitForSelector('[data-testid=program-card] >> text=Levy has been told');
  await p2.click('text=Sign out'); await p2.fill('input[type=email]', 'levy@demo'); await p2.fill('input[type=password]', 'demo1234'); await p2.click('button:has-text("Sign in")');
  await p2.waitForSelector('text=START IRRIGATION');
  await p2.close();
}
await page.reload(); await page.waitForSelector('text=START IRRIGATION');
await scene('STEP 5 · APPROVED', 'When management approves, the card turns green: ✅ Approved — go ahead. Tap I HAVE READ THIS.', 'When management approves, the card turns green. Approved, go ahead. The instruction shows the minutes for every block. Tap, I have read this.', async () => {
  await page.waitForSelector('text=Approved — go ahead');
  await scrollTo('text=I HAVE READ THIS');
  await sleep(1200);
  await tap('text=I HAVE READ THIS');
});

await scene('STEP 6 · START IRRIGATION', 'Tap START IRRIGATION. Check the meter: if it shows the same as yesterday, tap the blue button.', 'Step six. Tap, start irrigation. Look at the water meter. If it shows the same number as yesterday, tap the blue button.', async () => {
  await scrollTo('text=START IRRIGATION');
  await tap('text=START IRRIGATION');
  await page.waitForSelector('text=Last closing reading');
  await tap('button:has-text("The meter shows the same")');
});
await scene('STEP 6 · START IRRIGATION', 'Take a photo of the meter. The minutes come from the approved program. Tap ▶ START IRRIGATION.', 'Take a photo of the meter. The minutes per block are already filled in from the approved program. Tap, start irrigation.', async () => {
  await scrollTo('text=Step 2');
  await page.setInputFiles('input[type=file]', { name: 'meter.jpg', mimeType: 'image/jpeg', buffer: meterOpen });
  await sleep(1200);
  await scrollTo('text=Step 4');
  await sleep(1500);
  await scrollTo('button.big-btn.start');
  await tap('button.big-btn.start');
  await page.waitForSelector('text=STOP IRRIGATION');
});

await scene('STEP 7 · STOP IRRIGATION', 'When all blocks are done: tap STOP IRRIGATION and type the closing meter reading.', 'Step seven. When all the blocks are done, tap, stop irrigation, and type the meter reading.', async () => {
  await tap('text=STOP IRRIGATION');
  await type('.reading-input', '20919');
});
await scene('STEP 7 · STOP IRRIGATION', 'Take a photo of the meter, then tap ■ STOP IRRIGATION. FM360 works out the litres.', 'Take a photo of the meter, then tap stop. F M three sixty works out the litres for you.', async () => {
  await page.setInputFiles('input[type=file]', { name: 'meter2.jpg', mimeType: 'image/jpeg', buffer: meter });
  await sleep(1000);
  await scrollTo('button.big-btn.stop');
  await tap('button.big-btn.stop');
  await page.waitForSelector('text=Daily summary');
});
await scene('STEP 8 · DAILY REPORT', 'Check the summary and tap SUBMIT DAILY REPORT.', 'Step eight. Check the summary, and tap, submit daily report.', async () => {
  await sleep(1500);
  await scrollTo('text=SUBMIT DAILY REPORT');
  await tap('text=SUBMIT DAILY REPORT');
  await page.waitForSelector('text=Daily report saved');
  await tap('text=Back to home');
});

await scene('RAIN', 'Rain? Tap 🌧 Rainfall, type the millimetres from the rain gauge, SAVE.', 'If it rained, tap rainfall, type the millimetres from the rain gauge, and save.', async () => {
  await scrollTo('text=🌧 Rainfall');
  await tap('text=🌧 Rainfall');
  await type('.reading-input', '12');
  await tap('text=SAVE RAINFALL');
  await page.waitForSelector('text=Rainfall saved');
  await sleep(600);
  await page.goto(BASE + '/levy'); await page.waitForSelector('h1:has-text("Hello")');
});

await scene('PROBLEMS', 'Leak, broken sprinkler, pump trouble? Tap ⚠ Report problem and choose what it is.', 'If you find a leak, a broken sprinkler, or pump trouble, tap report problem, and choose what it is.', async () => {
  await scrollTo('text=⚠ Report problem');
  await tap('text=⚠ Report problem');
  await page.waitForSelector('text=SEND PROBLEM REPORT');
  await tap('button.choice:has-text("Pipe leak"), button.choice >> nth=2');
});
await scene('PROBLEMS', 'Write what happened, add a photo, then SEND PROBLEM REPORT. Management sees it at once.', 'Write what happened, add a photo, and tap, send problem report. Management sees it at once.', async () => {
  await type('textarea', 'Leak at block 7, near the valve');
  await scrollTo('text=SEND PROBLEM REPORT');
  await tap('text=SEND PROBLEM REPORT');
  await sleep(1500);
  await page.goto(BASE + '/levy'); await page.waitForSelector('h1:has-text("Hello")');
});

await scene('SPRAYING', 'Tap 🧪 Spraying. FM360 shows how much of each product goes in ONE TANK.', 'For spraying, tap spraying. F M three sixty shows how much of each product goes into one tank.', async () => {
  await scrollTo('text=🧪 Spraying');
  await tap('text=🧪 Spraying');
  await page.waitForSelector('[data-testid=spray-mix]');
  await scrollTo('td >> nth=0');
  await sleep(1500);
});
await scene('SPRAYING', 'After spraying: fill in the date, who sprayed and the wind, then “Record spray done”.', 'After spraying, fill in the date, who sprayed, and the wind. Then tap, record spray done.', async () => {
  await scrollTo('text=Record spray done');
  await tap('text=Record spray done');
  await page.waitForSelector('text=Spray recorded');
  await sleep(800);
  await page.goto(BASE + '/levy'); await page.waitForSelector('h1:has-text("Hello")', { timeout: 10000 }).catch(async () => { await page.screenshot({ path: OUT + '/dbg.png' }); throw new Error('home not shown'); });
});

await scene('FERTILISER', 'The green cards show this week’s fertiliser: grams PER TREE. When done: ✓ Mark done → Save.', 'The fertiliser cards show this week\'s fertiliser, with the grams per tree. When it is done, tap mark done, and save.', async () => {
  await scrollTo('[data-testid=program-reminders]');
  await sleep(1500);
  await tap('[data-testid=program-item]:has-text("Potassium") >> text=Mark done');
  await sleep(800);
  await tap('[data-testid=program-item]:has-text("Potassium") >> button:has-text("Save")');
  await sleep(800);
});

await scene('STEP 9 · CLOCK OUT', 'End of the day: DAILY ATTENDANCE → CLOCK OUT, photo for each worker, the same as in the morning.', 'Step nine. At the end of the day, tap daily attendance, then clock out. Take a photo of each worker, the same as in the morning.', async () => {
  await scrollTo('text=DAILY ATTENDANCE');
  await tap('text=DAILY ATTENDANCE');
  await page.waitForSelector('text=Daily Attendance');
  await scrollTo('button:has-text("CLOCK OUT")');
  await tap('button:has-text("CLOCK OUT")').catch(() => {});
  await sleep(2500);
});

await page.goto(BASE + '/levy'); await page.waitForSelector('h1:has-text("Hello")');
await scene('NO SIGNAL?', 'No signal? Keep working. Everything waits on the phone and is sent when signal is back.', 'No signal? No problem. Keep working. Everything is kept on the phone, and sent when the signal comes back. The sign at the top says synced when all is sent.', async () => {
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(1500);
});

await hideCaption();
const end = tts('That is all. If something is not clear, ask management. Thank you, Levy.');
scenes.push({ at: (Date.now() - t0) / 1000, wav: end.wav });
await title('<h1>FM<b>360</b></h1><p><b>That’s it, Levy!</b></p><p style="font-size:18px">Soil check → Clock in → Tasks → Irrigation → Report → Clock out</p><p style="font-size:17px;opacity:.85;margin-top:28px">Questions? Ask management.</p>', end.d * 1000 + 1500);

const videoPath = await page.video().path();
await ctx.close(); await browser.close();
fs.writeFileSync(`${OUT}/scenes.json`, JSON.stringify({ video: videoPath, scenes, total: (Date.now() - t0) / 1000 }, null, 1));
console.log('RECORDED', videoPath, scenes.length);
