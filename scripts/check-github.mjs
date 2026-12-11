import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const context = { document: {}, navigator: {}, window: {} };
vm.runInNewContext(readFileSync('chat.js', 'utf8'), context);
const { splitGitHubEdit, safeRepoPath } = context;

if (safeRepoPath('../secret') || safeRepoPath('a/../../b')) {
  throw new Error('Parent paths should be rejected.');
}
if (safeRepoPath('README.md') !== 'README.md' || safeRepoPath('/README.md') !== 'README.md') {
  throw new Error('A normal file path should stay.');
}
if (safeRepoPath('src/app.js') !== 'src/app.js') throw new Error('A nested path should stay.');

const target = { repo: 'ada/tools', branch: 'main' };
const reply = 'I updated the readme.\n```goliath-edit\n{"message":"Explain the app","files":[{"path":"README.md","content":"# Tools\\n"}]}\n```\n';
const parsed = splitGitHubEdit(reply, target);
if (!parsed.edit || parsed.edit.files[0].path !== 'README.md' || parsed.edit.repo !== 'ada/tools') {
  throw new Error('A valid edit block should become a commit.');
}
if (parsed.text.includes('goliath-edit') || parsed.text.includes('# Tools')) {
  throw new Error('The edit block should leave the spoken reply.');
}
if (!parsed.text.includes('readme')) throw new Error('The explanation should stay in the reply.');

const sneaky = splitGitHubEdit('```goliath-edit\n{"message":"x","files":[{"path":"../.git/config","content":"no"}]}\n```', target);
if (sneaky.edit) throw new Error('A path outside the repo should not become a commit.');

const question = splitGitHubEdit('Ten plus ten is 20.', target);
if (question.edit || question.text !== 'Ten plus ten is 20.') throw new Error('A normal answer should stay untouched.');

const unconnected = splitGitHubEdit(reply, null);
if (unconnected.edit) throw new Error('An edit without a connected repo should not commit.');
if (!unconnected.text.includes('Connect GitHub')) throw new Error('A missing connection should be explained.');

console.log('GitHub edit checks passed.');
