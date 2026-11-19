// Campaign: progress across resources, who reviews what, revocation follow-up, evidence (CSV, Confluence page), close.
import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { Avatar, Bar, Banner, Button, Lozenge, Modal, Status, T, dueIn, fmtDate, Kind, useLive } from './ui.jsx';

function download({ filename, csv }) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = filename; document.body.appendChild(a); a.click(); a.remove();
}

export function Campaign({ id, boot, go, reload, now }) {
  const [c, setC] = useState(null);
  const [msg, setMsg] = useState(['', '']);
  const [busy, setBusy] = useState('');
  const [closing, setClosing] = useState(false);
  const load = useCallback(() => api.campaign(id).then(setC).catch((e) => setMsg(['error', e.message])), [id]);
  useEffect(() => { load(); }, [load]);
  useLive(() => { if (!busy && !closing) api.campaign(id).then(setC).catch(() => {}); }, !!c && c.status === 'open', 8000);
  const run = async (key, fn, ok) => {
    setBusy(key); setMsg(['', '']);
    try { const r = await fn(); setMsg(['success', ok(r)]); await load(); reload(); } catch (e) { setMsg(['error', e.message]); }
    setBusy('');
  };
  if (!c) return <><Crumbs go={go} /><Banner tone={msg[0]}>{msg[1]}</Banner><div className="skeleton" /></>;
  const p = c.progress;
  const revs = c.resources.reduce((s, r) => ({ done: s.done + r.counts.revoked, open: s.open + r.counts['revoke-ticketed'] + r.counts['revoke-pending'] + r.counts['revoke-partial'] + r.counts['revoke-failed'] }), { done: 0, open: 0 });
  const [d, dt] = dueIn(c.dueAt, now);
  const openRes = c.resources.filter((r) => r.status !== 'signed-off');
  return (
    <>
      <Crumbs go={go} />
      <header className="head">
        <div className="head-text"><h1>{c.name}</h1><p className="sub">Due {fmtDate(c.dueAt)} {c.status === 'open' && <Lozenge tone={dt}>{d}</Lozenge>} · <Status s={c.status} /></p></div>
        <div className="actions">
          <Button disabled={!!busy} onClick={() => run('csv', () => api.exportCsv(id).then((r) => { download(r); return r; }), (r) => `Downloaded ${r.filename}.`)}>{T.exportCsv}</Button>
          <Button disabled={!!busy} onClick={() => run('pub', () => api.publishReport(id), () => 'Evidence page published in Confluence.')}>{busy === 'pub' ? 'Publishing…' : c.report ? 'Update Confluence evidence' : T.publish}</Button>
          {boot.isAdmin && c.status === 'open' && <Button kind="primary" disabled={!!busy} onClick={() => (openRes.length ? setClosing(true) : run('close', () => api.close(id, false), () => 'Review closed.'))}>{T.close}</Button>}
        </div>
      </header>
      <Banner tone={msg[0]}>{msg[1]}</Banner>
      {c.report && <Banner tone="info">Evidence for your auditor: <a href={c.report.url} target="_blank" rel="noreferrer">Confluence page</a>, updated {fmtDate(c.report.at)}. It lists every person, access path, decision, reason, reviewer and revocation outcome.</Banner>}

      <section className="stats">
        <div className="stat wide"><div className="stat-l">Decisions</div><div className="stat-n">{p.percent}%</div><Bar pct={p.percent} tone={p.percent === 100 ? 'green' : 'blue'} /><div className="small muted">{p.decided} of {p.total} access entries decided</div></div>
        <div className="stat"><div className="stat-n">{p.signedOff}/{p.resources}</div><div className="stat-l">resources signed off</div></div>
        <div className="stat"><div className="stat-n">{revs.done}</div><div className="stat-l">access removed and verified</div></div>
        <div className={`stat ${revs.open ? 'warn' : ''}`}><div className="stat-n">{revs.open}</div><div className="stat-l">{revs.open === 1 ? 'revocation' : 'revocations'} waiting for an admin</div>{revs.open > 0 && <Button kind="link" disabled={!!busy} onClick={() => run('verify', () => Promise.all(c.resources.map((r) => api.verify(id, r.id))), (rs) => `Re-read access: ${rs.reduce((s, r) => s + (r.verified || 0), 0)} of ${rs.reduce((s, r) => s + (r.checked || 0), 0)} revocations confirmed gone.`)}>{T.verify}</Button>}</div>
      </section>

      {(c.findings || []).length > 0 && c.status === 'closed' && <ClosedFindings list={c.findings} />}
      {(c.findings || []).length > 0 && c.status !== 'closed' && (
        <div className={`finding finding-${c.findings.some((f) => f.severity === 'high') ? 'high' : 'medium'}`} role="alert">
          <div className="finding-icon" aria-hidden>!</div>
          <div className="grow">
            <div className="finding-title">{c.findings.length === 1 ? 'One broad grant' : `${c.findings.length} broad grants`}: the people they cover are not certified one by one</div>
            {c.findings.map((f) => <div key={f.code} className="finding-text">{f.title} ({f.resources.map((x) => x.key).join(', ')}){f.issueKeys.length ? <> · admin work item <span className="mono">{f.issueKeys.join(', ')}</span></> : <span className="muted"> · not sent to an admin yet</span>}</div>)}
          </div>
        </div>
      )}

      <h2 className="h2">Resources under review</h2>
      <table className="table">
        <thead><tr><th>Resource</th><th>Reviewer</th><th>Status</th><th style={{ width: '22%' }}>Decided</th><th>Flagged</th><th>Kept</th><th>Revoked</th><th>Task</th></tr></thead>
        <tbody>
          {c.resources.map((r) => (
            <tr key={r.id} className="row-link" onClick={() => go({ view: 'review', campaignId: id, resourceId: r.id })}>
              <td><Kind kind={r.kind} /> <span className="strong">{r.name}</span> <span className="muted">{r.key}</span></td>
              <td><span className="who"><Avatar name={r.reviewerName} size={24} />{r.reviewerName}</span><div className="muted small">{r.reviewerSource}</div></td>
              <td><Status s={r.status} /></td>
              <td><div className="bar-row"><Bar pct={r.counts.total ? (r.counts.decided / r.counts.total) * 100 : 0} tone={r.status === 'signed-off' ? 'green' : 'blue'} /><span className="small">{r.counts.decided}/{r.counts.total}</span></div></td>
              <td>{r.counts.flagged ? <Lozenge tone="yellow">{r.counts.flagged}</Lozenge> : <span className="muted">0</span>}</td>
              <td>{r.counts.certified}</td>
              <td>{r.counts.total - r.counts.certified - r.counts.pending}</td>
              <td>{r.workItemKey ? <span className="mono">{r.workItemKey}</span> : <span className="muted">—</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2 className="h2">Audit trail</h2>
      <ol className="log">
        {(c.log || []).slice().sort((a, b) => b.at.localeCompare(a.at)).slice(0, 12).map((e, i) => <li key={i}><span className="muted small">{fmtDate(e.at)}</span> <b>{e.by}</b> {e.what} <span className="muted">— {/^https?:\/\//.test(e.detail || '') ? <a href={e.detail} target="_blank" rel="noreferrer">Confluence page ↗</a> : e.detail}</span></li>)}
      </ol>
      {closing && (
        <Modal title="Close with open reviews?" onClose={() => setClosing(false)} footer={<><Button kind="subtle" onClick={() => setClosing(false)}>Keep open</Button><Button kind="danger" onClick={() => { setClosing(false); run('close', () => api.close(id, true), () => 'Review closed. Open resources are recorded as not reviewed.'); }}>Close anyway</Button></>}>
          <p>{openRes.map((r) => r.key).join(', ')} {openRes.length === 1 ? 'is' : 'are'} not signed off. Closing now records {openRes.length === 1 ? 'it' : 'them'} as <b>not reviewed</b> in the evidence report, which an auditor will see.</p>
        </Modal>
      )}
    </>
  );
}

/**
 * Closed review: its broad grants are history, not an alarm. Neutral panel with the state of each admin work item
 * and whether the next review carries the grant over.
 */
export function ClosedFindings({ list }) {
  const open = list.filter((f) => f.followUp?.open);
  const to = [...new Set(open.map((f) => f.followUp.carriedTo).filter(Boolean))];
  const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
  return (
    <div className="finding finding-info" role="status">
      <div className="finding-icon" aria-hidden>i</div>
      <div className="grow">
        <div className="finding-title">{open.length ? `${n(open.length, 'finding')} carried over${to.length ? ` to ${to.join(', ')}` : ''}: not narrowed when this review closed` : `${n(list.length, 'broad grant')} found, admin work ${list.length === 1 ? 'item' : 'items'} done`}</div>
        {list.map((f) => <div key={f.code} className="finding-text">{f.title} ({f.resources.map((x) => x.key).join(', ')}) · <span className="mono">{f.followUp?.text || f.issueKeys.join(', ') || 'not sent to an admin'}</span></div>)}
      </div>
    </div>
  );
}

export const Crumbs = ({ go, campaign }) => (
  <nav className="crumbs"><button className="crumb" onClick={() => go({ view: 'home' })}>Recertify</button>{campaign && <> / <button className="crumb" onClick={() => go({ view: 'campaign', campaignId: campaign.id })}>{campaign.name}</button></>}</nav>
);
