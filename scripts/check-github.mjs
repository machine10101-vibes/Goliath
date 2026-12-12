import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/* ---------- The edit block that models without tools write (chat.js) ---------- */

const chatContext = { document: {}, navigator: {}, window: {} };
vm.runInNewContext(readFileSync('chat.js', 'utf8'), chatContext);
const { splitGitHubEdit, safeRepoPath } = chatContext;

assert(!safeRepoPath('../secret') && !safeRepoPath('a/../../b'), 'Parent paths should be rejected.');
assert(safeRepoPath('README.md') === 'README.md' && safeRepoPath('/README.md') === 'README.md', 'A normal file path should stay.');
assert(safeRepoPath('src/app.js') === 'src/app.js', 'A nested path should stay.');

const target = { repo: 'ada/tools', branch: 'main' };
const reply = 'I updated the readme.\n```goliath-edit\n{"message":"Explain the app","files":[{"path":"README.md","content":"# Tools\\n"}]}\n```\n';
const parsed = splitGitHubEdit(reply, target);
assert(parsed.edit && parsed.edit.files[0].path === 'README.md' && parsed.edit.repo === 'ada/tools', 'A valid edit block should become a commit.');
assert(!parsed.text.includes('goliath-edit') && !parsed.text.includes('# Tools'), 'The edit block should leave the spoken reply.');
assert(parsed.text.includes('readme'), 'The explanation should stay in the reply.');
assert(!splitGitHubEdit('```goliath-edit\n{"message":"x","files":[{"path":"../.git/config","content":"no"}]}\n```', target).edit, 'A path outside the repo should not become a commit.');
const question = splitGitHubEdit('Ten plus ten is 20.', target);
assert(!question.edit && question.text === 'Ten plus ten is 20.', 'A normal answer should stay untouched.');
const unconnected = splitGitHubEdit(reply, null);
assert(!unconnected.edit && unconnected.text.includes('Connect GitHub'), 'An edit without a connected repo should be explained, not committed.');

/* ---------- A GitHub that keeps state, for the tools in github-repositories.js ---------- */

let seq = 0;
const newSha = () => (++seq).toString(16).padStart(40, 'a');
const trees = new Map();
const commits = new Map();
const refs = new Map();
const pulls = [];
const runs = [];
const requests = [];

function addTree(files) {
  const sha = newSha();
  trees.set(sha, new Map(Object.entries(files).map(([path, value]) => [path, typeof value === 'string' ? { content: value, mode: '100644' } : value])));
  return sha;
}
function addCommit(tree, parents, message) {
  const sha = newSha();
  commits.set(sha, { tree, parents, message });
  return sha;
}
const rootTree = addTree({
  'README.md': '# Tools\n',
  'app.js': 'const a = 1;\nconst b = 2;\nconsole.log(a + b);\n',
  'data.json': '[1, 2, 3]\n',
  'scripts/run.sh': { content: '#!/bin/sh\necho hi\n', mode: '100755' },
  'logo.bin': 'GIF\u0000\u0001'
});
refs.set('main', addCommit(rootTree, [], 'First'));

function resolve(ref) {
  if (refs.has(ref)) return refs.get(ref);
  if (commits.has(ref)) return ref;
  return null;
}
function filesAt(ref) {
  const commit = commits.get(resolve(ref));
  return commit ? trees.get(commit.tree) : null;
}
function ancestors(sha) {
  const seen = new Set();
  const walk = [sha];
  while (walk.length) {
    const next = walk.pop();
    if (!next || seen.has(next)) continue;
    seen.add(next);
    walk.push(...(commits.get(next)?.parents || []));
  }
  return seen;
}
function patchFor(before, after) {
  const a = (before ?? '').split('\n').filter((line, index, list) => index < list.length - 1 || line);
  const b = (after ?? '').split('\n').filter((line, index, list) => index < list.length - 1 || line);
  return '@@ -1,' + a.length + ' +1,' + b.length + ' @@\n' + a.filter((line) => !b.includes(line)).map((line) => '-' + line).concat(b.filter((line) => !a.includes(line)).map((line) => '+' + line)).join('\n');
}
function changedFiles(fromRef, toRef) {
  const from = filesAt(fromRef);
  const to = filesAt(toRef);
  const names = new Set([...from.keys(), ...to.keys()]);
  const out = [];
  for (const name of names) {
    const a = from.get(name)?.content;
    const b = to.get(name)?.content;
    if (a === b) continue;
    out.push({ filename: name, status: a === undefined ? 'added' : b === undefined ? 'removed' : 'modified', additions: 1, deletions: a === undefined ? 0 : 1, patch: patchFor(a, b) });
  }
  return out;
}
function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
}
function missing() {
  return json({ message: 'Not Found' }, 404);
}
function pullView(pull) {
  const head = pull.merged ? pull.headSha : refs.get(pull.head);
  const view = {
    number: pull.number,
    title: pull.title,
    body: pull.body,
    state: pull.state,
    merged: pull.merged,
    draft: false,
    mergeable: pull.asked++ === 0 ? null : pull.conflict ? false : true,
    mergeable_state: pull.conflict ? 'dirty' : 'clean',
    merge_commit_sha: pull.mergeSha || null,
    html_url: 'https://github.com/ada/tools/pull/' + pull.number,
    head: { ref: pull.head, sha: head, repo: { full_name: 'ada/tools' } },
    base: { ref: pull.base },
    changed_files: 2,
    additions: 3,
    deletions: 1
  };
  return view;
}

async function github(url, options = {}) {
  const address = new URL(String(url));
  const method = options.method || 'GET';
  const body = options.body ? JSON.parse(options.body) : null;
  const who = { 'Bearer ghp_test': 'ada', 'Bearer ghp_bob': 'bob' }[options.headers.Authorization];
  requests.push({ method, path: address.pathname + address.search, body, headers: options.headers, who });
  assert(who, 'Every GitHub request should carry a saved token.');
  assert(options.credentials === 'omit', 'GitHub requests should not send cookies.');
  const path = decodeURIComponent(address.pathname);
  if (path === '/user') return json({ login: who }, 200, who === 'ada' ? { 'X-OAuth-Scopes': 'repo, workflow' } : {});
  if (path === '/user/repos') {
    if (address.searchParams.get('page') !== '1') return json([]);
    return json(who === 'ada' ? [
      { full_name: 'ada/tools', default_branch: 'main', permissions: { push: true }, has_pages: true, pushed_at: '2026-12-12T00:00:00Z' },
      { full_name: 'ada/monster-gate', default_branch: 'main', permissions: { push: true }, private: true, pushed_at: '2026-12-10T00:00:00Z' },
      { full_name: 'ada/old', default_branch: 'main', archived: true, permissions: { push: true } },
      { full_name: 'bob/lib', default_branch: 'main', permissions: { push: false } }
    ] : [
      { full_name: 'bob/lib', default_branch: 'trunk', permissions: { push: true }, private: true, pushed_at: '2026-12-11T00:00:00Z' },
      { full_name: 'bob/tools', default_branch: 'main', permissions: { push: true }, pushed_at: '2026-11-01T00:00:00Z' }
    ]);
  }
  if (path.startsWith('/repos/bob/')) {
    assert(who === 'bob', 'A repository of the second account should use that account\'s token.');
    if (path === '/repos/bob/lib') return json({ full_name: 'bob/lib', default_branch: 'trunk', private: true, html_url: 'https://github.com/bob/lib', permissions: { push: true } });
    if (path === '/repos/bob/lib/contents') return json([{ name: 'lib.js', path: 'lib.js', type: 'file', size: 10, _links: {} }]);
    return missing();
  }
  if (path.startsWith('/repos/ada/')) assert(who === 'ada', 'A repository of the first account should use that account\'s token.');
  const base = '/repos/ada/tools';
  if (!path.startsWith(base)) return missing();
  const rest = path.slice(base.length);
  if (rest === '') return json({ full_name: 'ada/tools', default_branch: 'main', has_pages: true, html_url: 'https://github.com/ada/tools', permissions: { push: true }, allow_merge_commit: true, allow_squash_merge: true, allow_rebase_merge: false });
  let match;
  if ((match = /^\/git\/ref\/heads\/(.+)$/.exec(rest)) && method === 'GET') {
    return refs.has(match[1]) ? json({ ref: 'refs/heads/' + match[1], object: { sha: refs.get(match[1]) } }) : missing();
  }
  if ((match = /^\/git\/commits\/([0-9a-f]{40})$/.exec(rest))) {
    const commit = commits.get(match[1]);
    return commit ? json({ sha: match[1], tree: { sha: commit.tree }, parents: commit.parents.map((sha) => ({ sha })) }) : missing();
  }
  if (rest === '/git/commits' && method === 'POST') {
    assert(trees.has(body.tree) && body.parents.every((sha) => commits.has(sha)), 'A commit should point at a known tree and parent.');
    return json({ sha: addCommit(body.tree, body.parents, body.message) }, 201);
  }
  if (rest === '/git/trees' && method === 'POST') {
    const next = new Map(trees.get(body.base_tree));
    for (const entry of body.tree) {
      if (entry.sha === null) next.delete(entry.path);
      else next.set(entry.path, { content: entry.content, mode: entry.mode });
    }
    const sha = newSha();
    trees.set(sha, next);
    return json({ sha }, 201);
  }
  if ((match = /^\/git\/trees\/(.+)$/.exec(rest)) && method === 'GET') {
    const sha = trees.has(match[1]) ? match[1] : commits.get(resolve(match[1]))?.tree;
    if (!sha) return missing();
    const entries = [];
    const folders = new Set();
    for (const [name, file] of trees.get(sha)) {
      const parts = name.split('/');
      for (let i = 1; i < parts.length; i += 1) folders.add(parts.slice(0, i).join('/'));
      entries.push({ path: name, mode: file.mode, type: 'blob', sha: 'x', size: file.content.length });
    }
    for (const folder of folders) entries.push({ path: folder, mode: '040000', type: 'tree', sha: 'y' });
    return json({ sha, tree: entries, truncated: false });
  }
  if (rest === '/git/refs' && method === 'POST') {
    const name = body.ref.replace('refs/heads/', '');
    if (refs.has(name)) return json({ message: 'Reference already exists' }, 422);
    refs.set(name, body.sha);
    return json({ ref: body.ref, object: { sha: body.sha } }, 201);
  }
  if ((match = /^\/git\/refs\/heads\/(.+)$/.exec(rest))) {
    if (method === 'DELETE') {
      if (!refs.delete(match[1])) return json({ message: 'Reference does not exist' }, 422);
      return new Response(null, { status: 204 });
    }
    if (method === 'PATCH') {
      if (!ancestors(body.sha).has(refs.get(match[1]))) return json({ message: 'Update is not a fast forward' }, 422);
      refs.set(match[1], body.sha);
      return json({ object: { sha: body.sha } });
    }
  }
  if ((match = /^\/contents(?:\/(.*))?$/.exec(rest))) {
    const files = filesAt(address.searchParams.get('ref') || 'main');
    if (!files) return missing();
    const want = match[1] || '';
    if (files.has(want)) {
      assert(options.headers.Accept === 'application/vnd.github.raw+json' || !want, 'A file should be read raw.');
      return new Response(files.get(want).content, { headers: { 'Content-Type': 'application/vnd.github.raw+json; charset=utf-8' } });
    }
    const prefix = want ? want + '/' : '';
    const listing = new Map();
    for (const [name, file] of files) {
      if (!name.startsWith(prefix)) continue;
      const part = name.slice(prefix.length).split('/');
      const full = prefix + part[0];
      listing.set(full, part.length > 1 ? { name: part[0], path: full, type: 'dir', _links: {} } : { name: part[0], path: full, type: 'file', size: file.content.length, _links: {} });
    }
    return listing.size ? json([...listing.values()]) : missing();
  }
  if ((match = /^\/compare\/(.+)\.\.\.(.+)$/.exec(rest))) {
    const baseSha = resolve(match[1]);
    const headSha = resolve(match[2]);
    const ahead = [...ancestors(headSha)].filter((sha) => !ancestors(baseSha).has(sha));
    return json({ ahead_by: ahead.length, commits: ahead.map((sha) => ({ sha, commit: { message: commits.get(sha).message } })), files: changedFiles(match[1], match[2]) });
  }
  if (rest === '/pulls' && method === 'GET') {
    const head = address.searchParams.get('head');
    const state = address.searchParams.get('state') || 'open';
    return json(pulls.filter((pull) => (state === 'all' || pull.state === state) && (!head || 'ada:' + pull.head === head)).map(pullView));
  }
  if (rest === '/pulls' && method === 'POST') {
    const pull = { number: 40 + pulls.length + 1, title: body.title, body: body.body, head: body.head, base: body.base, state: 'open', merged: false, asked: 0 };
    pulls.push(pull);
    runs.push({ head_sha: refs.get(body.head), name: 'Check', workflow_id: 1, polls: 0, finishAfter: 0, conclusion: 'success' });
    return json({ number: pull.number, html_url: 'https://github.com/ada/tools/pull/' + pull.number }, 201);
  }
  if ((match = /^\/pulls\/(\d+)(\/files|\/merge)?$/.exec(rest))) {
    const pull = pulls.find((item) => item.number === Number(match[1]));
    if (!pull) return missing();
    if (match[2] === '/files') return json(changedFiles(pull.base, pull.merged ? pull.headSha : pull.head));
    if (match[2] === '/merge' && method === 'PUT') {
      if (body.sha !== refs.get(pull.head)) return json({ message: 'Head branch was modified. Review and try the merge again.' }, 409);
      if (pull.conflict) return json({ message: 'Pull Request is not mergeable' }, 405);
      const headSha = refs.get(pull.head);
      const merged = addCommit(commits.get(headSha).tree, [refs.get(pull.base), headSha], 'Merge pull request #' + pull.number);
      refs.set(pull.base, merged);
      Object.assign(pull, { merged: true, state: 'closed', mergeSha: merged, headSha, method: body.merge_method });
      runs.push({ head_sha: merged, name: 'Deploy GitHub Pages', workflow_id: 2, polls: 0, finishAfter: 2, conclusion: 'success' });
      return json({ sha: merged, merged: true, message: 'Pull Request successfully merged' });
    }
    return json(pullView(pull));
  }
  if (rest === '/actions/runs') {
    const head = address.searchParams.get('head_sha');
    const list = runs.filter((run) => run.head_sha === head).map((run) => {
      const done = run.polls++ >= run.finishAfter;
      return { name: run.name, workflow_id: run.workflow_id, created_at: '2026-12-12T00:00:00Z', status: done ? 'completed' : 'in_progress', conclusion: done ? run.conclusion : null, html_url: 'https://github.com/ada/tools/actions/runs/' + run.workflow_id, event: 'push' };
    });
    return json({ workflow_runs: list });
  }
  if (rest === '/pages') return json({ html_url: 'https://ada.github.io/tools/', status: 'built' });
  if ((match = /^\/commits\/(.+)$/.exec(rest))) {
    const sha = resolve(match[1]);
    return sha ? json({ sha, commit: { message: commits.get(sha).message }, html_url: 'https://github.com/ada/tools/commit/' + sha }) : json({ message: 'No commit found' }, 422);
  }
  if (rest === '/actions/workflows') return json({ workflows: [{ id: 2, name: 'Deploy GitHub Pages', path: '.github/workflows/pages.yml' }, { id: 1, name: 'Check', path: '.github/workflows/ci.yml' }] });
  if (rest === '/actions/workflows/2/dispatches' && method === 'POST') return new Response(null, { status: 204 });
  if (rest === '/actions/workflows/1/dispatches' && method === 'POST') return json({ message: 'Workflow does not have \'workflow_dispatch\' trigger' }, 422);
  return missing();
}

const store = new Map();
const activity = [];
const context = {
  URL,
  Response,
  Headers,
  TextDecoder,
  TextEncoder,
  AbortSignal,
  AbortController,
  DOMException,
  console,
  /* Waits are shortened so the publish checks run in a moment. */
  setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)),
  clearTimeout,
  navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Chrome)' },
  location: { href: 'https://machine10101-vibes.github.io/Goliath/', origin: 'https://machine10101-vibes.github.io' },
  localStorage: {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key)
  },
  fetch: github
};
vm.runInNewContext(readFileSync('github-repositories.js', 'utf8') + '\nthis.goliathGitHub = goliathGitHub;', context);
const { goliathGitHub: gh } = context;
gh.onActivity = (title, state) => activity.push(title + ' (' + state + ')');

/* Names and paths. */
assert(gh.cleanPath('../x') === '' && gh.cleanPath('.git/config') === '' && gh.cleanPath('a//b') === '', 'Unsafe paths should be refused.');
assert(gh.cleanPath('./src/app.js') === 'src/app.js', 'A leading ./ should be dropped.');
assert(gh.cleanBranch('goliath/fix-login') === 'goliath/fix-login' && gh.cleanBranch('refs/heads/main') === 'main', 'Branch names should be kept.');
assert(!gh.cleanBranch('bad name') && !gh.cleanBranch('a..b') && !gh.cleanBranch('x.lock') && !gh.cleanBranch('-x') && !gh.cleanBranch('end/'), 'Invalid branch names should be refused.');
assert(gh.slug('Fix the login button!') === 'fix-the-login-button', 'A message should become a short branch name.');

/* Edits. */
assert(gh.applyEdits('a.js', 'one\ntwo\nthree\n', [{ find: 'two', replace: '2' }]) === 'one\n2\nthree\n', 'An edit should replace its match.');
assert(gh.applyEdits('a.js', 'x = $1\n', [{ find: 'x = $1', replace: 'y = $&' }]) === 'y = $&\n', 'Replacement text should be used literally.');
assert(gh.applyEdits('a.js', 'one\r\ntwo\r\n', [{ find: 'one\ntwo', replace: 'uno\ndos' }]) === 'uno\r\ndos\r\n', 'Edits should match files with Windows line endings.');
let thrown = '';
try { gh.applyEdits('a.js', 'a\na\n', [{ find: 'a', replace: 'b' }]); } catch (error) { thrown = error.message; }
assert(/matches 2 places/.test(thrown), 'An edit that matches twice should be refused. Got: ' + thrown);
thrown = '';
try { gh.applyEdits('a.js', 'a\n', [{ find: 'zzz', replace: 'b' }]); } catch (error) { thrown = error.message; }
assert(/did not match/.test(thrown), 'An edit that matches nothing should be refused.');

/* Diffs. */
const diff = gh.diff('a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n');
assert(diff.added === 2 && diff.removed === 1, 'The diff should count changed lines. Got +' + diff.added + ' −' + diff.removed);
assert(diff.rows.map((row) => row.sign + row.text).join('|') === '@line 2|-b|+B|@line 5|+e', 'The diff should show each change at its line. Got ' + diff.rows.map((row) => row.sign + row.text).join('|'));
const long = Array.from({ length: 3000 }, (_, i) => 'line ' + i).join('\n');
const longDiff = gh.diff(long, long.replace('line 1500', 'changed'));
assert(longDiff.added === 1 && longDiff.removed === 1, 'A one-line change in a long file should stay one line.');

/* Not connected: tools are not offered, and calls explain how to connect. */
assert(gh.tools().length === 0 && gh.note(true) === '', 'Without a token there should be no GitHub tools.');

/* Connecting checks the token and lists only repositories it can change. */
const changes = [];
gh.onChange = () => changes.push(gh.read()?.repo ?? null);
const connected = await gh.connect('ghp_test');
const saved = connected.saved;
assert(saved.login === 'ada' && saved.repos.map((repo) => repo.full_name).join() === 'ada/tools,ada/monster-gate', 'Connect should keep only writable, active repositories. Got ' + saved.repos.map((repo) => repo.full_name).join());
assert(saved.repo === 'ada/tools' && saved.branch === 'main' && changes.length > 0, 'Connecting should pick the newest repository and tell the page.');
assert(gh.missingScopes(connected.account.scopes, 'ghp_test').length === 0, 'repo and workflow scopes should be enough.');
assert(gh.missingScopes('repo', 'ghp_x').join() === 'workflow', 'A classic token without workflow should be flagged.');
assert(gh.tools().length === 10 && gh.tools().every((tool) => /^github_[a-z_]+$/.test(tool.name)), 'Ten GitHub tools should be offered once connected.');
assert(/github_commit/.test(gh.note(true)) && /goliath-edit/.test(gh.note(false)), 'The note should match whether the model can use tools.');

/* A model without tools gets the file list and the text of the files the request names, so it can edit part of a file. */
let repoView = await gh.editContext([{ role: 'user', content: 'In app.js, change b to 5' }], 48000);
assert(repoView.paths.includes('scripts/run.sh') && repoView.paths.includes('app.js'), 'Every file path should be listed, not only the root. Got ' + repoView.paths.join());
assert(repoView.read.length === 1 && repoView.read[0].path === 'app.js' && repoView.read[0].text.includes('const b = 2;'), 'The named file should be read in full. Got ' + repoView.read.map((file) => file.path).join());
let fallback = gh.note(false, repoView);
assert(fallback.includes('=== app.js ===') && fallback.includes('const b = 2;') && /"edits"/.test(fallback), 'The fallback note should carry the file text and ask for find-and-replace edits.');
repoView = await gh.editContext([{ role: 'user', content: 'Make the game harder' }], 48000);
assert(repoView.read.some((file) => file.path === 'app.js') && !repoView.read.some((file) => file.path === 'logo.bin'), 'With no file named, the main text files should be read and binaries skipped. Got ' + repoView.read.map((file) => file.path).join());
repoView = await gh.editContext([{ role: 'user', content: 'fix app.js' }], 700);
assert(repoView.read[0]?.cut === false || repoView.read.length === 0 || repoView.read[0].text.length <= 700, 'A small budget should cut the text it gives.');

/* The edit block with find-and-replace edits becomes a commit that changes only those lines. */
const partial = splitGitHubEdit('Done.\n```goliath-edit\n{"message":"Raise b","files":[{"path":"app.js","edits":[{"find":"const b = 2;","replace":"const b = 5;"}]}]}\n```', target);
assert(partial.edit && partial.edit.files[0].edits[0].replace === 'const b = 5;' && partial.edit.files[0].content === undefined, 'An edits entry should stay edits, not become a whole file.');
const partialPlan = await gh.planCommit({ repo: 'ada/tools', branch: 'goliath/raise-b', message: partial.edit.message, files: partial.edit.files }, undefined);
assert(partialPlan.changes[0].after === 'const a = 1;\nconst b = 5;\nconsole.log(a + b);\n', 'Only the found text should change. Got ' + JSON.stringify(partialPlan.changes[0].after));

const tool = (name) => gh.tools().find((item) => item.name === name);
const asked = [];
const allow = async (request) => {
  asked.push(request);
  return true;
};

/* Reads run without asking. */
let result = await gh.run(tool('github_list_files'), { path: 'scripts' }, undefined, { approve: allow });
assert(!result.isError && /scripts\/run\.sh/.test(result.text), 'A folder should list its files. Got: ' + result.text);
result = await gh.run(tool('github_list_files'), { query: 'run' }, undefined, { approve: allow });
assert(/1 files in ada\/tools at main match/.test(result.text), 'A search should find files by path. Got: ' + result.text);
result = await gh.run(tool('github_read_file'), { path: 'app.js', start_line: 2, end_line: 2 }, undefined, { approve: allow });
assert(/lines 2–2 of 3:\nconst b = 2;/.test(result.text) && /continues/.test(result.text), 'A line range should be read. Got: ' + result.text);
result = await gh.run(tool('github_read_file'), { path: 'data.json' }, undefined, { approve: allow });
assert(!result.isError && result.text.includes('[1, 2, 3]'), 'A JSON file that is a list should read as a file. Got: ' + result.text);
result = await gh.run(tool('github_read_file'), { path: 'scripts' }, undefined, { approve: allow });
assert(result.isError && /folder/.test(result.text), 'A folder should not read as a file.');
result = await gh.run(tool('github_read_file'), { path: 'logo.bin' }, undefined, { approve: allow });
assert(result.isError && /binary/.test(result.text), 'A binary file should be refused.');
result = await gh.run(tool('github_list_repos'), {}, undefined, { approve: allow });
assert(/ada\/tools — main · pushed 2026-12-12 · selected/.test(result.text) && /ada\/monster-gate — main · private/.test(result.text) && !/bob\/lib/.test(result.text), 'Repositories should be listed. Got: ' + result.text);
assert(asked.length === 0, 'Reads should never ask.');

/* A bad edit is caught before the user is asked. */
result = await gh.run(tool('github_commit'), { message: 'Fix', files: [{ path: 'app.js', edits: [{ find: 'const c = 3;', replace: 'x' }] }] }, undefined, { approve: allow });
assert(result.isError && /did not match/.test(result.text) && asked.length === 0, 'A bad edit should fail without asking.');

/* Declining leaves the repository alone. */
const before = new Map(refs);
result = await gh.run(tool('github_commit'), { message: 'Change b', files: [{ path: 'app.js', edits: [{ find: 'const b = 2;', replace: 'const b = 3;' }] }] }, undefined, { approve: async () => false });
assert(result.declined && JSON.stringify([...refs]) === JSON.stringify([...before]), 'A declined commit must not change anything.');

/* Commit on a new branch: edits, a new file, a deletion, and an executable keeps its mode. */
result = await gh.run(tool('github_commit'), {
  message: 'Make b three and add notes',
  files: [
    { path: 'app.js', edits: [{ find: 'const b = 2;', replace: 'const b = 3;' }] },
    { path: 'docs/notes.md', content: '# Notes\n' },
    { path: 'scripts/run.sh', edits: [{ find: 'echo hi', replace: 'echo hello' }] },
    { path: 'README.md', delete: true }
  ]
}, undefined, { approve: allow });
assert(!result.isError, 'The commit should succeed. Got: ' + result.text);
const view = asked.at(-1).view;
assert(asked.at(-1).allowAlways === false, 'A change should not offer Always allow.');
assert(view.title === 'Commit to ada/tools · goliath/make-b-three-and-add-notes', 'The approval should name the repository and new branch. Got: ' + view.title);
assert(/New branch .* from main/.test(view.notes[0]), 'The approval should say it is a new branch.');
const appView = view.files.find((file) => file.name === 'app.js');
assert(appView.status === '+1 −1' && appView.rows.some((row) => row.sign === '-' && row.text === 'const b = 2;') && appView.rows.some((row) => row.sign === '+' && row.text === 'const b = 3;'), 'The approval should show the diff.');
assert(view.files.find((file) => file.name === 'docs/notes.md').status === 'new' && view.files.find((file) => file.name === 'README.md').status === 'delete', 'New and deleted files should be marked.');
const branchFiles = filesAt('goliath/make-b-three-and-add-notes');
assert(branchFiles.get('app.js').content.includes('const b = 3;') && branchFiles.get('docs/notes.md') && !branchFiles.has('README.md'), 'The branch should hold the change.');
assert(branchFiles.get('scripts/run.sh').mode === '100755', 'An executable file should keep its mode.');
assert(filesAt('main').get('app.js').content.includes('const b = 2;'), 'main must not change until a merge.');
assert(/Next: open a pull request/.test(result.text) && /^\[[0-9a-f]{7}\]\(https:\/\/github\.com\/ada\/tools\/commit\//.test(result.note), 'The result should point to the next step and link the commit.');

/* Same content again: nothing to commit. */
result = await gh.run(tool('github_commit'), { branch: 'goliath/make-b-three-and-add-notes', message: 'Again', files: [{ path: 'docs/notes.md', content: '# Notes\n' }] }, undefined, { approve: allow });
assert(result.isError && /Nothing to commit/.test(result.text), 'An unchanged file should not make an empty commit.');

/* Open a pull request. */
result = await gh.run(tool('github_open_pull_request'), { head: 'goliath/make-b-three-and-add-notes', title: 'Make b three', body: 'Because.' }, undefined, { approve: allow });
assert(!result.isError && /Opened pull request #41/.test(result.text), 'The pull request should open. Got: ' + result.text);
assert(/Open a pull request in ada\/tools · goliath\/make-b-three-and-add-notes → main/.test(asked.at(-1).view.title), 'The approval should show head and base.');
result = await gh.run(tool('github_open_pull_request'), { head: 'goliath/make-b-three-and-add-notes', title: 'Again' }, undefined, { approve: allow });
assert(/already open/.test(result.text), 'A second request for the same branch should point to the open pull request.');

result = await gh.run(tool('github_pull_requests'), { number: 41 }, undefined, { approve: allow });
assert(/#41 Make b three — open, can merge/.test(result.text) && /✓ Check — success/.test(result.text), 'A pull request should show its state and checks. Got: ' + result.text);

/* Merge: squash is allowed, rebase is not here, so rebase falls back to merge. */
const askedBefore = asked.length;
result = await gh.run(tool('github_merge'), { number: 41, method: 'rebase' }, undefined, { approve: allow });
assert(!result.isError && /Merged pull request #41 into main/.test(result.text) && /publishing/.test(result.text), 'The merge should succeed and say it publishes. Got: ' + result.text);
assert(asked.length === askedBefore + 1 && /Merge #41 into main of ada\/tools/.test(asked.at(-1).view.title), 'A merge should ask with its own summary.');
assert(asked.at(-1).view.notes.some((note) => /GitHub Pages/.test(note)), 'The merge approval should say it redeploys the site.');
assert(pulls[0].method === 'merge', 'A merge method the repository does not allow should fall back to one it does.');
assert(filesAt('main').get('app.js').content.includes('const b = 3;'), 'main should have the change after the merge.');
assert(!refs.has('goliath/make-b-three-and-add-notes'), 'The merged branch should be deleted.');
result = await gh.run(tool('github_merge'), { number: 41 }, undefined, { approve: allow });
assert(/already merged/.test(result.text), 'Merging twice should say it is already merged.');

/* Publish status waits for the deploy and names the live site. */
const progress = [];
result = await gh.run(tool('github_status'), { wait_seconds: 90 }, undefined, { approve: allow, progress: (text) => progress.push(text) });
assert(/✓ Deploy GitHub Pages — success/.test(result.text) && /Live site: https:\/\/ada\.github\.io\/tools\//.test(result.text) && /every workflow/.test(result.text), 'Status should wait for the deploy. Got: ' + result.text);
assert(progress.length > 0, 'Waiting should report progress.');
await new Promise((resolve) => setTimeout(resolve, 200));
assert(activity.includes('Published · tools (complete)'), 'The activity log should hear that the merge published. Got: ' + activity.join(', '));

/* Conflicts are explained instead of merged. */
await gh.run(tool('github_commit'), { branch: 'goliath/conflict', message: 'Other change', files: [{ path: 'app.js', content: 'other\n' }] }, undefined, { approve: allow });
await gh.run(tool('github_open_pull_request'), { head: 'goliath/conflict', title: 'Other' }, undefined, { approve: allow });
pulls.at(-1).conflict = true;
result = await gh.run(tool('github_merge'), { number: pulls.at(-1).number }, undefined, { approve: allow });
assert(result.isError && /has conflicts with main/.test(result.text), 'A conflicting pull request should not merge. Got: ' + result.text);

/* Workflows. */
result = await gh.run(tool('github_run_workflow'), { workflow: 'pages.yml' }, undefined, { approve: allow });
assert(!result.isError && /Started “Deploy GitHub Pages” on main/.test(result.text), 'A manual workflow should start. Got: ' + result.text);
result = await gh.run(tool('github_run_workflow'), { workflow: 'Check' }, undefined, { approve: allow });
assert(result.isError && /workflow_dispatch/.test(result.text), 'A workflow without a manual trigger should be explained.');

/* With asking turned off, changes run without a prompt. */
gh.ask(false);
const quiet = asked.length;
result = await gh.run(tool('github_commit'), { branch: 'main', message: 'Direct', files: [{ path: 'docs/notes.md', content: '# Notes\n\nMore.\n' }] }, undefined, { approve: allow });
assert(!result.isError && asked.length === quiet && /default branch, so it is publishing/.test(result.text), 'With asking off a change should run at once.');
gh.ask(true);

/* An older save with one token is read as one account. */
const before2 = store.get('goliath.github');
store.set('goliath.github', JSON.stringify({ token: 'ghp_test', login: 'ada', repo: 'ada/tools', branch: 'main', repos: [{ full_name: 'ada/tools', branch: 'main' }], files: ['README.md'] }));
const legacy = gh.read();
assert(legacy.accounts.length === 1 && legacy.accounts[0].token === 'ghp_test' && legacy.repo === 'ada/tools' && legacy.repos[0].account === 'ada', 'A one-token save should still load.');
store.set('goliath.github', before2);

/* A second account adds its repositories; each repository uses its own account's token. */
const second = await gh.connect('ghp_bob');
assert(!second.replaced && second.saved.accounts.length === 2 && second.saved.logins.join() === 'ada,bob', 'A second token should add an account.');
assert(second.saved.repo === 'ada/tools', 'Adding an account should keep the repository already chosen.');
assert(second.saved.repos.map((repo) => repo.full_name + '@' + repo.account).join() === 'ada/tools@ada,ada/monster-gate@ada,bob/lib@bob,bob/tools@bob', 'Repositories from both accounts should be listed by account. Got ' + second.saved.repos.map((repo) => repo.full_name + '@' + repo.account).join());
assert(gh.tokenFor('bob/lib') === 'ghp_bob' && gh.tokenFor('ada/tools') === 'ghp_test' && gh.tokenFor('someone/else') === 'ghp_test', 'Each repository should get its account\'s token.');
assert(/accounts ada and bob are connected/.test(gh.note(true)) && /selected in chat is ada\/tools/.test(gh.note(true)), 'The model should hear about both accounts and the chosen repository.');
let ambiguous = '';
try { gh.repoName('tools'); } catch (error) { ambiguous = error.message; }
assert(/More than one connected repository is called tools: ada\/tools, bob\/tools/.test(ambiguous), 'A name both accounts use should be refused. Got: ' + ambiguous);
assert(gh.repoName('lib') === 'bob/lib' && gh.repoName('ADA/Tools') === 'ada/tools', 'Names should resolve across accounts.');
assert(gh.match('monster gate').repo?.full_name === 'ada/monster-gate' && gh.match('Monster-Gate').repo?.full_name === 'ada/monster-gate', 'Spoken names should match.');
assert(!gh.match('tools').repo && gh.match('tools').options.length === 2, 'An ambiguous spoken name should list the choices.');

/* The select tool switches the repository the chat works in. */
result = await gh.run(tool('github_select_repo'), { repo: 'lib' }, undefined, { approve: allow });
assert(!result.isError && /Selected bob\/lib \(default branch trunk\)/.test(result.text), 'Selecting should succeed. Got: ' + result.text);
assert(gh.read().repo === 'bob/lib' && gh.read().branch === 'trunk' && changes.at(-1) === 'bob/lib', 'The choice should be saved and the page told.');
result = await gh.run(tool('github_list_files'), {}, undefined, { approve: allow });
assert(/bob\/lib at trunk, root:\nlib\.js/.test(result.text), 'Tools should default to the selected repository with its token. Got: ' + result.text);
result = await gh.run(tool('github_select_repo'), { repo: 'tools' }, undefined, { approve: allow });
assert(result.isError && /could mean ada\/tools, bob\/tools/.test(result.text), 'An ambiguous choice should be sent back. Got: ' + result.text);
result = await gh.run(tool('github_list_repos'), {}, undefined, { approve: allow });
assert(/^ada:$/m.test(result.text) && /^bob:$/m.test(result.text) && /bob\/lib — trunk · private · pushed 2026-12-11 · selected/.test(result.text), 'Listing should group by account. Got: ' + result.text);

/* Removing an account drops its token and any choice that belonged to it. */
gh.removeAccount('bob');
assert(gh.read().accounts.length === 1 && gh.read().repo === '' && !gh.read().repos.some((repo) => repo.account === 'bob'), 'Removing an account should drop it and clear its repository.');
assert(/No repository is selected in chat/.test(gh.note(true)), 'With nothing chosen the model should be told to ask.');
const again = await gh.connect('ghp_test');
assert(again.replaced && again.saved.accounts.length === 1 && again.saved.repo === 'ada/tools', 'The same account again should replace its token and choose a repository.');
await gh.select('ada/tools');

/* A publish being followed stops when GitHub cannot be reached. */
gh.watched.clear();
let failing = 0;
context.fetch = async (url, options) => {
  if (/\/actions\/runs/.test(String(url))) {
    failing += 1;
    throw new TypeError('offline');
  }
  return github(url, options);
};
gh.watch('ada/tools', refs.get('main'));
await new Promise((resolve) => setTimeout(resolve, 300));
assert(gh.watched.size === 0 && failing === 6, 'Following a publish should stop after repeated failures. Tried ' + failing + ' times.');
context.fetch = github;

/* ---------- The chat loop offers the tools and runs them (local-models.js) ---------- */

vm.runInNewContext(readFileSync('adapter.js', 'utf8') + '\nthis.modelAdapter = modelAdapter; this.goliathMcp = goliathMcp;', context);
vm.runInNewContext(readFileSync('local-models.js', 'utf8') + '\nthis.generateLocalReply = generateLocalReply; this.modelProviders = modelProviders; this.cloudProviders = cloudProviders; this.cloudChoice = cloudChoice;', context);
const sse = (lines) => new Response(lines.join(''), { headers: { 'Content-Type': 'text/event-stream' } });
const call = (id, name, args) => sse([
  'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] }) + '\n',
  'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n',
  'data: [DONE]\n'
]);
const sent = [];
const script = [
  () => call('c1', 'github_commit', { message: 'Log the sum', files: [{ path: 'app.js', edits: [{ find: 'console.log(a + b);', replace: 'console.log("sum", a + b);' }] }] }),
  () => call('c2', 'github_open_pull_request', { head: 'goliath/log-the-sum', title: 'Log the sum' }),
  () => sse(['data: {"choices":[{"delta":{"content":"Opened the pull request."},"finish_reason":"stop"}]}\n', 'data: [DONE]\n'])
];
context.fetch = async (url, options) => {
  if (String(url).startsWith('https://api.github.com')) return github(url, options);
  sent.push(JSON.parse(options.body));
  return script[sent.length - 1]();
};
const model = context.cloudChoice(context.cloudProviders.openai, 'sk-test', 'gpt-5');
const approvals = [];
const answer = await context.generateLocalReply(model, [{ role: 'user', content: 'Make app.js label the sum and open a PR' }], new AbortController().signal, () => {}, {
  approve: async (request) => {
    approvals.push(request);
    return true;
  }
});
assert(sent[0].tools.some((item) => item.function.name === 'github_commit') && sent[0].tools.length === 10, 'The model should be offered the GitHub tools.');
assert(sent[0].messages[0].role === 'system' && /github_commit/.test(sent[0].messages[0].content) && !/goliath-edit/.test(sent[0].messages[0].content), 'A tool model should get the tool guidance, not the edit block.');
assert(approvals.length === 2 && approvals[0].view.files[0].name === 'app.js', 'Each change should be shown for approval with its diff.');
assert(/Used \*\*GitHub › Commit\*\* · \[[0-9a-f]{7}\]/.test(answer) && /Used \*\*GitHub › Open pull request\*\* · \[#43\]/.test(answer), 'The reply should show what ran, with links. Got: ' + answer);
assert(sent[1].messages.at(-1).role === 'tool' && /Committed/.test(sent[1].messages.at(-1).content), 'The commit result should go back to the model.');
assert(/Opened the pull request\./.test(answer), 'The model should answer after the tools.');

/* Agents: GitHub is one of the tool sources an agent can be given. */
for (const [mode, servers, expected] of [['all', [], true], ['pick', ['github'], true], ['pick', ['other'], false], ['none', [], false]]) {
  const bodies = [];
  context.fetch = async (url, options) => {
    if (String(url).startsWith('https://api.github.com')) return github(url, options);
    bodies.push(JSON.parse(options.body));
    return sse(['data: {"choices":[{"delta":{"content":"Done."},"finish_reason":"stop"}]}\n', 'data: [DONE]\n']);
  };
  await context.generateLocalReply(model, [{ role: 'user', content: 'Ship it' }], new AbortController().signal, () => {}, { agent: { name: 'Shipper', tools: mode, servers } });
  const names = (bodies[0].tools || []).map((item) => item.function.name);
  assert(names.includes('github_commit') === expected, 'An agent with tools ' + mode + ' ' + servers.join() + ' should ' + (expected ? '' : 'not ') + 'get GitHub. Got ' + names.join());
}

/* A phone engine cannot use tools: it gets the edit block instead. */
context.fetch = async (url, options) => {
  if (String(url).startsWith('https://api.github.com')) return github(url, options);
  const body = JSON.parse(options.body);
  assert(!body.tools, 'The phone engine should not be sent tools.');
  assert(/goliath-edit/.test(body.messages[0].content), 'The phone engine should be told about the edit block.');
  assert(/=== app\.js ===\nconst a = 1;/.test(body.messages[0].content) && body.messages[0].content.length < 14000, 'The phone engine should see the named file, within its small budget.');
  return sse(['data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":"stop"}]}\n', 'data: [DONE]\n']);
};
const phone = { id: 'qwen.gguf', endpoint: { token: '', addressSpace: 'loopback', base: 'http://127.0.0.1:8080', provider: context.modelProviders.goliath } };
assert(await context.generateLocalReply(phone, [{ role: 'user', content: 'Change app.js so b is 5' }], new AbortController().signal, () => {}, {}) === 'Hi', 'The phone engine should still answer.');

/* A local model that rejects tools is retried with the edit block. */
let tries = 0;
context.fetch = async (url, options) => {
  if (String(url).startsWith('https://api.github.com')) return github(url, options);
  tries += 1;
  const body = JSON.parse(options.body);
  if (body.tools) return new Response('{"error":"llama3 does not support tools"}', { status: 400 });
  assert(/goliath-edit/.test(body.messages[0].content) && !/github_commit/.test(body.messages[0].content), 'The retry should switch to the edit block guidance.');
  assert(/Its files: .*scripts\/run\.sh/.test(body.messages[0].content), 'The retry should list files inside folders too.');
  return new Response('{"message":{"content":"Hello."},"done":true}\n');
};
const ollama = { id: 'llama3', endpoint: { token: '', addressSpace: 'loopback', base: 'http://127.0.0.1:11434', provider: context.modelProviders.ollama } };
assert(await context.generateLocalReply(ollama, [{ role: 'user', content: 'hi' }], new AbortController().signal, () => {}, {}) === 'Hello.' && tries === 2, 'A model without tools should be retried with the edit block.');

gh.watched.clear();
console.log('GitHub checks passed: edit block, tools, commit, pull request, merge, publish status, chat loop.');
