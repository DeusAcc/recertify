// Shared building blocks: lozenges, progress bar, avatar, buttons, modal, toast, dates. All copy lives in T.
import { useEffect, useRef } from 'react';

export const T = {
  app: 'Recertify', tagline: 'Access reviews for Jira projects and Confluence spaces',
  newCampaign: 'New access review', yourReviews: 'Waiting for your decision', campaigns: 'Access reviews', noCampaigns: 'No access review yet. Open one to snapshot who has access, route each project or space to its owner and collect signed decisions.',
  due: 'Due', people: 'people', flagged: 'flagged', pending: 'to decide', open: 'Open', back: 'All reviews',
  keep: 'Keep', revoke: 'Revoke', certifySel: 'Keep selected', revokeSel: 'Revoke selected', signOff: 'Sign off review', exportCsv: 'Export CSV', publish: 'Publish evidence to Confluence', verify: 'Verify revocations', close: 'Close review',
};

export const STATUS = {
  'not-started': ['Not started', 'grey'], 'in-review': ['In review', 'blue'], 'signed-off': ['Signed off', 'green'], 'snapshot-pending': ['Taking snapshot', 'purple'],
  open: ['Open', 'blue'], closed: ['Closed', 'green'],
  pending: ['To decide', 'grey'], certified: ['Kept', 'green'], revoked: ['Revoked', 'red'], 'revoke-ticketed': ['Revoke: admin ticket', 'yellow'], 'revoke-pending': ['Revoking', 'yellow'], 'revoke-partial': ['Partly revoked', 'yellow'], 'revoke-failed': ['Revoke failed', 'red'],
};
const FLAG_TONE = { inactive: 'red', 'no-product-access': 'red', regranted: 'red', admin: 'purple', guest: 'yellow', stale: 'yellow', 'never-active': 'yellow', 'broad-only': 'yellow', 'new-since-last': 'blue' };

export const Lozenge = ({ tone = 'grey', children, bold }) => <span className={`loz loz-${tone}${bold ? ' loz-bold' : ''}`}>{children}</span>;
export const Status = ({ s }) => { const [l, t] = STATUS[s] || [s, 'grey']; return <Lozenge tone={t} bold>{l}</Lozenge>; };
export const Flag = ({ f, labels }) => <Lozenge tone={FLAG_TONE[f] || 'grey'}>{labels?.[f] || f}</Lozenge>;

export function Bar({ pct, tone = 'blue' }) {
  return <div className="bar"><div className={`bar-fill bar-${tone}`} style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} /></div>;
}

const HUES = ['#0C66E4', '#6E5DC6', '#1F845A', '#C9372C', '#B65C02', '#206A83', '#943D73'];
export function Avatar({ name = '?', size = 28 }) {
  const ini = name.replace(/\(.*\)/, '').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return <span className="avatar" style={{ width: size, height: size, background: HUES[h % HUES.length], fontSize: size * 0.4 }}>{ini}</span>;
}

export const Button = ({ kind = 'default', children, ...p }) => <button className={`btn btn-${kind}`} {...p}>{children}</button>;

export function Modal({ title, children, onClose, footer, width = 560 }) {
  useEffect(() => { const k = (e) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label={title} style={{ width }}>
        <h2 className="modal-title">{title}</h2>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

/** Resource kind tag. The service says 'jira-project' / 'confluence-space'; the local demo site says 'jira' / 'confluence'. */
export function Kind({ kind, long, lg }) {
  const jira = String(kind).startsWith('jira');
  const label = jira ? (long ? 'Jira project' : 'Jira') : (long ? 'Confluence space' : 'Confluence');
  return <span className={`kind kind-${jira ? 'jira' : 'confluence'}${lg ? ' kind-lg' : ''}`}>{label}</span>;
}
export const Banner = ({ tone = 'error', children }) => children ? <div className={`banner banner-${tone}`}>{children}</div> : null;

export function fmtDate(iso) { return iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'; }
export function relDays(iso, now = Date.now()) {
  if (!iso) return 'never';
  const d = Math.round((now - Date.parse(iso)) / 86400000);
  if (d <= 0) return 'today'; if (d === 1) return 'yesterday'; if (d < 60) return `${d} days ago`;
  return `${Math.round(d / 30)} months ago`;
}
export function dueIn(iso, now = Date.now()) {
  const d = Math.ceil((Date.parse(iso) - now) / 86400000);
  return d < 0 ? [`${-d} days overdue`, 'red'] : d === 0 ? ['due today', 'yellow'] : [`${d} days left`, d <= 3 ? 'yellow' : 'grey'];
}

/**
 * Keeps a view current while it is on screen: re-reads when the page gets focus back and every few seconds while
 * visible, so a decision taken in Rovo chat (beside the page, in Jira's own frame) shows up without a reload.
 */
export function useLive(refresh, active, ms = 4000) {
  const fn = useRef(refresh); fn.current = refresh;
  useEffect(() => {
    if (!active) return undefined;
    const tick = () => { if (document.visibilityState === 'visible') fn.current(); };
    const t = setInterval(tick, ms);
    window.addEventListener('focus', tick); document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(t); window.removeEventListener('focus', tick); document.removeEventListener('visibilitychange', tick); };
  }, [active, ms]);
}
