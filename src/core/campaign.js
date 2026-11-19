// Campaign rules: scope validation, reviewer assignment, reminder and escalation schedule, progress.

import { ReviewError } from './review.js';
import { isAppLike } from './snapshot.js';

const DAY = 86400000;
export const KINDS = { jira: 'jira-project', confluence: 'confluence-space' };

/** Validates the "open a campaign" form. Due date is a calendar day (YYYY-MM-DD), end of that day UTC. */
export function validateCampaignInput(input, now) {
  const name = String(input?.name || '').trim();
  const projects = [...new Set((input?.projects || []).map(String).filter(Boolean))];
  const spaces = [...new Set((input?.spaces || []).map(String).filter(Boolean))];
  if (name.length < 3) throw new ReviewError('Give the campaign a name (e.g. "Q4 2026 access review").');
  if (!projects.length && !spaces.length) throw new ReviewError('Pick at least one Jira project or Confluence space.');
  if (projects.length + spaces.length > 40) throw new ReviewError('Up to 40 resources per campaign.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input?.dueDate || ''))) throw new ReviewError('Pick a due date.');
  const dueAt = `${input.dueDate}T23:59:59.000Z`;
  if (Date.parse(dueAt) < Date.parse(now)) throw new ReviewError('The due date is in the past.');
  const trackingProjectKey = String(input?.trackingProjectKey || '').trim() || null;
  return { name: name.slice(0, 120), projects, spaces, dueAt, trackingProjectKey, reportSpaceKey: input?.reportSpaceKey || null };
}

/**
 * Who reviews a resource. Jira project: the project lead, else a person in the project's Administrators role.
 * Confluence space: a person with a direct "administer space" permission. Bots and app accounts never review
 * (an automation user can lead a project). Anything missing falls back to the campaign owner, and the source says
 * so (the auditor sees why that person was asked). admins: [accountId] or [{ accountId, displayName, accountType }].
 */
export function assignReviewer(resource, { lead = null, admins = [], owner }) {
  const people = admins.filter((a) => typeof a === 'string' || (a.active !== false && !isAppLike(a))).map((a) => (typeof a === 'string' ? a : a.accountId));
  const leadOk = lead && lead.active !== false && !isAppLike(lead);
  if (resource.kind === KINDS.jira && leadOk) return { reviewerId: lead.accountId, reviewerSource: 'project-lead' };
  const leadIssue = !lead ? 'project has no lead' : lead.active === false ? 'project lead is deactivated' : 'project lead is a bot or app account';
  if (resource.kind === KINDS.jira && people.length) return { reviewerId: people[0], reviewerSource: `project-admin (${leadIssue})` };
  if (resource.kind === KINDS.confluence && people.length) return { reviewerId: people[0], reviewerSource: 'space-admin' };
  const why = resource.kind === KINDS.jira ? leadIssue : 'space has no direct admin';
  return { reviewerId: owner, reviewerSource: `campaign-owner (${why})` };
}

/** The admin moves a resource to another reviewer before it is signed off. */
export function reassign(resource, { reviewerId, by, at }) {
  if (resource.status === 'signed-off') throw new ReviewError('This review is already signed off.', 'LOCKED');
  if (!reviewerId) throw new ReviewError('Pick a reviewer.');
  return { ...resource, reviewerId, reviewerSource: `reassigned by ${by}`, reassignedAt: at };
}

/**
 * Notices due now for one resource, given those already sent (resource.notices = [{ key, at }]).
 * remind-7 / remind-3 / remind-1 before the due date (only the latest one that applies), then an escalation to
 * the campaign owner on the first overdue day and every 3 days after.
 */
export function noticesDue(resource, { dueAt, now }) {
  if (resource.status === 'signed-off') return [];
  const sent = new Set((resource.notices || []).map((n) => n.key));
  const left = (Date.parse(dueAt) - Date.parse(now)) / DAY;
  if (left > 0) {
    const step = [1, 3, 7].find((d) => left <= d);
    if (!step) return [];
    const key = `remind-${step}`;
    // A later reminder supersedes the earlier ones: never send remind-7 after remind-3.
    const already = [1, 3, 7].filter((d) => d <= step).some((d) => sent.has(`remind-${d}`));
    return already ? [] : [{ key, kind: 'remind', daysLeft: Math.ceil(left) }];
  }
  const late = Math.floor(-left);
  const key = `overdue-${Math.floor(late / 3)}`;
  return sent.has(key) ? [] : [{ key, kind: 'escalate', daysLate: late + 1 }];
}

export function resourceStatus(resource, counts) {
  if (resource.status === 'signed-off') return 'signed-off';
  return counts.decided > 0 ? 'in-review' : 'not-started';
}

/** Campaign progress over its resources (each carries `counts`). */
export function progress(campaign, now) {
  const res = campaign.resources || [];
  const total = res.reduce((s, r) => s + (r.counts?.total || 0), 0);
  const decided = res.reduce((s, r) => s + (r.counts?.decided || 0), 0);
  const signedOff = res.filter((r) => r.status === 'signed-off').length;
  const overdue = campaign.status === 'open' && Date.parse(now) > Date.parse(campaign.dueAt) ? res.filter((r) => r.status !== 'signed-off').length : 0;
  return { resources: res.length, signedOff, total, decided, percent: total ? Math.round((decided / total) * 100) : 0, overdue };
}

/** A campaign can be closed when every resource is signed off (or forced by the owner, which is recorded). */
export function canClose(campaign) {
  const open = (campaign.resources || []).filter((r) => r.status !== 'signed-off');
  return { ok: open.length === 0, open: open.map((r) => r.key) };
}

/** Event for the campaign audit trail. */
export const event = (at, actor, action, detail = '') => ({ at, actor, action, detail: String(detail).slice(0, 400) });

/**
 * Reviewer candidates for a resource from the team that owns it (Teamwork Graph): members of that team who have
 * access here and are active, admins first, then the most recently active; the current reviewer is reported apart.
 * members: [{ accountId, name, team }]; items: snapshot rows (flags, lastActivity).
 */
export function rankReviewers({ members = [], items = [], currentReviewerId = null, now }) {
  const byId = new Map(items.map((i) => [i.accountId, i]));
  const seen = new Set();
  const out = [];
  for (const m of members) {
    if (seen.has(m.accountId)) continue;
    seen.add(m.accountId);
    const it = byId.get(m.accountId);
    if (!it || m.accountId === currentReviewerId || isAppLike({ accountType: it.accountType, displayName: it.displayName || m.name })) continue;
    const f = new Set(it.flags || []);
    // Not someone whose own access is in question: flagged, already revoked (or being revoked) in this review.
    if (!it.active || ['inactive', 'guest', 'never-active', 'new-since-last', 'stale', 'no-product-access', 'regranted'].some((x) => f.has(x)) || !it.lastActivity) continue;
    if (it.decision?.action === 'revoke' || it.revocation) continue;
    const days = Math.max(0, Math.round((Date.parse(now) - Date.parse(it.lastActivity)) / DAY));
    const admin = f.has('admin');
    out.push({ accountId: m.accountId, name: it.displayName || m.name, team: m.team, admin, lastActivity: it.lastActivity,
      why: `${m.team} member${admin ? ', administers this resource' : ''}, active here ${days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`}` });
  }
  out.sort((a, b) => (b.admin - a.admin) || b.lastActivity.localeCompare(a.lastActivity));
  return { candidates: out.slice(0, 3), currentInTeam: members.some((m) => m.accountId === currentReviewerId) };
}
