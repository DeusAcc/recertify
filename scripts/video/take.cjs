// take.cjs — the whole demo as ONE real screen recording on the PRODUCTION install (Sam Rivera, reviewer of PAY):
// Load demo data -> Q4 review -> PAY -> Suggested revoke -> Revoke dialog with a reason -> Ask Rovo in the same Jira
// page (Access Reviewer agent, full height beside the app) -> native confirmation card -> Confirm -> the row in the
// review shows the revocation -> Confluence evidence page, slow scroll.
// Viewport 1600x640; only the area right of the product sidebar (no "Dev" badges) is kept, re-rendered at 1.5x:
// clip {320,0,1280,640} -> 1920x960 frames (build.py puts a 120 px caption band below). Confluence is shown at
// 1600x800 at 1.2x with clip x=0, so its page tree and the whole evidence table are in the frame. Marks on take "t". Frames in ~/.recertify-video/raw/t (outside git).
// Run (cwd recertify): VW=1600 VH=640 node ../boomerang/scripts/browser.cjs scripts/video/take.cjs
// Env: ROVO_NAME (person revoked from Rovo, default Ryan Lee), SKIP_LOAD=1 (do not reload the demo data).
const { SITE, APP, PROD, shotRec, mark, appFrame, settle, pointer, movePtr, clickEl, sleep } = require('./rec.cjs');
const CLIP = { x: 320, y: 0, width: 1280, height: 640 }; // Jira frames; Confluence gets a tab of its own (step 8)
const WHO = process.env.ROVO_NAME || 'Ryan Lee';
const ASK = `Revoke ${WHO} from PAY, reason: moved to Sales in June and no longer works on Payments`;
const M = (l) => mark('t', l);
const hidePtr = (p) => p.evaluate(() => { const d = document.getElementById('__ptr'); if (d) d.style.left = '-200px'; });

module.exports = async ({ page, login, save }) => { // page is reassigned to the Confluence tab in step 8
  let live = false; // the review row updated by itself after Rovo (step 6)
  const FROM = process.env.FROM; // campaign id: resume at step 7 (row + evidence), frames appended to the take
  const home = `${SITE}/jira/apps/${APP}/${PROD}` + (FROM ? `/review/${FROM}/J-PAY` : '');
  await page.goto(home, { waitUntil: 'domcontentloaded' });
  if (/id\.atlassian\.com|login/.test(page.url())) { await login(page); await save(); await page.goto(home, { waitUntil: 'domcontentloaded' }); }
  let f = await appFrame(page, FROM ? '.team-box' : '.page h1, .page h2');
  await page.waitForTimeout(5000);
  if (!FROM && !process.env.SKIP_LOAD) { // start from the first-run screen a judge sees after installing (no stale numbers)
    const out = await f.evaluate(() => window.__bridge.callBridge('invoke', { functionKey: 'demoClear', payload: {} }));
    console.log('demoClear', JSON.stringify(out).slice(0, 120));
    await page.goto(home, { waitUntil: 'domcontentloaded' });
    f = await appFrame(page, '.onboard');
    await page.waitForTimeout(5000);
  }
  await pointer(page);
  await movePtr(page, 1000, 600, 2, { x: 1000, y: 600 });
  const rec = shotRec(page, 't', { clip: CLIP, scale: 1.5, keep: !!FROM });
  if (!FROM) {
  M('start');
  await sleep(4000);
  // 1. Load demo data (the judges' first click)
  if (!process.env.SKIP_LOAD) {
    const load = f.locator('button', { hasText: /^Load demo data/ }).first();
    await clickEl(page, load, { steps: 26 });
    M('load');
    await sleep(2500);
    await hidePtr(page);
    for (let i = 0; i < 150 && (await f.locator('button', { hasText: /Opening|snapshot|last quarter/ }).count()); i++) await sleep(2000);
    M('loaded');
    await sleep(4000);
  }
  // 2. the Q4 review (from the home, or already there after the load)
  if (!/campaign/.test(await f.evaluate(() => window.location.hash))) {
    await pointer(page);
    await clickEl(page, f.locator('tr.row-link').first(), { steps: 26 });
    await f.waitForSelector('.stat', { timeout: 30000 });
  }
  M('campaign');
  await f.waitForSelector('.finding', { timeout: 15000 }).catch(() => console.log('NO BROAD-GRANT BANNER'));
  console.log('BANNERS:', await f.locator('.finding').count(), '|', (await f.locator('.finding').first().innerText().catch(() => '')).replace(/\n/g, ' / '));
  console.log('PAY ROW:', (await f.locator('tr', { hasText: 'PAY' }).first().innerText().catch(() => '')).replace(/\s+/g, ' '));
  await sleep(1200);
  const fb = await f.locator('.finding').first().boundingBox().catch(() => null); // page coordinates (Playwright adds the iframe offset)
  if (fb) await movePtr(page, fb.x + 200, fb.y + 20, 24);
  M('banner');
  await sleep(4000);
  await pointer(page);
  const pay = f.locator('tr', { hasText: 'PAY' }).first();
  await pay.scrollIntoViewIfNeeded();
  await sleep(4000);
  // 3. PAY review
  await clickEl(page, pay, { steps: 26 });
  await f.waitForSelector('.team-box', { timeout: 30000 });
  // Teamwork Graph is in preview and sometimes does not answer: open the review again (cut from the video) until it does
  for (let i = 0; i < 6 && /did not answer/.test(await f.locator('.team-box').first().innerText().catch(() => '')); i++) {
    const h = await f.evaluate(() => window.location.hash);
    await f.evaluate(() => { window.location.hash = ''; });
    await sleep(1500);
    await f.evaluate((x) => { window.location.hash = x; }, h);
    await f.waitForSelector('.team-box', { timeout: 30000 });
    await sleep(3000);
  }
  M('review');
  console.log('PAY CHIPS:', (await f.locator('button.chip').allInnerTexts()).join(' | ').replace(/\s+/g, ' '));
  await sleep(3000);
  console.log('TEAM BOX:', (await f.locator('.team-box').first().innerText().catch(() => '')).replace(/\s+/g, ' '));
  await movePtr(page, 900, 330, 30); // across the Teamwork Graph box
  await sleep(3000);
  // the broad grant on PAY is also on CX and EO: one admin ticket for all of them
  const fileBtn = f.locator('button', { hasText: /Open (one )?admin ticket/ }).first();
  if (await fileBtn.count()) {
    await clickEl(page, fileBtn, { steps: 24 });
    M('file');
    await f.waitForSelector('.finding a', { timeout: 30000 }).catch(() => console.log('NO TICKET LINK'));
    console.log('FILED:', await f.locator('.finding a').first().innerText().catch(() => ''));
    await sleep(3500);
    M('filed');
  } else console.log('NO FILE BUTTON');
  // 4. Suggested revoke
  await clickEl(page, f.locator('button.chip', { hasText: 'Suggested revoke' }), { steps: 26 });
  M('filter');
  await sleep(4500);
  // 5. Revoke with a reason
  // the access through a shared group (the voice says so): never the person Rovo revokes later
  const row = f.locator('tr', { hasText: 'Group "' }).filter({ hasNotText: WHO }).filter({ has: f.locator('button', { hasText: /^Revoke$/ }) }).nth(0);
  const who = (await row.locator('b, strong, .name').first().innerText().catch(() => '')).trim();
  console.log('UI revoke:', who);
  await clickEl(page, row.locator('button', { hasText: /^Revoke$/ }), { steps: 24 });
  M('dialog');
  await sleep(2500);
  await clickEl(page, f.locator('button.chip', { hasText: 'No longer needs access' }), { steps: 20 });
  await sleep(2500);
  await clickEl(page, f.locator('button', { hasText: 'Revoke access' }), { steps: 20 });
  M('revoked-ui');
  await sleep(1500);
  await hidePtr(page);
  await f.waitForFunction(() => /[1-9] revoked/.test(document.body.innerText), null, { timeout: 60000 }).catch(() => console.log('no revoked count seen'));
  await sleep(2000);
  M('ticket');
  await sleep(5000);
  // back to Everyone (cut from the video) with the row Rovo will revoke on screen: it turns REVOKED live beside the chat
  await f.locator('button.chip', { hasText: 'Everyone' }).click();
  await sleep(1000);
  await f.locator('tr', { hasText: WHO }).first().scrollIntoViewIfNeeded().catch(() => {});
  await sleep(1500);
  // 6. Rovo, in the same Jira page
  await pointer(page);
  await clickEl(page, page.getByRole('button', { name: /Ask Rovo/ }).first(), { steps: 30 });
  M('rovo');
  await sleep(5000);
  await clickEl(page, page.getByRole('button', { name: /Change agent/ }).first(), { steps: 16 });
  await page.getByPlaceholder('Search agents').fill('Access Reviewer');
  await sleep(2500);
  await clickEl(page, page.locator('text=/Access Reviewer/ >> visible=true').first(), { steps: 16 }); // the production agent comes first (as in shots3)
  M('agent');
  await f.locator('tr', { hasText: WHO }).first().evaluate((el) => el.scrollIntoView({ block: 'center' })).catch(() => {}); // the narrower app wraps rows
  await sleep(3500);
  const box = page.locator('[contenteditable="true"], textarea').last();
  await clickEl(page, box, { steps: 20 });
  M('type');
  await page.keyboard.type(ASK, { delay: 45 });
  await sleep(600);
  await page.keyboard.press('Enter');
  M('sent');
  await hidePtr(page);
  let confirmed = false, watch = null;
  for (let i = 0; i < 120 && !confirmed; i++) {
    await sleep(1000);
    const btn = page.locator('button:visible:not([disabled])', { hasText: /^(Confirm|Allow|Approve|Run)\b/ }).last();
    if (await btn.count()) {
      M('card');
      await sleep(4500); // let the viewer read the native card
      console.log('confirm button:', await btn.innerText());
      await pointer(page);
      await clickEl(page, btn, { steps: 24 });
      M('confirm');
      confirmed = true;
      // the review polls every 4 s: mark when the row turns REVOKED (highlighted) beside the chat, without a reload (g04)
      watch = (async () => { for (let k = 0; k < 120 && !live; k++) { if (await f.locator('tr.fresh').count().catch(() => 0)) { live = true; M('live'); } else await sleep(500); } })();
      await sleep(1000);
      await hidePtr(page);
    }
  }
  if (!confirmed) console.log('NO CONFIRM CARD');
  await settle(page, 6000, 120000);
  for (let i = 0; i < 60 && (await page.getByRole('button', { name: 'Stop generating' }).isVisible().catch(() => false)); i++) await sleep(1000);
  await settle(page, 4000, 60000);
  M('answered');
  await watch;
  console.log('LIVE UPDATE:', live, (await f.locator('.banner-info').first().innerText().catch(() => '')).replace(/\s+/g, ' '));
  await sleep(6000);
  console.log('ROVO:', (await page.innerText('body')).slice(-1000));
  }
  // 7. the review again (re-routed in place, Rovo still open): the row of the person revoked from chat
  const back = await f.evaluate(() => window.location.hash);
  const cid = FROM || back.replace(/^#\/?review\//, '').split('/')[0];
  console.log('hash', back);
  if (!FROM && !live) {
    await f.evaluate((h) => { window.location.hash = h; }, `#/campaign/${cid}`);
    await f.waitForSelector('.stat', { timeout: 30000 });
    await f.evaluate((h) => { window.location.hash = h; }, back);
    await f.waitForSelector('.team-box', { timeout: 30000 });
  }
  await sleep(1500);
  const r2 = f.locator('tr', { hasText: WHO }).first();
  await r2.scrollIntoViewIfNeeded().catch(() => {});
  await sleep(1000);
  M('row');
  await sleep(9000);
  // 8. last quarter: the closed review (what was removed) and its Confluence evidence, slow scroll
  await page.getByRole('button', { name: /Close/ }).last().click({ timeout: 3000 }).catch(() => {});
  await f.evaluate(() => { window.location.hash = 'home'; }); // '' fires no hashchange when the review came from the URL path
  await f.waitForSelector('tr.row-link', { timeout: 30000 });
  await sleep(1500);
  await pointer(page);
  await clickEl(page, f.locator('tr.row-link', { hasText: /Q3/ }).first(), { steps: 24 });
  await f.waitForSelector('.stat', { timeout: 30000 });
  M('q3');
  await sleep(1500);
  await movePtr(page, 900, 300, 24); // across the stats: 4/4 signed off, removed and verified
  await sleep(4000);
  const url = await f.locator('a[href*="/wiki/"]').first().getAttribute('href');
  await clickEl(page, f.locator('a[href*="/wiki/"]').first(), { steps: 20 }).catch(() => {});
  M('open-wiki');
  for (const p of page.context().pages()) if (p !== page) await p.close().catch(() => {});
  // Confluence in a tab of its own at 1600x800 (page tree + the full width of the evidence tables), re-rendered at
  // 1.2x = 1920x960 like the Jira frames. Resizing the Jira page instead left the recorder with a 640 px tall page.
  const wiki = await page.context().newPage();
  await wiki.setViewportSize({ width: 1600, height: 800 });
  await wiki.goto(url, { waitUntil: 'domcontentloaded' });
  await wiki.bringToFront();
  console.log('frames (Jira)', await rec.stop());
  page = wiki;
  const rec2 = shotRec(page, 't', { clip: { x: 0, y: 0, width: 1600, height: 800 }, scale: 1.2, keep: true });
  await pointer(page);
  await sleep(9000);
  const closeToast = () => page.getByText('Summarize changes').first().locator('xpath=following::button[1]').click({ timeout: 2000 }).catch(() => {});
  await closeToast();
  await page.mouse.move(900, 500);
  M('wiki');
  M('panel'); // the Review status panel on top: hold still so it can be read
  console.log('TREE:', (await page.locator('nav, [data-testid*="sidebar"], [role="tree"]').first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 600));
  await sleep(5000);
  const bg = page.getByRole('heading', { name: 'Broad grants' }).first();
  for (let i = 0; i < 60; i++) {
    const y = (await bg.boundingBox().catch(() => null))?.y;
    if (y != null && y < 150) break;
    await page.mouse.wheel(0, 30); await sleep(220);
  }
  M('broad');
  await sleep(4000);
  await closeToast();
  for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, 40); await sleep(250); }
  M('wiki-mid');
  await page.mouse.move(150, 400); // over the page tree (one evidence page per review)
  M('tree');
  await sleep(4000);
  M('wiki-end');
  await sleep(2000);
  console.log('frames (Confluence)', await rec2.stop());
};
