// Evidence report for the auditor: scope, reviewers, every decision (who, when, why), revocations and how they
// were carried out, timings, findings, audit trail. Model first (tested), then Confluence storage format.

import { counts, itemStatus, FLAG_LABEL } from './review.js';
import { describePath, siteFindings } from './snapshot.js';

export const CONTROLS = [
  { ref: 'SOC 2 (2017 TSC) CC6.2', text: 'Access is removed when it is no longer authorized.' },
  { ref: 'SOC 2 (2017 TSC) CC6.3', text: 'Access is authorized, modified or removed based on roles and responsibilities (least privilege).' },
  { ref: 'ISO/IEC 27001:2022 Annex A 5.18', text: 'Access rights: provisioned, reviewed, modified and removed according to the access control policy.' },
];

const hours = (a, b) => (a && b ? Math.round(((Date.parse(b) - Date.parse(a)) / 3600000) * 10) / 10 : null);

/** "under 1 hour", "5 hours", "3 days": how long a reviewer took from the opening of the campaign. */
export function duration(h) {
  if (h == null) return '-';
  if (h < 1) return 'under 1 hour';
  if (h < 48) return `${Math.round(h)} hour${Math.round(h) === 1 ? '' : 's'}`;
  return `${Math.round(h / 24)} days`;
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * What became of a broad grant once its review is closed: the state of its admin work items in Jira and whether the
 * next review still finds it (then it is carried over, whatever the ticket says). statuses: { [issueKey]: { name,
 * category } }; carriedTo: name of the later review that still reports the grant, or null.
 * -> { tickets: [{ key, status, done }], carriedTo, open, text } with text like "SECOPS-188: To Do, carried over to Q4".
 */
export function findingFollowUp(f, { statuses = {}, carriedTo = null } = {}) {
  const keys = f.issueKeys || (f.issueKey ? [f.issueKey] : []);
  const tickets = keys.map((key) => ({ key, status: statuses[key]?.name || (statuses[key]?.category === 'done' ? 'Done' : statuses[key] ? 'Open' : 'state unknown'), done: statuses[key]?.category === 'done' }));
  const allDone = tickets.length > 0 && tickets.every((t) => t.done);
  const open = Boolean(carriedTo) || !allDone;
  const parts = tickets.length ? tickets.map((t) => `${t.key}: ${t.status}`) : ['not sent to an admin'];
  if (carriedTo) parts.push(allDone ? `grant still found, carried over to ${carriedTo}` : `carried over to ${carriedTo}`);
  else if (open) parts.push('still open');
  return { tickets, carriedTo, open, text: parts.join(', ') };
}

/** resources: campaign.resources; docs: { [resourceId]: items[] }; findingState (closed reviews): see findingFollowUp. */
export function buildReport(campaign, docs, now, { findingState = null } = {}) {
  const rows = campaign.resources.map((r) => {
    const items = docs[r.id] || [];
    return { ...r, items, counts: counts(items), hoursToSignOff: hours(campaign.createdAt, r.signedOffAt), late: Boolean(r.signedOffAt && Date.parse(r.signedOffAt) > Date.parse(campaign.dueAt)) };
  });
  const all = rows.flatMap((r) => r.items.map((i) => ({ ...i, resourceKey: r.key, resourceName: r.name })));
  const revocations = all.filter((i) => i.decision?.action === 'revoke').map((i) => ({
    resourceKey: i.resourceKey, accountId: i.accountId, displayName: i.displayName, reason: i.decision.reason, by: i.decision.by, at: i.decision.at,
    status: itemStatus(i), steps: i.revocation?.steps || [],
  }));
  const total = counts(all);
  // Names for the tables: a plain name reads better than a mention in a wide table (mentions stay in the intro).
  const names = { ...(campaign.ownerName ? { [campaign.createdBy]: campaign.ownerName } : {}) };
  for (const r of rows) {
    if (r.reviewerId && r.reviewerName) names[r.reviewerId] = r.reviewerName;
    for (const i of r.items) names[i.accountId] = i.displayName;
  }
  return {
    names,
    campaign: { id: campaign.id, name: campaign.name, owner: campaign.createdBy, openedAt: campaign.createdAt, dueAt: campaign.dueAt, closedAt: campaign.closedAt || null, status: campaign.status },
    generatedAt: now,
    controls: CONTROLS,
    totals: { ...total, resources: rows.length, signedOff: rows.filter((r) => r.status === 'signed-off').length, signedOffLate: rows.filter((r) => r.late).length },
    resources: rows,
    revocations,
    // One row per broad grant, with every resource it covers; on a closed review, what became of it.
    findings: siteFindings(rows).map((f) => (campaign.status === 'closed' && findingState ? { ...f, followUp: findingFollowUp(f, { statuses: findingState.statuses, carriedTo: findingState.carriedTo?.[f.code] || null }) } : f)),
    log: campaign.log || [],
  };
}

const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const user = (id) => (id && /^[\w:-]+$/.test(id) ? `<ac:link><ri:user ri:account-id="${esc(id)}" /></ac:link>` : esc(id || ''));
const day = (iso) => (iso ? esc(iso.slice(0, 16).replace('T', ' ')) + ' UTC' : '-');
const lozenge = (title, colour) => `<ac:structured-macro ac:name="status"><ac:parameter ac:name="colour">${colour}</ac:parameter><ac:parameter ac:name="title">${esc(title)}</ac:parameter></ac:structured-macro>`;
const STATUS_COLOUR = { certified: 'Green', revoked: 'Red', 'revoke-ticketed': 'Yellow', 'revoke-partial': 'Yellow', 'revoke-pending': 'Grey', 'revoke-failed': 'Red', pending: 'Grey' };
const table = (head, body) => `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${body.join('')}</tbody></table>`;
const tr = (cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;

/** Status panel at the top of the page: the auditor's answer in one glance (state, sign-offs, removals, open items). */
function statusPanel(m) {
  const c = m.campaign;
  const t = m.totals;
  const waiting = t['revoke-ticketed'] + t['revoke-partial'];
  const unfiled = m.findings.filter((f) => !f.issueKeys.length).length;
  const complete = c.status === 'closed' && t.signedOff === t.resources && !t.pending;
  // Broad grants still there when the review closed: never next to a green "all clean" panel.
  const carried = c.status === 'closed' ? m.findings.filter((f) => f.followUp?.open) : [];
  const macro = complete && !waiting && !carried.length ? 'tip' : t.pending || unfiled || carried.length ? 'note' : 'info';
  const carriedTo = [...new Set(carried.map((f) => f.followUp.carriedTo).filter(Boolean))];
  const lozenges = [
    lozenge(c.status === 'closed' ? 'closed' : 'open', c.status === 'closed' ? 'Green' : 'Blue'),
    lozenge(`${t.signedOff}/${t.resources} signed off`, t.signedOff === t.resources ? 'Green' : 'Yellow'),
    lozenge(`${t.revoked} removed and verified`, t.revoked ? 'Green' : 'Grey'),
    ...(waiting ? [lozenge(`${waiting} waiting on an admin`, 'Yellow')] : []),
    ...(t.pending ? [lozenge(plural(t.pending, 'decision') + ' pending', 'Yellow')] : []),
    ...(carried.length ? [lozenge(plural(carried.length, 'finding') + ' carried over', 'Yellow')]
      : m.findings.length ? [lozenge(plural(m.findings.length, 'broad grant'), c.status === 'closed' ? 'Green' : 'Yellow')] : []),
    ...(unfiled ? [lozenge(`${unfiled} not filed`, 'Red')] : []),
  ].join(' ');
  const verdict = complete
    ? `Closed ${day(c.closedAt)}: every resource was signed off by its reviewer${t.signedOffLate ? ` (${t.signedOffLate} after the due date)` : ''}; ${t.certified} access ${t.certified === 1 ? 'entry' : 'entries'} certified, ${t.revoked + waiting} revoked${waiting ? `, ${waiting} of them still waiting on an admin work item` : t.revoked + waiting ? ', all removed and verified gone' : ''}.`
    : `${c.status === 'closed' ? `Closed ${day(c.closedAt)}` : `Open, due ${day(c.dueAt)}`}: ${t.signedOff} of ${t.resources} resources signed off, ${t.decided} of ${t.total} access entries decided.`;
  const findingsLine = carried.length
    ? `${plural(carried.length, 'finding')} carried over${carriedTo.length ? ` to ${carriedTo.join(', ')}` : ''}: ${carried.length === 1 ? 'this broad grant was' : 'these broad grants were'} not narrowed when the review closed (${carried.map((f) => f.followUp.text).filter((x, i, a) => a.indexOf(x) === i).join('; ')}). The person-by-person certification above does not cover the people they reach.`
    : c.status === 'closed' && m.findings.length ? `${plural(m.findings.length, 'broad grant')} found; ${m.findings.length === 1 ? 'its admin work item is' : 'their admin work items are'} done.` : '';
  return `<ac:structured-macro ac:name="${macro}"><ac:parameter ac:name="title">Review status</ac:parameter><ac:rich-text-body><p>${lozenges}</p><p>${esc(verdict)}</p>${findingsLine ? `<p>${esc(findingsLine)}</p>` : ''}</ac:rich-text-body></ac:structured-macro>`;
}

/** Confluence storage format. issueUrl(key) -> link to a Jira work item. */
export function reportStorage(m, { issueUrl = (k) => k } = {}) {
  const who = (id) => (m.names?.[id] ? esc(m.names[id]) : user(id));
  const c = m.campaign;
  const t = m.totals;
  const parts = [];
  parts.push(statusPanel(m));
  parts.push(`<p>User access review <strong>${esc(c.name)}</strong>, opened by ${user(c.owner)} on ${day(c.openedAt)}, due ${day(c.dueAt)}${c.closedAt ? `, closed ${day(c.closedAt)}` : ''}. Generated by Recertify on ${day(m.generatedAt)} from the decisions recorded in the app; this page is the evidence of the review.</p>`);
  parts.push(`<h2>Controls covered</h2><ul>${m.controls.map((x) => `<li><strong>${esc(x.ref)}</strong>: ${esc(x.text)}</li>`).join('')}</ul>`);
  const summary = [['Resources reviewed', t.resources], ['Signed off by their reviewer', `${t.signedOff} (${t.signedOffLate} after the due date)`], ['People reviewed', t.total], ['Access certified', t.certified], ['Access revoked and removed', t.revoked], ['Revoked, waiting on an admin work item', t['revoke-ticketed'] + t['revoke-partial']], ['Still pending', t.pending], ...(m.findings.length ? [['Broad grants found (not reviewable person by person)', `${m.findings.length} (${m.findings.filter((f) => f.issueKeys.length).length} sent to an admin)`]] : []), ...(m.findings.some((f) => f.followUp) ? [['Findings carried over (still open at closing)', m.findings.filter((f) => f.followUp?.open).length]] : [])];
  parts.push(`<h2>Summary</h2><table><tbody>${summary.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</tbody></table>`);
  // Broad grants come right after the summary: they limit what the person-by-person review proves.
  if (m.findings.length) parts.push(`<h2>Broad grants</h2><p>Access given to the whole product, to anyone, or to a broad group. The people it covers are not certified one by one, so each grant is listed once here, with the projects and spaces it reaches and its admin work item.</p>${table(['Finding', 'Where', 'Severity', 'Admin work item'], m.findings.map((f) =>
    tr([`<strong>${esc(f.title)}</strong>${f.text ? `<br/>${esc(f.text)}` : ''}`,
      f.resources.map((x) => `<strong>${esc(x.key)}</strong> ${esc(x.name || '')}${x.scheme ? ` <em>(scheme "${esc(x.scheme)}")</em>` : ''}`).join('<br/>'),
      lozenge(f.severity || 'medium', f.severity === 'high' ? 'Red' : 'Yellow'),
      (f.issueKeys.length ? f.issueKeys.map((k) => `<a href="${esc(issueUrl(k))}">${esc(k)}</a>${f.followUp ? ` ${lozenge(f.followUp.tickets.find((x) => x.key === k)?.status || '', f.followUp.tickets.find((x) => x.key === k)?.done ? 'Green' : 'Yellow')}` : ''}`).join(', ') + (f.resources.some((x) => !x.issueKey) ? `<br/>not filed for ${esc(f.resources.filter((x) => !x.issueKey).map((x) => x.key).join(', '))}` : '') : lozenge('not filed', 'Grey'))
        + (f.followUp?.carriedTo ? `<br/>${lozenge('carried over', 'Yellow')} to ${esc(f.followUp.carriedTo)}` : f.followUp?.open ? `<br/>${lozenge('open at closing', 'Yellow')}` : '')]),
  ))}`);
  parts.push(`<h2>Scope and reviewers</h2>${table(['Resource', 'Reviewer', 'Why this reviewer', 'People', 'Certified', 'Revoked', 'Signed off', 'Time to sign-off'], m.resources.map((r) =>
    tr([`${esc(r.kind === 'jira-project' ? 'Jira' : 'Confluence')} <strong>${esc(r.key)}</strong> ${esc(r.name)}`, who(r.reviewerId), esc(r.reviewerSource), r.counts.total, r.counts.certified, r.counts.revoked + r.counts['revoke-ticketed'] + r.counts['revoke-partial'], r.signedOffAt ? `${day(r.signedOffAt)} by ${who(r.signedOffBy)}${r.late ? ' ' + lozenge('late', 'Red') : ''}` : lozenge('open', 'Grey'), esc(duration(r.hoursToSignOff))]),
  ))}`);
  parts.push(`<h2>Revocations</h2>${m.revocations.length ? table(['Resource', 'Person', 'Reason', 'Decided by', 'When', 'Result', 'How'], m.revocations.map((v) =>
    tr([esc(v.resourceKey), who(v.accountId), esc(v.reason), who(v.by), day(v.at), lozenge(v.status.replace('revoke-', 'revoke '), STATUS_COLOUR[v.status] || 'Grey'),
      v.steps.map((s) => `${esc(s.label)}: ${s.mode === 'api' ? (s.ok ? 'removed by the app' : `failed (${esc(s.error)})`) : s.issueKey ? `admin work item <a href="${esc(issueUrl(s.issueKey))}">${esc(s.issueKey)}</a>` : `not filed (${esc(s.error)})`}`).join('<br/>') || '-']),
  )) : '<p>No access was revoked.</p>'}`);
  for (const r of m.resources) {
    const body = r.items.map((i) => tr([who(i.accountId), i.paths.map((p) => esc(describePath(p))).join('<br/>'), esc((i.flags || []).map((f) => FLAG_LABEL[f] || f).join(', ')), esc(i.lastActivity ? i.lastActivity.slice(0, 10) : i.activityChecked ? 'none' : 'n/a'), lozenge(itemStatus(i).replace('revoke-', 'revoke '), STATUS_COLOUR[itemStatus(i)] || 'Grey'), i.decision ? `${who(i.decision.by)} ${day(i.decision.at)}` : '-', esc(i.decision?.reason || '')]));
    parts.push(`<h3>${esc(r.key)} ${esc(r.name)}: all decisions</h3><ac:structured-macro ac:name="expand"><ac:parameter ac:name="title">${r.items.length} people</ac:parameter><ac:rich-text-body>${table(['Person', 'Access path', 'Flags', 'Last activity here', 'Decision', 'By / when', 'Reason'], body)}</ac:rich-text-body></ac:structured-macro>`);
  }
  parts.push(`<h2>Audit trail</h2>${table(['When', 'Who', 'What', 'Detail'], m.log.map((e) => tr([day(e.at), e.actor === 'scheduler' ? 'Recertify scheduler' : who(e.actor), esc(e.action), esc(e.detail)])))}`);
  return parts.join('\n');
}

/** CSV export of every decision (one row per person per resource). */
export function reportCsv(m) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const head = ['campaign', 'resource', 'resource_name', 'account_id', 'name', 'access_paths', 'flags', 'last_activity', 'status', 'decided_by', 'decided_at', 'reason', 'revocation_steps'];
  const lines = [head.join(',')];
  for (const r of m.resources) for (const i of r.items) {
    lines.push([m.campaign.name, r.key, r.name, i.accountId, i.displayName, i.paths.map(describePath).join(' | '), (i.flags || []).join(' '), i.lastActivity || '', itemStatus(i), i.decision?.by || '', i.decision?.at || '', i.decision?.reason || '',
      (i.revocation?.steps || []).map((s) => `${s.label}: ${s.mode === 'api' ? (s.ok ? 'removed' : 'failed') : s.issueKey || 'not filed'}`).join(' | ')].map(q).join(','));
  }
  return lines.join('\n');
}
