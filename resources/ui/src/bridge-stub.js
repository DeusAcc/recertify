// Local-preview stand-in for @forge/bridge (only with RECERTIFY_LOCAL=1); never in the deployed bundle.
export const invoke = async () => { throw new Error('no bridge'); };
export const view = { getContext: async () => ({}), theme: { enable: async () => {} } };
export const router = { open: async (u) => window.open(u, '_blank') };
