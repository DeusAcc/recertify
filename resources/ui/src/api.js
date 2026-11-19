// Data adapter: every resolver name lives here. Inside Forge it invokes the resolver (src/index.js);
// outside (local preview) it serves the demo site in fake.js, which runs the same core rules.
import { invoke } from '@forge/bridge';
import * as fake from './fake.js';

export const inForge = () => typeof window !== 'undefined' && !!window.__bridge;

async function call(name, payload = {}) {
  const res = inForge() ? await invoke(name, payload) : await fake.call(name, payload);
  if (res && res.ok === false) { const e = new Error(res.error || 'Something went wrong.'); e.code = res.code; throw e; }
  return res && res.ok === true ? res.data : res;
}

export const api = {
  bootstrap: () => call('bootstrap'),
  options: () => call('options'),
  createCampaign: (input) => call('createCampaign', input),
  snapshot: (campaignId, resourceId) => call('snapshotResource', { campaignId, resourceId }),
  campaign: (id) => call('getCampaign', { id }),
  review: (campaignId, resourceId) => call('getReview', { campaignId, resourceId }),
  decide: (campaignId, resourceId, accountIds, action, reason) => call('decide', { campaignId, resourceId, accountIds, action, reason }),
  signOff: (campaignId, resourceId, note) => call('signOff', { campaignId, resourceId, note }),
  verify: (campaignId, resourceId) => call('verify', { campaignId, resourceId }),
  publishReport: (campaignId) => call('publishReport', { campaignId }),
  exportCsv: (campaignId) => call('exportCsv', { campaignId }),
  close: (campaignId, force) => call('closeCampaign', { campaignId, force }),
  suggestReviewer: (campaignId, resourceId) => call('suggestReviewer', { campaignId, resourceId }),
  fileFinding: (campaignId, resourceId, code) => call('fileFinding', { campaignId, resourceId, code }),
  reassign: (campaignId, resourceId, reviewerId) => call('reassign', { campaignId, resourceId, reviewerId }),
  demoStart: () => call('demoStart'),
  demoHistory: (campaignId) => call('demoHistory', { campaignId }),
};
