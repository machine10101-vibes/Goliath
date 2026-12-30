// Copies the dashboard into seed/, the copy the app shows before its first download or when offline.
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const seed = join(here, 'seed');
rmSync(seed, { recursive: true, force: true });
mkdirSync(seed);
const kept = /\.(html|css|js|json|png|svg)$/;
const files = readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isFile() && kept.test(entry.name))
  .map((entry) => entry.name);
for (const name of files) cpSync(join(root, name), join(seed, name));
// A fresh installation must be able to load the sign-in screen and command
// center from the bundled copy even when the published site is unreachable.
for (const name of ['index.html', 'style.css', 'logo.png', 'offline.js', 'scope.js', 'records.js', 'adapter.js',
  'github-repositories.js', 'local-models.js', 'devices.js', 'chat.js', 'command-display.js', 'dashboard.js']) {
  if (!files.includes(name)) throw new Error(name + ' is missing from ' + root);
}
console.log('Seeded ' + files.length + ' files: ' + files.join(', '));
