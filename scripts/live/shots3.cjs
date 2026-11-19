// Live photos (round 3) of Recertify on the demo site, logged in as Sam Rivera (reviewer of PAY and CHK).
// Run: node ../boomerang/scripts/browser.cjs scripts/live/shots3.cjs <campaignId|auto> <q3Id|auto> <outDir> [step...]
// Steps: home campaign review filter revoke q3 report ticket team rovo-who rovo-reviewer rovo-revoke after onboard
//        reload (clicks "Load demo data again", prints the new campaign ids) finding (files the broad-grant ticket)
// Env: NAV=hide collapses the Jira sidebar for every photo (other apps installed on the demo site stay out of frame)
//      and opens it again at the end. Step q3-report: last quarter's evidence page (status panel, broad grants).
// Env: REVIEW=J-PAY (resource of the review photos), REVOKE_NAME (person in the revoke dialog photo), ROVO_NAME (person revoked from Rovo).
// Rovo photos are the chat panel only, at 2x. Env: TICKET=ITS-n, RECERTIFY_ENV (default: development), PROD_ENV.
const path = require('path');
const fs = require('fs');
const SITE = 'https://one-atlas-uxvi.atlassian.net';
const APP = '060968a5-e908-4612-b4cc-cd6ea219a257';
const ENV = process.env.RECERTIFY_ENV || '6f94165a-717b-4a46-a69d-d3e8e63c0fde';
const home = `${SITE}/jira/apps/${APP}/${ENV}`;
const RES = process.env.REVIEW || 'J-PAY';
const ROVO_NAME = process.env.ROVO_NAME || 'Max Taylor'; // person revoked from Rovo (direct role member of PAY)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function appFrame(page, sel, tries = 60) {
  for (let i = 0; i < tries; i++) {
    for (const f of page.frames()) {
      try { if (await f.$(sel)) return f; } catch {}
    }
    await page.waitForTimeout(1000);
  }
  throw new Error(`app frame without ${sel}: ${page.url()}`);
}
async function settle(p, ms = 6000, max = 120000) { // until the page text stops changing (Rovo streaming)
  let last = -1, still = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < max) {
    await sleep(1000);
    const t = await p.evaluate(() => document.body.innerText.length);
    still = t === last ? still + 1000 : 0;
    last = t;
    if (still >= ms) return;
  }
}

module.exports = async ({ page, login, save, args }) => {
  let [cid, q3, outDir = 'docs/foto/live-3', ...only] = args; // cid/q3 "auto": read from the home (open first, closed Q3)
  const want = (s) => (only.length ? only.includes(s) : !['rovo-revoke', 'after', 'onboard', 'reload', 'finding'].includes(s)); // writes run only when named
  fs.mkdirSync(outDir, { recursive: true });
  const nav = async (open) => { // Jira sidebar toggle (top-left); no-op where there is none
    const b = page.getByRole('button', { name: open ? /Expand sidebar/i : /Collapse sidebar/i }).first();
    if (await b.isVisible().catch(() => false)) { await b.click().catch(() => {}); await page.evaluate(() => document.activeElement && document.activeElement.blur()); await page.waitForTimeout(1200); }
  };
  const snap = async (name, p = page) => {
    if (process.env.NAV === 'hide' && p === page && /\/jira\/|\/browse\//.test(page.url())) await nav(false);
    await page.mouse.move(5, 890);
    return p.screenshot({ path: path.join(outDir, name) });
  };
  await page.goto(home, { waitUntil: 'domcontentloaded' });
  if (/id\.atlassian\.com|login/.test(page.url())) { await login(page); await save(); await page.goto(home, { waitUntil: 'domcontentloaded' }); }
  let f = await appFrame(page, '.page h1, .page h2');
  await page.waitForTimeout(2500);
  const route = async (hash, sel) => {
    await f.evaluate((h) => { window.location.hash = h; }, hash);
    await f.waitForSelector(sel, { timeout: 30000 });
    await page.waitForTimeout(3000);
    await page.mouse.move(5, 890);
  };
  const openReview = async () => {
    await page.goto(`${home}/review/${cid}/${RES}`, { waitUntil: 'domcontentloaded' });
    f = await appFrame(page, 'table');
    await f.waitForSelector('.team-box', { timeout: 30000 }).catch(() => {});
    // Teamwork Graph is in preview and sometimes does not answer: open the review again until it does
    for (let i = 0; i < 6 && /did not answer/.test(await f.locator('.team-box').first().innerText().catch(() => '')); i++) {
      await page.goto(`${home}/review/${cid}/${RES}`, { waitUntil: 'domcontentloaded' });
      f = await appFrame(page, 'table');
      await f.waitForSelector('.team-box', { timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(3000);
    }
    console.log('TEAM BOX', (await f.locator('.team-box').first().innerText().catch(() => '')).replace(/\s+/g, ' '));
    await page.waitForTimeout(3000);
    await page.mouse.move(5, 890);
  };
  if (cid === 'auto') {
    const idOf = async (re) => {
      await f.locator('tr.row-link', { hasText: re }).first().click();
      await f.waitForSelector('.stat', { timeout: 30000 });
      const id = await f.evaluate(() => window.location.hash.split('/').pop());
      await f.evaluate(() => { window.location.hash = 'home'; });
      await f.waitForSelector('tr.row-link', { timeout: 30000 });
      return id;
    };
    cid = await idOf(/Q4/); q3 = await idOf(/Q3/);
    console.log('CAMPAIGNS', cid, q3);
  }
  if (want('reload')) { // production, judges' flow: reload the demo data, land on the home with Q4 open and Q3 closed
    await f.locator('button', { hasText: /^Load demo data/ }).first().click();
    await page.waitForTimeout(3000);
    for (let i = 0; i < 120 && (await f.locator('button', { hasText: /Opening|snapshot|last quarter/ }).count()); i++) await sleep(2000);
    await page.waitForTimeout(4000);
    await page.mouse.move(5, 890);
    await snap('00-home-after-load-demo-data.png');
    const ids = [];
    for (const n of [0, 1]) {
      await f.locator('tr.row-link').nth(n).click();
      await f.waitForSelector('.stat', { timeout: 30000 });
      ids.push(await f.evaluate(() => window.location.hash.split('/').pop()));
      await f.evaluate(() => { window.location.hash = ''; });
      await f.waitForSelector('tr.row-link', { timeout: 30000 });
    }
    console.log('CAMPAIGNS', ids.join(' '));
    return;
  }
  if (want('home')) await snap('01-home.png');
  if (want('campaign')) { await route(`#/campaign/${cid}`, '.stat'); await snap('02-campaign.png'); }
  if (want('q3')) { await route(`#/campaign/${q3}`, '.stat'); await snap('03-q3-closed.png'); }
  if (want('review') || want('filter') || want('revoke')) {
    await openReview();
    if (want('review')) await snap('04-review-pay.png');
    if (want('filter')) {
      await f.locator('button.chip', { hasText: 'Suggested revoke' }).click();
      await page.waitForTimeout(1500);
      await page.mouse.move(5, 890);
      await snap('05-suggested-revoke.png');
      await f.locator('button.chip', { hasText: 'Everyone' }).click();
    }
    if (want('revoke')) {
      // Emma Paris is new since last review and has access only through a group: the dialog says a ticket goes to an admin.
      const row = f.locator('tr', { hasText: process.env.REVOKE_NAME || 'Emma Paris' }).first();
      await row.locator('button', { hasText: /^Revoke$/ }).click();
      await f.locator('button.chip', { hasText: 'No longer needs access' }).click();
      await page.waitForTimeout(800);
      await snap('06-revoke-dialog.png');
      if (process.env.REVOKE_DO) { // as in the video: the revocation goes through (shared group: an admin ticket)
        await f.locator('button', { hasText: 'Revoke access' }).click();
        await f.waitForFunction(() => /[1-9] revoked/.test(document.body.innerText), null, { timeout: 60000 });
        await page.waitForTimeout(2000);
        console.log('REVOKED', process.env.REVOKE_NAME, (await f.locator('tr', { hasText: process.env.REVOKE_NAME }).first().innerText()).replace(/\s+/g, ' '));
      } else await f.locator('button', { hasText: 'Cancel' }).click();
    }
  }
  if (want('finding')) { // the broad-grant banner sends one admin work item with the steps
    await openReview();
    const btn = f.locator('button', { hasText: /Open (one )?admin ticket/ }).first();
    if (await btn.count()) { // the state after the click: green banner "Admin work item … opened"
      await btn.click();
      await f.waitForSelector('text=/Admin work item .* opened/', { timeout: 60000 });
    }
    await f.waitForSelector('.finding a', { timeout: 30000 });
    await page.waitForTimeout(2000);
    await page.mouse.move(5, 890);
    await snap('04b-broad-grant-ticket-filed.png');
    console.log('FINDING', await f.locator('.finding a').first().innerText());
  }
  if (want('after')) { // the row revoked from Rovo, scrolled into view
    await openReview();
    await f.locator('tr', { hasText: ROVO_NAME }).first().evaluate((el) => el.scrollIntoView({ block: 'end' }));
    await page.waitForTimeout(1500);
    await page.mouse.move(5, 890);
    await snap('11-review-after-rovo.png');
  }
  if (want('rovo-who') || want('rovo-reviewer') || want('rovo-revoke')) {
    // Chat panel only, at 2x, from a fresh context with the same session.
    const ctx2 = await page.context().browser().newContext({ storageState: await page.context().storageState(), viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    const p = await ctx2.newPage();
    const PANEL = { x: 1002, y: 48, width: 438, height: 852 };
    const chat = async (url = `${SITE}/jira/your-work`) => {
      await p.goto(url, { waitUntil: 'domcontentloaded' });
      await p.waitForTimeout(8000);
      await p.getByRole('button', { name: /Ask Rovo/ }).first().click();
      await p.waitForTimeout(5000);
      await p.getByRole('button', { name: /Change agent/ }).first().click();
      await p.getByPlaceholder('Search agents').fill('Access Reviewer');
      await p.waitForTimeout(3000);
      await p.locator('text=/Access Reviewer/ >> visible=true').first().click();
      await p.waitForTimeout(4000);
    };
    const ask = async (q) => {
      await p.locator('[contenteditable="true"], textarea').last().click();
      await p.keyboard.type(q, { delay: 20 });
      await p.waitForTimeout(500);
      await p.getByRole('button', { name: 'Submit' }).last().click();
      // Teamwork Graph retries can keep Rovo "thinking" for a minute: wait until it stops generating
      await p.getByRole('button', { name: /Stop generating/ }).first().waitFor({ state: 'hidden', timeout: 180000 }).catch(() => {});
      await settle(p);
      await p.mouse.move(600, 700);
      await p.evaluate(() => document.activeElement && document.activeElement.blur());
      await p.waitForTimeout(800);
    };
    const shotPanel = (name) => p.screenshot({ path: path.join(outDir, name), clip: PANEL });
    if (want('rovo-who')) { await chat(); await ask('Who has access to PAY and why?'); await shotPanel('07-rovo-who-has-access.png'); }
    if (want('rovo-reviewer')) { // Teamwork Graph is in preview: ask again in a new chat when it did not answer
      for (let i = 0; i < 4; i++) {
        await chat(); await ask('Who should review PAY?');
        if (/Team Vault/.test(await p.innerText('body'))) break;
        console.log('ROVO REVIEWER: no team in the answer, asking again');
      }
      await shotPanel('08-rovo-teamwork-graph-reviewer.png');
    }
    if (want('rovo-revoke')) {
      // in the review of PAY, so the photo after Confirm shows the row and the counters updated beside the chat
      await p.goto(`${home}/review/${cid}/${RES}`, { waitUntil: 'domcontentloaded' });
      await appFrame(p, '.team-box');
      const side = p.getByRole('button', { name: /Collapse sidebar/i }).first(); // other apps on the demo site stay out of frame
      if (await side.isVisible().catch(() => false)) { await side.click().catch(() => {}); await p.waitForTimeout(1200); }
      await chat(p.url());
      const af = await appFrame(p, '.team-box');
      await af.locator('tr', { hasText: ROVO_NAME }).first().evaluate((el) => el.scrollIntoView({ block: 'center' })).catch(() => {});
      await ask(`Revoke ${ROVO_NAME} from PAY, reason: moved to Sales in June, no Payments work since`);
      await shotPanel('09-rovo-revoke-confirm.png');
      await p.getByRole('button', { name: /Confirm/ }).last().click();
      await settle(p, 8000);
      // The tool call can sit still for a while: wait until Rovo stops generating.
      for (let i = 0; i < 60 && (await p.getByRole('button', { name: 'Stop generating' }).isVisible().catch(() => false)); i++) await sleep(1000);
      await settle(p, 4000);
      await af.waitForFunction((n) => [...document.querySelectorAll('tr')].some((tr) => tr.innerText.includes(n) && /REVOKED/i.test(tr.innerText)), ROVO_NAME, { timeout: 60000 }).catch(() => console.log('ROW NOT REVOKED YET'));
      // counters on top, the revoked row below them, beside the chat
      await af.locator('text=/of \\d+ decided/').first().evaluate((el) => el.closest('div').scrollIntoView({ block: 'start' })).catch(() => {});
      await p.waitForTimeout(1500);
      await p.mouse.move(600, 880);
      console.log('COUNTERS', (await af.locator('text=/of \\d+ decided/').first().innerText().catch(() => '?')));
      await p.screenshot({ path: path.join(outDir, '10-rovo-revoked.png') });
      console.log((await p.innerText('body')).slice(-1200));
    }
    await ctx2.close();
  }
  if (want('report')) {
    await page.goto(home, { waitUntil: 'domcontentloaded' });
    f = await appFrame(page, '.page h1, .page h2');
    await route(`#/campaign/${cid}`, '.stat');
    // Publish, or refresh it with the latest decisions, as the owner would.
    await f.locator('button', { hasText: /Publish evidence to Confluence|Update Confluence evidence/ }).click();
    await f.waitForSelector('text=Evidence page published', { timeout: 90000 });
    const url = await f.locator('a[href*="/wiki/"]').first().getAttribute('href');
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(9000);
    const closeToast = () => page.getByText('Summarize changes').first().locator('xpath=following::button[1]').click({ timeout: 3000 }).catch(() => {});
    await closeToast();
    await page.mouse.move(5, 890);
    await snap('12-evidence-confluence.png');
    await page.mouse.move(900, 600);
    await page.mouse.wheel(0, 820);
    await page.waitForTimeout(2000);
    await closeToast();
    await page.waitForTimeout(600);
    await page.mouse.move(5, 890);
    await snap('13-evidence-detail.png');
  }
  if (want('q3-report')) { // last quarter's evidence, as the video ends on it
    await page.goto(home, { waitUntil: 'domcontentloaded' });
    f = await appFrame(page, '.page h1, .page h2');
    await route(`#/campaign/${q3}`, '.stat');
    const url = await f.locator('a[href*="/wiki/"]').first().getAttribute('href');
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(9000);
    const closeToast = () => page.getByText('Summarize changes').first().locator('xpath=following::button[1]').click({ timeout: 3000 }).catch(() => {});
    await closeToast();
    await snap('12-evidence-confluence.png');
    await page.mouse.move(900, 600);
    const bg = page.getByRole('heading', { name: 'Broad grants' }).first();
    for (let i = 0; i < 60; i++) { const y = (await bg.boundingBox().catch(() => null))?.y; if (y != null && y < 140) break; await page.mouse.wheel(0, 60); await page.waitForTimeout(150); }
    await page.waitForTimeout(1500);
    await closeToast();
    await snap('13-evidence-detail.png');
  }
  if (want('ticket') && process.env.TICKET) {
    await page.goto(`${SITE}/browse/${process.env.TICKET}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(8000);
    await page.mouse.move(5, 890);
    // down to the work item's own fields: the panels of other apps installed on the demo site stay out of frame
    if (process.env.NAV === 'hide') await nav(false);
    const more = await page.getByText('More fields').first().boundingBox().catch(() => null);
    await page.mouse.move(5, 890);
    await page.screenshot({ path: path.join(outDir, '14-admin-ticket.png'), ...(more ? { clip: { x: 0, y: 0, width: 1440, height: Math.round(more.y + more.height + 22) } } : {}) });
  }
  if (want('team')) {
    await page.goto(`${SITE}/people/team/95149ee2-fd0f-49bf-b323-cbd4d41e2b2d`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(9000);
    await page.mouse.move(5, 890);
    await snap('15-team-vault-links.png');
  }
  if (want('onboard') && process.env.PROD_ENV) {
    if (process.env.CLEAR) { // from the first-run screen a judge sees after installing
      await page.goto(`${SITE}/jira/apps/${APP}/${process.env.PROD_ENV}`, { waitUntil: 'domcontentloaded' });
      const pf = await appFrame(page, '.page h1, .page h2, .onboard');
      await page.waitForTimeout(3000);
      console.log('demoClear', JSON.stringify(await pf.evaluate(() => window.__bridge.callBridge('invoke', { functionKey: 'demoClear', payload: {} }))));
    }
    await page.goto(`${SITE}/jira/apps/${APP}/${process.env.PROD_ENV}`, { waitUntil: 'domcontentloaded' });
    f = await appFrame(page, '.onboard');
    await page.waitForTimeout(3000);
    await page.mouse.move(5, 890);
    if (!process.env.SKIP_FIRST) await snap(process.env.FIRST_NAME || '00-first-run-load-demo-data.png');
    if (process.env.LOAD_DEMO) { // production, judges' flow: one click, then the campaign page it lands on
      await f.locator('button', { hasText: /^Load demo data/ }).click();
      await page.waitForTimeout(3000); // it lands on the home (or the campaign) once the snapshots and last quarter are done
      for (let i = 0; i < 120 && (await f.locator('button', { hasText: /Opening|snapshot|last quarter/ }).count()); i++) await sleep(2000);
      await f.waitForSelector('tr.row-link, .crumbs', { timeout: 60000 });
      await page.waitForTimeout(4000);
      await page.mouse.move(5, 890);
      await snap('16-production-after-load-demo-data.png');
    }
  }
  if (process.env.NAV === 'hide') { await page.goto(home, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(6000); await nav(true); }
};
