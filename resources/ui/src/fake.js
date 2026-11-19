// Demo site for local preview and screenshots: an in-memory Recertify on "Northwind Labs", answering the same
// resolver contract as src/forge/service.js and reusing its pure core rules (flags, suggestions, counts, progress).
import { counts, suggestion, FLAG_LABEL, QUICK_REASONS } from '../../../src/core/review.js';
import { describePath } from '../../../src/core/snapshot.js';
import { progress, canClose, resourceStatus } from '../../../src/core/campaign.js';

const NOW = '2026-11-18T10:00:00.000Z';
const ME = 'u-ana';
const ago = (d) => (d == null ? null : new Date(Date.parse(NOW) - d * 86400000).toISOString());
const ev = (at, by, what, detail) => ({ at, by, what, detail });

const role = (roleName) => ({ type: 'role-user', roleName });
const group = (groupName, roleName, broad = false) => ({ type: 'role-group', groupName, roleName, broad });
const space = (n, admin = false) => ({ type: 'space-user', operations: Array(n).fill('op'), admin });
const sgroup = (groupName, n, broad = false) => ({ type: 'space-group', groupName, operations: Array(n).fill('op'), broad });

function person(accountId, displayName, paths, flags, days, extra = {}) {
  return { accountId, displayName, accountType: extra.customer ? 'customer' : 'atlassian', active: !flags.includes('inactive'), paths, flags, lastActivity: ago(days), activityChecked: true, decision: null, revocation: null, email: extra.email };
}

const PLAT = [
  person('u-ana', 'Ana Ruiz', [role('Administrators')], ['admin'], 0),
  person('u-ben', 'Ben Okafor', [role('Developers')], [], 1),
  person('u-chen', 'Chen Wei', [group('platform-eng', 'Developers')], [], 2),
  person('u-dara', 'Dara Kowalski', [role('Developers')], ['inactive', 'stale'], 140),
  person('u-eli', 'Eli Brandt', [group('jira-users-northwind', 'Users', true)], ['broad-only', 'stale'], 118),
  person('u-fatima', 'Fatima Haddad', [role('Administrators'), group('platform-eng', 'Developers')], ['admin'], 3),
  person('u-gus', 'Gus Lindqvist (contractor)', [role('Developers')], ['guest', 'new-since-last'], 9),
  person('u-hana', 'Hana Sato', [group('platform-eng', 'Developers')], [], 0),
  person('u-ivan', 'Ivan Petrov', [role('Developers')], ['regranted'], 22),
  person('u-jade', 'Jade Morel', [group('jira-users-northwind', 'Users', true)], ['broad-only', 'never-active'], null),
  person('u-kofi', 'Kofi Mensah', [role('Developers')], ['no-product-access', 'stale'], 201),
  person('u-lena', 'Lena Vogel', [group('platform-eng', 'Developers')], ['new-since-last'], 4),
];
const PAY = [
  person('u-mia', 'Mia Rossi', [role('Administrators')], ['admin'], 1),
  person('u-ben', 'Ben Okafor', [role('Developers')], [], 2),
  person('u-nils', 'Nils Ek', [role('Developers')], ['stale'], 97),
  person('u-oma', 'Oma Adeyemi', [group('payments-team', 'Developers')], [], 0),
];
const SEC = [
  person('u-ana', 'Ana Ruiz', [space(14, true)], ['admin'], 2),
  person('u-pia', 'Pia Laine', [sgroup('security-team', 6)], [], 5),
  person('u-quinn', 'Quinn Harper (auditor)', [space(2)], ['guest'], 30),
  person('u-dara', 'Dara Kowalski', [sgroup('security-team', 6)], ['inactive', 'stale'], 150),
];
// PAY: already reviewed and signed off by Mia; one revocation done through the API.
PAY[0].decision = PAY[1].decision = PAY[3].decision = { action: 'certify', by: 'u-mia', at: ago(2), reason: 'Still needs access for their job' };
PAY[2].decision = { action: 'revoke', by: 'u-mia', at: ago(2), reason: 'Moved to the data team in August' };
PAY[2].revocation = { status: 'done', steps: [{ mode: 'api', ok: true }], at: ago(2), by: 'u-mia', verifiedAt: ago(1) };
// PLAT: Ana has started.
PLAT[0].decision = PLAT[1].decision = PLAT[2].decision = { action: 'certify', by: ME, at: ago(0), reason: 'Still needs access for their job' };

const res = (id, kind, key, name, reviewerId, reviewerName, items, extra = {}) => ({ id, kind, key, name, reviewerId, reviewerName, reviewerSource: kind === 'jira' ? 'project lead' : 'space admin', items, snapshotAt: ago(3), status: 'in-review', log: [], workItemKey: extra.workItemKey || null, url: '#', ...extra });
const C1 = 'q4-2026-sox';
const db = {
  settings: { trackingProjectKey: 'SECOPS', reportSpaceKey: 'SEC' },
  campaigns: [{
    id: C1, name: 'Q4 2026 access review (SOC 2 CC6.2)', status: 'open', createdAt: ago(3), createdBy: ME, dueAt: '2026-11-30T23:59:59.000Z', trackingProjectKey: 'SECOPS', reportSpaceKey: 'SEC',
    resourceIds: ['J-PLAT', 'J-PAY', 'C-SEC'], report: null,
    log: [ev(ago(3), 'Ana Ruiz', 'campaign opened', '3 resources, due 2026-11-30')],
  }, {
    id: 'q3-2026', name: 'Q3 2026 access review', status: 'closed', createdAt: ago(95), createdBy: ME, dueAt: '2026-08-31T23:59:59.000Z', resourceIds: [], closedAt: ago(80),
    report: { url: '#', at: ago(80) }, frozen: { resources: 5, signedOff: 5, total: 61, decided: 61, percent: 100, overdue: 0 }, log: [],
  }],
  res: {
    'J-PLAT': res('J-PLAT', 'jira', 'PLAT', 'Platform', ME, 'Ana Ruiz', PLAT, { workItemKey: 'SECOPS-41', status: 'in-review' }),
    'J-PAY': res('J-PAY', 'jira', 'PAY', 'Payments', 'u-mia', 'Mia Rossi', PAY, { workItemKey: 'SECOPS-42', status: 'signed-off', signedOffAt: ago(2) }),
    'C-SEC': res('C-SEC', 'confluence', 'SEC', 'Security & Compliance', 'u-pia', 'Pia Laine', SEC, { workItemKey: 'SECOPS-43', status: 'not-started' }),
  },
};
db.res['J-PAY'].log = [ev(ago(2), 'Mia Rossi', 'revoked', '1 person: Moved to the data team in August (done)'), ev(ago(2), 'Mia Rossi', 'signed off', '3 certified, 1 revoked')];
db.res['J-PLAT'].log = [ev(ago(0), 'Ana Ruiz', 'certified', '3 people: Still needs access for their job')];

const summary = (r) => { const c = counts(r.items); return { id: r.id, kind: r.kind, key: r.key, name: r.name, reviewerId: r.reviewerId, reviewerName: r.reviewerName, reviewerSource: r.reviewerSource, status: resourceStatus(r, c), counts: c, signedOffAt: r.signedOffAt || null, workItemKey: r.workItemKey }; };
const resourcesOf = (c) => c.resourceIds.map((id) => summary(db.res[id]));
const progressOf = (c) => c.frozen || progress({ ...c, resources: resourcesOf(c) }, NOW);
const fail = (error, code) => ({ ok: false, error, code });
const ok = (data) => ({ ok: true, data });
const plan = (it) => it.paths.map((p) => (p.type === 'role-user' || p.type === 'space-user' ? 'api' : 'ticket'));

const handlers = {
  bootstrap: () => ({
    me: ME, isAdmin: true, settings: db.settings, quickReasons: QUICK_REASONS, flagLabels: FLAG_LABEL,
    campaigns: db.campaigns.map((c) => ({ id: c.id, name: c.name, status: c.status, dueAt: c.dueAt, createdAt: c.createdAt, createdBy: c.createdBy, progress: progressOf(c), report: c.report })),
    mine: db.campaigns.filter((c) => c.status === 'open').flatMap((c) => resourcesOf(c).filter((s) => s.reviewerId === ME && s.status !== 'signed-off').map((s) => ({ campaignId: c.id, campaignName: c.name, dueAt: c.dueAt, ...s }))),
  }),
  options: () => ({
    projects: [['PLAT', 'Platform'], ['PAY', 'Payments'], ['HR', 'People Ops'], ['WEB', 'Website'], ['SECOPS', 'Security Operations']].map(([key, name], i) => ({ id: String(10000 + i), key, name })),
    spaces: [['SEC', 'Security & Compliance'], ['ENG', 'Engineering Handbook'], ['FIN', 'Finance']].map(([key, name], i) => ({ id: String(900 + i), key, name })),
  }),
  getCampaign: ({ id }) => { const c = db.campaigns.find((x) => x.id === id); const resources = resourcesOf(c); return { ...c, resources, progress: progressOf(c), close: canClose({ resources }), log: [...c.log, ...c.resourceIds.flatMap((rid) => db.res[rid].log.map((e) => ({ ...e, detail: `${db.res[rid].key}: ${e.detail}` })))].sort((a, b) => b.at.localeCompare(a.at)) }; },
  getReview: ({ campaignId, resourceId }) => {
    const c = db.campaigns.find((x) => x.id === campaignId); const r = db.res[resourceId];
    return { campaign: { id: c.id, name: c.name, dueAt: c.dueAt, status: c.status, createdBy: c.createdBy }, resource: { ...summary(r), url: '#', excludedApps: 3, snapshotAt: r.snapshotAt, log: r.log, previousCampaignId: 'q3-2026' },
      items: r.items.map((i) => ({ ...i, suggestion: suggestion(i), pathLabels: i.paths.map(describePath), plan: plan(i) })), canDecide: r.reviewerId === ME && r.status !== 'signed-off' && c.status === 'open', isReviewer: r.reviewerId === ME };
  },
  decide: ({ resourceId, accountIds, action, reason }) => {
    const r = db.res[resourceId]; const ids = new Set(accountIds);
    if (action === 'revoke' && String(reason || '').trim().length < 3) return fail('Say why access is revoked (at least a few words).');
    r.items = r.items.map((it) => !ids.has(it.accountId) ? it : { ...it, decision: { action, by: ME, at: NOW, reason }, revocation: action === 'revoke' ? { status: plan(it).every((m) => m === 'api') ? 'done' : 'ticketed', at: NOW, by: ME, ticket: plan(it).includes('ticket') ? 'SECOPS-57' : null } : null });
    r.log = [...r.log, ev(NOW, 'Ana Ruiz', action === 'revoke' ? 'revoked' : 'certified', `${ids.size} ${ids.size === 1 ? 'person' : 'people'}${reason ? `: ${reason}` : ''}`)];
    return { results: [...ids].map((accountId) => ({ accountId })), summary: summary(r) };
  },
  signOff: ({ resourceId, note }) => {
    const r = db.res[resourceId]; const k = counts(r.items);
    if (k.pending) return fail(`${k.pending} ${k.pending === 1 ? 'person still needs' : 'people still need'} a decision.`);
    Object.assign(r, { status: 'signed-off', signedOffAt: NOW, log: [...r.log, ev(NOW, 'Ana Ruiz', 'signed off', `${k.certified} certified, ${k.total - k.certified} revoked${note ? `: ${note}` : ''}`)] });
    return summary(r);
  },
  verify: () => ({ checked: 1, verified: 1 }),
  publishReport: ({ campaignId }) => { const c = db.campaigns.find((x) => x.id === campaignId); c.report = { pageId: '98123', url: '#', at: NOW }; return c.report; },
  exportCsv: () => ({ filename: 'recertify-q4-2026-access-review.csv', csv: 'resource,person,decision\n' }),
  closeCampaign: ({ campaignId, force }) => { const c = db.campaigns.find((x) => x.id === campaignId); const k = canClose({ resources: resourcesOf(c) }); if (!k.ok && !force) return fail(`Still open: ${k.open.join(', ')}. Close anyway to record them as not reviewed.`, 'OPEN_REVIEWS'); c.status = 'closed'; return { status: 'closed' }; },
  createCampaign: (input) => {
    if (String(input.name || '').trim().length < 3) return fail('Give the campaign a name (e.g. "Q4 2026 access review").');
    if (!(input.projects || []).length && !(input.spaces || []).length) return fail('Pick at least one Jira project or Confluence space.');
    if (!input.dueDate) return fail('Pick a due date.');
    const id = `c${db.campaigns.length + 1}`;
    db.campaigns.unshift({ id, name: input.name, status: 'open', createdAt: NOW, createdBy: ME, dueAt: `${input.dueDate}T23:59:59.000Z`, resourceIds: [], log: [], report: null });
    return { id, resourceIds: [] };
  },
  snapshotResource: ({ resourceId }) => summary(db.res[resourceId]),
};

export async function call(name, payload) {
  await new Promise((r) => setTimeout(r, 60));
  const h = handlers[name];
  if (!h) return fail(`No demo data for ${name}.`);
  const out = h(payload || {});
  return out && out.ok === false ? out : ok(out);
}
export const demoNow = NOW;
