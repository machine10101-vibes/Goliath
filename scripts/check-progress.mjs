import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync('checklist.html', 'utf8');
const match = html.match(/<script id="taskData" type="application\/json">\s*([\s\S]*?)\s*<\/script>/);
if (!match) throw new Error('checklist.html is missing taskData JSON.');
const phases = JSON.parse(match[1]);
const ids = new Set();
for (const [num, , , , list] of phases) {
  list.forEach((_, idx) => ids.add(num + '.' + String(idx + 1).padStart(2, '0')));
}

const backup = JSON.parse(readFileSync('checklist-progress.json', 'utf8'));
if (backup.format !== 'ai-command-center-checklist' || backup.version !== 1) {
  throw new Error('checklist-progress.json is not a v1 checklist backup.');
}
const statuses = new Set(['Not started', 'In progress', 'Blocked', 'Verified']);
for (const [id, task] of Object.entries(backup.tasks)) {
  if (!ids.has(id)) throw new Error('Unknown task id in progress file: ' + id);
  if (!statuses.has(task.status) || typeof task.note !== 'string' || task.note.length > 3000) {
    throw new Error('Invalid progress for ' + id);
  }
}

const scope = {};
vm.runInNewContext(readFileSync('scope.js', 'utf8') + '\nthis.scope = goliathScope;', scope);
if (!scope.scope?.jobs?.length || !scope.scope.matrix?.length) {
  throw new Error('scope.js did not export the Phase 01 plan.');
}
console.log('Checked', ids.size, 'checklist tasks;', Object.keys(backup.tasks).length, 'have published progress.');
