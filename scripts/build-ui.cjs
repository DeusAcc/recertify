// Builds the Custom UI (resources/ui, React + vite -> resources/ui/build). Run before forge deploy.
const { execSync } = require('child_process');
const path = require('path');
const ui = path.join(__dirname, '..', 'resources', 'ui');
if (!require('fs').existsSync(path.join(ui, 'node_modules'))) execSync('npm ci --no-audit --no-fund', { cwd: ui, stdio: 'inherit' });
execSync('npx vite build', { cwd: ui, stdio: 'inherit' });
