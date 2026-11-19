// Review rules: risk flags, comparison with the previous campaign, decisions, revocation plan, sign-off.
// Pure: no I/O, `now` is always passed in.

import { AUTO_REMOVABLE, describePath } from './snapshot.js';

export class ReviewError extends Error {
  constructor(message, code = 'INVALID') {
    super(message);
    this.code = code;
  }
}

export const FLAG_LABEL = {
  inactive: 'Account deactivated',
  guest: 'Guest account',
  'no-product-access': 'No product access',
  'broad-only': 'Only via a broad group',
  stale: 'No activity here in 90 days',
  'never-active': 'No recorded activity here',
  'new-since-last': 'New since last review',
  regranted: 'Back after a revocation',
  admin: 'Admin rights',
};

const DAY = 86400000;

/**
 * Guest in the product that owns the resource: a member of a "<product>-guests-<site>" group. A Confluence guest
 * group says nothing about Jira access (and the other way round), so only the resource's own product counts.
 */
export function isGuest(groups = [], product = 'jira') {
  const other = product === 'jira' ? /^confluence-/ : /^jira-/;
  return groups.some((g) => /-guests?(-|$)/.test(g) && !other.test(g));
}

/**
 * Adds risk flags. ctx.users[accountId] may carry { guest, productAccess } (from group/application role data),
 * ctx.activity[accountId] = ISO date of the last change this person made in the resource (or null when we looked and found none).
 */
export function flagItems(items, { now, users = {}, activity = {}, staleDays = 90, previous = null } = {}) {
  const prev = previous ? new Map(previous.map((i) => [i.accountId, i])) : null;
  return items.map((it) => {
    const flags = [];
    const u = users[it.accountId] || {};
    const viaGrant = coveredByFinding(it);
    if (!it.active) flags.push('inactive');
    if (u.guest) flags.push('guest');
    if (u.productAccess === false) flags.push('no-product-access');
    // A broad group already reported as a finding (one banner, one admin work item) is not repeated on each member.
    if (it.paths.length && it.paths.every((p) => p.broad) && it.paths.some((p) => !p.finding)) flags.push('broad-only');
    // Access that comes only through a broad grant shown as a finding is reviewed as that grant (banner, admin work
    // item): admin rights and activity of each member are not repeated as flags on every row.
    // Admin rights through a group are a property of the group (all its members have them): only individually granted
    // admin rights are flagged on the person.
    if (!viaGrant && it.paths.some((p) => !p.groupId && (p.admin || /admin/i.test(p.roleName || '')))) flags.push('admin');
    const last = Object.prototype.hasOwnProperty.call(activity, it.accountId) ? activity[it.accountId] : undefined;
    // Confluence records edits, not reads: for people who are in a space only through groups, "no contribution" says
    // little about use, so it is not flagged (the groups are reviewed as such). Direct grants keep the activity flags.
    const quiet = viaGrant || (it.paths.length > 0 && it.paths.every((p) => p.type === 'space-group'));
    if (!quiet && last === null) flags.push('never-active');
    else if (!quiet && last && Date.parse(now) - Date.parse(last) > staleDays * DAY) flags.push('stale');
    if (prev) {
      const before = prev.get(it.accountId);
      if (!before) flags.push('new-since-last');
      else if (before.decision?.action === 'revoke' && before.revocation && ['done', 'ticketed'].includes(before.revocation.status)) flags.push('regranted');
    }
    return { ...it, lastActivity: last ?? null, activityChecked: last !== undefined, flags, decision: it.decision || null, revocation: it.revocation || null };
  });
}

/** Every path of this person is a broad group already reported as a finding (one banner, one admin work item). */
export const coveredByFinding = (it) => it.paths.length > 0 && it.paths.every((p) => p.broad && p.finding);

/**
 * Suggestion shown to the reviewer: revoke dead or unused access (no activity here for over 90 days, or none at
 * all), look closer at risky or new access, else keep. Access that is new since the last review and never used yet
 * is "check", not "revoke": the person may just have joined.
 */
export function suggestion(item) {
  const f = new Set(item.flags);
  if (f.has('inactive')) return { action: 'revoke', why: 'The account is deactivated.' };
  if (f.has('regranted')) return { action: 'review', why: 'Access was revoked last time and is back.' };
  if (f.has('no-product-access')) return { action: 'revoke', why: 'The person cannot sign in to the product.' };
  if (f.has('stale')) return { action: 'revoke', why: 'No activity here in over 90 days.' };
  if (f.has('never-active') && !f.has('new-since-last')) return { action: 'revoke', why: 'No recorded activity in this project or space.' };
  if (f.has('never-active')) return { action: 'review', why: 'New since the last review and not active yet.' };
  if (f.has('guest') || f.has('broad-only') || f.has('new-since-last')) return { action: 'review', why: 'Check that this access is intended.' };
  if (item.paths && coveredByFinding(item)) return { action: 'keep', why: 'Only through a broad group: narrow the group (above), not the person.' };
  return { action: 'keep', why: 'Active and working here.' };
}

/**
 * Adds "new since last review" to people who were not in the previous review of the same resource (used when the
 * previous review is attached after the snapshot, e.g. demo history).
 */
export function markNewSince(items, previous) {
  const before = new Set((previous || []).map((i) => i.accountId));
  return items.map((it) => (before.has(it.accountId) || it.flags.includes('new-since-last') ? it : { ...it, flags: [...it.flags, 'new-since-last'] }));
}

/** Compares two snapshots of the same resource (by accountId). */
export function diffSnapshots(previous = [], current = []) {
  const p = new Map(previous.map((i) => [i.accountId, i]));
  const c = new Map(current.map((i) => [i.accountId, i]));
  const added = current.filter((i) => !p.has(i.accountId)).map((i) => i.accountId);
  const removed = previous.filter((i) => !c.has(i.accountId)).map((i) => i.accountId);
  const regranted = current
    .filter((i) => p.get(i.accountId)?.decision?.action === 'revoke' && ['done', 'ticketed'].includes(p.get(i.accountId)?.revocation?.status))
    .map((i) => i.accountId);
  const revokedStillThere = current
    .filter((i) => p.get(i.accountId)?.revocation?.status === 'done')
    .map((i) => i.accountId);
  return { added, removed, regranted, revokedStillThere };
}

/** Item status for screens and the report. */
export function itemStatus(item) {
  if (!item.decision) return 'pending';
  if (item.decision.action === 'certify') return 'certified';
  const r = item.revocation?.status;
  if (r === 'done') return 'revoked';
  if (r === 'ticketed') return 'revoke-ticketed';
  if (r === 'partial') return 'revoke-partial';
  if (r === 'failed') return 'revoke-failed';
  return 'revoke-pending';
}

export const QUICK_REASONS = ['Still needs access for their job', 'Left the team', 'Account deactivated', 'No longer needs access', 'Too broad: grant via a smaller group'];

/**
 * Records a decision. A revoke needs a reason (the auditor asks "why"); a decision is final once the revocation
 * ran or the resource was signed off.
 */
export function decide(item, { action, by, at, reason = '' }, { signedOff = false } = {}) {
  if (!['certify', 'revoke'].includes(action)) throw new ReviewError(`Unknown decision "${action}".`);
  if (!by) throw new ReviewError('A decision needs a reviewer.', 'FORBIDDEN');
  if (signedOff) throw new ReviewError('This review is signed off: decisions are final.', 'LOCKED');
  if (item.revocation && item.revocation.status !== 'failed') throw new ReviewError(`${item.displayName}: the revocation already ran.`, 'LOCKED');
  const why = String(reason || '').trim().slice(0, 500);
  if (action === 'revoke' && why.length < 3) throw new ReviewError('Say why access is revoked (at least a few words).');
  return { ...item, decision: { action, by, at, reason: why } };
}

/** Bulk decision over a selection; returns the new list and how many changed. Locked rows are skipped, not fatal. */
export function decideMany(items, accountIds, decision, opts) {
  const ids = new Set(accountIds);
  let changed = 0;
  const skipped = [];
  const out = items.map((it) => {
    if (!ids.has(it.accountId)) return it;
    try {
      const n = decide(it, decision, opts);
      changed++;
      return n;
    } catch (e) {
      if (!(e instanceof ReviewError) || e.code !== 'LOCKED') throw e; // a bad decision fails the whole batch
      skipped.push({ accountId: it.accountId, reason: e.message });
      return it;
    }
  });
  return { items: out, changed, skipped };
}

/**
 * Revocation plan for one item: one step per access path. Direct role membership and direct space permissions are
 * removed through the API; group-based and scheme-based access needs an admin (shared by other people/projects),
 * so the step carries the exact instruction for the work item.
 */
export function revocationPlan(item, resource) {
  return item.paths.map((p) => {
    const base = { pathType: p.type, label: describePath(p) };
    if (AUTO_REMOVABLE.has(p.type)) {
      if (p.type === 'role-user') return { ...base, mode: 'api', op: 'jira-remove-role-user', projectKey: resource.key, roleId: p.roleId, accountId: item.accountId };
      return { ...base, mode: 'api', op: 'confluence-remove-space-permissions', spaceKey: resource.key, spaceId: resource.id, permissionIds: p.permissionIds, accountId: item.accountId };
    }
    return { ...base, mode: 'manual', instruction: manualInstruction(item, resource, p) };
  });
}

function manualInstruction(item, resource, p) {
  const who = item.displayName; // the work item mentions the person; no raw account id in the text
  switch (p.type) {
    case 'role-group':
      return `${who} gets "${p.roleName}" in ${resource.key} through group "${p.groupName}". Either remove ${item.displayName} from group "${p.groupName}" (admin.atlassian.com > Directory > Groups; check the other projects that use this group first), or in ${resource.key} > Project settings > Access/People, add only the people who need it and remove the group from the role.`;
    case 'grant-group':
      return `${who} can ${p.permission.toLowerCase()} in ${resource.key} through group "${p.groupName}" in the permission scheme. Remove the person from the group (admin.atlassian.com > Directory > Groups) or replace the group grant with a project role (Jira settings > Issues > Permission schemes).`;
    case 'grant-user':
      return `${who} is named directly in the permission scheme of ${resource.key} for ${p.permission}. Remove that grant in Jira settings > Issues > Permission schemes (the scheme can be shared by other projects).`;
    case 'space-group':
      return `${who} has access to space ${resource.key} through group "${p.groupName}". Remove the person from the group (admin.atlassian.com > Directory > Groups) or remove the group in Space settings > Users > Space permissions.`;
    case 'space-role':
      return `${who} has the space role "${p.roleName}" in ${resource.key}. Remove it in Space settings > Users (space roles).`;
    default:
      return `Remove the access of ${who} to ${resource.key} (${describePath(p)}).`;
  }
}

/** Overall status after executing the steps. outcomes: [{ ok: boolean, mode, issueKey?, error? }] */
export function revocationStatus(outcomes) {
  if (!outcomes.length) return 'failed';
  const failed = outcomes.filter((o) => !o.ok).length;
  const manual = outcomes.filter((o) => o.ok && o.mode === 'manual').length;
  if (failed === outcomes.length) return 'failed';
  if (failed) return 'partial';
  if (manual) return 'ticketed';
  return 'done';
}

/** A reviewer can sign off a resource only when every row has a decision. */
export function canSignOff(items) {
  const pending = items.filter((i) => !i.decision).length;
  return { ok: pending === 0, pending };
}

export function counts(items) {
  const c = { total: items.length, pending: 0, certified: 0, revoked: 0, 'revoke-ticketed': 0, 'revoke-pending': 0, 'revoke-partial': 0, 'revoke-failed': 0, flagged: 0, newSince: 0 };
  for (const it of items) {
    c[itemStatus(it)]++;
    if (it.flags?.some((f) => f !== 'new-since-last')) c.flagged++;
    if (it.flags?.includes('new-since-last')) c.newSince++;
  }
  c.decided = c.total - c.pending;
  return c;
}

/**
 * What changed in a review between two reads of the page, for rows whose status moved without this page acting
 * (a decision made in Rovo chat or in another tab): one entry per person, e.g. { accountId, text: "Max Taylor: revoked" }.
 */
export function changedRows(before, after) {
  const was = new Map((before || []).map((i) => [i.accountId, itemStatus(i)]));
  const WORD = { certified: 'kept', revoked: 'revoked', 'revoke-ticketed': 'revoke sent to an admin', 'revoke-pending': 'revoking', 'revoke-partial': 'partly revoked', 'revoke-failed': 'revoke failed', pending: 'back to decide' };
  return (after || []).filter((i) => was.has(i.accountId) && was.get(i.accountId) !== itemStatus(i)).map((i) => ({ accountId: i.accountId, text: `${i.displayName}: ${WORD[itemStatus(i)] || itemStatus(i)}` }));
}
