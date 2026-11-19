# Recertify: access reviews for Jira and Confluence, inside Atlassian

Every SOC 2 and ISO 27001 audit asks the same question: *who has access to this system, who approved it, and what did you remove?* For most teams the answer is a quarterly scramble of exported permission screens, spreadsheets emailed to project leads, and a folder of screenshots for the auditor.

Recertify runs that review where the access lives. It takes a snapshot of who can reach each Jira project and Confluence space, and how (directly, through a group, or through the permission scheme). It flags risky access and routes each resource to its owner. The owner keeps or revokes each person with a reason. Recertify carries out the revocations and checks that the access is really gone. At the end it publishes the evidence page your auditor asks for.

- **Snapshot with the reason behind each access.** Project roles, permission-scheme grants, group membership (expanded), Confluence space permissions and space roles. App accounts are excluded and counted separately.
- **Risk flags and a suggestion on every row:**
  - Flags: deactivated account, guest, no product access, access only through a broad group, admin rights, no activity here in 90 days, never active here, new since the last review, back after a revocation.
  - Suggestion: **Revoke** for dead or unused access, **Check** for new or risky access, **Keep** otherwise.
- **Routing to the right person.**
  - The reviewer is the project lead or the space admin; the campaign owner is the fallback, and the reason is recorded.
  - **Teamwork Graph** shows the team that owns the resource and proposes a reviewer from it: active members with access there, admins first. An admin can hand the review over in one click.
- **Revocations that actually happen.**
  - Direct access (project role membership, direct space permissions) is removed through the API, first as the reviewer and then as the app, and re-read until it is verified gone.
  - Shared access (groups, permission schemes) becomes one Jira work item for an admin, with the exact steps. When that work item is Done, Recertify re-checks the access.
- **Reminders and escalation.** Reminders go out 7, 3 and 1 days before the due date as comments on each reviewer's review task (so Jira notifies the reviewer). After the due date the review is escalated to the campaign owner every 3 days.
- **Evidence.** A Confluence page that maps the review to SOC 2 CC6.2/CC6.3 and ISO/IEC 27001:2022 A.5.18. It covers scope and reviewers, time to sign-off, every revocation and how it was carried out, every decision with who, when and why, and the audit trail. A CSV export is also available.
- **Rovo agent "Access Reviewer".**
  - Answers *"who has access to PAY and why?"*, *"who should review PAY?"* (from Teamwork Graph) and *"how is the review going?"*.
  - Revokes on request: *"revoke Max Taylor from PAY, reason …"*. Rovo shows its native confirmation card first, and only the assigned reviewer can do it.

## For judges: install and demo data (please read)

1. **Install.** Open the installation link from the Devpost submission and pick your site. You need to be a **Jira administrator**. Recertify installs on Jira and asks to connect Confluence: accept, because the evidence report is a Confluence page.
2. **Open it.** Go to **Apps → Recertify** in Jira.
3. **Load the demo data.** On the first screen, click **Load demo data** and keep the page open for about a minute. Recertify then:
   - opens this quarter's review of up to 3 of your Jira projects (the ones with the most people in their roles) and 1 Confluence space;
   - takes the real access snapshot of each one and creates a review task for each reviewer in one of your projects;
   - adds last quarter's review, closed and signed off, so you see history and *new since last review*.
   Everything is labelled **demo data**. Nothing is revoked until someone decides. Clicking again starts over.
4. **Try it.**
   - Open a review that is waiting for you. Filter on **Suggested revoke**, revoke someone with a reason, keep the rest, and sign off.
   - On the campaign page, click **Publish evidence to Confluence**.
   - In Rovo chat (**Ask Rovo → Change agent → Access Reviewer**), ask *"Who has access to <KEY> and why?"*, then *"Revoke <name> from <KEY>, reason: …"* and confirm the card.
5. **Teamwork Graph.** It needs a team linked to the project or space: on a team's profile, under **Team links**, choose **Add Jira space** or **Add Confluence space**. Until then, the review page says that no team is linked.

**You only review projects and spaces where you are the reviewer** (project lead or space admin). On a site where someone else leads the projects, change the reviewer from the review page with **Make reviewer**, or make yourself project lead.

## Scopes, one by one

| Scope | Why Recertify needs it |
|---|---|
| `read:jira-work` | Find each person's last activity in a project (JQL on updated/reported/assigned work items) and read the status of admin work items to re-check access. |
| `write:jira-work` | Create the reviewer's review task and the admin work items for shared access; comment reminders and escalations; move the review task to Done on sign-off. |
| `read:jira-user` | Read people (name, active or not, account type, groups, product access) and group members, to explain each access path. |
| `manage:jira-project` | Read project roles and remove a person from a project role when the reviewer revokes direct access. |
| `manage:jira-configuration` | Read the project's permission scheme (who can browse) and the product default groups, which mark a group as broad. |
| `storage:app` | Keep campaigns, snapshots and decisions in Forge storage on Atlassian. |
| `read:space:confluence`, `read:confluence-space.summary` | List spaces and resolve a space key to its id. |
| `read:space.permission:confluence` | Read space permissions and space role assignments (the Confluence snapshot). |
| `write:space.permission:confluence`, `write:confluence-space` | Remove a person's direct space permissions when the reviewer revokes them. |
| `search:confluence` | Find each person's last contribution in a space (CQL `contributor`). |
| `read:page:confluence`, `write:page:confluence` | Publish and refresh the evidence page, full width. |
| `read:graph:project:jira`, `read:graph:space:confluence` | Teamwork Graph: find the teams linked to a Jira project or Confluence space. |
| `read:graph:team:atlassian`, `read:graph:user:atlassian` | Teamwork Graph: read those teams' names and members, to propose a reviewer. |

Reads that make up the snapshot run **as the app**, because a review must see every role and permission, not only what the viewer can see. Revocations run **as the reviewer first**, so Jira's and Confluence's own permission checks apply to the person deciding. If the reviewer lacks the right, the app does it, and the evidence records who removed what. Teamwork Graph queries run **as the user**, so they are filtered by that person's permissions.

## Your data stays in Atlassian

- **No external calls.** The manifest has no egress, no remote, and no external fetch. Recertify runs on Forge and is eligible for **Runs on Atlassian** (`forge eligibility`: eligible, production 3.x).
- **Storage.** Campaigns, snapshots and decisions live in Forge storage (KVS) inside your Atlassian site's Forge installation.
- **Output.** The evidence is a Confluence page in a space you choose, and the follow-ups are Jira work items in a project you choose.
- **No account ids in plain text.** People are named in the evidence and mentioned in Jira, never shown as account ids.

## Architecture

```
src/core/      pure rules, no I/O, unit-tested
  snapshot.js    roles, scheme grants, groups, space permissions -> "who has access and why"
  review.js      risk flags, suggestion, decisions, revocation plan (API vs admin steps), sign-off
  campaign.js    validation, reviewer routing, reminder/escalation schedule, progress, Teamwork Graph ranking
  report.js      evidence model -> Confluence storage format and CSV
src/forge/
  atlassian.js   thin adapters: Jira REST, Confluence REST v1/v2, Teamwork Graph (curated queries)
  service.js     campaigns, snapshots, decisions, revocations, verification, report, sweep, Rovo, demo data
src/index.js     Custom UI resolver, hourly scheduled sweep, four Rovo actions
resources/ui/    React Custom UI (home, campaign, review), Atlassian design tokens
resources/agent/ Rovo agent prompt
```

- **Jira global page** (Custom UI). Snapshots are taken one resource per call, so each call stays within Forge's time limit.
- **Scheduled trigger** (hourly). It sends reminders and escalations, and re-reads the access of revoked people until the revocation is verified.
- **Rovo agent** with four actions:
  - `who-has-access` (GET);
  - `campaign-status` (GET);
  - `suggest-reviewer` (GET, Teamwork Graph `atlassianTeamsBySpace` + `atlassianTeamMembers`);
  - `revoke-access` (DELETE). A non-GET action, so Rovo asks for confirmation; the same reviewer rules apply as in the UI.
- **Tests.** `npm test` runs 74 tests:
  - the pure rules (including which rows changed outside the page, for the live refresh after Rovo);
  - the service layer against in-memory fakes of storage, Jira, Confluence and Teamwork Graph: lifecycle, both revocation paths, Rovo revoke rules, the reviewer suggestion and the demo data.

## Develop

```
npm install && (cd resources/ui && npm install)
npm test                 # unit + service tests
npm run build            # Custom UI -> resources/ui/build
forge lint && forge deploy -e development && forge install -e development
```

Live photos come from `scripts/live/shots3.cjs` and are in `docs/foto/live-5/`.
