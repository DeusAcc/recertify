// Service layer against in-memory fakes of Forge storage, Jira, Confluence and Teamwork Graph: campaign lifecycle,
// revocation paths (API vs admin work item), Rovo revoke, Teamwork Graph reviewer suggestion, demo data.
import { describe, it, expect, beforeEach } from 'vitest';
import * as svc from '../src/forge/service.js';

const T0 = '2026-11-18T09:00:00.000Z';
const people = {
  sam: { accountId: 'sam', displayName: 'Sam Rivera', accountType: 'atlassian', active: true, groups: [], applicationRoles: ['jira-software'] },
  max: { accountId: 'max', displayName: 'Max Taylor', accountType: 'atlassian', active: true, groups: [], applicationRoles: ['jira-software'] },
  ada: { accountId: 'ada', displayName: 'Ada Isadora', accountType: 'atlassian', active: true, groups: [], applicationRoles: ['jira-software'] },
  kev: { accountId: 'kev', displayName: 'Kevin Campbell', accountType: 'atlassian', active: true, groups: ['contractors'], applicationRoles: ['jira-software'] },
  ala: { accountId: 'ala', displayName: 'Alana Grant', accountType: 'atlassian', active: true, groups: [], applicationRoles: ['jira-software'] },
  max2: { accountId: 'max2', displayName: 'Max Power', accountType: 'atlassian', active: true, groups: [], applicationRoles: ['jira-software'] },
  bot: { accountId: 'bot', displayName: 'config-fy26-bot', accountType: 'atlassian', active: true, groups: [], applicationRoles: ['jira-software'] },
  jo: { accountId: 'jo', displayName: 'Jo Lind', accountType: 'atlassian', active: true, groups: [], applicationRoles: ['jira-software'] },
};

function world() {
  const kv = new Map();
  const calls = { removed: [], issues: [], comments: [], pages: [] };
  const state = {
    roles: { 10: { id: '10', name: 'Member', users: ['max', 'ada', 'max2'], groups: [{ groupId: 'g1', groupName: 'contractors' }] }, 11: { id: '11', name: 'Administrators', users: ['ala'], groups: [] } },
    groups: { g1: ['kev'] },
    activity: { max: null, ada: '2026-03-01T00:00:00.000Z', kev: null, ala: '2026-11-17T00:00:00.000Z', max2: '2026-11-10T00:00:00.000Z' },
    pageTitles: new Set(),
    grants: {},
  };
  let clock = T0;
  let n = 0;
  const jira = {
    baseUrl: async () => 'https://site.example',
    isAdmin: async () => true,
    myself: async () => people.sam,
    user: async (id) => ({ ...people[id] }),
    listProjects: async () => [{ key: 'PAY', id: '10204', name: 'Payments', type: 'software', leadId: 'sam' }, { key: 'OPS', id: '10300', name: 'Ops', type: 'software', leadId: 'ala' }, { key: 'ITS', id: '10500', name: 'IT support', type: 'service_desk', leadId: 'sam' }],
    project: async (key) => ({ key, lead: { accountId: key === 'PAY' ? 'sam' : 'ala' } }),
    projectRoles: async () => Object.values(state.roles).map((r) => ({ id: r.id, name: r.name, actors: [...r.users.map((u) => ({ type: 'user', accountId: u })), ...r.groups.map((g) => ({ type: 'group', ...g }))] })),
    browseGrants: async (key) => ({ scheme: 'Default', grants: state.grants[key] || [{ type: 'projectRole' }] }),
    groupMembers: async (gid) => (state.groups[gid] || []).map((id) => people[id]),
    groupNames: async () => ({}),
    defaultGroups: async () => [],
    lastActivity: async (key, id) => (key === 'PAY' ? state.activity[id] ?? null : null),
    removeRoleUser: async (key, roleId, id) => { state.roles[roleId].users = state.roles[roleId].users.filter((u) => u !== id); calls.removed.push([key, roleId, id]); return 'reviewer'; },
    createIssue: async (x) => { const key = `ITS-${100 + calls.issues.length}`; calls.issues.push({ ...x, key }); return { key }; },
    comment: async (k, body) => calls.comments.push([k, body]),
    issueStatus: async () => ({ category: 'indeterminate' }),
    transitionToDone: async () => true,
  };
  const confluence = {
    listSpaces: async () => [],
    publishPage: async ({ title, pageId }) => {
      if (!pageId && state.pageTitles.has(title)) { const e = new Error('title exists'); e.status = 400; throw e; }
      state.pageTitles.add(title); calls.pages.push(title); return { id: pageId || `p${calls.pages.length}`, url: `https://site.example/wiki/p${calls.pages.length}` };
    },
  };
  const graph = {
    resourceAri: ({ cloudId, kind, projectId }) => `ari:cloud:jira:${cloudId}:project/${projectId}`,
    teamsFor: async (ari) => (ari.endsWith('/10204') ? [{ id: 'ari:cloud:identity::team/t1', name: 'Team Vault' }] : []),
    members: async () => [{ accountId: 'ala', name: 'Alana Grant' }, { accountId: 'max', name: 'Max Taylor' }, { accountId: 'max2', name: 'Max Power' }, { accountId: 'ext', name: 'Not here' }],
  };
  const d = {
    store: { get: async (k) => (kv.has(k) ? structuredClone(kv.get(k)) : null), set: async (k, v) => { kv.set(k, structuredClone(v)); }, del: async (k) => kv.delete(k) },
    jira, confluence, graph, cloudId: 'cloud-1', appPath: 'app/env',
    now: () => clock, newId: () => `id${String(++n).padStart(4, '0')}`,
  };
  return { d, calls, state, setClock: (t) => { clock = t; } };
}

async function openPay(w, input = {}) {
  const { id } = await svc.createCampaign(w.d, { name: 'Q4 2026 access review', dueDate: '2026-12-15', projects: ['PAY'], trackingProjectKey: 'ITS', reportSpaceKey: 'SEC', ...input }, 'sam');
  await svc.snapshotResource(w.d, { campaignId: id, resourceId: 'J-PAY' }, 'sam');
  return id;
}

describe('service: campaign lifecycle', () => {
  let w;
  beforeEach(() => { w = world(); });

  it('snapshots access with paths and flags, routes to the project lead and files the review task', async () => {
    const id = await openPay(w);
    const rv = await svc.getReview(w.d, { campaignId: id, resourceId: 'J-PAY' }, 'sam');
    expect(rv.resource.reviewerName).toBe('Sam Rivera');
    expect(rv.canDecide).toBe(true);
    const by = Object.fromEntries(rv.items.map((i) => [i.displayName, i]));
    expect(by['Kevin Campbell'].pathLabels).toEqual(['Group "contractors" in project role "Member"']);
    expect(by['Max Taylor'].suggestion.action).toBe('revoke'); // never active here
    expect(by['Ada Isadora'].suggestion).toEqual({ action: 'revoke', why: 'No activity here in over 90 days.' });
    expect(by['Alana Grant'].suggestion.action).toBe('keep');
    expect(w.calls.issues[0]).toMatchObject({ projectKey: 'ITS', assigneeId: 'sam' });
    const boot = await svc.bootstrap(w.d, 'sam');
    expect(boot.mine.map((m) => m.key)).toEqual(['PAY']);
  });

  it('only the reviewer decides; a revoke needs a reason', async () => {
    const id = await openPay(w);
    await expect(svc.decide(w.d, { campaignId: id, resourceId: 'J-PAY', accountIds: ['max'], action: 'revoke', reason: 'x' }, 'ala')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(svc.decide(w.d, { campaignId: id, resourceId: 'J-PAY', accountIds: ['max'], action: 'revoke', reason: '' }, 'sam')).rejects.toThrow(/why/);
  });

  it('direct access is removed through the API; group access becomes one admin work item without raw account ids', async () => {
    const id = await openPay(w);
    const a = await svc.decide(w.d, { campaignId: id, resourceId: 'J-PAY', accountIds: ['max'], action: 'revoke', reason: 'Moved to Sales' }, 'sam');
    expect(a.results).toEqual([{ accountId: 'max', status: 'done' }]);
    expect(w.calls.removed).toEqual([['PAY', '10', 'max']]);
    const b = await svc.decide(w.d, { campaignId: id, resourceId: 'J-PAY', accountIds: ['kev'], action: 'revoke', reason: 'Contract ended' }, 'sam');
    expect(b.results[0].status).toBe('ticketed');
    const ticket = w.calls.issues.at(-1);
    expect(ticket.summary).toBe('Revoke access: Kevin Campbell from PAY (Q4 2026 access review)');
    const json = JSON.stringify(ticket.description);
    expect(json).not.toMatch(/\(kev\)/);
    expect(json.match(/"type":"mention"/g)).toHaveLength(1); // owner and reviewer are the same person: one mention
    expect(json).toContain('you revoked the access of Kevin Campbell');
  });

  it('verification re-reads access and marks a removed person as verified gone', async () => {
    const id = await openPay(w);
    await svc.decide(w.d, { campaignId: id, resourceId: 'J-PAY', accountIds: ['max'], action: 'revoke', reason: 'Moved to Sales' }, 'sam');
    expect(await svc.verifyRevocations(w.d, { campaignId: id, resourceId: 'J-PAY' }, 'sam')).toEqual({ checked: 1, verified: 1 });
    const rv = await svc.getReview(w.d, { campaignId: id, resourceId: 'J-PAY' }, 'sam');
    expect(rv.items.find((i) => i.accountId === 'max').revocation.verifiedAt).toBe(T0);
  });

  it('sign-off needs every decision, then closes the task; the report has a clean title and readable timing', async () => {
    const id = await openPay(w);
    await expect(svc.signOff(w.d, { campaignId: id, resourceId: 'J-PAY' }, 'sam')).rejects.toThrow(/still need/);
    await svc.decide(w.d, { campaignId: id, resourceId: 'J-PAY', accountIds: ['ala', 'max2', 'ada', 'kev'], action: 'certify' }, 'sam');
    await svc.decide(w.d, { campaignId: id, resourceId: 'J-PAY', accountIds: ['max'], action: 'revoke', reason: 'Moved to Sales' }, 'sam');
    w.setClock('2026-11-20T15:00:00.000Z');
    expect((await svc.signOff(w.d, { campaignId: id, resourceId: 'J-PAY' }, 'sam')).status).toBe('signed-off');
    await expect(svc.decide(w.d, { campaignId: id, resourceId: 'J-PAY', accountIds: ['ala'], action: 'revoke', reason: 'late change' }, 'sam')).rejects.toMatchObject({ code: 'LOCKED' });
    await svc.publishReport(w.d, { campaignId: id }, 'sam');
    expect(w.calls.pages).toEqual(['Access review evidence: Q4 2026 access review']);
    // Same name again in the same space: Confluence refuses the title, the opening date tells them apart.
    const id2 = await openPay(w);
    await svc.publishReport(w.d, { campaignId: id2 }, 'sam');
    expect(w.calls.pages[1]).toBe('Access review evidence: Q4 2026 access review (opened 2026-11-20)');
    const c = await svc.getCampaign(w.d, { id });
    expect(c.close.ok).toBe(true);
  });
});

describe('service: Rovo actions', () => {
  let w;
  beforeEach(() => { w = world(); });

  it('revokes by name for the assigned reviewer and reports the verified result', async () => {
    const id = await openPay(w);
    const out = await svc.revokeAccess(w.d, { resource: 'pay', person: 'Max Taylor', reason: 'No Payments work since June' }, 'sam');
    expect(out).toMatchObject({ person: 'Max Taylor', resource: 'PAY Payments', result: 'Access removed by Recertify and verified gone.', adminWorkItem: null });
    expect(out.review).toBe(`https://site.example/jira/apps/app/env/review/${id}/J-PAY`);
    const rv = await svc.getReview(w.d, { campaignId: id, resourceId: 'J-PAY' }, 'sam');
    expect(rv.items.find((i) => i.accountId === 'max').decision).toMatchObject({ action: 'revoke', by: 'sam', reason: 'No Payments work since June' });
  });

  it('refuses ambiguous names, unknown people, other reviewers and anonymous calls', async () => {
    await openPay(w);
    await expect(svc.revokeAccess(w.d, { resource: 'PAY', person: 'Max', reason: 'gone' }, 'sam')).rejects.toThrow(/Max Power, Max Taylor/);
    await expect(svc.revokeAccess(w.d, { resource: 'PAY', person: 'Nobody', reason: 'gone' }, 'sam')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(svc.revokeAccess(w.d, { resource: 'PAY', person: 'Max Taylor', reason: 'gone' }, 'ala')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(svc.revokeAccess(w.d, { resource: 'PAY', person: 'Max Taylor', reason: 'gone' }, null)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(svc.revokeAccess(w.d, { resource: 'NOPE', person: 'Max Taylor', reason: 'gone' }, 'sam')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('a group-based revocation from Rovo points to the admin work item', async () => {
    await openPay(w);
    const out = await svc.revokeAccess(w.d, { resource: 'PAY', person: 'kevin campbell', reason: 'Contract ended' }, 'sam');
    expect(out.adminWorkItem).toBe('https://site.example/browse/ITS-101');
    expect(out.result).toMatch(/opened ITS-101 for an admin/);
  });

  it('suggests reviewers from the team linked in Teamwork Graph: active members with access, admins first', async () => {
    await openPay(w);
    const s = await svc.suggestReviewer(w.d, { resource: 'PAY' });
    expect(s.teams).toEqual([{ name: 'Team Vault', members: 4, url: 'https://site.example/people/team/t1' }]);
    expect(s.currentReviewer).toMatchObject({ name: 'Sam Rivera', inOwningTeam: false });
    expect(s.candidates.map((c) => c.name)).toEqual(['Alana Grant', 'Max Power']); // Max Taylor never active here, "Not here" has no access
    expect(s.candidates[0].why).toBe('Team Vault member, administers this resource, active here yesterday');
  });

  it('says so when no team is linked or the graph fails', async () => {
    await svc.createCampaign(w.d, { name: 'Ops review', dueDate: '2026-12-15', projects: ['OPS'], trackingProjectKey: 'ITS' }, 'sam').then(({ id }) => svc.snapshotResource(w.d, { campaignId: id, resourceId: 'J-OPS' }, 'sam'));
    expect((await svc.suggestReviewer(w.d, { resource: 'OPS' })).note).toMatch(/No team is linked to OPS/);
    w.d.graph.teamsFor = async () => { throw new Error('preview off'); };
    expect((await svc.suggestReviewer(w.d, { resource: 'OPS' })).note).toMatch(/did not answer/);
  });
  it('no verdict on an empty team when the member list does not come back', async () => {
    await openPay(w);
    w.d.graph.members = async () => { throw new Error('not permitted'); };
    const s = await svc.suggestReviewer(w.d, { resource: 'PAY' });
    expect(s.recommendation).toBeUndefined();
    expect(s.note).toMatch(/did not answer/);
  });
});

describe('service: broad grants', () => {
  it('"any logged-in user" is a first-class finding: review banner data, one admin ticket with steps, Rovo and evidence say the same', async () => {
    const w = world();
    w.state.grants.PAY = [{ type: 'projectRole' }, { type: 'applicationRole' }];
    const id = await openPay(w);
    const rv = await svc.getReview(w.d, { campaignId: id, resourceId: 'J-PAY' }, 'sam');
    expect(rv.resource.findings).toHaveLength(1);
    const f = rv.resource.findings[0];
    expect(f).toMatchObject({ code: 'open-to-product', severity: 'high', title: 'Everyone with Jira access can open this project' });
    // Rovo returns the same title and text as the banner.
    const who = await svc.whoHasAccess(w.d, { resource: 'pay' });
    expect(who.broadGrants).toEqual([{ severity: 'high', finding: f.title, detail: f.text, adminWorkItem: null }]);
    // Only the reviewer or an admin files it; it becomes one admin work item, idempotent.
    w.d.jira.isAdmin = async () => false;
    await expect(svc.fileFinding(w.d, { campaignId: id, resourceId: 'J-PAY', code: 'open-to-product' }, 'max')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const filed = await svc.fileFinding(w.d, { campaignId: id, resourceId: 'J-PAY', code: 'open-to-product' }, 'sam');
    expect(filed.issueKey).toBe('ITS-101');
    expect((await svc.fileFinding(w.d, { campaignId: id, resourceId: 'J-PAY', code: 'open-to-product' }, 'sam')).issueKey).toBe('ITS-101');
    expect(w.calls.issues).toHaveLength(2); // review task + this one
    const t = w.calls.issues[1];
    expect(t.summary).toBe('Narrow access: PAY Payments, Everyone with Jira access (Q4 2026 access review)');
    const body = JSON.stringify(t.description);
    expect(body).toMatch(/Permission schemes > \\"Default\\"/);
    expect(body).toMatch(/delete the grant \\"Any logged in user\\"/);
    expect(body).not.toMatch(/"text":"[^"]*\b(sam|max)\b/); // names, not account ids, in the text
    expect((await svc.whoHasAccess(w.d, { resource: 'PAY' })).broadGrants[0].adminWorkItem).toBe('https://site.example/browse/ITS-101');
    expect((await svc.campaignStatus(w.d)).campaigns[0].resources[0].broadGrants).toEqual(['Everyone with Jira access can open this project (admin work item ITS-101)']);
    // Evidence: a "Broad grants" section with the work item.
    let html = '';
    w.d.confluence.publishPage = async ({ html: h }) => { html = h; return { id: 'p1', url: 'https://site.example/wiki/p1' }; };
    await svc.publishReport(w.d, { campaignId: id }, 'sam');
    expect(html).toMatch(/<h2>Broad grants<\/h2>.*Everyone with Jira access can open this project.*ITS-101/s);
  });
  it('the same grant on two projects is one finding: one admin ticket (Medium/High, not the project default) for both, one evidence row', async () => {
    const w = world();
    w.state.grants.PAY = [{ type: 'applicationRole' }];
    w.state.grants.OPS = [{ type: 'applicationRole' }];
    const { id } = await svc.createCampaign(w.d, { name: 'Q4 2026 access review', dueDate: '2026-12-15', projects: ['PAY', 'OPS'], trackingProjectKey: 'ITS', reportSpaceKey: 'SEC' }, 'sam');
    for (const rid of ['J-PAY', 'J-OPS']) await svc.snapshotResource(w.d, { campaignId: id, resourceId: rid }, 'sam');
    const rv = await svc.getReview(w.d, { campaignId: id, resourceId: 'J-PAY' }, 'sam');
    expect(rv.resource.findings[0].alsoOn).toEqual(['OPS']);
    const filed = await svc.fileFinding(w.d, { campaignId: id, resourceId: 'J-PAY', code: 'open-to-product' }, 'sam');
    expect(filed.alsoOn).toEqual(['OPS']);
    const t = w.calls.issues.at(-1);
    expect(t.summary).toBe('Narrow access: PAY, OPS, Everyone with Jira access (Q4 2026 access review)');
    expect(t.priority).toBe('High');
    expect((await svc.getReview(w.d, { campaignId: id, resourceId: 'J-OPS' }, 'sam')).resource.findings[0].issueKey).toBe(filed.issueKey);
    const c = await svc.getCampaign(w.d, { id });
    expect(c.findings).toHaveLength(1);
    expect(c.findings[0]).toMatchObject({ title: 'Everyone with Jira access can open these projects', issueKeys: [filed.issueKey] });
    let html = '';
    w.d.confluence.publishPage = async ({ html: h }) => { html = h; return { id: 'p1', url: 'https://site.example/wiki/p1' }; };
    await svc.publishReport(w.d, { campaignId: id }, 'sam');
    expect(html.match(/can open these projects/g)).toHaveLength(1);
    expect(html).toContain('1 broad grant');
  });
});

describe('service: Teamwork Graph verdict', () => {
  it('keeps a reviewer who is already in the owning team, and says the same thing on screen and in Rovo', async () => {
    const w = world();
    w.d.graph.members = async () => [{ accountId: 'sam', name: 'Sam Rivera' }, { accountId: 'ala', name: 'Alana Grant' }, { accountId: 'bot', name: 'config-fy26-bot' }];
    w.state.roles[10].users.push('bot');
    w.state.activity.bot = '2026-11-17T00:00:00.000Z';
    await openPay(w);
    const s = await svc.suggestReviewer(w.d, { resource: 'PAY' });
    expect(s.currentReviewer.inOwningTeam).toBe(true);
    expect(s.recommendation).toEqual({ change: false, text: 'Keep Sam Rivera: already a member of Team Vault, the team that owns PAY.' });
    expect(s.candidates.map((c) => c.name)).toEqual(['Alana Grant']); // the bot is never a candidate
  });
  it('proposes a change only when the reviewer is outside the team', async () => {
    const w = world();
    await openPay(w);
    const s = await svc.suggestReviewer(w.d, { resource: 'PAY' });
    expect(s.recommendation).toMatchObject({ change: true, accountId: 'ala', name: 'Alana Grant' });
    expect(s.recommendation.text).toMatch(/^Sam Rivera is not in Team Vault\. Hand the review to Alana Grant/);
  });
});

describe('service: demo data', () => {
  it('a bot lead never reviews, empty projects are skipped, last quarter has one verified revocation per resource', async () => {
    const w = world();
    // OPS is led by a bot and has Alana as admin; EMPTY has only the add-ons role.
    w.d.jira.listProjects = async () => [{ key: 'PAY', id: '10204', name: 'Payments', type: 'software', leadId: 'sam' }, { key: 'OPS', id: '10300', name: 'Ops', type: 'software', leadId: 'bot' }, { key: 'EMPTY', id: '10400', name: 'Design', type: 'software', leadId: 'jo' }, { key: 'ITS', id: '10500', name: 'IT support', type: 'service_desk', leadId: 'sam' }];
    w.d.jira.project = async (key) => ({ key, lead: { accountId: { PAY: 'sam', OPS: 'bot', EMPTY: 'jo' }[key] } });
    const roles = w.d.jira.projectRoles;
    w.d.jira.projectRoles = async (key) => (key === 'EMPTY' ? [{ id: '3', name: 'atlassian-addons-project-access', actors: [{ type: 'user', accountId: 'bot' }] }, { id: '4', name: 'Member', actors: [{ type: 'group', groupId: 'g-empty', groupName: 'design' }] }]
      : key === 'OPS' ? [{ id: '20', name: 'Administrators', actors: [{ type: 'user', accountId: 'ala' }] }, { id: '21', name: 'Member', actors: [{ type: 'user', accountId: 'jo' }, { type: 'user', accountId: 'bot' }] }] : roles(key));
    const { id, resourceIds } = await svc.demoStart(w.d, {}, 'sam');
    expect(resourceIds).toEqual(['J-PAY', 'J-OPS']); // EMPTY scored 0 real people
    for (const rid of resourceIds) await svc.snapshotResource(w.d, { campaignId: id, resourceId: rid }, 'sam');
    const ops = await svc.getReview(w.d, { campaignId: id, resourceId: 'J-OPS' }, 'sam');
    expect(ops.resource).toMatchObject({ reviewerName: 'Alana Grant', reviewerSource: 'project-admin (project lead is a bot or app account)' });
    const { id: q3 } = await svc.demoHistory(w.d, { campaignId: id }, 'sam');
    const camp = await svc.getCampaign(w.d, { id: q3 });
    for (const r of camp.resources) {
      expect(r.counts.revoked).toBe(1);
      const rv = await svc.getReview(w.d, { campaignId: q3, resourceId: r.id }, 'sam');
      const gone = rv.items.find((i) => i.decision.action === 'revoke');
      expect(gone.revocation).toMatchObject({ status: 'done' });
      expect(gone.revocation.verifiedAt).toBeTruthy();
      expect(gone.displayName).not.toMatch(/bot/);
      // Not in today's snapshot: consistent with "removed and verified gone", and not "back after a revocation".
      const now = await svc.getReview(w.d, { campaignId: id, resourceId: r.id }, 'sam');
      expect(now.items.some((i) => i.accountId === gone.accountId)).toBe(false);
      expect(now.items.some((i) => i.flags.includes('regranted'))).toBe(false);
    }
    expect(camp.log.find((e) => e.what === 'campaign closed')).toBeTruthy();
  });

  it('with a single resource, last quarter\'s revoked person is back today and flagged so', async () => {
    const w = world();
    const { id } = await svc.createCampaign(w.d, { name: 'Q4 2026 access review', dueDate: '2026-12-15', projects: ['PAY'], trackingProjectKey: 'ITS' }, 'sam');
    const c = await w.d.store.get(`campaign:${id}`);
    await w.d.store.set(`campaign:${id}`, { ...c, demo: true });
    await svc.snapshotResource(w.d, { campaignId: id, resourceId: 'J-PAY' }, 'sam');
    const { id: q3 } = await svc.demoHistory(w.d, { campaignId: id }, 'sam');
    const old = await svc.getReview(w.d, { campaignId: q3, resourceId: 'J-PAY' }, 'sam');
    const gone = old.items.find((i) => i.decision.action === 'revoke');
    expect(gone).toBeTruthy();
    const now = await svc.getReview(w.d, { campaignId: id, resourceId: 'J-PAY' }, 'sam');
    const back = now.items.find((i) => i.accountId === gone.accountId);
    expect(back.flags).toContain('regranted');
    expect(back.suggestion.why).toBe('Access was revoked last time and is back.');
  });

  it('drops a resource that turned out empty after its snapshot', async () => {
    const w = world();
    const { id } = await svc.createCampaign(w.d, { name: 'Q4 2026 access review', dueDate: '2026-12-15', projects: ['PAY', 'OPS'], trackingProjectKey: 'ITS' }, 'sam');
    const c = await w.d.store.get(`campaign:${id}`);
    await w.d.store.set(`campaign:${id}`, { ...c, demo: true });
    const roles = w.d.jira.projectRoles;
    w.d.jira.projectRoles = async (key) => (key === 'OPS' ? [] : roles(key));
    for (const rid of ['J-PAY', 'J-OPS']) await svc.snapshotResource(w.d, { campaignId: id, resourceId: rid }, 'sam');
    await svc.demoHistory(w.d, { campaignId: id }, 'sam');
    expect((await svc.getCampaign(w.d, { id })).resources.map((r) => r.key)).toEqual(['PAY']);
  });


  it('opens a backdated review of the site, then adds last quarter closed, with "new since last review"', async () => {
    const w = world();
    const { id, resourceIds } = await svc.demoStart(w.d, {}, 'sam');
    expect(resourceIds).toEqual(['J-PAY', 'J-OPS']);
    for (const rid of resourceIds) await svc.snapshotResource(w.d, { campaignId: id, resourceId: rid }, 'sam');
    const { id: q3 } = await svc.demoHistory(w.d, { campaignId: id }, 'sam');
    const boot = await svc.bootstrap(w.d, 'sam');
    expect(boot.campaigns.map((c) => [c.name, c.status, c.demo])).toEqual([['Q4 2026 access review', 'open', true], ['Q3 2026 access review', 'closed', true]]);
    expect(boot.campaigns[0].createdAt).toBe('2026-11-12T09:00:00.000Z');
    const pay = await svc.getReview(w.d, { campaignId: id, resourceId: 'J-PAY' }, 'sam');
    expect(pay.items.filter((i) => i.flags.includes('new-since-last')).map((i) => i.displayName)).toEqual(['Kevin Campbell']);
    expect(pay.items.find((i) => i.accountId === 'kev').suggestion.action).toBe('review');
    expect(boot.mine.find((m) => m.key === 'PAY').counts.newSince).toBe(1);
    const old = await svc.getReview(w.d, { campaignId: q3, resourceId: 'J-PAY' }, 'sam');
    expect(old.resource.status).toBe('signed-off');
    expect(old.items.filter((i) => i.decision?.action === 'revoke')).toHaveLength(1); // one verified revocation, the rest kept
    expect(old.items.filter((i) => i.decision?.action === 'certify').every((i) => !i.flags.includes('stale'))).toBe(true);
    // Loading again replaces the demo instead of stacking it.
    await svc.demoStart(w.d, {}, 'sam');
    expect((await svc.bootstrap(w.d, 'sam')).campaigns).toHaveLength(1);
  });

  it('last quarter\'s broad grants were sent to an admin in one work item, so the closed review is complete', async () => {
    const w = world();
    w.state.grants.PAY = [{ type: 'applicationRole' }];
    w.state.grants.OPS = [{ type: 'applicationRole' }];
    const { id, resourceIds } = await svc.demoStart(w.d, {}, 'sam');
    for (const rid of resourceIds) await svc.snapshotResource(w.d, { campaignId: id, resourceId: rid }, 'sam');
    const before = w.calls.issues.length;
    const { id: q3 } = await svc.demoHistory(w.d, { campaignId: id }, 'sam');
    expect(w.calls.issues.length).toBe(before + 1);
    const key = w.calls.issues.at(-1).key;
    const camp = await svc.getCampaign(w.d, { id: q3 });
    expect(camp.findings).toHaveLength(1);
    expect(camp.findings[0].issueKeys).toEqual([key]);
    // This quarter still reports the grant, not filed yet.
    expect((await svc.getCampaign(w.d, { id })).findings[0].issueKeys).toEqual([]);
  });

  it('a closed review with a grant still on the site says "carried over" with the ticket state, on screen, in Rovo and in the evidence', async () => {
    const w = world();
    w.state.grants.PAY = [{ type: 'applicationRole' }];
    w.state.grants.OPS = [{ type: 'applicationRole' }];
    const done = [];
    w.d.jira.transitionToDone = async (k) => { done.push(k); return true; };
    w.d.jira.issueStatus = async () => ({ category: 'new', name: 'To Do' });
    const pages = [];
    w.d.confluence.publishPage = async ({ title, html }) => { pages.push({ title, html }); return { id: `p${pages.length}`, url: `https://site.example/wiki/p${pages.length}` }; };
    const { id, resourceIds } = await svc.demoStart(w.d, {}, 'sam');
    for (const rid of resourceIds) await svc.snapshotResource(w.d, { campaignId: id, resourceId: rid }, 'sam');
    const { id: q3 } = await svc.demoHistory(w.d, { campaignId: id }, 'sam');
    const key = w.calls.issues.at(-1).key;
    expect(done).not.toContain(key); // the grant is still there: its ticket is not closed for show
    const camp = await svc.getCampaign(w.d, { id: q3 });
    expect(camp.findings[0].followUp).toMatchObject({ open: true, carriedTo: 'Q4 2026 access review', text: `${key}: To Do, carried over to Q4 2026 access review` });
    const rv = await svc.getReview(w.d, { campaignId: q3, resourceId: 'J-PAY' }, 'sam');
    expect(rv.resource.findings[0].followUp.text).toBe(`${key}: To Do, carried over to Q4 2026 access review`);
    expect((await svc.campaignStatus(w.d)).campaigns[1].resources[0].broadGrants[0]).toMatch(/carried over to Q4 2026 access review/);
    await svc.publishReport(w.d, { campaignId: q3, spaceKey: 'SEC' }, 'sam');
    const q3page = pages.find((p) => /Q3 2026/.test(p.title)).html;
    expect(q3page.startsWith('<ac:structured-macro ac:name="note">')).toBe(true);
    expect(q3page).toContain('1 finding carried over to Q4 2026 access review');
    // This quarter's ticket for the same grant says where it comes from.
    await svc.fileFinding(w.d, { campaignId: id, resourceId: 'J-PAY', code: 'open-to-product' }, 'sam');
    expect(JSON.stringify(w.calls.issues.at(-1).description)).toContain(`Carried over from ${key} (Q3 2026 access review)`);
  });

  it('last quarter kept flagged people for a reason that answers the flag, not a rubber stamp', async () => {
    const w = world();
    const { id, resourceIds } = await svc.demoStart(w.d, {}, 'sam');
    for (const rid of resourceIds) await svc.snapshotResource(w.d, { campaignId: id, resourceId: rid }, 'sam');
    const { id: q3 } = await svc.demoHistory(w.d, { campaignId: id }, 'sam');
    for (const rid of resourceIds) {
      const rv = await svc.getReview(w.d, { campaignId: q3, resourceId: rid }, 'sam');
      for (const i of rv.items.filter((x) => x.decision.action === 'certify' && x.flags.length)) expect(i.decision.reason).not.toBe('Still needs access for their job');
    }
    expect(svc.demoKeepReason(['admin'], { kind: 'jira-project' }, true)).toBe('Reviewer and project admin: owns the project configuration');
    expect(svc.demoKeepReason(['guest'], { kind: 'confluence-space' })).toMatch(/^External partner/);
    expect(svc.demoKeepReason([], { kind: 'jira-project' })).toBe('Still needs access for their job');
  });

  it('last quarter tells one story per person: a revoked person moved to another resource of the review, never a reviewer, never twice; one kept flag per resource', async () => {
    const w = world();
    const roles = w.d.jira.projectRoles;
    w.d.jira.projectRoles = async (key) => (key === 'OPS' ? [{ id: '20', name: 'Administrators', actors: [{ type: 'user', accountId: 'ala' }] }, { id: '21', name: 'Member', actors: [{ type: 'user', accountId: 'jo' }, { type: 'user', accountId: 'max' }] }] : roles(key));
    people.bb = { accountId: 'bb', displayName: 'OneAtlassian Bitbucket', accountType: 'atlassian', active: true, groups: [], applicationRoles: ['jira-software'] };
    w.state.roles[11].users.push('bb', 'max2');
    try {
      const { id, resourceIds } = await svc.demoStart(w.d, {}, 'sam');
      for (const rid of resourceIds) await svc.snapshotResource(w.d, { campaignId: id, resourceId: rid }, 'sam');
      const { id: q3 } = await svc.demoHistory(w.d, { campaignId: id }, 'sam');
      const revoked = [];
      for (const rid of resourceIds) {
        const rv = await svc.getReview(w.d, { campaignId: q3, resourceId: rid }, 'sam');
        const gone = rv.items.filter((i) => i.decision.action === 'revoke');
        expect(gone).toHaveLength(1);
        revoked.push(gone[0]);
        expect(['sam', 'ala', 'bb']).not.toContain(gone[0].accountId);
        expect(gone[0].decision.reason).toMatch(/^Moved to (Ops|Payments) in July, no work in (Payments|Ops) since$/);
        expect(gone[0].decision.reason).not.toContain(`Moved to ${rv.resource.name}`);
        expect(rv.items.filter((i) => i.decision.action === 'certify' && i.flags.length).length).toBeLessThanOrEqual(1);
      }
      expect(new Set(revoked.map((i) => i.accountId)).size).toBe(revoked.length);
    } finally { delete people.bb; }
  });

  it('never files the demo\'s admin work items in a service project', async () => {
    const w = world();
    await w.d.store.set('settings', { trackingProjectKey: 'ITS', reportSpaceKey: null });
    const { id } = await svc.demoStart(w.d, {}, 'sam');
    expect((await w.d.store.get(`campaign:${id}`)).trackingProjectKey).toBe('PAY');
  });

  it('the project saved for admin work items gets the tickets and is not reviewed; saving settings keeps the evidence page ids', async () => {
    const w = world();
    await w.d.store.set('settings', { trackingProjectKey: null, reportSpaceKey: null, demoPages: { 'SEC:x': '1' } });
    await svc.saveSettings(w.d, { trackingProjectKey: 'OPS', reportSpaceKey: 'SEC' });
    expect((await svc.getSettings(w.d)).demoPages).toEqual({ 'SEC:x': '1' });
    const { id, resourceIds } = await svc.demoStart(w.d, {}, 'sam');
    expect(resourceIds).toEqual(['J-PAY']);
    expect((await w.d.store.get(`campaign:${id}`)).trackingProjectKey).toBe('OPS');
  });

  it('replaces a saved tracking project that no longer exists', async () => {
    const w = world();
    await w.d.store.set('settings', { trackingProjectKey: 'GONE', reportSpaceKey: null });
    const { id } = await svc.demoStart(w.d, {}, 'sam');
    expect((await w.d.store.get(`campaign:${id}`)).trackingProjectKey).toBe('PAY');
    expect((await svc.getSettings(w.d)).trackingProjectKey).toBe('PAY');
    await expect(svc.createCampaign(w.d, { name: 'X review', dueDate: '2026-12-15', projects: ['PAY'], trackingProjectKey: 'GONE' }, 'sam')).rejects.toThrow(/GONE .* no longer exists/);
  });

  it('is for admins only', async () => {
    const w = world();
    w.d.jira.isAdmin = async () => false;
    await expect(svc.demoStart(w.d, {}, 'sam')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
