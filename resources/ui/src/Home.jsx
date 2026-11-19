// Home: the reviews waiting for me, every campaign with its progress, and the "new access review" form.
import { useEffect, useState } from 'react';
import { api } from './api.js';
import { Avatar, Bar, Banner, Button, Lozenge, Modal, Status, T, dueIn, fmtDate, Kind } from './ui.jsx';

export function Home({ boot, go, reload, now }) {
  const [creating, setCreating] = useState(false);
  const open = boot.campaigns.filter((c) => c.status === 'open');
  const demo = useDemoLoader(() => { reload(); go({ view: 'home' }); });
  return (
    <>
      <header className="head">
        <div className="logo" aria-hidden>✓</div>
        <div className="head-text"><h1>{T.app}</h1><p className="sub">{T.tagline}</p></div>
        {boot.isAdmin && <Button kind="primary" onClick={() => setCreating(true)}>{T.newCampaign}</Button>}
      </header>

      <section className="stats">
        <Stat n={open.length} label="open reviews" />
        <Stat n={open.reduce((s, c) => s + c.progress.total, 0)} label="access entries under review" />
        <Stat n={open.reduce((s, c) => s + (c.progress.total - c.progress.decided), 0)} label="decisions still pending" />
        <Stat n={open.reduce((s, c) => s + c.progress.overdue, 0)} label="overdue resources" tone={open.some((c) => c.progress.overdue) ? 'red' : ''} />
      </section>

      {(boot.campaigns.length === 0 || boot.campaigns.some((c) => c.demo && c.pendingSnapshots > 0)) && <DemoCard boot={boot} demo={demo} onCreate={() => setCreating(true)} />}

      {boot.mine.length > 0 && (
        <section>
          <h2 className="h2">{T.yourReviews}</h2>
          <div className="cards">
            {boot.mine.map((m) => {
              const [d, tone] = dueIn(m.dueAt, now);
              return (
                <button key={m.campaignId + m.id} className="card card-link" onClick={() => go({ view: 'review', campaignId: m.campaignId, resourceId: m.id })}>
                  <div className="card-top"><Kind kind={m.kind} long /><Lozenge tone={tone}>{d}</Lozenge></div>
                  <div className="card-title">{m.name} <span className="muted">{m.key}</span></div>
                  <div className="muted small">{m.campaignName}</div>
                  <Bar pct={m.counts.total ? (m.counts.decided / m.counts.total) * 100 : 0} />
                  <div className="card-foot"><span><b>{m.counts.pending}</b> {T.pending}</span><span><b>{m.counts.flagged}</b> {T.flagged}</span>{m.counts.newSince > 0 && <span className="new-n"><b>{m.counts.newSince}</b> new since last review</span>}<span className="link">Review →</span></div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      <section>
        <div className="h2-row"><h2 className="h2">{T.campaigns}</h2>{boot.isAdmin && boot.campaigns.some((c) => c.demo) && <Button kind="subtle" disabled={!!demo.step} onClick={demo.load}>{demo.step || 'Load demo data again'}</Button>}</div>
        <Banner>{demo.err}</Banner>
        {boot.campaigns.length === 0 ? <div className="empty">{T.noCampaigns}</div> : (
          <table className="table">
            <thead><tr><th>Review</th><th>Status</th><th>Due</th><th style={{ width: '28%' }}>Decisions</th><th>Resources signed off</th><th>Evidence</th></tr></thead>
            <tbody>
              {boot.campaigns.map((c) => (
                <tr key={c.id} className="row-link" onClick={() => c.status === 'open' || c.progress.resources ? go({ view: 'campaign', campaignId: c.id }) : null}>
                  <td><div className="strong">{c.name}{c.demo && <> <Lozenge>demo data</Lozenge></>}</div><div className="muted small">opened {fmtDate(c.createdAt)}{c.closedAt ? ` · closed ${fmtDate(c.closedAt)}` : ''}</div></td>
                  <td><Status s={c.status} /></td>
                  <td>{fmtDate(c.dueAt)}{c.status === 'open' && <div className="small"><Lozenge tone={dueIn(c.dueAt, now)[1]}>{dueIn(c.dueAt, now)[0]}</Lozenge></div>}</td>
                  <td><div className="bar-row"><Bar pct={c.progress.percent} tone={c.progress.percent === 100 ? 'green' : 'blue'} /><span className="small">{c.progress.decided}/{c.progress.total}</span></div></td>
                  <td>{c.progress.signedOff} of {c.progress.resources}{c.progress.overdue > 0 && <> · <Lozenge tone="red">{c.progress.overdue} overdue</Lozenge></>}</td>
                  <td>{c.report ? <a href={c.report.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>Confluence page ↗</a> : <span className="muted">not published</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {creating && <NewCampaign boot={boot} now={now} onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); reload(); go({ view: 'campaign', campaignId: id }); }} />}
    </>
  );
}

/**
 * First run: one click loads a realistic review on this site's own projects and spaces (with last quarter's closed
 * review for history), so an evaluator sees every screen without setting anything up.
 */
function useDemoLoader(onDone) {
  const [step, setStep] = useState('');
  const [err, setErr] = useState('');
  async function load() {
    setErr('');
    try {
      setStep('Opening the review…');
      const { id, resourceIds } = await api.demoStart();
      let n = 0;
      for (const rid of resourceIds) { setStep(`Taking access snapshot ${++n} of ${resourceIds.length}…`); await api.snapshot(id, rid).catch(() => {}); }
      setStep('Adding last quarter\'s review…');
      await api.demoHistory(id);
      setStep('');
      onDone(id);
    } catch (e) { setErr(e.message); setStep(''); }
  }
  return { step, err, load };
}

function DemoCard({ boot, demo, onCreate }) {
  const { step, err, load } = demo;
  return (
    <section className="onboard">
      <div className="grow">
        <h2>{boot.campaigns.length ? 'Demo data did not finish loading' : 'Try Recertify on your own site in one click'}</h2>
        <div className="muted">Demo data uses your real projects and spaces; nothing changes until a reviewer decides. Keep this page open while it loads (about a minute).</div>
        <ol>
          <li>Opens this quarter's access review of up to 3 Jira projects and 1 Confluence space, routed to each project lead or space admin.</li>
          <li>Takes a snapshot of who has access and why, with risk flags and last activity.</li>
          <li>Adds last quarter's review, closed and signed off, so you see history and who is new since then.</li>
        </ol>
        <Banner>{err}</Banner>
      </div>
      {boot.isAdmin ? (
        <div className="actions" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          <Button kind="primary" disabled={!!step} onClick={load}>{step || (boot.campaigns.length ? 'Load demo data again' : 'Load demo data')}</Button>
          <Button kind="subtle" disabled={!!step} onClick={onCreate}>Or start a real review</Button>
        </div>
      ) : <div className="muted small">Ask a Jira administrator to open the first access review.</div>}
    </section>
  );
}

const Stat = ({ n, label, tone = '' }) => <div className={`stat ${tone}`}><div className="stat-n">{n}</div><div className="stat-l">{label}</div></div>;

function NewCampaign({ boot, now, onClose, onDone }) {
  const [opts, setOpts] = useState(null);
  const q = Math.floor(new Date(now).getMonth() / 3) + 1;
  const [f, setF] = useState({ name: `Q${q} ${new Date(now).getFullYear()} access review`, dueDate: new Date(now + 14 * 86400000).toISOString().slice(0, 10), projects: [], spaces: [], trackingProjectKey: boot.settings.trackingProjectKey || '', reportSpaceKey: boot.settings.reportSpaceKey || '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.options().then(setOpts).catch((e) => setErr(e.message)); }, []);
  const toggle = (k, v) => setF((s) => ({ ...s, [k]: s[k].includes(v) ? s[k].filter((x) => x !== v) : [...s[k], v] }));
  async function submit() {
    setBusy(true); setErr('');
    try {
      const { id, resourceIds } = await api.createCampaign(f);
      for (const rid of resourceIds) await api.snapshot(id, rid).catch(() => {});
      onDone(id);
    } catch (e) { setErr(e.message); setBusy(false); }
  }
  const n = f.projects.length + f.spaces.length;
  return (
    <Modal title={T.newCampaign} onClose={onClose} width={640} footer={<><span className="muted small grow">Recertify snapshots who has access to each resource now and assigns it to its project lead or space admin.</span><Button kind="subtle" onClick={onClose}>Cancel</Button><Button kind="primary" disabled={busy || !n} onClick={submit}>{busy ? 'Taking snapshots…' : `Start review of ${n || ''} ${n === 1 ? 'resource' : 'resources'}`}</Button></>}>
      <Banner>{err}</Banner>
      <div className="grid2">
        <label className="field"><span>Name</span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="field"><span>Due date</span><input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></label>
      </div>
      {!opts ? <div className="skeleton" /> : (
        <>
          <div className="grid2">
            <fieldset className="pick"><legend>Jira projects</legend>{opts.projects.map((p) => <label key={p.key} className="check"><input type="checkbox" checked={f.projects.includes(p.key)} onChange={() => toggle('projects', p.key)} /> {p.name} <span className="muted">{p.key}</span></label>)}</fieldset>
            <fieldset className="pick"><legend>Confluence spaces</legend>{opts.spaces.length ? opts.spaces.map((s) => <label key={s.key} className="check"><input type="checkbox" checked={f.spaces.includes(s.key)} onChange={() => toggle('spaces', s.key)} /> {s.name} <span className="muted">{s.key}</span></label>) : <span className="muted small">Confluence is not on this site.</span>}</fieldset>
          </div>
          <div className="grid2">
            <label className="field"><span>Review tasks and revocation tickets go to</span><select value={f.trackingProjectKey} onChange={(e) => setF({ ...f, trackingProjectKey: e.target.value })}><option value="">Pick a Jira project</option>{opts.projects.map((p) => <option key={p.key} value={p.key}>{p.name} ({p.key})</option>)}</select></label>
            <label className="field"><span>Evidence report is published in</span><select value={f.reportSpaceKey} onChange={(e) => setF({ ...f, reportSpaceKey: e.target.value })}><option value="">No Confluence report</option>{opts.spaces.map((s) => <option key={s.key} value={s.key}>{s.name} ({s.key})</option>)}</select></label>
          </div>
        </>
      )}
    </Modal>
  );
}
