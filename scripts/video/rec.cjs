// rec.cjs — capture helpers for the Recertify demo video. Pointer, ripple and click come from Pullcord's
// scripts/video/rec.cjs; frames go outside the repo (RAW, default ~/.recertify-video/raw/<take>/<epoch-ms>.jpg)
// and marks to RAW/marks.tsv ("take\tlabel\tms"), which build.py cuts on.
const fs = require('fs');
const os = require('os');
const path = require('path');
const pc = require('../../../pullcord/scripts/video/rec.cjs');
const RAW = process.env.RCV_RAW || path.join(os.homedir(), '.recertify-video', 'raw');
const SITE = 'https://one-atlas-uxvi.atlassian.net';
const APP = '060968a5-e908-4612-b4cc-cd6ea219a257';
const PROD = process.env.RECERTIFY_ENV || '1b5fde72-5af4-45b8-92f4-ec69263b0894'; // production environment

// Sharp capture (CDP captureScreenshot re-renders the clip at `scale`): ~5-10 fps, text crisp at video size.
// clip may carry its own scale (read every frame, so a take can change it mid-recording)
function shotRec(page, take, { clip, scale = 1, keep = false } = {}) {
  const dir = path.join(RAW, take);
  if (!keep) fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  let on = true, n = 0;
  const done = (async () => {
    let cdp = await page.context().newCDPSession(page);
    const vp = page.viewportSize();
    const c = clip || { x: 0, y: 0, width: vp.width, height: vp.height };
    let fails = 0;
    while (on) {
      const t = Date.now();
      // a capture that never answers (seen right after Jira -> Confluence) counts as a failure, not a stall
      const r = await Promise.race([cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 92, clip: { scale, ...c } }).catch(() => null), new Promise((res) => setTimeout(() => res(null), 3000))]);
      if (r && on) { fs.writeFileSync(path.join(dir, `${t}.jpg`), Buffer.from(r.data, 'base64')); n += 1; fails = 0; }
      else if (!r) {
        await new Promise((res) => setTimeout(res, 100));
        // a navigation to another product (Jira -> Confluence) can leave the session dead: open a new one
        if (++fails % 3 === 0) { await cdp.detach().catch(() => {}); cdp = await page.context().newCDPSession(page).catch(() => cdp); }
      }
    }
    await cdp.detach().catch(() => {});
  })();
  return { stop: async () => { on = false; await done; return n; } };
}
function mark(take, label) {
  fs.mkdirSync(RAW, { recursive: true });
  fs.appendFileSync(path.join(RAW, 'marks.tsv'), `${take}\t${label}\t${Date.now()}\n`);
  console.log('mark', take, label, new Date().toISOString().slice(11, 19));
}
async function appFrame(page, sel, tries = 60) {
  for (let i = 0; i < tries; i++) {
    for (const f of page.frames()) { try { if (await f.$(sel)) return f; } catch {} }
    await page.waitForTimeout(1000);
  }
  throw new Error(`app frame without ${sel}: ${page.url()}`);
}
async function settle(p, ms = 5000, max = 120000) { // until the page text stops changing (Rovo streaming)
  let last = -1, still = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < max) {
    await pc.sleep(1000);
    const t = await p.evaluate(() => document.body.innerText.length);
    still = t === last ? still + 1000 : 0;
    last = t;
    if (still >= ms) return;
  }
}
module.exports = { ...pc, RAW, SITE, APP, PROD, shotRec, mark, appFrame, settle };
