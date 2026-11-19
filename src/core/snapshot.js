// Snapshot: turns what Jira and Confluence say about one resource into "who has access and why".
// Pure functions: the Forge layer fetches the raw data (roles, grants, space permissions, group members, users)
// and passes it in, so the same rules run in tests and on the site.

/** Role that Jira gives to installed apps; its actors are app accounts, never people under review. */
export const ADDONS_ROLE = 'atlassian-addons-project-access';

export const PATH_LABEL = {
  'role-user': (p) => `Directly in project role "${p.roleName}"`,
  'role-group': (p) => `Group "${p.groupName}" in project role "${p.roleName}"`,
  'grant-user': (p) => `Named in the permission scheme (${p.permission})`,
  'grant-group': (p) => `Group "${p.groupName}" in the permission scheme (${p.permission})`,
  'space-user': (p) => `Direct space permission (${p.operations.length} operations${p.admin ? ', admin' : ''})`,
  'space-group': (p) => `Group "${p.groupName}" has space permission (${p.operations.length} operations${p.admin ? ', admin' : ''})`,
  'space-role': (p) => `Space role "${p.roleName}"`,
};
export const describePath = (p) => (PATH_LABEL[p.type] ? PATH_LABEL[p.type](p) : p.type);

/** Paths the app can remove itself through the product API (the rest become a work item for an admin). */
export const AUTO_REMOVABLE = new Set(['role-user', 'space-user']);

const isPerson = (u) => u && (u.accountType === 'atlassian' || u.accountType === 'customer');

/**
 * App, bot or service account: never a reviewer and never a demo "person". Atlassian marks app accounts with
 * accountType "app"; automation users created as normal accounts give themselves away by name ("config-fy26-bot").
 */
export function isAppLike(u) {
  if (!u) return true;
  if (u.accountType && u.accountType !== 'atlassian') return true;
  return /(^|[\s\-_.(])(bot|automation|integration|service[\s\-_]?account|svc)([\s\-_.)]|$)|bot$/i.test(String(u.displayName || u.name || ''));
}

/**
 * Broad grants: the whole product, anyone, or a broad group holds access through the permission scheme or the
 * space permissions. Those people are not reviewed one by one, so a row-by-row review alone would be misleading:
 * the finding is shown first on the review page, in Rovo and in the evidence, with an admin work item to narrow it.
 */
const PRODUCT_ADMINS = /^(jira|confluence|statuspage|opsgenie|compass|jira-software|jira-servicemanagement|jira-servicedesk|jira-workmanagement|jira-product-discovery)-admins(-|$)/;
const PERM = (permission) => permission.toLowerCase();
const ppl = (n) => `${n} ${n === 1 ? 'person' : 'people'}`;
export function grantFinding(kind, x) {
  switch (kind) {
    case 'product': return { code: 'open-to-product', severity: 'high', broadGrant: true,
      title: 'Everyone with Jira access can open this project',
      text: `The permission scheme${x.scheme ? ` "${x.scheme}"` : ''} grants ${x.permission} to "Any logged in user" (application access). Anyone with a Jira licence can ${PERM(x.permission)} here, and they are not listed one by one below: certifying these rows does not limit who gets in.` };
    case 'anyone': return { code: 'public', severity: 'high', broadGrant: true,
      title: 'Anyone, even without logging in, can open this project',
      text: `The permission scheme${x.scheme ? ` "${x.scheme}"` : ''} grants ${x.permission} to "Public" (anonymous access). Certifying the rows below does not limit who gets in.` };
    case 'scheme-group': return { code: `broad-group:${x.groupName}`, severity: 'medium', broadGrant: true,
      title: `Group "${x.groupName}" (${ppl(x.size)}) can open this project through the permission scheme`,
      text: `The permission scheme${x.scheme ? ` "${x.scheme}"` : ''} grants ${x.permission} to a broad group${x.default ? ' that every new Jira user joins automatically' : ''}. Its members are listed below, but anyone added to the group later gets in without a review.` };
    case 'role-group': return { code: `role-group:${x.groupName}`, severity: x.default ? 'high' : 'medium', broadGrant: true,
      title: `Group "${x.groupName}" (${ppl(x.size)}) can open this project through a project role`,
      text: `The project role "${x.roleName}" holds a broad group${x.default ? ' that every new Jira user joins automatically' : ''}. Its members are listed below, but anyone added to the group later gets in without a review.` };
    case 'space-group': return { code: `broad-space-group:${x.groupName}`, severity: x.default ? 'high' : 'medium', broadGrant: true,
      title: `Group "${x.groupName}" (${ppl(x.size)}) can open this space`,
      text: `The space permissions give a broad group${x.default ? ' that every new Confluence user joins automatically' : ''} access to this space (${x.via}). Anyone added to the group later gets in without a review.` };
    case 'space-groups': { // several broad groups on one space: one finding, the groups listed
      const names = x.groups.map((g) => g.groupName).sort();
      const max = ppl(Math.max(...x.groups.map((g) => g.size)));
      // Product default groups (jira-software-users-<site>, confluence-users-<site>...) are one fact for a reader:
      // "every licensed user of those products". Counted, not listed; the raw names stay for the admin's steps.
      // Product admin groups (confluence-admins-<site>...) are counted the same way: Atlassian creates them per site.
      const defaults = x.groups.filter((g) => g.default);
      const admins = x.groups.filter((g) => !g.default && PRODUCT_ADMINS.test(g.groupName));
      const others = x.groups.filter((g) => !g.default && !PRODUCT_ADMINS.test(g.groupName));
      const nAdmins = admins.length ? `${admins.length} product admin group${admins.length === 1 ? '' : 's'}` : '';
      const named = (l) => l.map((g) => `"${g.groupName}" (${g.size})`).join(', ');
      const grouped = defaults.length > 1;
      return { code: `broad-space-groups:${names.join(',')}`, severity: defaults.length ? 'high' : 'medium', broadGrant: true, groups: names,
        title: grouped
          ? `${defaults.length} default product groups${nAdmins ? `${others.length ? ', ' : ' and '}${nAdmins}` : ''}${others.length ? ` and ${others.length} other broad group${others.length === 1 ? '' : 's'}` : ''} (up to ${max}) can open this space`
          : `${x.groups.length} broad groups (up to ${max}) can open this space`,
        text: grouped
          ? `The space permissions give access to ${defaults.length} default product groups, which every new user of those products joins automatically${nAdmins ? `, to ${nAdmins}` : ''}${others.length ? `, and to ${named(others)}` : ''}. Their members are listed below, but anyone added to them later gets in without a review.`
          : `The space permissions give these groups access: ${named(x.groups)}.${defaults.length ? ' Some of them every new user joins automatically.' : ''} Their members are listed below, but anyone added to them later gets in without a review.` };
    }
    case 'space-role': return { code: `space-${String(x.role).toLowerCase()}`, severity: /anonymous/i.test(x.role) ? 'high' : 'medium', broadGrant: true,
      title: /anonymous/i.test(x.role) ? 'Anyone, even without logging in, can open this space' : 'Everyone with Confluence access can open this space',
      text: `Space permission granted to the "${x.role}" role (${x.operations} operations): everyone in that role is covered and not listed one by one.` };
    default: return null;
  }
}

/** Exact steps for the admin work item that narrows a broad grant (no account ids, names only). */
export function findingSteps(f, { key, kind, scheme }) {
  const group = /^(broad-(space-)?group|role-group):(.*)$/.exec(f.code)?.[3];
  if (kind === 'jira-project' && f.code.startsWith('role-group:')) {
    return [
      `In ${key} > Project settings > People (Access): remove group "${group}" from the project role, and add instead the people or a smaller group who work in ${key}.`,
      'Move this work item to Done: Recertify re-reads the access and records the change in the evidence.',
    ];
  }
  if (kind === 'jira-project') {
    const sch = scheme ? `"${scheme}"` : 'of the project';
    const out = [
      `Open Jira settings > Issues > Permission schemes > ${sch} and check the projects that use it. If projects other than ${key} share it, copy it first ("Copy"), then in ${key} > Project settings > Permissions > Actions > Use a different scheme, pick the copy, so the change below affects only ${key}.`,
      f.code === 'open-to-product' ? `In the scheme for ${key}, Browse Projects: delete the grant "Any logged in user" / "Application access".`
        : f.code === 'public' ? `In the scheme for ${key}, Browse Projects: delete the grant "Public" (anonymous).`
          : `In the scheme for ${key}, Browse Projects: delete the grant to group "${group}".`,
      `Grant Browse Projects to project roles instead (for example "Member" and "Administrators"), and put in those roles of ${key} the people or small groups who need it (${key} > Project settings > People / Access).`,
      'Move this work item to Done: Recertify re-reads the access and records the change in the evidence.',
    ];
    return out;
  }
  if (f.code.startsWith('broad-space-groups:')) {
    return [
      `In space ${key}: Space settings > Users (Space permissions / Access): remove the groups ${(f.groups || []).map((g) => `"${g}"`).join(', ')}, and give access instead to a smaller group of the people who work in ${key}.`,
      'Move this work item to Done: Recertify re-reads the access and records the change in the evidence.',
    ];
  }
  return [
    group ? `In space ${key}: Space settings > Users (Space permissions / Access): remove group "${group}", or replace it with a smaller group of the people who work in ${key}.`
      : /anonymous/i.test(f.code) ? `In space ${key}: Space settings > Users (Space permissions / Access): remove anonymous access, and turn off public access for the space if it is on.`
        : `In space ${key}: Space settings > Users (Space permissions / Access): remove the permission given to all licensed users, and give access to the groups or people who work in ${key}.`,
    'Move this work item to Done: Recertify re-reads the access and records the change in the evidence.',
  ];
}

/**
 * A group counts as "broad" when everyone with product access lands in it automatically (a product default group
 * such as jira-users-<site>) or when it is at least `threshold` people.
 */
export function isBroadGroup(name, size, { defaultGroups = [], threshold = 10 } = {}) {
  if (defaultGroups.includes(name)) return true;
  if (/^(jira|confluence|jira-software|jira-servicemanagement|jira-servicedesk|jira-core|jira-workmanagement|jira-product-discovery|statuspage|opsgenie|compass)-users(-|$)/.test(name)) return true;
  return size >= threshold;
}

function addPath(map, user, path) {
  if (!isPerson(user)) return;
  let item = map.get(user.accountId);
  if (!item) {
    item = { accountId: user.accountId, displayName: user.displayName || user.accountId, accountType: user.accountType, active: user.active !== false, paths: [] };
    map.set(user.accountId, item);
  }
  const key = JSON.stringify([path.type, path.roleId, path.groupId, path.permission]);
  if (!item.paths.some((p) => JSON.stringify([p.type, p.roleId, p.groupId, p.permission]) === key)) item.paths.push(path);
}

const sortItems = (items) => items.sort((a, b) => a.displayName.localeCompare(b.displayName));
const SEV = { high: 0, medium: 1, low: 2 };
const uniqueFindings = (list) => list.filter((f, i) => f && list.findIndex((x) => x?.code === f.code) === i).sort((a, b) => SEV[a.severity] - SEV[b.severity]);

/**
 * Jira project.
 * roles: [{ id, name, actors: [{ type: 'user', user } | { type: 'group', groupId, groupName }] }]
 * grants: BROWSE_PROJECTS holders from the permission scheme: [{ type: 'user', user } | { type: 'group', groupId, groupName } | { type: 'applicationRole' | 'anyone' | ... }]
 * groupMembers: { [groupId]: [user] }
 * Returns { items, findings, excludedApps }.
 */
export function jiraProjectAccess({ roles = [], grants = [], groupMembers = {}, defaultGroups = [], threshold = 10, permission = 'Browse projects', scheme = '' }) {
  const map = new Map();
  const findings = [];
  let excludedApps = 0;
  const broad = (g) => isBroadGroup(g.groupName, (groupMembers[g.groupId] || []).length, { defaultGroups, threshold });
  for (const role of roles) {
    if (role.name === ADDONS_ROLE) continue;
    for (const a of role.actors || []) {
      if (a.type === 'user') {
        if (!isPerson(a.user)) excludedApps++;
        addPath(map, a.user, { type: 'role-user', roleId: String(role.id), roleName: role.name });
      } else if (a.type === 'group') {
        const path = { type: 'role-group', roleId: String(role.id), roleName: role.name, groupId: a.groupId, groupName: a.groupName, broad: broad(a) };
        if (path.broad) {
          const f = grantFinding('role-group', { groupName: a.groupName, roleName: role.name, size: (groupMembers[a.groupId] || []).filter(isPerson).length, default: isBroadGroup(a.groupName, 0, { defaultGroups, threshold: Infinity }) });
          path.finding = f.code;
          findings.push(f);
        }
        for (const u of groupMembers[a.groupId] || []) addPath(map, u, path);
      }
    }
  }
  for (const g of grants) {
    if (g.type === 'user') addPath(map, g.user, { type: 'grant-user', permission });
    else if (g.type === 'group') {
      const path = { type: 'grant-group', groupId: g.groupId, groupName: g.groupName, permission, broad: broad(g) };
      if (path.broad) path.finding = `broad-group:${g.groupName}`;
      for (const u of groupMembers[g.groupId] || []) addPath(map, u, path);
      if (path.broad) findings.push(grantFinding('scheme-group', { groupName: g.groupName, size: (groupMembers[g.groupId] || []).filter(isPerson).length, scheme, permission, default: isBroadGroup(g.groupName, 0, { defaultGroups, threshold: Infinity }) }));
    } else if (g.type === 'applicationRole') {
      findings.push(grantFinding('product', { scheme, permission }));
    } else if (g.type === 'anyone') {
      findings.push(grantFinding('anyone', { scheme, permission }));
    }
  }
  for (const it of map.values()) it.paths.sort((a, b) => a.type.localeCompare(b.type));
  return { items: sortItems([...map.values()]), findings: uniqueFindings(findings), excludedApps };
}

/**
 * Confluence space.
 * permissions: v2 space permissions [{ id, principal: { type: 'user'|'group'|'role', id }, operation: { key, targetType } }]
 * roleAssignments: [{ roleId, principal: { principalType: 'USER'|'GROUP', principalId } }], roleNames: { [roleId]: name }
 * users: { [accountId]: user }, groups: { [groupId]: name }, groupMembers: { [groupId]: [user] }
 */
export function confluenceSpaceAccess({ permissions = [], roleAssignments = [], roleNames = {}, users = {}, groups = {}, groupMembers = {}, defaultGroups = [], threshold = 10 }) {
  const map = new Map();
  const findings = [];
  const spaceGroups = new Map();
  const byPrincipal = new Map();
  for (const p of permissions) {
    const k = `${p.principal.type}:${p.principal.id}`;
    if (!byPrincipal.has(k)) byPrincipal.set(k, { type: p.principal.type, id: p.principal.id, ids: [], ops: [] });
    const e = byPrincipal.get(k);
    e.ids.push(String(p.id));
    e.ops.push(`${p.operation.key}/${p.operation.targetType}`);
  }
  for (const e of byPrincipal.values()) {
    const admin = e.ops.includes('administer/space');
    const operations = [...new Set(e.ops)].sort();
    if (e.type === 'user') {
      addPath(map, users[e.id] || { accountId: e.id, accountType: 'unknown' }, { type: 'space-user', permissionIds: e.ids, operations, admin });
    } else if (e.type === 'group') {
      const groupName = groups[e.id] || e.id;
      const path = { type: 'space-group', groupId: e.id, groupName, operations, admin, broad: isBroadGroup(groupName, (groupMembers[e.id] || []).length, { defaultGroups, threshold }) };
      if (path.broad && e.ops.includes('read/space')) path.finding = `broad-space-group:${groupName}`;
      for (const u of groupMembers[e.id] || []) addPath(map, u, path);
      if (path.broad && e.ops.includes('read/space')) spaceGroups.set(groupName, { groupName, size: (groupMembers[e.id] || []).filter(isPerson).length, via: `${operations.length} operations`, default: isBroadGroup(groupName, 0, { defaultGroups, threshold: Infinity }) });
    } else if (e.type === 'role' && e.ops.includes('read/space')) {
      findings.push(grantFinding('space-role', { role: e.id, operations: operations.length }));
    }
  }
  for (const a of roleAssignments) {
    const roleName = roleNames[a.roleId] || 'Role';
    if (a.principal.principalType === 'USER') addPath(map, users[a.principal.principalId] || { accountId: a.principal.principalId, accountType: 'unknown' }, { type: 'space-role', roleId: a.roleId, roleName });
    else if (a.principal.principalType === 'GROUP') {
      const gid = a.principal.principalId;
      const groupName = groups[gid] || gid;
      const broadG = isBroadGroup(groupName, (groupMembers[gid] || []).length, { defaultGroups, threshold });
      for (const u of groupMembers[gid] || []) addPath(map, u, { type: 'space-group', groupId: gid, groupName, operations: [`role:${roleName}`], admin: /admin/i.test(roleName), broad: broadG, ...(broadG ? { finding: `broad-space-group:${groupName}` } : {}) });
      if (broadG && !spaceGroups.has(groupName)) spaceGroups.set(groupName, { groupName, size: (groupMembers[gid] || []).filter(isPerson).length, via: `space role "${roleName}"`, default: isBroadGroup(groupName, 0, { defaultGroups, threshold: Infinity }) });
    }
  }
  if (spaceGroups.size === 1) findings.unshift(grantFinding('space-group', [...spaceGroups.values()][0]));
  else if (spaceGroups.size > 1) {
    const f = grantFinding('space-groups', { groups: [...spaceGroups.values()].sort((a, b) => b.size - a.size) });
    findings.unshift(f);
    for (const it of map.values()) for (const p of it.paths) if (p.finding?.startsWith('broad-space-group:')) p.finding = f.code;
  }
  return { items: sortItems([...map.values()]), findings: uniqueFindings(findings), excludedApps: 0 };
}

/** Space admins (direct user permission with administer/space), active people only. */
export function spaceAdmins(items) {
  return items.filter((i) => i.active && i.paths.some((p) => p.type === 'space-user' && p.admin)).map((i) => i.accountId);
}

/**
 * The same broad grant seen on several resources of a review (the "Any logged in user" grant of the permission
 * schemes, a site-wide group) is one finding, not one per resource: grouped by code, highest severity first, with
 * every resource it covers, its scheme and its admin work item. The text names no scheme (each resource's is listed).
 * resources: [{ id, key, name, kind, scheme?, findings: [] }]
 */
export function siteFindings(resources) {
  const by = new Map();
  for (const r of resources) {
    for (const f of r.findings || []) {
      if (!by.has(f.code)) by.set(f.code, { code: f.code, severity: f.severity, title: f.title || f.text, text: f.title ? f.text : '', resources: [] });
      const g = by.get(f.code);
      if (f.severity === 'high') g.severity = 'high';
      g.resources.push({ id: r.id, key: r.key, name: r.name, kind: r.kind, scheme: r.scheme || null, issueKey: f.issueKey || null });
    }
  }
  return [...by.values()].map((g) => {
    if (g.resources.length < 2) return { ...g, issueKeys: g.resources.map((x) => x.issueKey).filter(Boolean) };
    const kind = g.resources[0].kind;
    return {
      ...g,
      title: g.title.replace(/this project/, kind === 'jira-project' ? 'these projects' : 'this project').replace(/this space/, 'these spaces'),
      text: g.text.replace(/^The permission scheme "[^"]*"/, 'Their permission schemes grant').replace(/^Their permission schemes grant grants /, 'Their permission schemes grant '),
      issueKeys: [...new Set(g.resources.map((x) => x.issueKey).filter(Boolean))],
    };
  }).sort((a, b) => SEV[a.severity] - SEV[b.severity] || b.resources.length - a.resources.length);
}
