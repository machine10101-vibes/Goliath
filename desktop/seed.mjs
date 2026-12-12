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
if (!files.includes('index.html')) throw new Error('index.html is missing from ' + root);
console.log('Seeded ' + files.length + ' files: ' + files.join(', '));
