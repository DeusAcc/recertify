// Review of one resource: everyone with access, how they got it, risk flags and a suggestion; keep or revoke one by
// one or in bulk (a revoke needs a reason), then sign off. Only the assigned reviewer can decide.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import { Crumbs, ClosedFindings } from './Campaign.jsx';
import { Avatar, Banner, Bar, Button, Flag, Lozenge, Modal, Status, T, dueIn, fmtDate, relDays, Kind, useLive } from './ui.jsx';
import { itemStatus, changedRows } from '../../../src/core/review.js';

const FILTERS = [['all', 'Everyone'], ['pending', 'To decide'], ['flagged', 'Flagged'], ['revoke', 'Suggested revoke'], ['decided', 'Decided']];

export function Review({ campaignId, resourceId, boot, go, reload, now }) {
  const [rv, setRv] = useState(null);
  const [sel, setSel] = useState(new Set());
  const [filter, setFilter] = useState('all');
  const [msg, setMsg] = useState(['', '']);
  const [revoking, setRevoking] = useState(null);
  const [signing, setSigning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null);
  const load = useCallback(() => api.review(campaignId, resourceId).then(setRv).catch((e) => setMsg(['error', e.message])), [campaignId, resourceId]);
  useEffect(() => { load(); }, [load]);
  // Live: a decision taken outside this page (Rovo chat, another tab) appears within seconds, named and highlighted.
  const [fresh, setFresh] = useState(new Set());
  const quiet = useRef(false); quiet.current = busy || !!revoking || signing;
  const last = useRef(null); last.current = rv;
  useLive(async () => {
    if (quiet.current) return;
    const next = await api.review(campaignId, resourceId).catch(() => null);
    if (!next || quiet.current) return;
    const prev = last.current;
    const moved = changedRows(prev?.items, next.items);
    if (!moved.length && prev?.resource?.status === next.resource?.status) return;
    setRv(next);
    if (moved.length) {
      setMsg(['info', `Updated outside this page (Rovo chat or another tab): ${moved.map((m) => m.text).join(', ')}.`]);
      setFresh(new Set(moved.map((m) => m.accountId))); setTimeout(() => setFresh(new Set()), 6000);
      reload();
    }
  }, !!rv && rv.campaign.status === 'open');

  const items = useMemo(() => (rv?.items || []).map((i) => ({ ...i, st: itemStatus(i) })), [rv]);
  const shown = items.filter((i) => filter === 'all' || (filter === 'pending' && i.st === 'pending') || (filter === 'decided' && i.st !== 'pending')
    || (filter === 'flagged' && i.flags.some((f) => f !== 'new-since-last')) || (filter === 'revoke' && i.suggestion.action === 'revoke'));
  if (!rv) return <><Crumbs go={go} /><Banner tone={msg[0]}>{msg[1]}</Banner><div className="skeleton" /></>;

  const r = rv.resource; const k = r.counts; const can = rv.canDecide;
  const site = String(r.url || '').replace(/\/(browse|wiki)\/.*$/, '');
  const selectable = shown.filter((i) => !(i.revocation && i.revocation.status !== 'failed'));
  const allSel = selectable.length > 0 && selectable.every((i) => sel.has(i.accountId));
  async function decide(ids, action, reason = '') {
    setBusy(true); setMsg(['', '']);
    try {
      const out = await api.decide(campaignId, resourceId, ids, action, reason);
      const skipped = out.results.filter((x) => x.skipped).length;
      setMsg(['success', `${action === 'revoke' ? 'Revoked' : 'Kept'} ${ids.length - skipped} ${ids.length - skipped === 1 ? 'person' : 'people'}${skipped ? ` (${skipped} skipped: revocation already ran)` : ''}.`]);
      setSel(new Set()); setEditing(null); await load(); reload();
    } catch (e) { setMsg(['error', e.message]); }
    setBusy(false);
  }
  const [d, dt] = dueIn(rv.campaign.dueAt, now);
  const counts = { all: items.length, pending: k.pending, flagged: k.flagged, revoke: items.filter((i) => i.suggestion.action === 'revoke').length, decided: k.decided };

  return (
    <>
      <Crumbs go={go} campaign={rv.campaign} />
      <header className="head">
        <Kind kind={r.kind} long lg />
        <div className="head-text"><h1>{r.name} <span className="muted">{r.key}</span></h1>
          <p className="sub">Reviewer <span className="who"><Avatar name={r.reviewerName} size={20} />{r.reviewerName}</span> ({r.reviewerSource}) · access snapshot {fmtDate(r.snapshotAt)} · {rv.campaign.status === 'open' && <Lozenge tone={dt}>{d}</Lozenge>} <Status s={r.status} /></p></div>
        {can && <div className="signoff"><Button kind="primary" disabled={busy || k.pending > 0} title={k.pending ? `Decide on ${k.pending} more ${k.pending === 1 ? 'person' : 'people'} first` : ''} onClick={() => setSigning(true)}>{T.signOff}</Button>
          {k.pending > 0 && <button className="linkish small signoff-why" onClick={() => setFilter('pending')}>{k.pending} {k.pending === 1 ? 'person' : 'people'} still to decide</button>}</div>}
      </header>
      <Banner tone={msg[0]}>{msg[1]}</Banner>
      {!rv.isReviewer && rv.campaign.status === 'open' && r.status !== 'signed-off' && <Banner tone="info">{r.reviewerName} decides here. You see the review read-only.</Banner>}
      {r.status === 'signed-off' && <Banner tone="success">Signed off {fmtDate(r.signedOffAt)}: {k.certified} kept, {k.total - k.certified} revoked. Decisions are final and part of the evidence report.</Banner>}

      {(r.findings || []).length > 0 && rv.campaign.status === 'closed' && <ClosedFindings list={r.findings.map((f) => ({ ...f, resources: [{ key: r.key }, ...(f.alsoOn || []).map((key) => ({ key }))], issueKeys: f.issueKey ? [f.issueKey] : [] }))} />}
      {(r.findings || []).length > 0 && rv.campaign.status !== 'closed' && <BroadGrants list={r.findings} site={site} canFile={(rv.isReviewer || boot.isAdmin) && rv.campaign.status === 'open'} onFile={async (f) => { setMsg(['', '']); try { const out = await api.fileFinding(campaignId, resourceId, f.code); setMsg(['success', `Admin work item ${out.issueKey} opened with the steps to narrow this grant${out.alsoOn?.length ? ` here and in ${out.alsoOn.join(', ')}` : ''}.`]); await load(); } catch (e) { setMsg(['error', e.message]); } }} />}

      <OwningTeam campaignId={campaignId} resourceId={resourceId} isAdmin={boot.isAdmin} open={rv.campaign.status === 'open' && r.status !== 'signed-off'} onReassigned={() => { load(); reload(); }} />

      <div className="progress-strip">
        <div className="grow"><Bar pct={k.total ? (k.decided / k.total) * 100 : 0} tone={k.pending ? 'blue' : 'green'} /></div>
        <span><b>{k.decided}</b> of {k.total} decided</span><span><b>{k.certified}</b> kept</span><span><b>{k.total - k.certified - k.pending}</b> revoked</span>{rv.resource.excludedApps > 0 && <span className="muted">{rv.resource.excludedApps} app accounts not reviewed</span>}
      </div>

      <div className="toolbar">
        <div className="chips">{FILTERS.map(([key, label]) => <button key={key} className={`chip ${filter === key ? 'on' : ''}`} onClick={() => setFilter(key)}>{label} <span className="chip-n">{counts[key]}</span></button>)}</div>
        {can && sel.size > 0 && (
          <div className="bulk"><b>{sel.size} selected</b>
            <Button disabled={busy} onClick={() => decide([...sel], 'certify', 'Still needs access for their job')}>{T.certifySel}</Button>
            <Button kind="danger" disabled={busy} onClick={() => setRevoking([...sel])}>{T.revokeSel}</Button>
          </div>
        )}
      </div>

      <table className="table review">
        <thead><tr>
          {can && <th className="cb"><input type="checkbox" aria-label="Select all" checked={allSel} onChange={() => setSel(allSel ? new Set() : new Set(selectable.map((i) => i.accountId)))} /></th>}
          <th>Person</th><th>How they have access</th><th>Last activity here</th><th>Flags</th><th>Suggestion</th><th style={{ width: 190 }}>Decision</th>
        </tr></thead>
        <tbody>
          {shown.map((i) => {
            const locked = i.revocation && i.revocation.status !== 'failed';
            return (
              <tr key={i.accountId} className={`${sel.has(i.accountId) ? 'sel' : ''}${fresh.has(i.accountId) ? ' fresh' : ''}`}>
                {can && <td className="cb"><input type="checkbox" disabled={locked} checked={sel.has(i.accountId)} onChange={() => setSel((s) => { const n = new Set(s); n.has(i.accountId) ? n.delete(i.accountId) : n.add(i.accountId); return n; })} /></td>}
                <td><span className="who"><Avatar name={i.displayName} />{<span><span className="strong">{i.displayName}</span>{!i.active && <div className="small muted">deactivated</div>}</span>}</span></td>
                <td>{i.pathLabels.map((l, n) => <div key={n} className="path"><span className={`dot ${i.plan[n] === 'api' ? 'dot-api' : 'dot-ticket'}`} title={i.plan[n] === 'api' ? 'Recertify can remove this itself' : 'Needs an admin: Recertify opens a ticket'} />{l}</div>)}</td>
                <td className={i.flags.includes('stale') || i.flags.includes('never-active') ? 'warn-text' : ''}>{i.activityChecked ? relDays(i.lastActivity, now) : <span className="muted">not checked</span>}</td>
                <td><div className="flags">{i.flags.map((f) => <Flag key={f} f={f} labels={boot.flagLabels} />)}</div></td>
                <td><span className={`sugg sugg-${i.suggestion.action}`}>{i.suggestion.action === 'keep' ? 'Keep' : i.suggestion.action === 'revoke' ? 'Revoke' : 'Check'}</span><div className="small muted">{i.suggestion.why}</div></td>
                <td>
                  {i.st !== 'pending' && <div><Status s={i.st} />{i.decision?.reason && <div className="small muted reason">“{i.decision.reason}”</div>}<RevocationNote rev={i.revocation} site={site} /></div>}
                  {can && !locked && i.st !== 'pending' && editing !== i.accountId && <button className="linkish small" onClick={() => setEditing(i.accountId)}>Change</button>}
                  {can && !locked && (i.st === 'pending' || editing === i.accountId) && (
                    <div className="decide">
                      <button className={`seg ${i.st === 'certified' ? 'on-keep' : ''}`} disabled={busy} onClick={() => decide([i.accountId], 'certify', 'Still needs access for their job')}>{T.keep}</button>
                      <button className="seg seg-revoke" disabled={busy} onClick={() => setRevoking([i.accountId])}>{T.revoke}</button>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
          {!shown.length && <tr><td colSpan={7} className="empty">Nobody in this filter.</td></tr>}
        </tbody>
      </table>
      <p className="legend small muted"><span className="dot dot-api" /> Recertify removes this access itself and re-checks it · <span className="dot dot-ticket" /> group or scheme access: Recertify opens a ticket for an admin with the exact steps</p>

      {revoking && <RevokeDialog people={items.filter((i) => revoking.includes(i.accountId))} reasons={boot.quickReasons} onClose={() => setRevoking(null)} onConfirm={(why) => { const ids = revoking; setRevoking(null); decide(ids, 'revoke', why); }} />}
      {signing && <SignOffDialog k={k} onClose={() => setSigning(false)} onConfirm={async (note) => { setSigning(false); setBusy(true); try { await api.signOff(campaignId, resourceId, note); setMsg(['success', 'Review signed off. The campaign owner is notified and the task is closed.']); await load(); reload(); } catch (e) { setMsg(['error', e.message]); } setBusy(false); }} />}
    </>
  );
}

/**
 * Broad grants (whole product, anyone, broad group): the people they cover are not certified one by one, so they sit
 * above the table, in one banner. A grant that also reaches other resources of the review says so and gets one admin
 * work item for all of them; its members are not flagged row by row.
 */
function BroadGrants({ list, site, canFile, onFile }) {
  const [busy, setBusy] = useState('');
  const high = list.some((f) => f.severity === 'high');
  const one = (f) => (
    <div className="finding-act">
      {f.issueKey ? <span className="small">Admin work item <a href={`${site}/browse/${f.issueKey}`} target="_blank" rel="noreferrer">{f.issueKey} ↗</a></span>
        : canFile ? <Button kind={f.severity === 'high' ? 'danger' : 'default'} disabled={!!busy} onClick={async () => { setBusy(f.code); await onFile(f); setBusy(''); }}>{busy === f.code ? 'Opening…' : f.alsoOn?.length ? 'Open one admin ticket for all' : 'Open admin ticket to narrow it'}</Button> : null}
    </div>
  );
  return (
    <div className={`finding finding-${high ? 'high' : 'medium'}`} role="alert">
      <div className="finding-icon" aria-hidden>!</div>
      <div className="grow">
        {list.map((f, n) => (
          <div key={f.code} className={`finding-row ${n ? 'finding-more' : ''}`}>
            <div className="grow">
              <div className="finding-title">{f.title || 'Broad grant'}</div>
              <div className="finding-text">{f.text}{f.alsoOn?.length ? <> <b>Same grant on {f.alsoOn.join(', ')}</b>: one admin ticket covers them all.</> : null}</div>
            </div>
            {one(f)}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Owning team from Teamwork Graph: the team linked to this project or space and who in it should review (people
 * with active access here, admins first). An admin can hand the review over in one click.
 */
function OwningTeam({ campaignId, resourceId, isAdmin, open, onReassigned }) {
  const [s, setS] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.suggestReviewer(campaignId, resourceId).then(setS).catch(() => setS({ teams: [], candidates: [], note: null })); }, [campaignId, resourceId]);
  if (!s || (!s.teams?.length && !s.note)) return null;
  const rec = s.recommendation;
  const top = rec?.change ? s.candidates?.find((c) => c.accountId === rec.accountId) : null;
  return (
    <div className="team-box">
      <div className="team-src">Teamwork Graph</div>
      {s.teams?.length ? (
        <div className="team-main">
          <div>Owning team <b>{s.teams.map((t, n) => <span key={n}>{n > 0 && ', '}{t.url ? <a href={t.url} target="_blank" rel="noreferrer">{t.name}</a> : t.name}</span>)}</b>{s.teams[0].members ? <span className="muted"> · {s.teams[0].members} members</span> : null}
            {' · '}current reviewer {s.currentReviewer.inOwningTeam ? <span className="ok-text">is in this team ✓</span> : <b className="warn-text">is not in this team</b>}</div>
          {rec && !rec.change ? <div className="small">{rec.text}</div> : top ? (
            <div className="team-sugg"><span className="muted">Suggested reviewer</span> <span className="who"><Avatar name={top.name} size={20} /><b>{top.name}</b></span> <span className="muted small">{top.why}</span>
              {isAdmin && open && <Button kind="subtle" disabled={busy} onClick={async () => { setBusy(true); try { await api.reassign(campaignId, resourceId, top.accountId); onReassigned(); } catch { /* shown on reload */ } setBusy(false); }}>Make reviewer</Button>}
              {s.candidates.length > 1 && <span className="muted small"> · also {s.candidates.slice(1).map((c) => c.name).join(', ')}</span>}
            </div>
          ) : <div className="muted small">{s.note || rec?.text}</div>}
        </div>
      ) : <div className="team-main muted small">{s.note}</div>}
    </div>
  );
}

/** Where a revocation stands: removed and verified, or the admin work item that carries it. */
function RevocationNote({ rev, site }) {
  if (!rev) return null;
  const ticket = (rev.steps || []).find((s) => s.issueKey)?.issueKey;
  return (
    <div className="small muted">
      {rev.verifiedAt ? `Removed, verified gone ${fmtDate(rev.verifiedAt)}` : ticket ? <>Admin work item <a href={`${site}/browse/${ticket}`} target="_blank" rel="noreferrer">{ticket} ↗</a></> : null}
    </div>
  );
}

/** What happens to one person's access, in words: what Recertify removes now, what goes to an admin and why. */
function revokePlanText(p) {
  const direct = p.pathLabels.filter((_, n) => p.plan[n] === 'api');
  const shared = p.pathLabels.filter((_, n) => p.plan[n] !== 'api');
  const groups = [...new Set(shared.map((l) => /Group "([^"]+)"/.exec(l)?.[1]).filter(Boolean))];
  const via = groups.length ? `group${groups.length > 1 ? 's' : ''} ${groups.map((g) => `"${g}"`).join(' and ')}` : 'the permission scheme or a space role';
  if (!shared.length) return `${p.displayName} is added directly, so Recertify removes the access now and checks it is gone.`;
  if (!direct.length) return `${p.displayName} has access through ${via}, which other people share: an admin gets a ticket with the exact steps, and Recertify checks again when it is done.`;
  return `Recertify removes ${p.displayName}'s direct access now; the access through ${via} is shared, so an admin gets a ticket with the exact steps.`;
}

function RevokeDialog({ people, reasons, onClose, onConfirm }) {
  const [pick, setPick] = useState('');
  const [own, setOwn] = useState('');
  const why = (own.trim() || pick).trim();
  const shown = people.slice(0, 4);
  return (
    <Modal title={people.length === 1 ? `Revoke ${people[0].displayName}?` : `Revoke ${people.length} people?`} onClose={onClose}
      footer={<><Button kind="subtle" onClick={onClose}>Cancel</Button><Button kind="danger" disabled={why.length < 3} onClick={() => onConfirm(why)}>Revoke access</Button></>}>
      {shown.map((p) => <p key={p.accountId}>{revokePlanText(p)}</p>)}
      {people.length > shown.length && <p className="muted small">and {people.length - shown.length} more: each one is removed directly or sent to an admin the same way.</p>}
      <div className="field"><span>Why? (goes into the evidence report)</span></div>
      <div className="chips">{reasons.filter((x) => !/Still needs/.test(x)).map((x) => <button key={x} className={`chip ${pick === x && !own.trim() ? 'on' : ''}`} onClick={() => { setPick(x); setOwn(''); }}>{x}</button>)}</div>
      <textarea className="input" rows={2} placeholder="Or write your own reason" value={own} onChange={(e) => setOwn(e.target.value)} />
    </Modal>
  );
}

function SignOffDialog({ k, onClose, onConfirm }) {
  const [note, setNote] = useState('');
  return (
    <Modal title="Sign off this review" onClose={onClose} footer={<><Button kind="subtle" onClick={onClose}>Cancel</Button><Button kind="primary" onClick={() => onConfirm(note)}>Sign off</Button></>}>
      <p>You confirm that the <b>{k.certified}</b> {k.certified === 1 ? 'person kept still needs' : 'people kept still need'} their access and that <b>{k.total - k.certified}</b> {k.total - k.certified === 1 ? 'revocation is' : 'revocations are'} intended. Your name and the time are recorded for the auditor; decisions become final.</p>
      <textarea className="input" rows={2} placeholder="Note for the auditor (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
    </Modal>
  );
}
