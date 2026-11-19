// Live photos of Recertify inside Jira on the demo site, logged in as Sam Rivera.
// Run: node ../boomerang/scripts/browser.cjs scripts/live/shots.cjs <campaignId> <outDir> [step...]
// Steps: home campaign review revoke report ticket (TICKET=ITS-n) (default: all). The browser session lives outside git.
const path = require('path');
const fs = require('fs');
const SITE = 'https://one-atlas-uxvi.atlassian.net';
const APP = '060968a5-e908-4612-b4cc-cd6ea219a257';
const ENV = process.env.RECERTIFY_ENV || '6f94165a-717b-4a46-a69d-d3e8e63c0fde';
const home = `${SITE}/jira/apps/${APP}/${ENV}`;

async function appFrame(page, sel, tries = 60) {
  for (let i = 0; i < tries; i++) {
    for (const f of page.frames()) {
      try { if (await f.$(sel)) return f; } catch {}
    }
    await page.waitForTimeout(1000);
  }
  throw new Error(`app frame without ${sel}: ${page.url()}`);
}

module.exports = async ({ page, login, save, args }) => {
  const [cid, outDir = 'docs/foto/live-2', ...only] = args;
  const want = (s) => !only.length || only.includes(s);
  fs.mkdirSync(outDir, { recursive: true });
  const snap = (name) => page.screenshot({ path: path.join(outDir, name) });
  await page.goto(home, { waitUntil: 'domcontentloaded' });
  if (/id\.atlassian\.com|login/.test(page.url())) { await login(page); await save(); await page.goto(home, { waitUntil: 'domcontentloaded' }); }
  let f = await appFrame(page, '.page h1, .page h2');
  await page.waitForTimeout(2500);
  const route = async (hash, sel) => {
    await f.evaluate((h) => { window.location.hash = h; }, hash);
    await f.waitForSelector(sel, { timeout: 30000 });
    await page.waitForTimeout(2500);
    await page.mouse.move(5, 890);
  };
  if (want('home')) await snap('01-home.png');
  if (want('campaign')) { await route(`#/campaign/${cid}`, '.stat'); await snap('02-campagna.png'); }
  if (want('review') || want('revoke')) {
    // Opened from the deep link a Jira work item carries (proves the sub-path routing).
    await page.goto(`${home}/review/${cid}/J-PAY`, { waitUntil: 'domcontentloaded' });
    f = await appFrame(page, 'table');
    await page.waitForTimeout(3000);
    await page.mouse.move(5, 890);
    if (want('review')) await snap('03-revisione-pay.png');
    if (want('revoke')) {
      // Revoke dialog on a pending, flagged person (not submitted: the photo shows the mandatory reason).
      const row = f.locator('tr', { hasText: 'Max Taylor' }).first();
      await row.locator('button', { hasText: /^Revoke$/ }).click();
      await f.locator('textarea').last().fill('No Payments work since joining Sales in June; access not needed');
      await page.waitForTimeout(800);
      await snap('04-revoca-motivata.png');
      await f.locator('button', { hasText: 'Cancel' }).click();
    }
  }
  if (want('report')) {
    await page.goto(home, { waitUntil: 'domcontentloaded' });
    f = await appFrame(page, '.page h1, .page h2');
    await route(`#/campaign/${cid}`, '.stat');
    const url = await f.locator('a[href*="/wiki/"]').first().getAttribute('href');
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(9000);
    // Confluence's "Summarize changes" toast after a refresh of the page: not part of the evidence.
    await page.getByText('Summarize changes').first().locator('xpath=following::button[1]').click({ timeout: 3000 }).catch(() => {});
    await page.mouse.move(5, 890);
    await snap('05-evidenza-confluence.png');
    // Further down: scope, reviewers and per-person decisions with reasons.
    await page.mouse.move(900, 600);
    await page.mouse.wheel(0, 780);
    await page.waitForTimeout(2000);
    await page.getByText('Summarize changes').first().locator('xpath=following::button[1]').click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(600);
    await page.mouse.move(5, 890);
    await snap('05b-evidenza-dettaglio.png');
  }
  if (want('ticket') && process.env.TICKET) {
    await page.goto(`${SITE}/browse/${process.env.TICKET}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(8000);
    await page.mouse.move(5, 890);
    await snap('06-ticket-revoca.png');
  }
};
