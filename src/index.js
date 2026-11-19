// Recertify entry points: UI resolver, scheduled sweep (reminders, escalations, verification), Rovo actions.

import Resolver from '@forge/resolver';
import { getAppContext } from '@forge/api';
import { kvs } from '@forge/kvs';
import { randomUUID } from 'node:crypto';
import { jira, confluence, teamworkGraph } from './forge/atlassian.js';
import * as svc from './forge/service.js';

const store = { get: (k) => kvs.get(k).then((v) => v ?? null), set: (k, v) => kvs.set(k, v), del: (k) => kvs.delete(k) };

/** "<appId>/<envId>" for links to the Jira global page. */
function appPath() {
  const c = getAppContext();
  const app = String(c?.appAri || '').split('/').pop();
  const env = String(c?.environmentAri || '').split('/').pop();
  return app && env ? `${app}/${env}` : '';
}

const deps = (over = {}) => ({
  store,
  jira,
  confluence,
  graph: teamworkGraph,
  now: () => new Date().toISOString(),
  newId: () => randomUUID().replace(/-/g, '').slice(0, 16),
  appPath: appPath(),
  ...over,
});

const ok = (data) => ({ ok: true, data });
function fail(e) {
  if (e instanceof svc.ReviewError) return { ok: false, error: e.message, code: e.code };
  console.error('[recertify]', e?.stack || e);
  if (e?.status === 401 || e?.status === 403) return { ok: false, error: 'Jira or Confluence refused this for your account.', code: 'FORBIDDEN' };
  return { ok: false, error: 'Something went wrong. Try again, or check the app logs.', code: 'INTERNAL' };
}
const handle = (fn) => async (req) => {
  try {
    return ok(await fn(deps({ cloudId: req.context?.cloudId || null }), req.payload || {}, req.context?.accountId || null));
  } catch (e) {
    return fail(e);
  }
};

const resolver = new Resolver();
resolver.define('bootstrap', handle((d, p, actor) => svc.bootstrap(d, actor)));
resolver.define('options', handle((d) => svc.options(d)));
resolver.define('saveSettings', handle((d, p) => svc.saveSettings(d, p)));
resolver.define('createCampaign', handle((d, p, actor) => svc.createCampaign(d, p, actor)));
resolver.define('snapshotResource', handle((d, p, actor) => svc.snapshotResource(d, p, actor)));
resolver.define('getCampaign', handle((d, p) => svc.getCampaign(d, p)));
resolver.define('getReview', handle((d, p, actor) => svc.getReview(d, p, actor)));
resolver.define('decide', handle((d, p, actor) => svc.decide(d, p, actor)));
resolver.define('signOff', handle((d, p, actor) => svc.signOff(d, p, actor)));
resolver.define('fileFinding', handle((d, p, actor) => svc.fileFinding(d, p, actor)));
resolver.define('reassign', handle((d, p, actor) => svc.reassign(d, p, actor)));
resolver.define('verify', handle((d, p, actor) => svc.verifyRevocations(d, p, actor)));
resolver.define('publishReport', handle((d, p, actor) => svc.publishReport(d, p, actor)));
resolver.define('exportCsv', handle((d, p) => svc.exportCsv(d, p)));
resolver.define('closeCampaign', handle((d, p, actor) => svc.closeCampaign(d, p, actor)));
resolver.define('runSweep', handle(async (d) => {
  if (!(await d.jira.isAdmin())) throw new svc.ReviewError('Admins only.', 'FORBIDDEN');
  return svc.sweep(d);
}));
resolver.define('suggestReviewer', handle((d, p) => svc.suggestReviewer(d, p)));
// Demo data for evaluators: an open review of this site's own projects and spaces, plus last quarter's closed one.
resolver.define('demoStart', handle((d, p, actor) => svc.demoStart(d, p, actor)));
resolver.define('demoHistory', handle((d, p, actor) => svc.demoHistory(d, p, actor)));
resolver.define('demoClear', handle((d) => svc.demoClear(d)));
export const handler = resolver.getDefinitions();

/** Daily: reminders before the due date, escalation after it, verification of revocations. */
export async function sweep() {
  const r = await svc.sweep(deps());
  console.log('[recertify] sweep', JSON.stringify(r));
}

// Rovo actions (also usable from any agent): payload carries the inputs and the context (cloudId, and the person
// chatting). Writes run with that person's identity, so the same reviewer rules apply as in the screen.
const action = (fn) => async (payload) => {
  try {
    const ctx = payload?.context || {};
    const d = deps({ cloudId: ctx.cloudId || null });
    const who = async () => (await jira.myself().catch(() => null))?.accountId || ctx.accountId || null; // Jira's answer for the signed-in user first
    return await fn(d, payload || {}, who);
  } catch (e) {
    if (!(e instanceof svc.ReviewError)) console.error('[recertify] action', e?.stack || e);
    return { error: String(e?.message || e) };
  }
};
export const actionWhoHasAccess = action((d, p) => svc.whoHasAccess(d, p));
export const actionCampaignStatus = action((d) => svc.campaignStatus(d));
export const actionSuggestReviewer = action((d, p) => svc.suggestReviewer(d, p));
export const actionRevokeAccess = action(async (d, p, who) => svc.revokeAccess(d, p, await who()));
