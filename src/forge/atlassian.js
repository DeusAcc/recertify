// Thin adapters over Jira and Confluence REST. The service layer receives them as `deps`, so tests swap them
// for fakes. Reads run as the app (the snapshot must see every role and permission, not only what the viewer
// can see); revocations run as the reviewer first, so the product's own permission check applies to the person
// deciding, and fall back to the app only when the reviewer lacks the right (recorded in the step).

import api, { route } from '@forge/api';

/** Call as the signed-in user; null when there is none (scheduler, webtrigger) so the caller falls back to the app. */
async function tryAsUser(call) {
  try {
    return await call();
  } catch {
    return null;
  }
}

async function json(res, what) {
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`${what} failed (${res.status}): ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}
const send = (method, body) => ({ method, headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

/** Runs `fn` over `list` with at most `n` calls in flight. */
export async function pool(list, n, fn) {
  const out = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) {
      const k = i++;
      out[k] = await fn(list[k], k);
    }
  }));
  return out;
}

// ADF helpers: paragraphs, mentions (Jira notifies mentioned people), links.
const text = (t) => ({ type: 'text', text: String(t) });
const mention = (id) => ({ type: 'mention', attrs: { id, text: '@user' } });
const link = (t, href) => ({ type: 'text', text: String(t), marks: [{ type: 'link', attrs: { href } }] });
export const adf = (...paras) => ({ type: 'doc', version: 1, content: paras.map((p) => ({ type: 'paragraph', content: (Array.isArray(p) ? p : [p]).map((x) => (typeof x === 'string' ? text(x) : x)) })) });
export const adfParts = { text, mention, link };

const J = (path, opts) => api.asApp().requestJira(path, opts);
const C = (path, opts) => api.asApp().requestConfluence(path, opts);

let baseUrl;
export const jira = {
  async baseUrl() {
    if (!baseUrl) baseUrl = (await json(await J(route`/rest/api/3/serverInfo`), 'Server info'))?.baseUrl || '';
    return baseUrl;
  },
  async isAdmin() {
    const d = await json(await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`), 'Check permissions');
    return Boolean(d?.permissions?.ADMINISTER?.havePermission);
  },
  async myself() {
    return json(await api.asUser().requestJira(route`/rest/api/3/myself`), 'Current user');
  },
  async listProjects() {
    const out = [];
    for (let start = 0; start < 1000; start += 100) {
      const d = await json(await J(route`/rest/api/3/project/search?maxResults=100&startAt=${start}&orderBy=name&expand=lead`), 'List projects');
      out.push(...(d?.values || []).map((p) => ({ key: p.key, id: p.id, name: p.name, type: p.projectTypeKey, leadId: p.lead?.accountId || null, leadName: p.lead?.displayName || null })));
      if (d?.isLast !== false) break;
    }
    return out;
  },
  async project(key) {
    return json(await J(route`/rest/api/3/project/${key}?expand=lead`), `Project ${key}`);
  },
  /** [{ id, name, actors: [{ type:'user', user } | { type:'group', groupId, groupName }] }] */
  async projectRoles(key) {
    const map = await json(await J(route`/rest/api/3/project/${key}/role`), `Roles of ${key}`);
    const ids = Object.values(map || {}).map((u) => u.split('/').pop());
    return pool(ids, 4, async (id) => {
      const r = await json(await J(route`/rest/api/3/project/${key}/role/${id}`), `Role ${id} of ${key}`);
      return {
        id: String(r.id),
        name: r.name,
        actors: (r.actors || []).map((a) => (a.actorUser
          ? { type: 'user', accountId: a.actorUser.accountId }
          : a.actorGroup ? { type: 'group', groupId: a.actorGroup.groupId, groupName: a.actorGroup.name || a.displayName } : null)).filter(Boolean),
      };
    });
  },
  /** BROWSE_PROJECTS holders in the project's permission scheme (role holders are covered by the roles). */
  async browseGrants(key) {
    const s = await json(await J(route`/rest/api/3/project/${key}/permissionscheme?expand=permissions,user,group`), `Permission scheme of ${key}`);
    return {
      scheme: s?.name || '',
      grants: (s?.permissions || []).filter((p) => p.permission === 'BROWSE_PROJECTS').map((p) => {
        const h = p.holder || {};
        if (h.type === 'user') return { type: 'user', accountId: h.parameter };
        if (h.type === 'group') return { type: 'group', groupId: h.value || h.group?.groupId, groupName: h.group?.name || h.parameter };
        return { type: h.type };
      }),
    };
  },
  async groupMembers(groupId) {
    const out = [];
    for (let start = 0; start < 2000; start += 50) {
      const d = await json(await J(route`/rest/api/3/group/member?groupId=${groupId}&includeInactiveUsers=true&startAt=${start}&maxResults=50`), `Members of group ${groupId}`);
      out.push(...(d?.values || []).map((u) => ({ accountId: u.accountId, displayName: u.displayName, accountType: u.accountType, active: u.active })));
      if (d?.isLast !== false) break;
    }
    return out;
  },
  async groupNames(ids) {
    const found = await pool(ids, 4, async (id) => {
      const d = await json(await J(route`/rest/api/3/group/bulk?groupId=${id}&maxResults=1`), 'Group name').catch(() => null);
      return [id, d?.values?.[0]?.name || id];
    });
    return Object.fromEntries(found);
  },
  /** User with groups and application roles (guest and product-access flags). */
  async user(accountId) {
    const u = await json(await J(route`/rest/api/3/user?accountId=${accountId}&expand=groups,applicationRoles`), `User ${accountId}`);
    return {
      accountId: u.accountId, displayName: u.displayName, accountType: u.accountType, active: u.active !== false,
      groups: (u.groups?.items || []).map((g) => g.name), applicationRoles: (u.applicationRoles?.items || []).map((r) => r.key),
    };
  },
  async defaultGroups() {
    const d = await json(await J(route`/rest/api/3/applicationrole`), 'Application roles').catch(() => []);
    return [...new Set((d || []).flatMap((r) => r.defaultGroups || []))];
  },
  /** Last update of a work item in the project that this person changed, reported or had assigned, or null. */
  async lastActivity(projectKey, accountId) {
    const jql = `project = "${projectKey}" AND (issue in updatedBy("${accountId}") OR reporter = "${accountId}" OR assignee was "${accountId}") ORDER BY updated DESC`;
    const d = await json(await J(route`/rest/api/3/search/jql`, send('POST', { jql, maxResults: 1, fields: ['updated'] })), 'Activity search');
    return d?.issues?.[0]?.fields?.updated ? new Date(d.issues[0].fields.updated).toISOString() : null;
  },
  /** Removes a user from a project role: as the reviewer first, then as the app. Returns who did it. */
  async removeRoleUser(projectKey, roleId, accountId) {
    const path = route`/rest/api/3/project/${projectKey}/role/${roleId}?user=${accountId}`;
    const asUser = await tryAsUser(() => api.asUser().requestJira(path, { method: 'DELETE' }));
    if (asUser?.ok) return 'reviewer';
    const asApp = await J(path, { method: 'DELETE' });
    if (asApp.ok) return 'app';
    await json(asApp, `Remove from role ${roleId} in ${projectKey}`);
    return null;
  },
  async issueTypeId(projectKey, preferred = ['Task']) {
    const d = await json(await J(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`), `Work types of ${projectKey}`);
    const types = (d?.issueTypes || d?.values || []).filter((t) => !t.subtask);
    return (types.find((t) => preferred.includes(t.name)) || types[0])?.id || null;
  },
  async createIssue({ projectKey, summary, description, assigneeId, priority, labels = ['recertify'] }) {
    const issuetype = await this.issueTypeId(projectKey);
    const fields = { project: { key: projectKey }, issuetype: { id: issuetype }, summary: summary.slice(0, 250), description, labels };
    // Most specific first; a 400 (priority not on the screen, person not assignable there) drops the optional field.
    const tries = [
      { ...fields, ...(priority ? { priority: { name: priority } } : {}), ...(assigneeId ? { assignee: { id: assigneeId } } : {}) },
      ...(priority ? [{ ...fields, ...(assigneeId ? { assignee: { id: assigneeId } } : {}) }] : []),
      ...(assigneeId ? [fields] : []),
    ];
    for (let n = 0; ; n++) {
      try {
        return await json(await J(route`/rest/api/3/issue`, send('POST', { fields: tries[n] })), 'Create work item');
      } catch (e) {
        if (e.status !== 400 || n === tries.length - 1) throw e;
      }
    }
  },
  async comment(issueKey, body) {
    return json(await J(route`/rest/api/3/issue/${issueKey}/comment`, send('POST', { body })), `Comment on ${issueKey}`);
  },
  async issueStatus(issueKey) {
    const d = await json(await J(route`/rest/api/3/issue/${issueKey}?fields=status,resolutiondate`), `Work item ${issueKey}`);
    return { category: d?.fields?.status?.statusCategory?.key || null, name: d?.fields?.status?.name || null, resolvedAt: d?.fields?.resolutiondate || null };
  },
  async transitionToDone(issueKey) {
    const d = await json(await J(route`/rest/api/3/issue/${issueKey}/transitions`), `Transitions of ${issueKey}`);
    const t = (d?.transitions || []).find((x) => x.to?.statusCategory?.key === 'done');
    if (!t) return false;
    await json(await J(route`/rest/api/3/issue/${issueKey}/transitions`, send('POST', { transition: { id: t.id } })), `Transition ${issueKey}`);
    return true;
  },
};

export const confluence = {
  async listSpaces() {
    const d = await json(await C(route`/wiki/api/v2/spaces?type=global&status=current&limit=100`), 'List spaces');
    return (d?.results || []).map((s) => ({ id: s.id, key: s.key, name: s.name }));
  },
  async space(key) {
    const d = await json(await C(route`/wiki/api/v2/spaces?keys=${key}&limit=1`), `Space ${key}`);
    return d?.results?.[0] || null;
  },
  async permissions(spaceId) {
    const out = [];
    let cursor = null;
    for (let i = 0; i < 20; i++) {
      const d = await json(await C(cursor ? route`/wiki/api/v2/spaces/${spaceId}/permissions?limit=250&cursor=${cursor}` : route`/wiki/api/v2/spaces/${spaceId}/permissions?limit=250`), `Permissions of space ${spaceId}`);
      out.push(...(d?.results || []));
      const next = d?._links?.next;
      if (!next) break;
      cursor = new URL(next, 'https://x').searchParams.get('cursor');
    }
    return out;
  },
  async roleAssignments(spaceId) {
    const d = await json(await C(route`/wiki/api/v2/spaces/${spaceId}/role-assignments?limit=250`), `Role assignments of ${spaceId}`).catch(() => null);
    return d?.results || [];
  },
  async roleNames() {
    const d = await json(await C(route`/wiki/api/v2/space-roles?limit=50`), 'Space roles').catch(() => null);
    return Object.fromEntries((d?.results || []).map((r) => [r.id, r.name]));
  },
  /** Last page/blog/comment this person contributed to in the space (CQL contributor), or null. */
  async lastActivity(spaceKey, accountId) {
    const cql = `space = "${spaceKey}" AND contributor = "${accountId}" ORDER BY lastmodified DESC`;
    const d = await json(await C(route`/wiki/rest/api/search?cql=${cql}&limit=1`), 'Activity search');
    const r = d?.results?.[0];
    return r?.lastModified ? new Date(r.lastModified).toISOString() : r ? 'unknown-date' : null;
  },
  /** Deletes the given space permission ids (v1 API), as the reviewer first, then as the app. */
  async removeSpacePermissions(spaceKey, permissionIds) {
    const by = new Set();
    for (const id of permissionIds) {
      const path = route`/wiki/rest/api/space/${spaceKey}/permission/${id}`;
      const asUser = await tryAsUser(() => api.asUser().requestConfluence(path, { method: 'DELETE' }));
      if (asUser && (asUser.ok || asUser.status === 404)) { by.add('reviewer'); continue; }
      const asApp = await C(path, { method: 'DELETE' });
      if (asApp.ok || asApp.status === 404) { by.add('app'); continue; }
      await json(asApp, `Remove permission ${id} in space ${spaceKey}`);
    }
    return [...by].join('+') || 'nothing to remove';
  },
  async publishPage({ spaceKey, title, html, pageId, reuseByTitle = false }) {
    const space = await this.space(spaceKey);
    if (!space) throw new Error(`Space ${spaceKey} not found`);
    if (!pageId && reuseByTitle) { // demo data: refresh the page with this title instead of making a second one
      const found = await json(await C(route`/wiki/api/v2/spaces/${space.id}/pages?title=${title}&status=current&limit=1`), 'Find report page').catch(() => null);
      pageId = found?.results?.[0]?.id || null;
    }
    if (pageId) {
      const cur = await json(await C(route`/wiki/api/v2/pages/${pageId}`), 'Read report page').catch(() => null);
      if (cur) {
        const body = { id: pageId, status: 'current', title, body: { representation: 'storage', value: html }, version: { number: cur.version.number + 1, message: 'Recertify: report refreshed' } };
        const p = await json(await C(route`/wiki/api/v2/pages/${pageId}`, send('PUT', body)), 'Update report page');
        await this.fullWidth(p.id).catch(() => {});
        return { id: p.id, url: `${p._links?.base || ''}${p._links?.webui || ''}` };
      }
    }
    const body = { spaceId: space.id, status: 'current', title, body: { representation: 'storage', value: html } };
    const p = await json(await C(route`/wiki/api/v2/pages`, send('POST', body)), 'Create report page');
    await this.fullWidth(p.id).catch(() => {});
    return { id: p.id, url: `${p._links?.base || ''}${p._links?.webui || ''}` };
  },
  /** Wide tables need the full page width: sets the page appearance (published and editor) once. */
  async fullWidth(pageId) {
    for (const key of ['content-appearance-published', 'content-appearance-draft']) {
      const cur = await json(await C(route`/wiki/api/v2/pages/${pageId}/properties?key=${key}`), 'Page properties');
      const prop = cur?.results?.[0];
      if (prop?.value === 'full-width') continue;
      if (prop) await C(route`/wiki/api/v2/pages/${pageId}/properties/${prop.id}`, send('PUT', { key, value: 'full-width', version: { number: prop.version.number + 1 } }));
      else await C(route`/wiki/api/v2/pages/${pageId}/properties`, send('POST', { key, value: 'full-width' }));
    }
  },
};

// Teamwork Graph (Forge Preview): curated queries, run as the signed-in user, so results are what that person may
// see. Operation names must look like "<company>_<operation>"; a failed query can still answer HTTP 200 with
// `errors`, so only `data` without `errors` counts as an answer.
// Arguments are written into the query as JSON literals: with GraphQL variables the gateway answered "User is not
// permitted to query this organization" on our site, with literals it answers.
const lit = (v) => JSON.stringify(String(v));
const TEAMS_BY_SPACE = (ari) => `query recertify_teamsBySpace {
  atlassianTeamsBySpace(spaceAri: ${lit(ari)}, first: 5) { edges { node { __typename ... on AtlassianTeam { id displayName } } } }
}`;
const TEAM_MEMBERS = (team, after) => `query recertify_teamMembers {
  atlassianTeamMembers(teamAri: ${lit(team)}, first: 25${after ? `, after: ${lit(after)}` : ''}) { edges { node { __typename ... on AtlassianUser { accountId name } } } pageInfo { hasNextPage endCursor } }
}`;

// The preview gateway sometimes refuses a query it answers a second later ("User is not permitted to query this
// organization"): up to 4 tries before giving up.
async function twg(query, operationName, tries = 4) {
  let err;
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((r) => setTimeout(r, 400 * i));
    const res = await api.asUser().requestTeamworkGraph(query);
    const body = await res.json().catch(() => null);
    if (res.ok && body?.data && !body.errors?.length) return body.data;
    err = new Error(`Teamwork Graph ${operationName}: ${body?.errors?.[0]?.message || res.status}`);
    err.status = res.status;
  }
  throw err;
}

export const teamworkGraph = {
  /** Resource ARI: Jira project (a "Jira space" in the graph) or Confluence space. */
  resourceAri({ cloudId, kind, projectId, spaceId }) {
    return kind === 'jira-project' ? `ari:cloud:jira:${cloudId}:project/${projectId}` : `ari:cloud:confluence:${cloudId}:space/${spaceId}`;
  },
  /** Teams linked to the project or space: [{ id, name }]. */
  async teamsFor(ari) {
    const d = await twg(TEAMS_BY_SPACE(ari), 'recertify_teamsBySpace');
    return (d.atlassianTeamsBySpace?.edges || []).map((e) => e?.node).filter((n) => n?.id).map((n) => ({ id: n.id, name: n.displayName || 'Linked team' }));
  },
  /** Members of a team (first 100): [{ accountId, name }]. */
  async members(teamAri) {
    const out = [];
    let after = null;
    for (let page = 0; page < 4; page++) {
      const d = await twg(TEAM_MEMBERS(teamAri, after), 'recertify_teamMembers');
      const c = d.atlassianTeamMembers;
      out.push(...(c?.edges || []).map((e) => e?.node).filter((n) => n?.accountId).map((n) => ({ accountId: n.accountId, name: n.name })));
      if (!c?.pageInfo?.hasNextPage) break;
      after = c.pageInfo.endCursor;
    }
    return out;
  },
};
