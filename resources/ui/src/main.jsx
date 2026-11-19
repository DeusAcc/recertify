// Recertify Custom UI entry: one global Jira page with three views (home, campaign, review) kept in local state.
import { createRoot } from 'react-dom/client';
import { useCallback, useEffect, useState } from 'react';
import { view } from '@forge/bridge';
import './styles.css';
import { api, inForge } from './api.js';
import { demoNow } from './fake.js';
import { Home } from './Home.jsx';
import { Campaign } from './Campaign.jsx';
import { Review } from './Review.jsx';
import { Banner, T } from './ui.jsx';

export const now = () => (inForge() ? Date.now() : Date.parse(demoNow));

function App() {
  const [route, setRoute] = useState(() => parseHash());
  const [boot, setBoot] = useState(null);
  const [err, setErr] = useState('');
  const go = useCallback((r) => { setRoute(r); window.location.hash = r.view === 'home' ? '' : [r.view, r.campaignId, r.resourceId].filter(Boolean).join('/'); window.scrollTo(0, 0); }, []);
  const reload = useCallback(() => api.bootstrap().then(setBoot).catch((e) => setErr(e.message)), []);
  useEffect(() => { if (inForge()) view.theme?.enable?.().catch(() => {}); reload(); }, [reload]);
  // Links in Jira work items open /jira/apps/<app>/<env>/review/<campaign>/<resource>: route on that sub-path once.
  useEffect(() => {
    if (!inForge() || window.location.hash) return;
    view.createHistory?.().then((h) => { const r = parseHash(h.location?.pathname || ''); if (r.view !== 'home') setRoute(r); }).catch(() => {});
  }, []);
  useEffect(() => { const h = () => setRoute(parseHash()); window.addEventListener('hashchange', h); return () => window.removeEventListener('hashchange', h); }, []);
  if (err) return <div className="page"><Banner>{err}</Banner></div>;
  if (!boot) return <div className="page"><div className="skeleton" /><div className="skeleton" /></div>;
  const ctx = { boot, go, reload, now: now() };
  return (
    <div className="page">
      {route.view === 'review' ? <Review key={route.resourceId} {...ctx} campaignId={route.campaignId} resourceId={route.resourceId} />
        : route.view === 'campaign' ? <Campaign key={route.campaignId} {...ctx} id={route.campaignId} />
        : <Home {...ctx} />}
      <footer className="foot">{T.app} · decisions, revocations and sign-offs are recorded with who and when for your auditor</footer>
    </div>
  );
}

function parseHash(from = window.location.hash) {
  const [v, campaignId, resourceId] = from.replace(/^#?\/?/, '').split('/');
  return v === 'review' || v === 'campaign' ? { view: v, campaignId, resourceId } : { view: 'home' };
}

createRoot(document.getElementById('root')).render(<App />);
