// peek.cjs — read-only look at the production install before a take: home, PAY review rows, Rovo agent picker.
// node ../boomerang/scripts/browser.cjs scripts/video/peek.cjs [outDir]   (screenshots in /tmp/rcv by default)
const fs = require('fs');
const path = require('path');
const { SITE, APP, PROD, appFrame } = require('./rec.cjs');
module.exports = async ({ page, login, save, args }) => {
  const out = args[0] || '/tmp/rcv';
  fs.mkdirSync(out, { recursive: true });
  const home = `${SITE}/jira/apps/${APP}/${PROD}`;
  await page.goto(home, { waitUntil: 'domcontentloaded' });
  if (/id\.atlassian\.com|login/.test(page.url())) { await login(page); await save(); await page.goto(home, { waitUntil: 'domcontentloaded' }); }
  const f = await appFrame(page, '.page h1, .page h2');
  await page.waitForTimeout(4000);
  await page.screenshot({ path: path.join(out, 'p-home.png') });
  console.log('HOME', (await f.innerText('body')).slice(0, 1500));
  await f.locator('tr.row-link').first().click();
  await f.waitForSelector('.stat', { timeout: 30000 });
  await page.waitForTimeout(3000);
  console.log('CAMPAIGN', await f.evaluate(() => window.location.hash), (await f.innerText('body')).slice(0, 1500));
  await page.screenshot({ path: path.join(out, 'p-campaign.png') });
  await f.locator('tr', { hasText: 'PAY' }).first().click();
  await f.waitForSelector('table', { timeout: 30000 });
  await page.waitForTimeout(4000);
  console.log('REVIEW', (await f.innerText('body')).slice(0, 3000));
  await page.screenshot({ path: path.join(out, 'p-review.png'), fullPage: true });
  await page.getByRole('button', { name: /Ask Rovo/ }).first().click();
  await page.waitForTimeout(6000);
  await page.getByRole('button', { name: /Change agent/ }).first().click();
  await page.getByPlaceholder('Search agents').fill('Access Reviewer');
  await page.waitForTimeout(3000);
  await page.screenshot({ path: path.join(out, 'p-agents.png') });
};
