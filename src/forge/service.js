// Recertify service: campaigns, snapshots, decisions, revocations, reminders, report.
// Every dependency comes in `d` ({ store, jira, confluence, now, newId }) so tests run it against fakes.
// Storage (Forge KVS): campaigns:index -> [id], campaign:<id> -> campaign, res:<id>:<rid> -> resource review
// (state + items). Each reviewer writes only their own resource document.

import { jiraProjectAccess, confluenceSpaceAccess, spaceAdmins, isAppLike, findingSteps, siteFindings, ADDONS_ROLE } from '../core/snapshot.js';
import { flagItems, isGuest, suggestion, markNewSince, decide as decideItem, revocationPlan, revocationStatus, canSignOff, counts, ReviewError, QUICK_REASONS, FLAG_LABEL } from '../core/review.js';
import { validateCampaignInput, assignReviewer, noticesDue, progress, canClose, reassign as reassignResource, event, KINDS, resourceStatus, rankReviewers } from '../core/campaign.js';
import { buildReport, reportStorage, reportCsv, findingFollowUp } from '../core/report.js';
import { describePath } from '../core/snapshot.js';
import { adf, adfParts } from './atlassian.js';

export { ReviewError };
const { text, mention, link } = adfParts;
const SETTINGS = 'settings';
const MAX_ACTIVITY_LOOKUPS = 150;

const kCampaign = (id) => `campaign:${id}`;
const kRes = (cid, rid) => `res:${cid}:${rid}`;

async function getCampaignDoc(d, id) {
  const c = await d.store.get(kCampaign(id));
  if (!c) throw new ReviewError('Campaign not found.', 'NOT_FOUND');
  return c;
}
async function getResDoc(d, cid, rid) {
  const r = await d.store.get(kRes(cid, rid));
  if (!r) throw new ReviewError('Review not found.', 'NOT_FOUND');
  return r;
}
async function requireAdmin(d) {
  if (!(await d.jira.isAdmin())) throw new ReviewError('Only a Jira administrator can open or close access reviews.', 'FORBIDDEN');
}
const appLink = async (d, sub = '') => `${await d.jira.baseUrl()}/jira/apps/${d.appPath || ''}${sub}`;

// ---------------- read models ----------------

/** A broad grant is one finding for the whole review: each one says which other projects or spaces it also reaches. */
async function findingsWithScope(d, c, r) {
  if (!(r.findings || []).length) return [];
  const others = (await Promise.all(c.resourceIds.filter((x) => x !== r.id).map((x) => d.store.get(kRes(c.id, x))))).filter(Boolean);
  const state = await findingState(d, c, [r]);
  return r.findings.map((f) => ({ ...f, alsoOn: others.filter((o) => (o.findings || []).some((x) => x.code === f.code)).map((o) => o.key), ...(state ? { followUp: findingFollowUp(f, { statuses: state.statuses, carriedTo: state.carriedTo[f.code] || null }) } : {}) }));
}

/**
 * Closed review: what became of its broad grants. statuses = state of their admin work items in Jira now; carriedTo
 * = { [finding code]: name of the later review that still reports the grant on the same resource }. Null when open.
 */
async function findingState(d, c, res) {
  if (c.status !== 'closed') return null;
  const keys = [...new Set(res.flatMap((r) => (r.findings || []).map((f) => f.issueKey).filter(Boolean)))];
  const statuses = Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await d.jira.issueStatus(k).catch(() => null)])));
  const carriedTo = {};
  const ids = (await d.store.get('campaigns:index')) || [];
  const later = (await Promise.all(ids.filter((x) => x !== c.id).map((x) => d.store.get(kCampaign(x))))).filter((x) => x && x.createdAt > c.createdAt).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const n of later) {
    for (const r of res) {
      if (!(r.findings || []).length || !n.resourceIds?.includes(r.id)) continue;
      const nr = await d.store.get(kRes(n.id, r.id));
      for (const f of nr?.findings || []) if (!carriedTo[f.code] && r.findings.some((x) => x.code === f.code)) carriedTo[f.code] = n.name;
    }
  }
  return { statuses, carriedTo };
}

function resourceSummary(r) {
  const c = counts(r.items || []);
  return { id: r.id, kind: r.kind, key: r.key, name: r.name, reviewerId: r.reviewerId, reviewerName: r.reviewerName, reviewerSource: r.reviewerSource, status: r.snapshotAt ? resourceStatus(r, c) : 'snapshot-pending', counts: c, signedOffAt: r.signedOffAt || null, workItemKey: r.workItemKey || null, findings: r.findings || [] };
}

export async function getSettings(d) {
  return (await d.store.get(SETTINGS)) || { trackingProjectKey: null, reportSpaceKey: null };
}

export async function bootstrap(d, actor) {
  const [isAdmin, ids, settings] = await Promise.all([d.jira.isAdmin(), d.store.get('campaigns:index'), getSettings(d)]);
  const campaigns = [];
  const mine = [];
  for (const id of ids || []) {
    const c = await d.store.get(kCampaign(id));
    if (!c) continue;
    const res = await Promise.all(c.resourceIds.map((rid) => d.store.get(kRes(id, rid))));
    const summaries = res.filter(Boolean).map(resourceSummary);
    const prog = progress({ ...c, resources: summaries }, d.now());
    campaigns.push({ id: c.id, name: c.name, status: c.status, dueAt: c.dueAt, createdAt: c.createdAt, closedAt: c.closedAt || null, createdBy: c.createdBy, demo: Boolean(c.demo), pendingSnapshots: summaries.filter((r) => r.status === 'snapshot-pending').length, progress: prog, report: c.report || null });
    if (c.status === 'open') for (const s of summaries) if (s.reviewerId === actor && s.status !== 'signed-off') mine.push({ campaignId: c.id, campaignName: c.name, dueAt: c.dueAt, ...s });
  }
  return { me: actor, isAdmin, settings, campaigns, mine, quickReasons: QUICK_REASONS, flagLabels: FLAG_LABEL };
}

export async function options(d) {
  const [projects, spaces] = await Promise.all([d.jira.listProjects(), d.confluence.listSpaces().catch(() => [])]);
  return { projects, spaces };
}

export async function saveSettings(d, input) {
  await requireAdmin(d);
  // Other keys (the demo's evidence page ids) stay: losing them would publish a second evidence page.
  const s = { ...(await getSettings(d)), trackingProjectKey: input.trackingProjectKey || null, reportSpaceKey: input.reportSpaceKey || null };
  await d.store.set(SETTINGS, s);
  return s;
}

export async function getCampaign(d, { id }) {
  const c = await getCampaignDoc(d, id);
  const res = (await Promise.all(c.resourceIds.map((rid) => d.store.get(kRes(id, rid))))).filter(Boolean);
  const resources = res.map(resourceSummary);
  const state = await findingState(d, c, res);
  const findings = siteFindings(res).map((f) => (state ? { ...f, followUp: findingFollowUp(f, { statuses: state.statuses, carriedTo: state.carriedTo[f.code] || null }) } : f));
  return { ...c, resources, findings, progress: progress({ ...c, resources }, d.now()), close: canClose({ resources }), log: await auditTrail(d, c, res) };
}

/** Campaign and reviewer events, newest first, with people's names instead of account ids. */
async function auditTrail(d, c, res, limit = 40) {
  const names = new Map([['scheduler', 'Recertify'], ['app', 'Recertify']]);
  for (const r of res) {
    for (const i of r.items || []) names.set(i.accountId, i.displayName);
    if (r.reviewerId) names.set(r.reviewerId, r.reviewerName);
  }
  if (!names.has(c.createdBy)) names.set(c.createdBy, (await d.jira.user(c.createdBy).catch(() => null))?.displayName || 'Campaign owner');
  return [...(c.log || []), ...res.flatMap((r) => (r.log || []).map((e) => ({ ...e, detail: `${r.key}: ${e.detail}` })))]
    .sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit)
    .map((e) => ({ at: e.at, by: names.get(e.actor) || e.actor, what: e.action, detail: e.detail }));
}

export async function getReview(d, { campaignId, resourceId }, actor) {
  const c = await getCampaignDoc(d, campaignId);
  const r = await getResDoc(d, campaignId, resourceId);
  const isReviewer = r.reviewerId === actor;
  return {
    campaign: { id: c.id, name: c.name, dueAt: c.dueAt, status: c.status, createdBy: c.createdBy },
    resource: { ...resourceSummary(r), findings: await findingsWithScope(d, c, r), url: r.url, excludedApps: r.excludedApps || 0, snapshotAt: r.snapshotAt, log: r.log || [], previousCampaignId: r.previousCampaignId || null },
    items: (r.items || []).map((i) => ({ ...i, suggestion: suggestion(i), pathLabels: i.paths.map(describePath), plan: revocationPlan(i, r).map((s) => s.mode) })),
    canDecide: isReviewer && c.status === 'open' && r.status !== 'signed-off',
    isReviewer,
  };
}

// ---------------- campaign lifecycle ----------------

export async function createCampaign(d, input, actor) {
  await requireAdmin(d);
  const now = d.now();
  const v = validateCampaignInput(input, now);
  const settings = await getSettings(d);
  const trackingProjectKey = v.trackingProjectKey || settings.trackingProjectKey;
  if (!trackingProjectKey) throw new ReviewError('Pick the Jira project where review tasks and revocation work items go.');
  const [projects, spaces] = await Promise.all([d.jira.listProjects(), v.spaces.length ? d.confluence.listSpaces() : []]);
  const resources = [
    ...v.projects.map((key) => {
      const p = projects.find((x) => x.key === key);
      if (!p) throw new ReviewError(`Jira project ${key} not found.`);
      return { id: `J-${key}`, kind: KINDS.jira, key, name: p.name, projectId: p.id };
    }),
    ...v.spaces.map((key) => {
      const s = spaces.find((x) => x.key === key);
      if (!s) throw new ReviewError(`Confluence space ${key} not found.`);
      return { id: `C-${key}`, kind: KINDS.confluence, key, name: s.name, spaceId: s.id };
    }),
  ];
  if (!projects.some((p) => p.key === trackingProjectKey)) throw new ReviewError(`Jira project ${trackingProjectKey} (for review tasks and revocation work items) no longer exists: pick another one.`);
  const id = d.newId();
  const ids = (await d.store.get('campaigns:index')) || [];
  // Previous review of the same resource, for "new since last review" and "back after a revocation".
  const previous = {};
  for (const pid of ids) {
    const pc = await d.store.get(kCampaign(pid));
    for (const r of resources) if (!previous[r.id] && pc?.resourceIds?.includes(r.id)) previous[r.id] = pid;
  }
  const campaign = {
    id, name: v.name, status: 'open', createdAt: now, createdBy: actor, dueAt: v.dueAt, trackingProjectKey, reportSpaceKey: input.reportSpaceKey || settings.reportSpaceKey || null,
    resourceIds: resources.map((r) => r.id), log: [event(now, actor, 'campaign opened', `${resources.length} resources, due ${v.dueAt.slice(0, 10)}`)],
  };
  for (const r of resources) await d.store.set(kRes(id, r.id), { ...r, status: 'snapshot-pending', previousCampaignId: previous[r.id] || null, items: [], log: [], notices: [] });
  await d.store.set(kCampaign(id), campaign);
  await d.store.set('campaigns:index', [id, ...ids]);
  if (!settings.trackingProjectKey) await d.store.set(SETTINGS, { ...settings, trackingProjectKey });
  return { id, resourceIds: campaign.resourceIds };
}

/** Raw access data for one resource -> { items, findings, excludedApps, reviewer }. Shared by snapshot and verify. */
async function readAccess(d, r, owner) {
  const users = new Map();
  const fetchUser = async (accountId) => {
    if (!users.has(accountId)) users.set(accountId, await d.jira.user(accountId).catch(() => ({ accountId, displayName: accountId, accountType: 'unknown', active: true, groups: [], applicationRoles: [] })));
    return users.get(accountId);
  };
  const groupMembers = {};
  const loadGroup = async (gid) => { if (gid && !groupMembers[gid]) groupMembers[gid] = await d.jira.groupMembers(gid).catch(() => []); };
  const defaultGroups = await d.jira.defaultGroups();
  let result;
  let lead = null;
  let admins = [];
  if (r.kind === KINDS.jira) {
    const [roles, grants, project] = await Promise.all([d.jira.projectRoles(r.key), d.jira.browseGrants(r.key), d.jira.project(r.key)]);
    for (const role of roles) for (const a of role.actors) if (a.type === 'group') await loadGroup(a.groupId);
    for (const g of grants.grants) if (g.type === 'group') await loadGroup(g.groupId);
    const userIds = [...new Set([...roles.flatMap((x) => x.actors.filter((a) => a.type === 'user').map((a) => a.accountId)), ...grants.grants.filter((g) => g.type === 'user').map((g) => g.accountId)])];
    for (const id of userIds) await fetchUser(id);
    const withUsers = roles.map((x) => ({ ...x, actors: x.actors.map((a) => (a.type === 'user' ? { type: 'user', user: users.get(a.accountId) } : a)) }));
    const g2 = grants.grants.map((g) => (g.type === 'user' ? { type: 'user', user: users.get(g.accountId) } : g));
    result = jiraProjectAccess({ roles: withUsers, grants: g2, groupMembers, defaultGroups, scheme: grants.scheme });
    result.scheme = grants.scheme;
    if (project?.lead?.accountId) lead = await fetchUser(project.lead.accountId);
    // Fallback reviewers when the lead is a bot or gone: active people in an admin role of the project.
    admins = result.items.filter((i) => i.active && i.paths.some((p) => /admin/i.test(p.roleName || ''))).map((i) => ({ accountId: i.accountId, displayName: i.displayName, accountType: i.accountType, active: i.active }));
  } else {
    const [perms, assignments, roleNames] = await Promise.all([d.confluence.permissions(r.spaceId), d.confluence.roleAssignments(r.spaceId), d.confluence.roleNames()]);
    const gids = [...new Set([...perms.filter((p) => p.principal.type === 'group').map((p) => p.principal.id), ...assignments.filter((a) => a.principal.principalType === 'GROUP').map((a) => a.principal.principalId)])];
    for (const gid of gids) await loadGroup(gid);
    const groups = await d.jira.groupNames(gids);
    const uids = [...new Set([...perms.filter((p) => p.principal.type === 'user').map((p) => p.principal.id), ...assignments.filter((a) => a.principal.principalType === 'USER').map((a) => a.principal.principalId)])];
    for (const id of uids) await fetchUser(id);
    result = confluenceSpaceAccess({ permissions: perms, roleAssignments: assignments, roleNames, users: Object.fromEntries(users), groups, groupMembers, defaultGroups });
    admins = spaceAdmins(result.items).filter((id) => !isAppLike(users.get(id)));
  }
  return { ...result, users, fetchUser, reviewer: assignReviewer(r, { lead, admins, owner }) };
}

/** Takes the snapshot of one resource (called once per resource by the admin screen, so each call fits the 25 s limit). */
export async function snapshotResource(d, { campaignId, resourceId }, actor) {
  const c = await getCampaignDoc(d, campaignId);
  if (actor !== c.createdBy) await requireAdmin(d);
  const r = await getResDoc(d, campaignId, resourceId);
  if (r.snapshotAt) return resourceSummary(r);
  const now = d.now();
  const access = await readAccess(d, r, c.createdBy);
  // Context for flags: guest groups, product access, last activity in this resource.
  for (const it of access.items) await access.fetchUser(it.accountId);
  const userCtx = {};
  for (const it of access.items) {
    const u = access.users.get(it.accountId);
    if (u?.accountType === 'unknown') continue;
    userCtx[it.accountId] = { guest: isGuest(u?.groups, r.kind === KINDS.jira ? 'jira' : 'confluence'), productAccess: r.kind === KINDS.jira ? (u?.applicationRoles || []).length > 0 : undefined };
  }
  const activity = {};
  const lookups = access.items.filter((i) => i.active).slice(0, MAX_ACTIVITY_LOOKUPS);
  await Promise.all(lookups.map(async (it) => {
    try {
      const v = r.kind === KINDS.jira ? await d.jira.lastActivity(r.key, it.accountId) : await d.confluence.lastActivity(r.key, it.accountId);
      activity[it.accountId] = v === 'unknown-date' ? undefined : v;
    } catch { /* not readable: no flag rather than a wrong flag */ }
  }));
  let previousItems = null;
  if (r.previousCampaignId) previousItems = (await d.store.get(kRes(r.previousCampaignId, r.id)))?.items || null;
  const items = flagItems(access.items, { now, users: userCtx, activity, previous: previousItems });
  const reviewerUser = await access.fetchUser(access.reviewer.reviewerId).catch(() => null);
  const doc = {
    ...r, ...access.reviewer, reviewerName: reviewerUser?.displayName || access.reviewer.reviewerId, status: 'not-started', snapshotAt: now,
    url: r.kind === KINDS.jira ? `${await d.jira.baseUrl()}/browse/${r.key}` : `${await d.jira.baseUrl()}/wiki/spaces/${r.key}`,
    items, findings: access.findings, excludedApps: access.excludedApps, scheme: access.scheme || null,
    log: [...(r.log || []), event(now, actor, 'snapshot taken', `${items.length} people, reviewer ${reviewerUser?.displayName || access.reviewer.reviewerId} (${access.reviewer.reviewerSource})`)],
  };
  // Review task for the reviewer in the tracking project: Jira notifies the assignee; reminders land on it.
  try {
    const due = c.dueAt.slice(0, 10);
    const issue = await d.jira.createIssue({
      projectKey: c.trackingProjectKey,
      summary: `Access review: ${r.key} ${r.name} (${c.name}) due ${due}`,
      assigneeId: doc.reviewerId,
      description: adf(
        [mention(doc.reviewerId), text(` please review who has access to ${r.kind === KINDS.jira ? 'Jira project' : 'Confluence space'} ${r.key} ${r.name} by ${due}: ${items.length} people, ${items.filter((i) => i.flags.some((f) => f !== 'new-since-last')).length} flagged.`)],
        [text('Open the review in '), link('Recertify', await appLink(d, `/review/${c.id}/${r.id}`)), text('. Certify who still needs access, revoke the rest, then sign off.')],
        [text(`Why you: ${doc.reviewerSource}. Campaign opened by `), mention(c.createdBy), text('.')],
      ),
    });
    doc.workItemKey = issue?.key || null;
  } catch (e) {
    doc.log.push(event(now, 'app', 'review task not created', String(e.message || e)));
  }
  await d.store.set(kRes(campaignId, resourceId), doc);
  return resourceSummary(doc);
}

export async function reassign(d, { campaignId, resourceId, reviewerId }, actor) {
  await requireAdmin(d);
  const r = await getResDoc(d, campaignId, resourceId);
  const now = d.now();
  const u = await d.jira.user(reviewerId);
  const next = { ...reassignResource(r, { reviewerId, by: actor, at: now }), reviewerName: u.displayName };
  next.log = [...(r.log || []), event(now, actor, 'reviewer changed', `${r.reviewerName} -> ${u.displayName}`)];
  if (r.workItemKey) await d.jira.comment(r.workItemKey, adf([text('Reviewer changed to '), mention(reviewerId), text('.')])).catch(() => {});
  await d.store.set(kRes(campaignId, resourceId), next);
  return resourceSummary(next);
}

// ---------------- decisions and revocations ----------------

/** Work item for the campaign owner (an admin) in the tracking project: shared access, broad grants. */
const adminTicket = (d, c, summary, paras, priority = 'Medium') => d.jira.createIssue({ projectKey: c.trackingProjectKey, summary, assigneeId: c.createdBy, description: adf(...paras), priority });

async function executeRevocation(d, c, r, item, actor) {
  const now = d.now();
  const plan = revocationPlan(item, r);
  const steps = [];
  const manual = [];
  for (const s of plan) {
    if (s.mode === 'api') {
      try {
        const by = s.op === 'jira-remove-role-user'
          ? await d.jira.removeRoleUser(s.projectKey, s.roleId, s.accountId)
          : await d.confluence.removeSpacePermissions(s.spaceKey, s.permissionIds);
        steps.push({ label: s.label, mode: 'api', ok: true, by, at: d.now() });
      } catch (e) {
        steps.push({ label: s.label, mode: 'api', ok: false, error: String(e.message || e).slice(0, 200), at: d.now() });
        manual.push({ ...s, instruction: `The app could not remove this automatically (${String(e.message || e).slice(0, 120)}). Remove: ${s.label} for ${item.displayName} in ${r.key}.` });
      }
    } else manual.push(s);
  }
  if (manual.length) {
    // One work item per person for the admin, with the exact steps; the reviewer's decision is linked.
    try {
      const issue = await adminTicket(d, c, `Revoke access: ${item.displayName} from ${r.key} (${c.name})`, [
        c.createdBy === item.decision.by
          ? [mention(c.createdBy), text(` you revoked the access of ${item.displayName} to ${r.key} ${r.name} as its reviewer. Reason: "${item.decision.reason}".`)]
          : [mention(c.createdBy), text(' the reviewer '), mention(item.decision.by), text(` revoked the access of ${item.displayName} to ${r.key} ${r.name}. Reason: "${item.decision.reason}".`)],
        [text('Recertify cannot remove these paths itself because they are shared (groups, permission schemes). Exact steps:')],
        ...manual.map((m, n) => [text(`${n + 1}. ${m.instruction}`)]),
        [text('Move this work item to Done when finished: Recertify then re-reads the access and records whether it is really gone.')],
      ]);
      for (const m of manual) steps.push({ label: m.label, mode: 'manual', ok: true, issueKey: issue.key, instruction: m.instruction, at: d.now() });
    } catch (e) {
      for (const m of manual) steps.push({ label: m.label, mode: 'manual', ok: false, error: String(e.message || e).slice(0, 200), at: d.now() });
    }
  }
  // An API step that failed and was then filed as a work item counts as filed.
  const outcomes = steps.filter((s) => !(s.mode === 'api' && !s.ok && steps.some((m) => m.mode === 'manual' && m.ok)));
  return { ...item, revocation: { status: revocationStatus(outcomes), steps, at: now, by: actor } };
}

/**
 * Broad grant (whole product, anyone, broad group in the scheme or the space): one admin work item with the exact
 * steps to narrow it, filed by the reviewer or an admin from the review page. Idempotent per finding.
 */
export async function fileFinding(d, { campaignId, resourceId, code }, actor) {
  const c = await getCampaignDoc(d, campaignId);
  const r = await getResDoc(d, campaignId, resourceId);
  if (c.status !== 'open') throw new ReviewError('This campaign is closed.', 'LOCKED');
  if (r.reviewerId !== actor && actor !== c.createdBy) await requireAdmin(d);
  const f = (r.findings || []).find((x) => x.code === code);
  if (!f) throw new ReviewError('This finding is not in the snapshot.', 'NOT_FOUND');
  if (f.issueKey) return f;
  // The same grant on other resources of this review goes into the same work item: one grant, one ticket.
  const others = (await Promise.all(c.resourceIds.filter((x) => x !== r.id).map((x) => d.store.get(kRes(campaignId, x)))))
    .filter((o) => o && (o.findings || []).some((x) => x.code === code && !x.issueKey));
  const all = [r, ...others];
  const now = d.now();
  const keys = all.map((x) => x.key).join(', ');
  const what = all.length > 1 ? `${all.every((x) => x.kind === KINDS.jira) ? 'Jira projects' : 'projects and spaces'} ${keys}` : `${r.kind === KINDS.jira ? 'Jira project' : 'Confluence space'} ${r.key} ${r.name}`;
  const title = f.title.replace(/ can open this (project|space).*$/, '');
  const stepParas = all.length === 1
    ? findingSteps(f, { key: r.key, kind: r.kind, scheme: r.scheme }).map((x, n) => [text(`${n + 1}. ${x}`)])
    : all.flatMap((x) => [[text(`${x.key} ${x.name}${x.scheme ? ` (permission scheme "${x.scheme}")` : ''}:`)], ...findingSteps(f, { key: x.key, kind: x.kind, scheme: x.scheme }).filter((st) => !/^Move this work item/.test(st)).map((st, n) => [text(`${n + 1}. ${st}`)])]);
  // Carried over: the previous review of the same resource already sent this grant to an admin.
  const prevKey = r.previousCampaignId ? ((await d.store.get(kRes(r.previousCampaignId, r.id)))?.findings || []).find((x) => x.code === code && x.issueKey)?.issueKey : null;
  const prevName = prevKey ? (await d.store.get(kCampaign(r.previousCampaignId)))?.name : null;
  const issue = await adminTicket(d, c, `Narrow access: ${keys}${all.length === 1 ? ` ${r.name}` : ''}, ${title} (${c.name})`, [
    [mention(c.createdBy), text(` the access review of ${what} found a broad grant: ${f.title.charAt(0).toLowerCase()}${f.title.slice(1)}${all.length > 1 ? ` (the same grant in ${all.length} places)` : ''}.`)],
    [text(f.text)],
    ...(prevKey ? [[text(`Carried over from ${prevKey}${prevName ? ` (${prevName})` : ''}: the grant was still there when this review took its snapshot.`)]] : []),
    [text('Exact steps:')],
    ...stepParas,
    ...(all.length > 1 ? [[text('Move this work item to Done: Recertify re-reads the access and records the change in the evidence.')]] : []),
    [text('Open the review in '), link('Recertify', await appLink(d, `/review/${c.id}/${r.id}`)), text('.')],
  ], f.severity === 'high' ? 'High' : 'Medium');
  let next = null;
  for (const x of all) {
    const doc = { ...x, findings: x.findings.map((y) => (y.code === code ? { ...y, issueKey: issue.key, filedAt: now, filedBy: actor } : y)), log: [...(x.log || []), event(now, actor, 'broad grant sent to an admin', `${f.title}: ${issue.key}${all.length > 1 ? ` (with ${keys})` : ''}`)] };
    if (x === r) next = doc.findings.find((y) => y.code === code);
    await d.store.set(kRes(campaignId, x.id), doc);
  }
  return { ...next, alsoOn: others.map((o) => o.key) };
}

/** Reviewer decision on one or more rows. Revocations run immediately and their outcome is stored with the decision. */
export async function decide(d, { campaignId, resourceId, accountIds, action, reason }, actor) {
  const c = await getCampaignDoc(d, campaignId);
  const r = await getResDoc(d, campaignId, resourceId);
  if (c.status !== 'open') throw new ReviewError('This campaign is closed.', 'LOCKED');
  if (r.reviewerId !== actor) throw new ReviewError(`Only the reviewer (${r.reviewerName}) can decide here. An admin can change the reviewer.`, 'FORBIDDEN');
  const ids = new Set(accountIds || []);
  if (!ids.size) throw new ReviewError('Select at least one person.');
  const at = d.now();
  const out = [];
  const results = [];
  for (const it of r.items) {
    if (!ids.has(it.accountId)) { out.push(it); continue; }
    let next;
    try {
      next = decideItem(it, { action, by: actor, at, reason }, { signedOff: r.status === 'signed-off' });
    } catch (e) {
      if (e instanceof ReviewError && e.code === 'LOCKED' && ids.size > 1) { out.push(it); results.push({ accountId: it.accountId, skipped: e.message }); continue; }
      throw e;
    }
    if (action === 'revoke') next = await executeRevocation(d, c, r, next, actor);
    else next = { ...next, revocation: null };
    out.push(next);
    results.push({ accountId: it.accountId, status: next.revocation?.status || 'certified' });
  }
  const changed = results.filter((x) => !x.skipped).length;
  const log = [...(r.log || []), event(at, actor, action === 'revoke' ? 'revoked' : 'certified', `${changed} ${changed === 1 ? 'person' : 'people'}${reason ? `: ${reason}` : ''}${action === 'revoke' ? ` (${results.map((x) => x.status).filter(Boolean).join(', ')})` : ''}`)];
  const doc = { ...r, items: out, log, status: r.status === 'not-started' ? 'in-review' : r.status };
  await d.store.set(kRes(campaignId, resourceId), doc);
  return { results, summary: resourceSummary(doc) };
}

export async function signOff(d, { campaignId, resourceId, note }, actor) {
  const c = await getCampaignDoc(d, campaignId);
  const r = await getResDoc(d, campaignId, resourceId);
  if (r.reviewerId !== actor) throw new ReviewError('Only the reviewer can sign off.', 'FORBIDDEN');
  if (r.status === 'signed-off') return resourceSummary(r);
  const ok = canSignOff(r.items);
  if (!ok.ok) throw new ReviewError(`${ok.pending} ${ok.pending === 1 ? 'person still needs' : 'people still need'} a decision.`);
  const now = d.now();
  const k = counts(r.items);
  const doc = { ...r, status: 'signed-off', signedOffAt: now, signedOffBy: actor, signOffNote: String(note || '').slice(0, 500), log: [...(r.log || []), event(now, actor, 'signed off', `${k.certified} certified, ${k.total - k.certified} revoked${note ? `: ${note}` : ''}`)] };
  await d.store.set(kRes(campaignId, resourceId), doc);
  if (r.workItemKey) {
    await d.jira.comment(r.workItemKey, adf([text(`Signed off in Recertify: ${k.certified} certified, ${k.total - k.certified} revoked, ${Date.parse(now) > Date.parse(c.dueAt) ? 'after' : 'before'} the due date.`)])).catch(() => {});
    await d.jira.transitionToDone(r.workItemKey).catch(() => {});
  }
  return resourceSummary(doc);
}

/**
 * Re-reads the access of a resource and checks every revocation: gone -> verified; still there -> the remaining
 * paths. Also notes admin work items moved to Done. Runs from the sweep and from the screen.
 */
export async function verifyRevocations(d, { campaignId, resourceId }, actor = 'scheduler') {
  const c = await getCampaignDoc(d, campaignId);
  const r = await getResDoc(d, campaignId, resourceId);
  const revoked = r.items.filter((i) => i.decision?.action === 'revoke' && i.revocation && i.revocation.status !== 'failed' && !i.revocation.verifiedAt);
  if (!revoked.length) return { checked: 0 };
  const access = await readAccess(d, r, c.createdBy);
  const now = d.now();
  const current = new Map(access.items.map((i) => [i.accountId, i]));
  let verified = 0;
  const items = [];
  for (const it of r.items) {
    if (!revoked.includes(it)) { items.push(it); continue; }
    const steps = [];
    for (const s of it.revocation.steps) {
      if (s.mode === 'manual' && s.issueKey && !s.adminDoneAt) {
        const st = await d.jira.issueStatus(s.issueKey).catch(() => null);
        steps.push(st?.category === 'done' ? { ...s, adminDoneAt: st.resolvedAt || now } : s);
      } else steps.push(s);
    }
    const still = current.get(it.accountId);
    const rev = { ...it.revocation, steps, checkedAt: now };
    if (!still) { rev.verifiedAt = now; rev.status = 'done'; verified++; } else rev.remaining = still.paths.map(describePath);
    items.push({ ...it, revocation: rev });
  }
  const doc = { ...r, items, log: verified ? [...(r.log || []), event(now, actor, 'revocations verified', `${verified} of ${revoked.length} no longer ${verified === 1 ? 'has' : 'have'} access`)] : r.log };
  await d.store.set(kRes(campaignId, resourceId), doc);
  return { checked: revoked.length, verified };
}

// ---------------- report, close, sweep ----------------

async function loadAll(d, c) {
  const docs = {};
  const resources = [];
  for (const rid of c.resourceIds) {
    const r = await d.store.get(kRes(c.id, rid));
    if (!r) continue;
    docs[rid] = r.items || [];
    resources.push({ ...r, items: undefined });
  }
  const log = [...(c.log || []), ...resources.flatMap((r) => (r.log || []).map((e) => ({ ...e, detail: `${r.key}: ${e.detail}` })))].sort((a, b) => a.at.localeCompare(b.at));
  return { campaign: { ...c, resources, log }, docs };
}

export async function publishReport(d, { campaignId, spaceKey }, actor) {
  const c = await getCampaignDoc(d, campaignId);
  if (actor !== 'scheduler' && actor !== c.createdBy) await requireAdmin(d);
  const space = spaceKey || c.reportSpaceKey || (await getSettings(d)).reportSpaceKey;
  if (!space) throw new ReviewError('Pick the Confluence space for the evidence report.');
  const { campaign, docs } = await loadAll(d, c);
  campaign.ownerName = (await d.jira.user(c.createdBy).catch(() => null))?.displayName || null;
  const base = await d.jira.baseUrl();
  const model = buildReport(campaign, docs, d.now(), { findingState: await findingState(d, c, campaign.resources) });
  const html = reportStorage(model, { issueUrl: (k) => `${base}/browse/${k}` });
  const title = `Access review evidence: ${c.name}${c.demo ? ' (demo data)' : ''}`;
  // Demo data is reloaded often: its pages are reused by title instead of piling up in the space.
  const settings = c.demo ? await getSettings(d) : null;
  const demoKey = `${space}:${title}`;
  let page;
  try {
    page = await d.confluence.publishPage({ spaceKey: space, title, html, pageId: c.report?.pageId || settings?.demoPages?.[demoKey], reuseByTitle: Boolean(c.demo) });
    if (c.demo && settings?.demoPages?.[demoKey] !== page.id) await d.store.set(SETTINGS, { ...(await getSettings(d)), demoPages: { ...(settings.demoPages || {}), [demoKey]: page.id } });
  } catch (e) {
    // Confluence titles are unique per space: a second campaign with the same name gets its opening date.
    if (e.status !== 400 || c.report?.pageId) throw e;
    page = await d.confluence.publishPage({ spaceKey: space, title: `${title} (opened ${c.createdAt.slice(0, 10)})`, html });
  }
  const now = d.now();
  const next = { ...c, reportSpaceKey: space, report: { pageId: page.id, url: page.url, at: now }, log: [...(c.log || []), event(now, actor, 'report published', page.url)] };
  await d.store.set(kCampaign(c.id), next);
  return next.report;
}

export async function exportCsv(d, { campaignId }) {
  const c = await getCampaignDoc(d, campaignId);
  const { campaign, docs } = await loadAll(d, c);
  return { filename: `recertify-${c.name.replace(/[^\w-]+/g, '-').toLowerCase()}.csv`, csv: reportCsv(buildReport(campaign, docs, d.now())) };
}

export async function closeCampaign(d, { campaignId, force }, actor) {
  await requireAdmin(d);
  const c = await getCampaignDoc(d, campaignId);
  if (c.status === 'closed') return { status: 'closed' };
  const res = (await Promise.all(c.resourceIds.map((rid) => d.store.get(kRes(c.id, rid))))).filter(Boolean);
  const check = canClose({ resources: res });
  if (!check.ok && !force) throw new ReviewError(`Still open: ${check.open.join(', ')}. Close anyway to record them as not reviewed.`, 'OPEN_REVIEWS');
  const now = d.now();
  await d.store.set(kCampaign(c.id), { ...c, status: 'closed', closedAt: now, log: [...(c.log || []), event(now, actor, 'campaign closed', check.ok ? 'all resources signed off' : `closed with open reviews: ${check.open.join(', ')}`)] });
  let report = null;
  if (c.reportSpaceKey || (await getSettings(d)).reportSpaceKey) report = await publishReport(d, { campaignId }, actor).catch((e) => ({ error: String(e.message || e) }));
  return { status: 'closed', report };
}

/** Scheduled: reminders and escalations on the review tasks, verification of revocations. */
export async function sweep(d) {
  const ids = (await d.store.get('campaigns:index')) || [];
  const done = [];
  for (const id of ids) {
    const c = await d.store.get(kCampaign(id));
    if (!c || c.status !== 'open') continue;
    for (const rid of c.resourceIds) {
      let r = await d.store.get(kRes(id, rid));
      if (!r?.snapshotAt) continue;
      for (const n of noticesDue(r, { dueAt: c.dueAt, now: d.now() })) {
        if (!r.workItemKey) break;
        const k = counts(r.items);
        const body = n.kind === 'remind'
          ? adf([mention(r.reviewerId), text(` reminder: the access review of ${r.key} is due in ${n.daysLeft} day${n.daysLeft === 1 ? '' : 's'}. ${k.pending} of ${k.total} people still need a decision. `), link('Open the review', await appLink(d, `/review/${id}/${rid}`))])
          : adf([mention(r.reviewerId), text(` the access review of ${r.key} is ${n.daysLate} day${n.daysLate === 1 ? '' : 's'} overdue (${k.pending} of ${k.total} undecided). Escalated to the campaign owner `), mention(c.createdBy), text('. '), link('Open the review', await appLink(d, `/review/${id}/${rid}`))]);
        try {
          await d.jira.comment(r.workItemKey, body);
          r = { ...r, notices: [...(r.notices || []), { key: n.key, at: d.now() }], log: [...(r.log || []), event(d.now(), 'scheduler', n.kind === 'remind' ? 'reminder sent' : 'escalated to owner', `${r.workItemKey}: ${k.pending} undecided`)] };
          await d.store.set(kRes(id, rid), r);
          done.push({ campaign: id, resource: rid, notice: n.key });
        } catch (e) {
          console.error('[recertify] notice failed', rid, e.message);
        }
      }
      if (r.items.some((i) => i.revocation && !i.revocation.verifiedAt && i.revocation.status !== 'failed')) {
        const v = await verifyRevocations(d, { campaignId: id, resourceId: rid }).catch((e) => ({ error: e.message }));
        if (v.checked) done.push({ campaign: id, resource: rid, verify: v });
      }
    }
  }
  return done;
}

// ---------------- Rovo / questions ----------------

/** Broad grants as Rovo tells them: the same title and text as the banner on the review page, and the admin work item. */
async function findingsOut(d, c, r) {
  const base = await d.jira.baseUrl();
  return (await findingsWithScope(d, c, r)).map((f) => ({ severity: f.severity, finding: f.title, detail: f.text, adminWorkItem: f.issueKey ? `${base}/browse/${f.issueKey}` : null, ...(f.alsoOn?.length ? { sameGrantAlsoOn: f.alsoOn } : {}) }));
}

/** "Who has access to X and why?" over the latest snapshot that covers resource key X. */
export async function whoHasAccess(d, { resource }) {
  const key = String(resource || '').trim().toUpperCase();
  const ids = (await d.store.get('campaigns:index')) || [];
  for (const id of ids) {
    const c = await d.store.get(kCampaign(id));
    const rid = c?.resourceIds?.find((x) => x.slice(2).toUpperCase() === key || x.toUpperCase() === key);
    if (!rid) continue;
    const r = await d.store.get(kRes(id, rid));
    if (!r?.snapshotAt) continue;
    return {
      resource: `${r.key} ${r.name}`, campaign: c.name, snapshotAt: r.snapshotAt, reviewer: r.reviewerName,
      broadGrants: await findingsOut(d, c, r),
      people: r.items.map((i) => ({ name: i.displayName, why: i.paths.map(describePath), flags: i.flags.map((f) => FLAG_LABEL[f] || f), lastActivity: i.lastActivity, decision: i.decision ? `${i.decision.action} (${i.decision.reason || 'no reason'})` : 'pending', revocation: i.revocation?.status || null })),
      review: await appLink(d, `/review/${c.id}/${r.id}`),
    };
  }
  return { error: `No access review covers ${key} yet. Open a campaign in Recertify that includes it.` };
}

export async function campaignStatus(d) {
  const ids = (await d.store.get('campaigns:index')) || [];
  const out = [];
  for (const id of ids.slice(0, 5)) {
    const c = await getCampaign(d, { id });
    out.push({ name: c.name, status: c.status, due: c.dueAt.slice(0, 10), progress: c.progress, report: c.report?.url || null,
      resources: c.resources.map((r) => ({ resource: `${r.key} ${r.name}`, reviewer: r.reviewerName, status: r.status, pending: r.counts.pending, revoked: r.counts.revoked + r.counts['revoke-ticketed'], certified: r.counts.certified, broadGrants: (r.findings || []).map((f) => {
        const fu = c.findings.find((x) => x.code === f.code)?.followUp;
        return `${f.title}${fu ? ` (${fu.text})` : f.issueKey ? ` (admin work item ${f.issueKey})` : ''}`;
      }) })) });
  }
  return { campaigns: out };
}

/** Latest campaign (open first) with a snapshot of resource key X: { c, r }. */
async function findResource(d, key, { openOnly = false } = {}) {
  const k = String(key || '').trim().toUpperCase();
  const ids = (await d.store.get('campaigns:index')) || [];
  const found = [];
  for (const id of ids) {
    const c = await d.store.get(kCampaign(id));
    const rid = c?.resourceIds?.find((x) => x.slice(2).toUpperCase() === k || x.toUpperCase() === k);
    if (!rid) continue;
    const r = await d.store.get(kRes(id, rid));
    if (r?.snapshotAt) found.push({ c, r });
  }
  const open = found.find((x) => x.c.status === 'open');
  if (openOnly) return open || null;
  return open || found[0] || null;
}

/**
 * Who should review this project or space, from Teamwork Graph: the teams linked to it and, among their members,
 * the people who have access here and use it (admins first). Runs as the signed-in user (graph results are
 * permission-filtered); degrades to a reason when the graph is not available on the site.
 */
export async function suggestReviewer(d, { resource, campaignId, resourceId }) {
  let c; let r;
  if (campaignId && resourceId) { c = await getCampaignDoc(d, campaignId); r = await getResDoc(d, campaignId, resourceId); } else {
    const f = await findResource(d, resource);
    if (!f) return { error: `No access review covers ${String(resource || '').toUpperCase()} yet. Open a campaign in Recertify that includes it.` };
    ({ c, r } = f);
  }
  const base = { resource: `${r.key} ${r.name}`, campaign: c.name, currentReviewer: { name: r.reviewerName, why: r.reviewerSource }, source: 'Teamwork Graph' };
  if (!d.graph || !d.cloudId) return { ...base, teams: [], candidates: [], note: 'Teamwork Graph is not reachable from here.' };
  let teams;
  try {
    teams = await d.graph.teamsFor(d.graph.resourceAri({ cloudId: d.cloudId, kind: r.kind, projectId: r.projectId, spaceId: r.spaceId }));
  } catch (e) {
    console.error('[recertify] teamwork graph', e?.message || e);
    return { ...base, teams: [], candidates: [], note: 'Teamwork Graph did not answer for this site (it is in preview).' };
  }
  if (!teams.length) return { ...base, teams: [], candidates: [], note: `No team is linked to ${r.key} in Teamwork Graph. Link the owning team on its team profile (Team links) to get a suggestion.` };
  const site = await d.jira.baseUrl();
  const members = [];
  let answered = 0;
  for (const t of teams.slice(0, 3)) {
    const list = await d.graph.members(t.id).then((l) => { answered += 1; return l; }, (e) => { console.error('[recertify] teamwork graph members', e?.message || e); return []; });
    t.members = list.length;
    t.url = `${site}/people/team/${t.id.split('/').pop()}`;
    members.push(...list.map((m) => ({ ...m, team: t.name })));
  }
  // No member list came back: say so instead of a verdict on an empty team.
  if (!answered) return { ...base, teams: [], candidates: [], note: 'Teamwork Graph did not answer for this site (it is in preview).' };
  const ranked = rankReviewers({ members, items: r.items || [], currentReviewerId: r.reviewerId, now: d.now() });
  const top = ranked.candidates[0];
  // One verdict for the screen and Rovo: a reviewer already in the owning team stays; otherwise the best candidate.
  const recommendation = ranked.currentInTeam
    ? { change: false, text: `Keep ${r.reviewerName}: already a member of ${teams[0].name}, the team that owns ${r.key}.` }
    : top ? { change: true, accountId: top.accountId, name: top.name, text: `${r.reviewerName} is not in ${teams.map((t) => t.name).join(' or ')}. Hand the review to ${top.name} (${top.why}).` }
      : { change: false, text: `${r.reviewerName} is not in ${teams.map((t) => t.name).join(' or ')}, and no member of it has active access here: keep the current reviewer.` };
  return {
    ...base,
    recommendation,
    currentReviewer: { ...base.currentReviewer, inOwningTeam: ranked.currentInTeam },
    teams: teams.map((t) => ({ name: t.name, members: t.members ?? null, url: t.url || null })),
    candidates: ranked.candidates.map((x) => ({ accountId: x.accountId, name: x.name, why: x.why })),
    note: ranked.candidates.length ? null : 'No member of the linked team has active access here.',
  };
}

/**
 * Revoke one person's access from Rovo ("revoke Max Taylor from PAY, reason ..."). Same rules as the screen: only
 * the assigned reviewer of an open review can do it, a reason is required; direct access is removed and checked
 * again at once, shared access becomes an admin work item.
 */
export async function revokeAccess(d, { resource, person, reason }, actor) {
  if (!actor) throw new ReviewError('Rovo did not say who is asking, so nothing was revoked.', 'FORBIDDEN');
  const f = await findResource(d, resource, { openOnly: true });
  if (!f) throw new ReviewError(`No open access review covers ${String(resource || '').toUpperCase()}.`, 'NOT_FOUND');
  const { c, r } = f;
  const q = String(person || '').trim().toLowerCase();
  if (!q) throw new ReviewError('Say whose access to revoke.');
  const exact = r.items.filter((i) => i.displayName.toLowerCase() === q || i.accountId === person);
  const matches = exact.length ? exact : r.items.filter((i) => i.displayName.toLowerCase().includes(q));
  if (!matches.length) throw new ReviewError(`Nobody called "${person}" has access to ${r.key} in this review.`, 'NOT_FOUND');
  if (matches.length > 1) throw new ReviewError(`"${person}" matches ${matches.map((i) => i.displayName).join(', ')}: say which one.`);
  const it = matches[0];
  const out = await decide(d, { campaignId: c.id, resourceId: r.id, accountIds: [it.accountId], action: 'revoke', reason }, actor);
  let status = out.results[0]?.status;
  let verified = false;
  if (status === 'done') {
    const v = await verifyRevocations(d, { campaignId: c.id, resourceId: r.id }, actor).catch(() => null);
    verified = Boolean(v?.verified);
  }
  const after = (await getResDoc(d, c.id, r.id)).items.find((i) => i.accountId === it.accountId);
  const ticket = (after?.revocation?.steps || []).find((s) => s.issueKey)?.issueKey || null;
  const base = await d.jira.baseUrl();
  if (status === 'done') status = verified ? 'Access removed by Recertify and verified gone.' : 'Access removed by Recertify; the next check confirms it is gone.';
  else if (status === 'ticketed') status = `This access comes through a shared group or the permission scheme, so Recertify opened ${ticket} for an admin with the exact steps.`;
  else if (status === 'partial') status = `Partly removed; the rest is in admin work item ${ticket}.`;
  else status = 'The revocation failed; the reviewer can retry in Recertify.';
  return {
    person: it.displayName, resource: `${r.key} ${r.name}`, campaign: c.name, reason: after?.decision?.reason, result: status,
    adminWorkItem: ticket ? `${base}/browse/${ticket}` : null, review: await appLink(d, `/review/${c.id}/${r.id}`),
  };
}

// ---------------- demo data (for evaluators: one click after install) ----------------

const DEMO_OPEN_DAYS_AGO = 6;

/**
 * Last quarter's reviewer kept a flagged person for a reason that answers the flag (an auditor reads "kept" next to
 * "Guest account" and wants the why), not the generic "still needs access".
 */
export function demoKeepReason(flags, r, isReviewer = false, isApp = false) {
  const f = new Set(flags);
  const where = r.kind === KINDS.jira ? 'project' : 'space';
  if (f.has('inactive')) return 'Deactivated by IT when they left: cannot sign in; the role goes with the account clean-up';
  if (f.has('guest')) return 'External partner under contract to year end; re-checked next quarter';
  if (f.has('no-product-access')) return 'Licence paused during parental leave: cannot sign in until it is restored';
  if (f.has('broad-only')) return 'Only through a broad group: covered by the broad-grant admin work item, not by person';
  if (f.has('admin')) return isReviewer ? `Reviewer and ${where} admin: owns the ${where} configuration` : `Second ${where} admin, covers when the owner is away`;
  if (isApp) return 'Service account of an integration in use here; its owner confirmed it';
  return 'Still needs access for their job';
}
// Demo sites carry integration users with a person-like account ("OneAtlassian Bitbucket"): never a demo leaver.
const serviceLike = (u) => isAppLike(u) || /(^|\s)(one\s?atlassian|bitbucket|jira|confluence|statuspage|opsgenie|trello)(\d|\s|$)/i.test(String(u?.displayName || ''));
const quarter = (iso) => `Q${Math.floor(new Date(iso).getUTCMonth() / 3) + 1} ${new Date(iso).getUTCFullYear()}`;
const plusDays = (iso, n) => new Date(Date.parse(iso) + n * 86400000).toISOString();

/**
 * Starts a demo access review on this site's own projects and spaces (the caller becomes the campaign owner;
 * project leads and space admins become reviewers). The screen then takes the snapshots one resource at a time and
 * calls demoHistory. Nothing is revoked until someone decides.
 */
export async function demoStart(d, input = {}, actor) {
  await demoClear(d); // admins only; a second click starts over instead of stacking demo reviews
  const [projects, spaces, settings] = await Promise.all([d.jira.listProjects(), d.confluence.listSpaces().catch(() => []), getSettings(d)]);
  if (!projects.length) throw new ReviewError('This site has no Jira project to review yet.');
  const usable = projects.filter((p) => p.type !== 'service_desk');
  // A tracking project saved earlier may have been deleted since, and a service project is not used for the admin
  // work items of a demo (SLAs, request types, security fields): only keep one that still exists and is plain Jira.
  const exists = (k) => k && usable.some((p) => p.key === k);
  const saved = [input.trackingProjectKey, settings.trackingProjectKey].find(exists);
  const tracking = saved || (usable.find((p) => p.leadId === actor) || usable[0] || projects[0]).key;
  let pickProjects = input.projects;
  if (!pickProjects?.length) {
    // Projects with people in their roles make a better demo than empty ones: look at a few, keep the busiest. The
    // project an admin chose for the admin work items is where tickets go, not something to review.
    const pool = usable.filter((p) => p.key !== saved);
    const look = [...pool.filter((p) => p.leadId === actor), ...pool.filter((p) => p.leadId !== actor)].slice(0, 6);
    // Score = real people in the roles and the permission scheme (groups expanded; apps, bots, add-ons role left out).
    const members = new Map();
    const groupPeople = async (gid) => {
      if (!members.has(gid)) members.set(gid, d.jira.groupMembers(gid).then((l) => l.filter((u) => u.active !== false && !isAppLike(u)).map((u) => u.accountId)).catch(() => []));
      return members.get(gid);
    };
    const scored = await Promise.all(look.map(async (p, i) => {
      const [roles, grants] = await Promise.all([d.jira.projectRoles(p.key).catch(() => []), d.jira.browseGrants(p.key).then((g) => g.grants).catch(() => [])]);
      const ids = new Set();
      for (const role of [...roles, { name: 'scheme', actors: grants }]) {
        if (role.name === ADDONS_ROLE) continue;
        for (const a of role.actors || []) {
          if (a.type === 'user' && a.accountId) ids.add(a.accountId);
          else if (a.type === 'group') for (const id of await groupPeople(a.groupId)) ids.add(id);
        }
      }
      return { key: p.key, score: ids.size, i };
    }));
    pickProjects = scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.i - b.i).slice(0, 3).map((x) => x.key);
    if (!pickProjects.length) pickProjects = look.slice(0, 1).map((p) => p.key);
  }
  let pickSpaces = input.spaces;
  if (!pickSpaces?.length) {
    // The space with the most people or groups in its permissions (personal and empty spaces make a poor demo).
    const scored = await Promise.all(spaces.slice(0, 6).map(async (s, i) => {
      const perms = await d.confluence.permissions(s.id).catch(() => []);
      const principals = new Set(perms.filter((x) => ['user', 'group'].includes(x.principal?.type)).map((x) => `${x.principal.type}:${x.principal.id}`));
      return { key: s.key, score: principals.size, i };
    }));
    pickSpaces = scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.i - b.i).slice(0, 1).map((x) => x.key);
  }
  if (settings.trackingProjectKey && settings.trackingProjectKey !== tracking) await d.store.set(SETTINGS, { ...settings, trackingProjectKey: tracking });
  const reportSpaceKey = input.reportSpaceKey || settings.reportSpaceKey || pickSpaces[0] || null;
  const openedAt = plusDays(d.now(), -DEMO_OPEN_DAYS_AGO);
  const name = `${quarter(d.now())} access review`;
  const out = await createCampaign({ ...d, now: () => openedAt }, { name, dueDate: plusDays(d.now(), 21).slice(0, 10), projects: pickProjects, spaces: pickSpaces, trackingProjectKey: tracking, reportSpaceKey }, actor);
  const c = await getCampaignDoc(d, out.id);
  await d.store.set(kCampaign(out.id), { ...c, demo: true });
  if (!settings.reportSpaceKey && reportSpaceKey) await d.store.set(SETTINGS, { ...(await getSettings(d)), reportSpaceKey });
  return out;
}

/**
 * The previous quarter's review, closed and signed off, built from the current snapshot: it gives the home its
 * history and the open review its "new since last review" rows (people missing last quarter: one per resource, the
 * first active person who gets access only through a group). Each resource also had one revocation last quarter,
 * like a real review: a person who has access elsewhere on the site but not here today (removed then, verified gone),
 * so the history is consistent with today's snapshot. Resources nobody can access are left out. Marked as demo data.
 */
export async function demoHistory(d, { campaignId }, actor) {
  await requireAdmin(d);
  let c = await getCampaignDoc(d, campaignId);
  if (!c.demo) throw new ReviewError('History is only generated for demo reviews.');
  if (c.historyId) return { id: c.historyId };
  // An empty resource (0 people) says nothing in a demo: drop it from the open review and close its task.
  const docs = {};
  for (const rid of c.resourceIds) docs[rid] = await d.store.get(kRes(c.id, rid));
  const empty = c.resourceIds.filter((rid) => docs[rid]?.snapshotAt && !docs[rid].items?.length);
  if (empty.length && empty.length < c.resourceIds.length) {
    for (const rid of empty) if (docs[rid].workItemKey) await d.jira.transitionToDone(docs[rid].workItemKey).catch(() => {});
    c = { ...c, resourceIds: c.resourceIds.filter((rid) => !empty.includes(rid)), log: [...(c.log || []), event(d.now(), 'app', 'resources left out', `${empty.map((rid) => docs[rid].key).join(', ')}: nobody has access`)] };
    await d.store.set(kCampaign(c.id), c);
  }
  const id = d.newId();
  const openedAt = plusDays(c.createdAt, -91);
  const dueAt = `${plusDays(openedAt, 14).slice(0, 10)}T23:59:59.000Z`;
  const closedAt = plusDays(openedAt, 13);
  const resourceIds = [];
  const log = [event(openedAt, actor, 'campaign opened', `${c.resourceIds.length} resources, due ${dueAt.slice(0, 10)}`)];
  // People seen anywhere in this review: last quarter's revoked person comes from here.
  const pool = new Map();
  for (const rid of c.resourceIds) for (const i of docs[rid]?.items || []) if (i.active && !serviceLike(i)) pool.set(i.accountId, i);
  const usedRevoked = new Set();
  // Last quarter's revoked person still works here today, on another project or space of this review: the reason says
  // where they went, never "left the company". Reviewers are not revoked anywhere (they review today).
  const reviewers = new Set(c.resourceIds.map((rid) => docs[rid]?.reviewerId).filter(Boolean));
  const whereNow = (accountId, except) => {
    const rs = c.resourceIds.map((rid) => docs[rid]).filter((x) => x?.snapshotAt && x.id !== except && x.items?.some((i) => i.accountId === accountId));
    return (rs.find((x) => x.items.find((i) => i.accountId === accountId).paths.some((p) => !p.broad)) || rs[0])?.name || null;
  };
  // Q3 kept structural flags on at most one person per resource (the one with the strongest reason): a closed review
  // with a dozen flagged people "kept" reads as a rubber stamp, and an auditor reads the reason next to the one kept.
  const KEEP_ORDER = ['inactive', 'admin', 'no-product-access', 'guest', 'broad-only'];
  let n = 0;
  for (const rid of c.resourceIds) {
    const r = docs[rid];
    if (!r?.snapshotAt) continue;
    const drop = r.items.find((i) => i.active && i.paths.length && i.paths.every((p) => /group/.test(p.type)) && !i.flags.includes('admin'));
    const signedOffAt = plusDays(openedAt, 3 + (n % 4) * 2);
    // Activity seen today says nothing about last quarter: Q3 keeps only the structural flags, on one person at most.
    const structural = (i) => i.flags.filter((f) => !['new-since-last', 'stale', 'never-active', 'regranted'].includes(f));
    const rank = (i) => Math.min(...structural(i).map((f) => (KEEP_ORDER.includes(f) ? KEEP_ORDER.indexOf(f) : 99)), 99) + (serviceLike(i) ? 50 : 0);
    const flaggedKept = r.items.filter((i) => i !== drop && structural(i).length).sort((a, b) => rank(a) - rank(b))[0] || null;
    const items = r.items.filter((i) => i !== drop).map((i) => {
      const flags = i === flaggedKept ? structural(i) : [];
      return {
        ...i, flags, lastActivity: i.lastActivity && i.lastActivity < openedAt ? i.lastActivity : null, activityChecked: Boolean(i.lastActivity && i.lastActivity < openedAt),
        decision: { action: 'certify', by: r.reviewerId, at: plusDays(signedOffAt, -0.1), reason: demoKeepReason(flags, r, i.accountId === r.reviewerId, serviceLike(i)) }, revocation: null,
      };
    });
    const here = new Set(r.items.map((i) => i.accountId));
    const gone = [...pool.values()].filter((p) => !here.has(p.accountId) && !reviewers.has(p.accountId) && !usedRevoked.has(p.accountId));
    let leaver = gone[0] || null;
    let reason = leaver && whereNow(leaver.accountId, r.id) ? `Moved to ${whereNow(leaver.accountId, r.id)} in July, no work in ${r.name} since` : 'Moved to another team in July, no work here since';
    // Everyone on the site is here already: last quarter's revoked person is back today ("back after a revocation").
    let back = null;
    if (!leaver) {
      const ok = (i) => i !== drop && i !== flaggedKept && i.active && !serviceLike(i) && !reviewers.has(i.accountId) && !usedRevoked.has(i.accountId);
      back = r.items.find((i) => ok(i) && !i.flags.includes('admin')) || r.items.find(ok);
      if (back) {
        leaver = back; items.splice(items.findIndex((i) => i.accountId === back.accountId), 1);
        reason = `Temporary access for the July audit, removed when it ended`;
      }
    }
    if (leaver) {
      usedRevoked.add(leaver.accountId);
      const path = r.kind === KINDS.jira
        ? { type: 'role-user', roleId: r.items.flatMap((i) => i.paths).find((p) => p.type === 'role-user' && !/admin/i.test(p.roleName))?.roleId || '0', roleName: r.items.flatMap((i) => i.paths).find((p) => p.type === 'role-user' && !/admin/i.test(p.roleName))?.roleName || 'Member' }
        : { type: 'space-user', permissionIds: [], operations: ['read/space'], admin: false };
      const at = plusDays(signedOffAt, -1);
      items.push({ accountId: leaver.accountId, displayName: leaver.displayName, accountType: leaver.accountType, active: true, paths: [path], flags: ['stale'], lastActivity: null, activityChecked: true,
        decision: { action: 'revoke', by: r.reviewerId, at, reason },
        revocation: { status: 'done', at, by: r.reviewerId, verifiedAt: plusDays(at, 0.05), checkedAt: plusDays(at, 0.05), steps: [{ label: describePath(path), mode: 'api', ok: true, by: 'reviewer', at }] } });
      items.sort((x, y) => x.displayName.localeCompare(y.displayName));
    }
    n++;
    const k = counts(items);
    const revoked = k.total - k.certified;
    await d.store.set(kRes(id, rid), {
      ...r, items, status: 'signed-off', snapshotAt: openedAt, signedOffAt, signedOffBy: r.reviewerId, signOffNote: '', previousCampaignId: null, workItemKey: null, notices: [], demo: true,
      log: [event(openedAt, actor, 'snapshot taken', `${items.length} people, reviewer ${r.reviewerName} (${r.reviewerSource})`),
        ...(leaver ? [event(plusDays(signedOffAt, -1), r.reviewerId, 'revoked', `1 person: ${reason} (done)`), event(plusDays(signedOffAt, -0.95), 'scheduler', 'revocations verified', '1 of 1 no longer has access')] : []),
        event(signedOffAt, r.reviewerId, 'signed off', `${k.certified} certified, ${revoked} revoked`)],
    });
    // Flags against last quarter: new since then, and back after its revocation.
    const current = markNewSince(r.items, items).map((i) => (back && i.accountId === back.accountId && !i.flags.includes('regranted') ? { ...i, flags: [...i.flags, 'regranted'] } : i));
    await d.store.set(kRes(c.id, rid), { ...r, previousCampaignId: id, items: current });
    resourceIds.push(rid);
  }
  const name = `${quarter(openedAt)} access review`;
  // Last quarter's broad grants were sent to an admin too: one real work item for all of them. They are still in today's
  // snapshot, so the work item stays open and the closed review says they were carried over (not "all clean").
  const q3Findings = new Map();
  for (const rid of resourceIds) for (const f of docs[rid].findings || []) if (!q3Findings.has(f.code)) q3Findings.set(f.code, f);
  if (q3Findings.size && c.trackingProjectKey) {
    try {
      const issue = await adminTicket(d, { ...c, name }, `Narrow access: ${q3Findings.size} broad grant${q3Findings.size === 1 ? '' : 's'} (${name}, demo data)`, [
        [text(`Broad grants found by the ${name} (demo data): `), text([...q3Findings.values()].map((f) => f.title).join('; ')), text('.')],
        [text('Demo data: this work item stands for last quarter\'s ticket. The grants were not narrowed before that review closed, so they are carried over: the open review reports them again.')],
      ], 'Medium');
      for (const rid of resourceIds) {
        const q = await d.store.get(kRes(id, rid));
        if (!(q.findings || []).length) continue;
        await d.store.set(kRes(id, rid), { ...q, findings: q.findings.map((f) => ({ ...f, issueKey: issue.key, filedAt: plusDays(q.signedOffAt, -0.5), filedBy: q.reviewerId })),
          log: [...q.log, event(plusDays(q.signedOffAt, -0.5), q.reviewerId, 'broad grant sent to an admin', `${q.findings.map((f) => f.title).join('; ')}: ${issue.key}`)] });
      }
    } catch (e) { console.error('[recertify] demo history ticket', e?.message || e); }
  }
  log.push(event(closedAt, actor, 'campaign closed', 'all resources signed off'));
  await d.store.set(kCampaign(id), { id, name, status: 'closed', demo: true, createdAt: openedAt, createdBy: c.createdBy, dueAt, closedAt, trackingProjectKey: c.trackingProjectKey, reportSpaceKey: c.reportSpaceKey, resourceIds, log });
  await d.store.set(kCampaign(c.id), { ...c, historyId: id });
  const ids = (await d.store.get('campaigns:index')) || [];
  const at = ids.indexOf(c.id);
  await d.store.set('campaigns:index', [...ids.slice(0, at + 1), id, ...ids.slice(at + 1)].filter((x, i, a) => a.indexOf(x) === i));
  // The evidence of last quarter is dated when it was closed, not today.
  if (c.reportSpaceKey) await publishReport({ ...d, now: () => closedAt }, { campaignId: id }, actor).catch((e) => console.error('[recertify] demo report', e?.message || e));
  return { id };
}

/** Removes demo reviews from the list (their Jira work items and pages stay; nothing is undone on the site). */
export async function demoClear(d) {
  await requireAdmin(d);
  const ids = (await d.store.get('campaigns:index')) || [];
  const keep = [];
  for (const id of ids) if (!(await d.store.get(kCampaign(id)))?.demo) keep.push(id);
  await d.store.set('campaigns:index', keep);
  return { removed: ids.length - keep.length };
}
