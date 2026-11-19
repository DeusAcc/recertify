import { describe, it, expect } from 'vitest';
import { jiraProjectAccess, confluenceSpaceAccess, isBroadGroup, spaceAdmins, describePath, isAppLike, findingSteps, siteFindings } from '../src/core/snapshot.js';
import { flagItems, isGuest, suggestion, markNewSince, diffSnapshots, decide, decideMany, revocationPlan, revocationStatus, canSignOff, counts, itemStatus, changedRows, ReviewError } from '../src/core/review.js';
import { validateCampaignInput, assignReviewer, noticesDue, progress, canClose, reassign, rankReviewers } from '../src/core/campaign.js';
import { buildReport, reportStorage, reportCsv, duration, findingFollowUp } from '../src/core/report.js';

const u = (id, extra = {}) => ({ accountId: id, displayName: id.toUpperCase(), accountType: 'atlassian', active: true, ...extra });
const ann = u('ann'), bob = u('bob'), cat = u('cat', { active: false }), app = { accountId: 'bot', displayName: 'Slack', accountType: 'app' };
const NOW = '2026-11-17T12:00:00.000Z';

const jiraInput = {
  roles: [
    { id: 10002, name: 'Administrators', actors: [{ type: 'user', user: ann }, { type: 'group', groupId: 'g-admins', groupName: 'site-admins' }] },
    { id: 10019, name: 'Member', actors: [{ type: 'user', user: bob }, { type: 'user', user: cat }, { type: 'user', user: app }] },
    { id: 10003, name: 'atlassian-addons-project-access', actors: [{ type: 'user', user: app }] },
  ],
  grants: [{ type: 'applicationRole' }, { type: 'group', groupId: 'g-all', groupName: 'jira-users-site' }, { type: 'user', user: bob }],
  groupMembers: { 'g-admins': [ann, u('dan')], 'g-all': [u('eve'), app] },
};

describe('snapshot: Jira project', () => {
  const s = jiraProjectAccess(jiraInput);
  it('lists people once with every path, apps excluded', () => {
    expect(s.items.map((i) => i.accountId)).toEqual(['ann', 'bob', 'cat', 'dan', 'eve']);
    expect(s.items.find((i) => i.accountId === 'ann').paths.map((p) => p.type)).toEqual(['role-group', 'role-user']);
    expect(s.items.find((i) => i.accountId === 'bob').paths.map((p) => p.type)).toEqual(['grant-user', 'role-user']);
    expect(s.excludedApps).toBe(1);
  });
  it('skips the add-ons role entirely', () => {
    expect(s.items.some((i) => i.paths.some((p) => p.roleName === 'atlassian-addons-project-access'))).toBe(false);
  });
  it('marks product default groups as broad and keeps deactivated accounts', () => {
    expect(s.items.find((i) => i.accountId === 'eve').paths[0].broad).toBe(true);
    expect(s.items.find((i) => i.accountId === 'dan').paths[0].broad).toBe(false);
    expect(s.items.find((i) => i.accountId === 'cat').active).toBe(false);
  });
  it('reports an application-role grant as a finding instead of listing everyone', () => {
    expect(s.findings.map((f) => f.code)).toEqual(['open-to-product', 'broad-group:jira-users-site']);
  });
  it('broad grants are first-class findings: title, plain text, severity, scheme named, steps for the admin', () => {
    const r = jiraProjectAccess({ ...jiraInput, scheme: 'Default software scheme' });
    const [open, group] = r.findings;
    expect(open).toMatchObject({ severity: 'high', broadGrant: true, title: 'Everyone with Jira access can open this project' });
    expect(open.text).toMatch(/"Default software scheme" grants Browse projects to "Any logged in user"/);
    expect(group).toMatchObject({ severity: 'medium', title: 'Group "jira-users-site" (1 person) can open this project through the permission scheme' });
    expect(group.text).toMatch(/every new Jira user joins automatically/);
    const steps = findingSteps(open, { key: 'PAY', kind: 'jira-project', scheme: 'Default software scheme' });
    expect(steps[0]).toMatch(/Permission schemes > "Default software scheme".*Use a different scheme/);
    expect(steps[1]).toMatch(/delete the grant "Any logged in user"/);
    expect(steps.join(' ')).not.toMatch(/accountId|[0-9a-f]{24}/);
    expect(findingSteps(group, { key: 'PAY', kind: 'jira-project' })[1]).toMatch(/group "jira-users-site"/);
    // A small team group in the scheme is not a finding.
    expect(jiraProjectAccess({ grants: [{ type: 'group', groupId: 'g', groupName: 'payments-team' }], groupMembers: { g: [ann, bob] } }).findings).toEqual([]);
  });
  it('a broad group in a project role is one finding, not a flag on each of its members', () => {
    const big = Array.from({ length: 12 }, (_, n) => u(`p${n}`));
    const r = jiraProjectAccess({ roles: [{ id: 1, name: 'Member', actors: [{ type: 'group', groupId: 'g', groupName: 'jira-users-site' }] }], groupMembers: { g: big } });
    expect(r.findings).toEqual([expect.objectContaining({ code: 'role-group:jira-users-site', severity: 'high', title: 'Group "jira-users-site" (12 people) can open this project through a project role' })]);
    expect(findingSteps(r.findings[0], { key: 'CX', kind: 'jira-project' })[0]).toMatch(/remove group "jira-users-site" from the project role/);
    const flagged = flagItems(r.items, { now: NOW });
    expect(flagged.filter((i) => i.flags.length)).toEqual([]);
    expect(counts(flagged).flagged).toBe(0);
  });
  it('members of a reported broad group are reviewed as the group: no admin or activity flags on every row', () => {
    const big = Array.from({ length: 11 }, (_, n) => u(`p${n}`));
    const r = jiraProjectAccess({ roles: [{ id: 1, name: 'Administrator', actors: [{ type: 'group', groupId: 'g', groupName: 'site-admins' }] }], groupMembers: { g: big } });
    const flagged = flagItems(r.items, { now: NOW, activity: Object.fromEntries(big.map((x) => [x.accountId, null])) });
    expect(counts(flagged).flagged).toBe(0);
    expect(suggestion(flagged[0])).toMatchObject({ action: 'keep', why: expect.stringMatching(/narrow the group/) });
  });
  it('Confluence: no contribution is not flagged for people who are in the space only through groups', () => {
    const perms = [{ id: 1, principal: { type: 'group', id: 'g' }, operation: { key: 'read', targetType: 'space' } }, { id: 2, principal: { type: 'user', id: 'bob' }, operation: { key: 'read', targetType: 'space' } }];
    const s = confluenceSpaceAccess({ permissions: perms, users: { bob }, groups: { g: 'legal-team' }, groupMembers: { g: [ann] } });
    const fl = flagItems(s.items, { now: NOW, activity: { ann: null, bob: null } });
    expect(fl.find((i) => i.accountId === 'ann').flags).toEqual([]);
    expect(fl.find((i) => i.accountId === 'bob').flags).toEqual(['never-active']);
  });
  it('several broad groups on one space are one finding with the groups listed', () => {
    const big = (p) => Array.from({ length: 12 }, (_, n) => u(`${p}${n}`));
    const perms = ['g1', 'g2', 'g3'].map((g, n) => ({ id: n, principal: { type: 'group', id: g }, operation: { key: 'read', targetType: 'space' } }));
    const s = confluenceSpaceAccess({ permissions: perms, groups: { g1: 'confluence-users-x', g2: 'statuspage-users-x', g3: 'site-admins' }, groupMembers: { g1: big('a'), g2: big('b'), g3: big('c') } });
    expect(s.findings).toHaveLength(1);
    expect(s.findings[0]).toMatchObject({ severity: 'high', title: '2 default product groups and 1 other broad group (up to 12 people) can open this space' });
    expect(findingSteps(s.findings[0], { key: 'LEGAL', kind: 'confluence-space' })[0]).toMatch(/remove the groups "confluence-users-x", "site-admins", "statuspage-users-x"/);
    expect(counts(flagItems(s.items, { now: NOW })).flagged).toBe(0);
    // Product admin groups of the site are counted, not named
    const s2 = confluenceSpaceAccess({ permissions: [...perms, { id: 9, principal: { type: 'group', id: 'g4' }, operation: { key: 'read', targetType: 'space' } }], groups: { g1: 'confluence-users-x', g2: 'statuspage-users-x', g3: 'site-admins', g4: 'confluence-admins-x' }, groupMembers: { g1: big('a'), g2: big('b'), g3: big('c'), g4: big('d') } });
    expect(s2.findings[0].title).toBe('2 default product groups, 1 product admin group and 1 other broad group (up to 12 people) can open this space');
    expect(s2.findings[0].text).not.toContain('confluence-admins-x');
    expect(s2.findings[0].text).toContain('"site-admins" (12)');
  });
  it('the same broad grant on several resources is one site-level finding', () => {
    const open = jiraProjectAccess({ grants: [{ type: 'applicationRole' }], scheme: 'S1' }).findings[0];
    const g = siteFindings([
      { id: 'a', key: 'PAY', name: 'Payments', kind: 'jira-project', scheme: 'S1', findings: [{ ...open, issueKey: 'ITS-1' }] },
      { id: 'b', key: 'CX', name: 'Core', kind: 'jira-project', scheme: 'S2', findings: [{ ...open, issueKey: 'ITS-1' }] },
      { id: 'c', key: 'DOC', name: 'Docs', kind: 'confluence-space', findings: [{ code: 'space-anonymous', severity: 'high', title: 'Anyone, even without logging in, can open this space', text: 't' }] },
    ]);
    expect(g).toHaveLength(2);
    expect(g[0]).toMatchObject({ code: 'open-to-product', title: 'Everyone with Jira access can open these projects', issueKeys: ['ITS-1'] });
    expect(g[0].resources.map((x) => `${x.key}:${x.scheme}`)).toEqual(['PAY:S1', 'CX:S2']);
    expect(g[0].text).toMatch(/^Their permission schemes grant Browse projects to "Any logged in user"/);
  });
  it('dedupes the same path seen twice', () => {
    const r = jiraProjectAccess({ roles: [{ id: 1, name: 'R', actors: [{ type: 'user', user: ann }, { type: 'user', user: ann }] }] });
    expect(r.items[0].paths).toHaveLength(1);
  });
  it('broad group by size threshold', () => {
    expect(isBroadGroup('team-x', 9)).toBe(false);
    expect(isBroadGroup('jira-workmanagement-users-se-demo', 0)).toBe(true); // product default group, whatever its size
    expect(isBroadGroup('statuspage-users-se-demo', 0)).toBe(true);
    expect(isBroadGroup('team-x', 10)).toBe(true);
    expect(isBroadGroup('custom', 1, { defaultGroups: ['custom'] })).toBe(true);
    expect(isBroadGroup('confluence-users-acme', 2)).toBe(true);
  });
  it('describes paths in plain words', () => {
    expect(describePath(s.items[0].paths[0])).toBe('Group "site-admins" in project role "Administrators"');
  });
});

describe('snapshot: Confluence space', () => {
  const perms = [
    { id: 1, principal: { type: 'user', id: 'ann' }, operation: { key: 'read', targetType: 'space' } },
    { id: 2, principal: { type: 'user', id: 'ann' }, operation: { key: 'administer', targetType: 'space' } },
    { id: 3, principal: { type: 'user', id: 'bob' }, operation: { key: 'read', targetType: 'space' } },
    { id: 4, principal: { type: 'group', id: 'g1' }, operation: { key: 'read', targetType: 'space' } },
    { id: 5, principal: { type: 'user', id: 'bot' }, operation: { key: 'read', targetType: 'space' } },
    { id: 6, principal: { type: 'role', id: 'ANONYMOUS' }, operation: { key: 'read', targetType: 'space' } },
  ];
  const s = confluenceSpaceAccess({ permissions: perms, users: { ann, bob, bot: app, eve: u('eve') }, groups: { g1: 'confluence-users-site' }, groupMembers: { g1: [bob, u('eve')] },
    roleAssignments: [{ roleId: 'r1', principal: { principalType: 'USER', principalId: 'eve' } }], roleNames: { r1: 'Viewer' } });
  it('groups permission ids per person and spots admins', () => {
    const a = s.items.find((i) => i.accountId === 'ann');
    expect(a.paths[0]).toMatchObject({ type: 'space-user', permissionIds: ['1', '2'], admin: true });
    expect(spaceAdmins(s.items)).toEqual(['ann']);
  });
  it('expands groups, adds space roles and flags anonymous access', () => {
    expect(s.items.map((i) => i.accountId)).toEqual(['ann', 'bob', 'eve']);
    expect(s.items.find((i) => i.accountId === 'eve').paths.map((p) => p.type)).toEqual(['space-group', 'space-role']);
    expect(s.findings.map((f) => f.code)).toEqual(['broad-space-group:confluence-users-site', 'space-anonymous']);
    expect(s.findings[1]).toMatchObject({ severity: 'high', title: 'Anyone, even without logging in, can open this space' });
    expect(findingSteps(s.findings[0], { key: 'EO', kind: 'confluence-space' })[0]).toMatch(/remove group "confluence-users-site"/);
  });
});

describe('flags and suggestions', () => {
  const items = jiraProjectAccess(jiraInput).items;
  const flagged = flagItems(items, {
    now: NOW,
    users: { dan: { guest: true }, eve: { productAccess: false } },
    activity: { ann: '2026-11-01T00:00:00Z', bob: '2026-01-01T00:00:00Z', dan: null },
    previous: [{ accountId: 'ann' }, { accountId: 'cat', decision: { action: 'revoke' }, revocation: { status: 'done' } }],
  });
  const f = (id) => flagged.find((i) => i.accountId === id).flags;
  it('flags deactivated, guest, stale, never-active, no product access, broad-only, admin', () => {
    expect(f('cat')).toContain('inactive');
    expect(f('dan')).toEqual(expect.arrayContaining(['guest', 'never-active', 'new-since-last']));
    expect(f('dan')).not.toContain('admin'); // admin only through group "site-admins": the group's property
    expect(f('ann')).toContain('admin'); // directly in Administrators
    expect(f('bob')).toContain('stale');
    expect(f('eve')).toContain('no-product-access');
    expect(f('eve')).not.toContain('broad-only'); // its broad group is a finding (one banner), not a flag on every member
    expect(f('ann')).not.toContain('new-since-last');
  });
  it('flags access that came back after a revocation', () => {
    expect(f('cat')).toContain('regranted');
  });
  it('activity not looked up is not "never active"', () => {
    expect(f('eve')).not.toContain('never-active');
    expect(flagged.find((i) => i.accountId === 'eve').activityChecked).toBe(false);
  });
  it('suggests revoke for deactivated accounts and keep for active ones', () => {
    expect(suggestion(flagged.find((i) => i.accountId === 'cat')).action).toBe('revoke');
    expect(suggestion({ flags: [] }).action).toBe('keep');
    expect(suggestion({ flags: ['stale'] }).action).toBe('revoke');
  });
  it('suggests revoke for unused access, but only a check when the person is new since the last review', () => {
    expect(suggestion({ flags: ['never-active'] }).action).toBe('revoke');
    expect(suggestion({ flags: ['never-active', 'new-since-last'] }).action).toBe('review');
    expect(suggestion({ flags: ['admin', 'stale'] })).toEqual({ action: 'revoke', why: 'No activity here in over 90 days.' });
    expect(suggestion({ flags: ['new-since-last'] }).action).toBe('review');
  });
  it('marks people missing from the previous review as new, once', () => {
    const out = markNewSince([{ accountId: 'a', flags: [] }, { accountId: 'b', flags: ['new-since-last'] }, { accountId: 'c', flags: ['stale'] }], [{ accountId: 'a' }]);
    expect(out.map((i) => i.flags)).toEqual([[], ['new-since-last'], ['stale', 'new-since-last']]);
    expect(counts(out).newSince).toBe(2);
  });
});

describe('diff between campaigns', () => {
  it('finds added, removed, regranted and revocations that did not stick', () => {
    const prev = [{ accountId: 'a' }, { accountId: 'b', decision: { action: 'revoke' }, revocation: { status: 'done' } }, { accountId: 'c' }];
    const cur = [{ accountId: 'a' }, { accountId: 'b' }, { accountId: 'd' }];
    expect(diffSnapshots(prev, cur)).toEqual({ added: ['d'], removed: ['c'], regranted: ['b'], revokedStillThere: ['b'] });
  });
});

describe('decisions', () => {
  const item = { accountId: 'ann', displayName: 'Ann', paths: [], flags: [] };
  const by = 'rev', at = NOW;
  it('certify without a reason, revoke needs one', () => {
    expect(decide(item, { action: 'certify', by, at }).decision).toEqual({ action: 'certify', by, at, reason: '' });
    expect(() => decide(item, { action: 'revoke', by, at, reason: '' })).toThrow(ReviewError);
    expect(decide(item, { action: 'revoke', by, at, reason: 'Left the team' }).decision.reason).toBe('Left the team');
  });
  it('rejects unknown actions, anonymous reviewers and decisions after sign-off or revocation', () => {
    expect(() => decide(item, { action: 'maybe', by, at })).toThrow(/Unknown/);
    expect(() => decide(item, { action: 'certify', by: null, at })).toThrow(/reviewer/);
    expect(() => decide(item, { action: 'certify', by, at }, { signedOff: true })).toThrow(/signed off/);
    expect(() => decide({ ...item, revocation: { status: 'done' } }, { action: 'certify', by, at })).toThrow(/already ran/);
  });
  it('a failed revocation can be decided again', () => {
    expect(decide({ ...item, revocation: { status: 'failed' } }, { action: 'certify', by, at }).decision.action).toBe('certify');
  });
  it('bulk: changes the selection, skips locked rows, fails fast on a bad decision', () => {
    const items = [item, { ...item, accountId: 'bob', revocation: { status: 'done' } }, { ...item, accountId: 'cat' }];
    const r = decideMany(items, ['ann', 'bob'], { action: 'certify', by, at });
    expect(r.changed).toBe(1);
    expect(r.skipped.map((s) => s.accountId)).toEqual(['bob']);
    expect(r.items[2].decision).toBeUndefined();
    expect(() => decideMany(items, ['ann'], { action: 'revoke', by, at })).toThrow(ReviewError);
  });
});

describe('revocation', () => {
  const res = { key: 'PLAT', id: '10008' };
  const item = jiraProjectAccess(jiraInput).items.find((i) => i.accountId === 'ann');
  it('direct role membership goes through the API, group membership becomes an admin instruction', () => {
    const plan = revocationPlan(item, res);
    expect(plan.map((s) => s.mode)).toEqual(['manual', 'api']);
    expect(plan[1]).toMatchObject({ op: 'jira-remove-role-user', projectKey: 'PLAT', roleId: '10002', accountId: 'ann' });
    expect(plan[0].instruction).toMatch(/group "site-admins"/);
  });
  it('space permissions carry the permission ids to delete', () => {
    const s = confluenceSpaceAccess({ permissions: [{ id: 9, principal: { type: 'user', id: 'bob' }, operation: { key: 'read', targetType: 'space' } }], users: { bob } });
    expect(revocationPlan(s.items[0], { key: 'MD', id: '2064387' })[0]).toMatchObject({ op: 'confluence-remove-space-permissions', permissionIds: ['9'], spaceId: '2064387' });
  });
  it('overall status', () => {
    expect(revocationStatus([{ ok: true, mode: 'api' }])).toBe('done');
    expect(revocationStatus([{ ok: true, mode: 'api' }, { ok: true, mode: 'manual' }])).toBe('ticketed');
    expect(revocationStatus([{ ok: true, mode: 'api' }, { ok: false, mode: 'manual' }])).toBe('partial');
    expect(revocationStatus([{ ok: false, mode: 'api' }])).toBe('failed');
    expect(revocationStatus([])).toBe('failed');
  });
  it('item status follows decision and revocation', () => {
    expect(itemStatus({})).toBe('pending');
    expect(itemStatus({ decision: { action: 'certify' } })).toBe('certified');
    expect(itemStatus({ decision: { action: 'revoke' } })).toBe('revoke-pending');
    expect(itemStatus({ decision: { action: 'revoke' }, revocation: { status: 'ticketed' } })).toBe('revoke-ticketed');
  });
  it('sign-off only when every row is decided', () => {
    expect(canSignOff([{ decision: {} }, {}])).toEqual({ ok: false, pending: 1 });
    expect(canSignOff([{ decision: {} }]).ok).toBe(true);
  });
});

describe('campaign', () => {
  it('validates input', () => {
    expect(() => validateCampaignInput({ name: 'Q4', projects: ['A'], dueDate: '2026-12-01' }, NOW)).toThrow(/name/);
    expect(() => validateCampaignInput({ name: 'Q4 review', dueDate: '2026-12-01' }, NOW)).toThrow(/at least one/);
    expect(() => validateCampaignInput({ name: 'Q4 review', projects: ['A'], dueDate: '2026-11-01' }, NOW)).toThrow(/past/);
    expect(() => validateCampaignInput({ name: 'Q4 review', projects: ['A'] }, NOW)).toThrow(/due date/);
    const ok = validateCampaignInput({ name: ' Q4 review ', projects: ['A', 'A'], spaces: ['MD'], dueDate: '2026-12-01', trackingProjectKey: 'SECOPS' }, NOW);
    expect(ok).toMatchObject({ name: 'Q4 review', projects: ['A'], spaces: ['MD'], dueAt: '2026-12-01T23:59:59.000Z', trackingProjectKey: 'SECOPS' });
  });
  it('assigns the project lead, the space admin, or the owner with the reason', () => {
    expect(assignReviewer({ kind: 'jira-project' }, { lead: ann, owner: 'own' })).toEqual({ reviewerId: 'ann', reviewerSource: 'project-lead' });
    expect(assignReviewer({ kind: 'jira-project' }, { lead: cat, owner: 'own' }).reviewerSource).toMatch(/deactivated/);
    expect(assignReviewer({ kind: 'jira-project' }, { owner: 'own' })).toEqual({ reviewerId: 'own', reviewerSource: 'campaign-owner (project has no lead)' });
    expect(assignReviewer({ kind: 'confluence-space' }, { admins: ['bob'], owner: 'own' }).reviewerSource).toBe('space-admin');
    expect(assignReviewer({ kind: 'confluence-space' }, { admins: [], owner: 'own' }).reviewerId).toBe('own');
  });
  it('never routes a review to a bot or an app account', () => {
    const bot = u('cfg', { displayName: 'config-fy26-bot' });
    expect(isAppLike(bot)).toBe(true);
    expect(isAppLike(app)).toBe(true);
    expect(isAppLike(u('x', { displayName: 'Automation for Jira' }))).toBe(true);
    expect(isAppLike(u('x', { displayName: 'Abbott Lee' }))).toBe(false);
    expect(isAppLike(ann)).toBe(false);
    expect(assignReviewer({ kind: 'jira-project' }, { lead: bot, admins: [u('cfg2', { displayName: 'deploy-bot' }), ann], owner: 'own' })).toEqual({ reviewerId: 'ann', reviewerSource: 'project-admin (project lead is a bot or app account)' });
    expect(assignReviewer({ kind: 'jira-project' }, { lead: bot, owner: 'own' })).toEqual({ reviewerId: 'own', reviewerSource: 'campaign-owner (project lead is a bot or app account)' });
    expect(assignReviewer({ kind: 'confluence-space' }, { admins: [bot, bob], owner: 'own' }).reviewerId).toBe('bob');
  });
  it('reassign is blocked after sign-off', () => {
    expect(reassign({ status: 'in-review' }, { reviewerId: 'x', by: 'own', at: NOW }).reviewerId).toBe('x');
    expect(() => reassign({ status: 'signed-off' }, { reviewerId: 'x', by: 'own', at: NOW })).toThrow(/signed off/);
  });
  it('reminders: only the latest applicable one, then escalations every 3 days', () => {
    const dueAt = '2026-11-20T23:59:59.000Z';
    expect(noticesDue({}, { dueAt, now: '2026-11-10T00:00:00Z' })).toEqual([]);
    expect(noticesDue({}, { dueAt, now: '2026-11-15T00:00:00Z' })[0].key).toBe('remind-7');
    expect(noticesDue({}, { dueAt, now: '2026-11-18T12:00:00Z' })[0].key).toBe('remind-3');
    expect(noticesDue({ notices: [{ key: 'remind-3' }] }, { dueAt, now: '2026-11-19T00:00:00Z' })).toEqual([]);
    expect(noticesDue({ notices: [{ key: 'remind-3' }] }, { dueAt, now: '2026-11-20T12:00:00Z' })[0].key).toBe('remind-1');
    expect(noticesDue({}, { dueAt, now: '2026-11-21T06:00:00Z' })[0]).toMatchObject({ key: 'overdue-0', kind: 'escalate', daysLate: 1 });
    expect(noticesDue({ notices: [{ key: 'overdue-0' }] }, { dueAt, now: '2026-11-22T06:00:00Z' })).toEqual([]);
    expect(noticesDue({ notices: [{ key: 'overdue-0' }] }, { dueAt, now: '2026-11-24T06:00:00Z' })[0].key).toBe('overdue-1');
    expect(noticesDue({ status: 'signed-off' }, { dueAt, now: '2026-11-24T06:00:00Z' })).toEqual([]);
  });
  it('progress and close', () => {
    const c = { status: 'open', dueAt: '2026-11-10T23:59:59Z', resources: [{ key: 'A', status: 'signed-off', counts: { total: 4, decided: 4 } }, { key: 'B', status: 'in-review', counts: { total: 6, decided: 2 } }] };
    expect(progress(c, NOW)).toEqual({ resources: 2, signedOff: 1, total: 10, decided: 6, percent: 60, overdue: 1 });
    expect(canClose(c)).toEqual({ ok: false, open: ['B'] });
  });
});

describe('report', () => {
  const items = flagItems(jiraProjectAccess(jiraInput).items, { now: NOW });
  const decided = items.map((i) => (i.accountId === 'cat'
    ? { ...i, decision: { action: 'revoke', by: 'ann', at: NOW, reason: 'Account deactivated' }, revocation: { status: 'done', steps: [{ label: 'Directly in project role "Member"', mode: 'api', ok: true }] } }
    : i.accountId === 'dan'
      ? { ...i, decision: { action: 'revoke', by: 'ann', at: NOW, reason: 'Left the team' }, revocation: { status: 'ticketed', steps: [{ label: 'Group', mode: 'manual', ok: true, issueKey: 'SEC-9' }] } }
      : { ...i, decision: { action: 'certify', by: 'ann', at: NOW, reason: '' } }));
  const campaign = { id: 'c1', name: 'Q4 <review>', createdBy: 'own', createdAt: '2026-11-10T09:00:00.000Z', dueAt: '2026-11-16T23:59:59.000Z', status: 'open',
    resources: [{ id: 'r1', kind: 'jira-project', key: 'PLAT', name: 'Platform', reviewerId: 'ann', reviewerSource: 'project-lead', status: 'signed-off', signedOffAt: NOW, signedOffBy: 'ann', findings: [{ code: 'open-to-product', text: 'Open' }] }],
    log: [{ at: NOW, actor: 'scheduler', action: 'reminder', detail: 'PLAT' }] };
  const m = buildReport(campaign, { r1: decided }, NOW);
  it('totals, late sign-off, timings and revocations', () => {
    expect(m.totals).toMatchObject({ total: 5, certified: 3, revoked: 1, 'revoke-ticketed': 1, pending: 0, signedOff: 1, signedOffLate: 1 });
    expect(m.resources[0].hoursToSignOff).toBe(171);
    expect(m.revocations.map((r) => [r.displayName, r.status])).toEqual([['CAT', 'revoked'], ['DAN', 'revoke-ticketed']]);
    expect(m.findings[0].resources[0].key).toBe('PLAT');
  });
  it('storage format escapes text, mentions people, links work items, cites controls', () => {
    const html = reportStorage(m, { issueUrl: (k) => `https://x/browse/${k}` });
    expect(html).toContain('Q4 &lt;review&gt;');
    expect(html).toMatch(/<h2>Summary<\/h2>.*<h2>Broad grants<\/h2>.*<h2>Scope and reviewers<\/h2>/s);
    expect(html).toContain('Broad grants found (not reviewable person by person)');
    // Status panel first: state, sign-offs, removals, open items as lozenges.
    expect(html.startsWith('<ac:structured-macro ac:name="note">')).toBe(true);
    expect(html).toMatch(/Review status.*1\/1 signed off.*1 removed and verified.*1 waiting on an admin.*1 broad grant.*1 not filed/s);
    expect(html).toContain('<ri:user ri:account-id="own" />');
    expect(html).not.toContain('<ri:user ri:account-id="ann" />');
    expect(html).toContain('<td>ANN</td>');
    expect(html).toContain('7 days');
    expect(html).toContain('<a href="https://x/browse/SEC-9">SEC-9</a>');
    expect(html).toContain('ISO/IEC 27001:2022 Annex A 5.18');
    expect(html).toContain('Recertify scheduler');
  });
  it('time to sign-off reads as hours or days', () => {
    expect([duration(null), duration(0.2), duration(1), duration(5.4), duration(171)]).toEqual(['-', 'under 1 hour', '1 hour', '5 hours', '7 days']);
  });
  it('csv has one row per person and quotes fields', () => {
    const csv = reportCsv(m).split('\n');
    expect(csv).toHaveLength(6);
    expect(csv[1]).toMatch(/^"Q4 <review>","PLAT"/);
  });
  it('counts', () => {
    expect(counts(decided).decided).toBe(5);
  });
});

describe('closed review: broad grants are carried over, not an "all clean" panel', () => {
  const items = flagItems(jiraProjectAccess(jiraInput).items, { now: NOW }).map((i) => ({ ...i, decision: { action: 'certify', by: 'ann', at: NOW, reason: 'Still needs access for their job' } }));
  const closed = { id: 'c3', name: 'Q3 2026 access review', createdBy: 'own', createdAt: '2026-08-10T09:00:00.000Z', dueAt: '2026-08-24T23:59:59.000Z', closedAt: '2026-08-23T09:00:00.000Z', status: 'closed',
    resources: [{ id: 'r1', kind: 'jira-project', key: 'PLAT', name: 'Platform', reviewerId: 'ann', reviewerSource: 'project-lead', status: 'signed-off', signedOffAt: '2026-08-20T09:00:00.000Z', signedOffBy: 'ann', findings: [{ code: 'open-to-product', severity: 'high', title: 'Everyone with Jira access can open this project', text: 'Open', issueKey: 'SEC-188' }] }], log: [] };
  it('follow-up says the ticket state and where the grant went', () => {
    const f = { issueKeys: ['SEC-188'] };
    expect(findingFollowUp(f, { statuses: { 'SEC-188': { name: 'To Do', category: 'new' } }, carriedTo: 'Q4 2026 access review' })).toMatchObject({ open: true, text: 'SEC-188: To Do, carried over to Q4 2026 access review' });
    expect(findingFollowUp(f, { statuses: { 'SEC-188': { name: 'Done', category: 'done' } } })).toMatchObject({ open: false, text: 'SEC-188: Done' });
    expect(findingFollowUp(f, { statuses: { 'SEC-188': { name: 'Done', category: 'done' } }, carriedTo: 'Q4' }).text).toBe('SEC-188: Done, grant still found, carried over to Q4');
    expect(findingFollowUp({ issueKeys: [] }, {})).toMatchObject({ open: true, text: 'not sent to an admin, still open' });
  });
  it('the evidence of a closed review with an open finding says "1 finding carried over" in a yellow panel', () => {
    const m = buildReport(closed, { r1: items }, NOW, { findingState: { statuses: { 'SEC-188': { name: 'To Do', category: 'new' } }, carriedTo: { 'open-to-product': 'Q4 2026 access review' } } });
    const html = reportStorage(m);
    expect(html.startsWith('<ac:structured-macro ac:name="note">')).toBe(true);
    expect(html).toContain('1 finding carried over');
    expect(html).toMatch(/1 finding carried over to Q4 2026 access review: this broad grant was not narrowed when the review closed \(SEC-188: To Do, carried over to Q4 2026 access review\)/);
    expect(html).toContain('Findings carried over (still open at closing)');
    expect(html).not.toContain('decisions pending');
  });
  it('the same review with its ticket done and the grant gone is green', () => {
    const m = buildReport(closed, { r1: items }, NOW, { findingState: { statuses: { 'SEC-188': { name: 'Done', category: 'done' } }, carriedTo: {} } });
    const html = reportStorage(m);
    expect(html.startsWith('<ac:structured-macro ac:name="tip">')).toBe(true);
    expect(html).toContain('1 broad grant found; its admin work item is done.');
    expect(html).not.toMatch(/\d+ findings? carried over/);
    expect(html).toContain('<th>Findings carried over (still open at closing)</th><td>0</td>');
  });
});

describe('broad space groups: product default groups are counted, not listed', () => {
  it('"7 default product groups" in the title and text, raw names kept for the admin steps', () => {
    const names = ['jira-software-users-x', 'jira-servicemanagement-users-x', 'confluence-users-x', 'jira-core-users-x', 'jira-users-x', 'statuspage-users-x', 'opsgenie-users-x'];
    const perms = [...names, 'legal-all'].map((g, n) => ({ id: n, principal: { type: 'group', id: g }, operation: { key: 'read', targetType: 'space' } }));
    const s = confluenceSpaceAccess({ permissions: perms, groups: Object.fromEntries([...names, 'legal-all'].map((g) => [g, g])), defaultGroups: names, groupMembers: Object.fromEntries([...names, 'legal-all'].map((g, n) => [g, Array.from({ length: n === 7 ? 12 : 3 }, (_, k) => u(`${g}${k}`))])) });
    const f = s.findings[0];
    expect(f.title).toBe('7 default product groups and 1 other broad group (up to 12 people) can open this space');
    expect(f.text).toMatch(/^The space permissions give access to 7 default product groups, which every new user of those products joins automatically, and to "legal-all" \(12\)\./);
    expect(f.text).not.toContain('jira-software-users-x');
    expect(findingSteps(f, { key: 'LEGAL', kind: 'confluence-space' })[0]).toContain('"jira-software-users-x"');
  });
});

describe('reviewer candidates', () => {
  it('never proposes someone revoked, being revoked or flagged stale in this review', () => {
    const it = (id, extra = {}) => ({ accountId: id, displayName: id, accountType: 'atlassian', active: true, flags: [], lastActivity: '2026-11-10T00:00:00.000Z', ...extra });
    const items = [it('ok'), it('ryan', { decision: { action: 'revoke' }, revocation: { status: 'done' } }), it('old', { flags: ['stale'], lastActivity: '2026-05-01T00:00:00.000Z' }), it('nolic', { flags: ['no-product-access'] })];
    const members = ['ok', 'ryan', 'old', 'nolic'].map((id) => ({ accountId: id, name: id, team: 'Team Vault' }));
    expect(rankReviewers({ members, items, now: NOW }).candidates.map((c) => c.accountId)).toEqual(['ok']);
  });
});

describe('isGuest', () => {
  it('counts only the guest group of the resource product', () => {
    const sam = ['site-admins', 'confluence-guests-acme'];
    expect(isGuest(sam, 'jira')).toBe(false);
    expect(isGuest(sam, 'confluence')).toBe(true);
    expect(isGuest(['jira-guests-acme'], 'jira')).toBe(true);
    expect(isGuest(['jira-guests-acme'], 'confluence')).toBe(false);
    expect(isGuest(['partner-guests'], 'jira')).toBe(true);
    expect(isGuest(['guest-writers'], 'jira')).toBe(false);
  });
});

describe('live refresh', () => {
  const row = (accountId, displayName, decision = null, revocation = null) => ({ accountId, displayName, decision, revocation });
  it('names the rows whose status moved outside the page', () => {
    const before = [row('a', 'Max Taylor'), row('b', 'Ana Ruiz')];
    const after = [row('a', 'Max Taylor', { action: 'revoke' }, { status: 'done', verifiedAt: '2026-11-18' }), row('b', 'Ana Ruiz')];
    expect(changedRows(before, after)).toEqual([{ accountId: 'a', text: 'Max Taylor: revoked' }]);
  });
  it('says nothing when nothing moved or the row is new', () => {
    const before = [row('a', 'Max Taylor')];
    expect(changedRows(before, [row('a', 'Max Taylor')])).toEqual([]);
    expect(changedRows(before, [row('a', 'Max Taylor'), row('c', 'New Person')])).toEqual([]);
  });
});
