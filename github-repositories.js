/* Goliath's GitHub tools: read the user's repositories, commit changes, open and merge pull requests,
   and follow the workflows that publish them. Reads run at once. Every change is planned first, shown
   to the user with its diff, and runs only after Allow (unless the user turned asking off). */
const goliathGitHub = {
  storageKey: globalThis.profileKey?.('goliath.github') ?? 'goliath.github',
  askKey: globalThis.profileKey?.('goliath.github.ask') ?? 'goliath.github.ask',
  base: 'https://api.github.com',
  repos: new Map(),
  watched: new Map(),
  onActivity: null,

  /* ---------- Saved connection: one or more accounts, and the repository chosen in chat ---------- */

  cleanRepo(repo) {
    if (!repo || typeof repo.full_name !== 'string' || !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo.full_name)) return null;
    return {
      full_name: repo.full_name,
      branch: typeof repo.branch === 'string' && repo.branch ? repo.branch.slice(0, 200) : 'main',
      private: Boolean(repo.private),
      pushed: typeof repo.pushed === 'string' ? repo.pushed.slice(0, 10) : ''
    };
  },

  cleanAccount(account) {
    if (!account || typeof account.token !== 'string' || !account.token) return null;
    return {
      token: account.token,
      login: typeof account.login === 'string' ? account.login.slice(0, 39) : '',
      scopes: typeof account.scopes === 'string' ? account.scopes.slice(0, 300) : '',
      repos: (Array.isArray(account.repos) ? account.repos : []).map(goliathGitHub.cleanRepo).filter(Boolean).slice(0, 300)
    };
  },

  /* The saved accounts, every repository they can change, and the chosen one. Older saves held one token. */
  read() {
    try {
      const raw = JSON.parse((globalThis.githubStorage?.() ?? localStorage).getItem(goliathGitHub.storageKey) || 'null');
      if (!raw || typeof raw !== 'object') return null;
      const list = Array.isArray(raw.accounts) ? raw.accounts : raw.token ? [{ token: raw.token, login: raw.login, scopes: raw.scopes, repos: raw.repos }] : [];
      const accounts = list.map(goliathGitHub.cleanAccount).filter(Boolean).slice(0, 8);
      if (!accounts.length) return null;
      const repos = [];
      const seen = new Set();
      for (const account of accounts) {
        for (const repo of account.repos) {
          const key = repo.full_name.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          repos.push({ ...repo, account: account.login });
        }
      }
      const repo = typeof raw.repo === 'string' ? raw.repo : '';
      const known = repos.find((item) => item.full_name.toLowerCase() === repo.toLowerCase());
      return {
        accounts,
        repos,
        repo: known ? known.full_name : '',
        branch: known ? (typeof raw.branch === 'string' && raw.branch ? raw.branch : known.branch) : '',
        files: known && Array.isArray(raw.files) ? raw.files.filter((name) => typeof name === 'string').slice(0, 40) : [],
        login: accounts[0].login,
        logins: accounts.map((account) => account.login).filter(Boolean)
      };
    } catch {
      return null;
    }
  },

  write(value) {
    goliathGitHub.repos.clear();
    const accounts = (value?.accounts || []).map(goliathGitHub.cleanAccount).filter(Boolean).slice(0, 8);
    if (!accounts.length) {
      (globalThis.githubStorage?.() ?? localStorage).removeItem(goliathGitHub.storageKey);
    } else {
      (globalThis.githubStorage?.() ?? localStorage).setItem(goliathGitHub.storageKey, JSON.stringify({
        accounts,
        repo: value.repo || '',
        branch: value.branch || '',
        files: (value.files || []).slice(0, 40)
      }));
    }
    goliathGitHub.changed();
  },

  /* Lets the page repaint the repository chip and Settings after any change. */
  onChange: null,
  changed() {
    try {
      goliathGitHub.onChange?.();
    } catch {
      /* A paint error must not break a GitHub call. */
    }
  },

  connected() {
    return Boolean(goliathGitHub.read());
  },

  /* The token for a repository: the account that lists it, else the account named like its owner, else the first. */
  tokenFor(full) {
    const saved = goliathGitHub.read();
    if (!saved) return '';
    const lower = String(full || '').toLowerCase();
    const owner = lower.split('/')[0];
    const holder = lower && saved.accounts.find((account) => account.repos.some((repo) => repo.full_name.toLowerCase() === lower));
    const named = owner && saved.accounts.find((account) => account.login.toLowerCase() === owner);
    return (holder || named || saved.accounts[0]).token;
  },

  /* The repository Goliath works in when the user names none. '' clears it. */
  async select(full) {
    const saved = goliathGitHub.read();
    if (!saved) throw new Error('Connect GitHub first, in Settings under Connections › GitHub.');
    if (!full) {
      goliathGitHub.write({ ...saved, repo: '', branch: '', files: [] });
      return null;
    }
    const repo = saved.repos.find((item) => item.full_name.toLowerCase() === String(full).toLowerCase());
    if (!repo) throw new Error(full + ' is not in your connected GitHub accounts.');
    goliathGitHub.write({ ...saved, repo: repo.full_name, branch: repo.branch, files: [] });
    /* The top-level files help a model without tools write paths that exist. */
    goliathGitHub.rootFiles(goliathGitHub.tokenFor(repo.full_name), repo.full_name, repo.branch).then((files) => {
      const now = goliathGitHub.read();
      if (now && now.repo === repo.full_name && files.length) {
        (globalThis.githubStorage?.() ?? localStorage).setItem(goliathGitHub.storageKey, JSON.stringify({ accounts: now.accounts, repo: now.repo, branch: now.branch, files }));
      }
    });
    return repo;
  },

  /* Finds a connected repository from a spoken or typed name: owner/name, name, or words like "monster gate". */
  match(text) {
    const saved = goliathGitHub.read();
    if (!saved) return { repo: null, options: [] };
    const squash = (value) => String(value || '').toLowerCase().replace(/^https?:\/\/(?:www\.)?github\.com\//, '').replace(/\.git$/, '').replace(/[^a-z0-9/]+/g, '');
    const wanted = squash(text).replace(/\/+$/, '');
    if (!wanted) return { repo: null, options: [] };
    const exact = saved.repos.filter((repo) => squash(repo.full_name) === wanted || squash(repo.full_name.split('/')[1]) === wanted);
    if (exact.length) return { repo: exact.length === 1 ? exact[0] : null, options: exact };
    const partial = saved.repos.filter((repo) => squash(repo.full_name.split('/')[1]).includes(wanted) || squash(repo.full_name).includes(wanted));
    return { repo: partial.length === 1 ? partial[0] : null, options: partial.slice(0, 8) };
  },

  /* Lists what an account can change, newest push first, up to three pages. */
  async accountRepos(token, signal) {
    const repos = [];
    for (let page = 1; page <= 3; page += 1) {
      const listed = await goliathGitHub.api('/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member&page=' + page, { token, signal });
      if (!Array.isArray(listed)) throw new Error('GitHub returned an unexpected repository list.');
      for (const repo of listed) {
        if (!repo || repo.archived || repo.disabled || !repo.full_name) continue;
        if (repo.permissions && repo.permissions.push === false) continue;
        const clean = goliathGitHub.cleanRepo({ full_name: String(repo.full_name), branch: String(repo.default_branch || 'main'), private: repo.private, pushed: repo.pushed_at || '' });
        if (clean) repos.push(clean);
      }
      if (listed.length < 100) break;
    }
    return repos;
  },

  /* Reloads every account's repositories. Accounts that fail keep their last list. */
  async refresh(signal) {
    const saved = goliathGitHub.read();
    if (!saved) return { saved: null, failed: [] };
    const failed = [];
    const accounts = [];
    for (const account of saved.accounts) {
      try {
        accounts.push({ ...account, repos: await goliathGitHub.accountRepos(account.token, signal) });
      } catch (error) {
        if (signal?.aborted) throw error;
        failed.push(account.login || 'an account');
        accounts.push(account);
      }
    }
    const next = goliathGitHub.read();
    goliathGitHub.write({ ...(next || saved), accounts });
    return { saved: goliathGitHub.read(), failed };
  },

  removeAccount(login) {
    const saved = goliathGitHub.read();
    if (!saved) return null;
    const accounts = saved.accounts.filter((account) => account.login !== login);
    const keeps = accounts.some((account) => account.repos.some((repo) => repo.full_name === saved.repo));
    goliathGitHub.write({ ...saved, accounts, repo: keeps ? saved.repo : '', branch: keeps ? saved.branch : '', files: keeps ? saved.files : [] });
    return goliathGitHub.read();
  },

  /* Ask before each change. On unless the user turns it off in Settings. */
  ask(value) {
    try {
      if (value !== undefined) localStorage.setItem(goliathGitHub.askKey, value ? '1' : '0');
      return localStorage.getItem(goliathGitHub.askKey) !== '0';
    } catch {
      return true;
    }
  },

  /* ---------- HTTP ---------- */

  async api(path, options = {}) {
    const inRepo = /^\/repos\/([^/]+)\/([^/?#]+)/.exec(path);
    const token = options.token || goliathGitHub.tokenFor(inRepo ? decodeURIComponent(inRepo[1]) + '/' + decodeURIComponent(inRepo[2]) : '');
    if (!token) throw new Error('GitHub is not connected. Add a token in Settings under Connections › GitHub.');
    const headers = {
      Accept: options.accept || 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      Authorization: 'Bearer ' + token
    };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    const limit = AbortSignal.timeout(options.ms || 20000);
    const signal = options.signal ? AbortSignal.any([options.signal, limit]) : limit;
    let response;
    try {
      response = await fetch(goliathGitHub.base + path, {
        method: options.method || 'GET',
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store'
      });
    } catch (error) {
      if (options.signal?.aborted) throw options.signal.reason ?? error;
      if (limit.aborted) throw new Error('GitHub did not answer in time. Try again.');
      throw new Error('Could not reach GitHub. Check the connection and try again.');
    }
    if (options.allow?.includes(response.status)) return null;
    if (!response.ok) throw await goliathGitHub.failure(response);
    if (options.raw) return { type: response.headers.get('content-type') || '', text: await response.text(), headers: response.headers };
    if (response.status === 204 || response.status === 205) return null;
    const text = await response.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new Error('GitHub returned something that was not JSON.');
    }
  },

  async failure(response) {
    let detail = '';
    try {
      const data = await response.json();
      detail = [data.message, ...(Array.isArray(data.errors) ? data.errors.map((item) => typeof item === 'string' ? item : item?.message) : [])]
        .filter((part) => typeof part === 'string' && part.trim())
        .join(' ')
        .slice(0, 300);
    } catch {
      /* No JSON body. */
    }
    const status = response.status;
    const limited = status === 429 || (status === 403 && (response.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(detail)));
    let message;
    if (limited) {
      const reset = Number(response.headers.get('x-ratelimit-reset'));
      const when = reset > Date.now() / 1000 ? ' Try again after ' + new Date(reset * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + '.' : ' Wait a minute, then try again.';
      message = 'GitHub’s request limit was reached.' + when;
    } else if (status === 401) {
      message = 'GitHub rejected the token. It may have expired. Connect GitHub again in Settings.';
    } else if (status === 403) {
      message = 'GitHub denied this. The token needs Contents, Pull requests, Actions and Workflows set to Read and write for this repository.' + (detail ? ' GitHub said: ' + detail : '');
    } else if (status === 404) {
      message = 'GitHub found nothing there, or the token cannot see it.' + (detail && detail !== 'Not Found' ? ' ' + detail : '');
    } else {
      message = 'GitHub returned HTTP ' + status + (detail ? ': ' + detail : '.');
    }
    const error = new Error(message);
    error.status = status;
    error.detail = detail;
    return error;
  },

  /* ---------- Names ---------- */

  repoName(value) {
    const saved = goliathGitHub.read();
    let text = String(value ?? '').trim()
      .replace(/^https?:\/\/(?:www\.)?github\.com\//i, '')
      .replace(/\.git$/i, '')
      .replace(/\/+$/, '');
    if (!text) text = saved?.repo || '';
    if (!text) throw new Error('No repository is selected. Name one as owner/name, or pick one with the repository chip under the command box.');
    if (!text.includes('/')) {
      const matches = (saved?.repos || []).filter((repo) => repo.full_name.split('/')[1].toLowerCase() === text.toLowerCase());
      if (matches.length > 1) throw new Error('More than one connected repository is called ' + text + ': ' + matches.map((repo) => repo.full_name).join(', ') + '. Say which one.');
      text = matches.length ? matches[0].full_name : (saved?.login ? saved.login + '/' + text : text);
    } else {
      const known = (saved?.repos || []).find((repo) => repo.full_name.toLowerCase() === text.toLowerCase());
      if (known) text = known.full_name;
    }
    if (!/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(text)) throw new Error('“' + value + '” is not a repository name like owner/name.');
    return text;
  },

  repoPath(full) {
    const [owner, name] = full.split('/');
    return '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name);
  },

  /* A path inside the repository: relative, no parent or .git segments, no control characters. */
  cleanPath(path) {
    if (typeof path !== 'string') return '';
    const text = path.replace(/\\/g, '/').trim().replace(/^\.?\/+/, '');
    if (!text || text.length > 400) return '';
    const parts = text.split('/');
    if (!parts.every((part) => part && part !== '.' && part !== '..' && !/[\u0000-\u001f\u007f]/.test(part))) return '';
    if (parts[0].toLowerCase() === '.git') return '';
    return parts.join('/');
  },

  /* A branch name git accepts. */
  cleanBranch(name) {
    const text = String(name ?? '').trim().replace(/^refs\/heads\//, '');
    if (!text || text.length > 200) return '';
    if (/[\s~^:?*[\\\u0000-\u001f\u007f]|\.\.|\/\/|@\{|^[-/.]|\/\.|[/.]$|\.lock(?:\/|$)/.test(text) || text === '@') return '';
    return text;
  },

  segments(text) {
    return text.split('/').map(encodeURIComponent).join('/');
  },

  slug(text) {
    const words = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).slice(0, 6);
    return words.join('-').slice(0, 40).replace(/-+$/, '') || 'update';
  },

  short(sha) {
    return String(sha || '').slice(0, 7);
  },

  /* ---------- Lookups ---------- */

  async repo(full, signal) {
    const cached = goliathGitHub.repos.get(full);
    if (cached && Date.now() - cached.at < 60000) return cached.value;
    const data = await goliathGitHub.api(goliathGitHub.repoPath(full), { signal, allow: [404] });
    if (!data) throw new Error('GitHub has no repository ' + full + ' that this token can see.');
    const value = {
      full: data.full_name || full,
      branch: data.default_branch || 'main',
      private: Boolean(data.private),
      pages: Boolean(data.has_pages),
      url: data.html_url || 'https://github.com/' + full,
      archived: Boolean(data.archived),
      push: data.permissions ? data.permissions.push !== false : true,
      methods: ['merge', 'squash', 'rebase'].filter((method) => data['allow_' + (method === 'merge' ? 'merge_commit' : method + '_merge')] !== false)
    };
    goliathGitHub.repos.set(full, { at: Date.now(), value });
    return value;
  },

  writable(info) {
    if (info.archived) throw new Error(info.full + ' is archived, so it cannot be changed.');
    if (!info.push) throw new Error('This GitHub account cannot push to ' + info.full + '.');
  },

  async branchSha(full, branch, signal) {
    const data = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/git/ref/heads/' + goliathGitHub.segments(branch), { signal, allow: [404, 409] });
    const sha = data?.object?.sha;
    return typeof sha === 'string' ? sha : null;
  },

  async commitSha(full, ref, signal) {
    const data = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/commits/' + encodeURIComponent(ref), { signal, allow: [404, 422] });
    if (!data?.sha) throw new Error('There is no branch, tag or commit “' + ref + '” in ' + full + '.');
    return { sha: data.sha, message: String(data.commit?.message || '').split('\n')[0], url: data.html_url || '' };
  },

  /* Every entry of a tree, or null when GitHub cut the list short. */
  async treeIndex(full, tree, signal) {
    const data = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/git/trees/' + encodeURIComponent(tree) + '?recursive=1', { signal });
    if (!data || data.truncated || !Array.isArray(data.tree)) return null;
    const index = new Map();
    for (const item of data.tree) if (item && typeof item.path === 'string') index.set(item.path, item);
    return index;
  },

  /* A file's text at a ref, or null when it does not exist. */
  async fileText(full, path, ref, signal) {
    const query = ref ? '?ref=' + encodeURIComponent(ref) : '';
    const data = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/contents/' + goliathGitHub.segments(path) + query, {
      signal,
      raw: true,
      accept: 'application/vnd.github.raw+json',
      allow: [404],
      ms: 30000
    });
    if (!data) return null;
    /* A file comes back as application/vnd.github.raw+json; a folder as a plain JSON listing. */
    if (/^application\/json/i.test(data.type) && data.text.trimStart().startsWith('[')) {
      let listing = null;
      try {
        listing = JSON.parse(data.text);
      } catch {
        /* Not a listing. */
      }
      if (Array.isArray(listing) && listing.every((item) => item && typeof item.path === 'string' && typeof item.type === 'string')) {
        throw new Error(path + ' is a folder, not a file.');
      }
    }
    if (data.text.includes('\u0000')) throw new Error(path + ' is a binary file. Goliath only reads and changes text files.');
    return data.text;
  },

  async runs(full, sha, signal) {
    const data = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/actions/runs?per_page=30&head_sha=' + encodeURIComponent(sha), { signal, allow: [404] });
    const list = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
    /* A workflow can run more than once for a commit. The newest run of each is what counts. */
    const latest = new Map();
    for (const run of list) {
      const key = run.workflow_id ?? run.name;
      const seen = latest.get(key);
      if (!seen || new Date(run.created_at) > new Date(seen.created_at)) latest.set(key, run);
    }
    return [...latest.values()].map((run) => ({
      name: String(run.name || 'Workflow'),
      status: String(run.status || ''),
      conclusion: String(run.conclusion || ''),
      url: String(run.html_url || ''),
      event: String(run.event || '')
    }));
  },

  verdict(runs) {
    if (!runs.length) return 'none';
    if (runs.some((run) => run.status !== 'completed')) return 'running';
    if (runs.some((run) => !['success', 'skipped', 'neutral'].includes(run.conclusion))) return 'failure';
    return 'success';
  },

  runLine(run) {
    const mark = run.status !== 'completed' ? '…' : ['success', 'skipped', 'neutral'].includes(run.conclusion) ? '✓' : '✗';
    const state = run.status !== 'completed' ? run.status.replace(/_/g, ' ') : run.conclusion.replace(/_/g, ' ');
    return mark + ' ' + run.name + ' — ' + state + (run.url ? ' · ' + run.url : '');
  },

  async site(full, signal) {
    try {
      const data = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/pages', { signal, allow: [404] });
      return data?.html_url ? { url: String(data.html_url), status: String(data.status || '') } : null;
    } catch (error) {
      if (signal?.aborted) throw error;
      return null;
    }
  },

  /* ---------- Diffs ---------- */

  lines(text) {
    if (!text) return [];
    const list = text.split('\n');
    if (list[list.length - 1] === '') list.pop();
    return list;
  },

  /* Changed lines between two texts, as -, + and @ (position) rows. Myers diff over the changed middle. */
  diff(before, after, limit = 80) {
    const a = goliathGitHub.lines(before);
    const b = goliathGitHub.lines(after);
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
      endA -= 1;
      endB -= 1;
    }
    const A = a.slice(start, endA);
    const B = b.slice(start, endB);
    const ops = goliathGitHub.myers(A, B) || [
      ...A.map((line) => ({ sign: '-', line })),
      ...B.map((line) => ({ sign: '+', line }))
    ];
    const rows = [];
    let lineA = start;
    let lineB = start;
    let gap = true;
    for (const op of ops) {
      if (op.sign === ' ') {
        lineA += 1;
        lineB += 1;
        gap = true;
        continue;
      }
      if (gap) {
        rows.push({ sign: '@', text: 'line ' + ((op.sign === '-' ? lineA : lineB) + 1) });
        gap = false;
      }
      rows.push({ sign: op.sign, text: op.line.length > 300 ? op.line.slice(0, 300) + '…' : op.line });
      if (op.sign === '-') lineA += 1;
      else lineB += 1;
    }
    const added = ops.filter((op) => op.sign === '+').length;
    const removed = ops.filter((op) => op.sign === '-').length;
    const shown = rows.length > limit ? rows.slice(0, limit).concat({ sign: '@', text: (rows.length - limit) + ' more lines not shown' }) : rows;
    return { added, removed, rows: shown };
  },

  myers(A, B) {
    const N = A.length;
    const M = B.length;
    if (!N) return B.map((line) => ({ sign: '+', line }));
    if (!M) return A.map((line) => ({ sign: '-', line }));
    const max = Math.min(N + M, 1200);
    const offset = N + M + 1;
    const v = new Int32Array(2 * offset + 1);
    const trace = [];
    for (let d = 0; d <= max; d += 1) {
      trace.push(v.slice(offset - d - 1, offset + d + 2));
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
        let y = x - k;
        while (x < N && y < M && A[x] === B[y]) {
          x += 1;
          y += 1;
        }
        v[offset + k] = x;
        if (x >= N && y >= M) return goliathGitHub.backtrack(A, B, trace, d);
      }
    }
    return null;
  },

  backtrack(A, B, trace, depth) {
    const ops = [];
    let x = A.length;
    let y = B.length;
    for (let d = depth; d > 0; d -= 1) {
      const row = trace[d];
      const at = (k) => row[k + d + 1];
      const k = x - y;
      const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
      const prevX = at(prevK);
      const prevY = prevX - prevK;
      while (x > prevX && y > prevY) {
        ops.push({ sign: ' ', line: A[x - 1] });
        x -= 1;
        y -= 1;
      }
      if (x === prevX) ops.push({ sign: '+', line: B[y - 1] });
      else ops.push({ sign: '-', line: A[x - 1] });
      x = prevX;
      y = prevY;
    }
    while (x > 0 && y > 0) {
      ops.push({ sign: ' ', line: A[x - 1] });
      x -= 1;
      y -= 1;
    }
    return ops.reverse();
  },

  /* GitHub's unified patch for a file in a pull request, as diff rows. */
  patchRows(patch, limit = 80) {
    const rows = [];
    for (const line of String(patch || '').split('\n')) {
      if (line.startsWith('@@')) {
        const at = /\+(\d+)/.exec(line);
        rows.push({ sign: '@', text: at ? 'line ' + at[1] : line });
      } else if (line.startsWith('+')) rows.push({ sign: '+', text: line.slice(1) });
      else if (line.startsWith('-')) rows.push({ sign: '-', text: line.slice(1) });
    }
    return rows.length > limit ? rows.slice(0, limit).concat({ sign: '@', text: (rows.length - limit) + ' more lines not shown' }) : rows;
  },

  /* Applies find-and-replace edits. Each find must match exactly once in the text as it stands. */
  applyEdits(path, text, edits) {
    if (!edits.length) throw new Error('No edits were given for ' + path + '.');
    if (edits.length > 60) throw new Error('Too many edits for ' + path + '. Give at most 60, or send the whole file as content.');
    let out = text;
    edits.forEach((edit, index) => {
      let find = edit && (edit.find ?? edit.old ?? edit.old_text ?? edit.search);
      let replace = edit && (edit.replace ?? edit.new ?? edit.new_text ?? edit.with);
      if (typeof find !== 'string' || !find) throw new Error('Edit ' + (index + 1) + ' for ' + path + ' has no find text.');
      if (typeof replace !== 'string') throw new Error('Edit ' + (index + 1) + ' for ' + path + ' has no replace text. Use "" to remove the text.');
      let count = out.split(find).length - 1;
      if (!count && out.includes('\r\n') && !find.includes('\r\n')) {
        find = find.replace(/\n/g, '\r\n');
        replace = replace.replace(/\r?\n/g, '\r\n');
        count = out.split(find).length - 1;
      }
      const preview = find.trim().split('\n')[0].slice(0, 80);
      if (!count) throw new Error('In ' + path + ', edit ' + (index + 1) + ' did not match: “' + preview + '”. Read the file again and copy the text exactly, spaces included.');
      if (count > 1) throw new Error('In ' + path + ', edit ' + (index + 1) + ' matches ' + count + ' places: “' + preview + '”. Include more of the surrounding lines so it matches once.');
      const at = out.indexOf(find);
      out = out.slice(0, at) + replace + out.slice(at + find.length);
    });
    return out;
  },

  /* ---------- Plans: each write is checked and shown before it runs ---------- */

  async planCommit(args, signal) {
    const full = goliathGitHub.repoName(args.repo);
    const info = await goliathGitHub.repo(full, signal);
    goliathGitHub.writable(info);
    const message = String(args.message || '').trim().slice(0, 4000);
    if (!message) throw new Error('Give a commit message that says what changed.');
    let branch = goliathGitHub.cleanBranch(args.branch);
    if (args.branch && !branch) throw new Error('“' + args.branch + '” is not a valid branch name.');
    if (!branch) branch = 'goliath/' + goliathGitHub.slug(message);
    const files = Array.isArray(args.files) ? args.files : [];
    if (!files.length) throw new Error('List at least one file to change.');
    if (files.length > 30) throw new Error('That is more than 30 files. Split it into smaller commits.');

    let parent = await goliathGitHub.branchSha(full, branch, signal);
    let create = false;
    let from = '';
    if (!parent) {
      from = goliathGitHub.cleanBranch(args.base) || info.branch;
      parent = await goliathGitHub.branchSha(full, from, signal);
      if (!parent) throw new Error('There is no branch ' + from + ' in ' + full + ' to start from.');
      create = true;
    }
    const commit = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/git/commits/' + parent, { signal });
    const tree = commit?.tree?.sha;
    if (!tree) throw new Error('GitHub did not return the branch’s files.');
    const index = await goliathGitHub.treeIndex(full, tree, signal);

    const changes = [];
    let total = 0;
    for (const file of files) {
      const path = goliathGitHub.cleanPath(file?.path);
      if (!path) throw new Error('“' + String(file?.path ?? '') + '” is not a file path inside the repository.');
      if (changes.some((change) => change.path === path)) throw new Error(path + ' is listed twice. Combine its changes into one entry.');
      const entry = index ? index.get(path) : undefined;
      if (entry && entry.type !== 'blob') throw new Error(path + ' is a folder or submodule, not a file.');
      if (entry && entry.mode === '120000') throw new Error(path + ' is a symbolic link. Goliath does not change links.');
      const remove = file.delete === true;
      const whole = typeof file.content === 'string';
      const edits = Array.isArray(file.edits) ? file.edits : null;
      if ([remove, whole, Boolean(edits)].filter(Boolean).length !== 1) {
        throw new Error('For ' + path + ', give exactly one of content (the whole file), edits (find and replace), or delete: true.');
      }
      const before = index && !entry ? null : await goliathGitHub.fileText(full, path, parent, signal);
      if (remove) {
        if (before === null) throw new Error(path + ' does not exist on ' + (create ? from : branch) + ', so it cannot be deleted.');
        changes.push({ path, action: 'delete', before, after: null, mode: entry?.mode || '100644' });
        continue;
      }
      let after;
      if (whole) {
        after = file.content;
      } else {
        if (before === null) throw new Error(path + ' does not exist yet, so it cannot be edited. Send its whole content instead.');
        after = goliathGitHub.applyEdits(path, before, edits);
      }
      if (after.includes('\u0000')) throw new Error(path + ' would contain binary data. Goliath only writes text files.');
      total += after.length;
      if (after.length > 1000000 || total > 3000000) throw new Error('That change is too large to send in one commit.');
      if (before !== null && after === before) continue;
      changes.push({ path, action: before === null ? 'add' : 'change', before, after, mode: entry && /^100(?:644|755)$/.test(entry.mode) ? entry.mode : '100644' });
    }
    if (!changes.length) throw new Error('Nothing to commit: those files already have that content.');

    const direct = branch === info.branch;
    const workflows = changes.some((change) => change.path.startsWith('.github/workflows/'));
    const notes = [];
    if (direct) notes.push('This commits straight to ' + branch + ', the default branch, so it publishes right away.');
    else if (create) notes.push('New branch ' + branch + ' from ' + from + '. Nothing is published until it is merged.');
    else notes.push('Adds to the existing branch ' + branch + '.');
    if (workflows) notes.push('It changes a workflow file, which needs the token’s Workflows permission.');
    const view = {
      title: 'Commit to ' + full + ' · ' + branch,
      text: message.split('\n')[0],
      notes,
      files: changes.map((change) => {
        if (change.action === 'delete') return { name: change.path, status: 'delete', rows: [] };
        const diff = goliathGitHub.diff(change.before || '', change.after);
        if (change.action === 'add') return { name: change.path, status: 'new', rows: diff.rows.filter((row, index) => row.sign !== '@' || index > 0) };
        return { name: change.path, status: '+' + diff.added + ' −' + diff.removed, rows: diff.rows };
      })
    };
    return { kind: 'commit', full, info, branch, create, from, parent, tree, message, changes, direct, workflows, view };
  },

  async applyCommit(plan, signal) {
    const path = goliathGitHub.repoPath(plan.full);
    try {
      const tree = await goliathGitHub.api(path + '/git/trees', {
        signal,
        method: 'POST',
        ms: 60000,
        body: {
          base_tree: plan.tree,
          tree: plan.changes.map((change) => change.action === 'delete'
            ? { path: change.path, mode: change.mode, type: 'blob', sha: null }
            : { path: change.path, mode: change.mode, type: 'blob', content: change.after })
        }
      });
      const commit = await goliathGitHub.api(path + '/git/commits', {
        signal,
        method: 'POST',
        body: { message: plan.message, tree: tree.sha, parents: [plan.parent] }
      });
      if (plan.create) {
        await goliathGitHub.api(path + '/git/refs', { signal, method: 'POST', body: { ref: 'refs/heads/' + plan.branch, sha: commit.sha } });
      } else {
        await goliathGitHub.api(path + '/git/refs/heads/' + goliathGitHub.segments(plan.branch), { signal, method: 'PATCH', body: { sha: commit.sha, force: false } });
      }
      const url = 'https://github.com/' + plan.full + '/commit/' + commit.sha;
      if (plan.direct) goliathGitHub.watch(plan.full, commit.sha);
      return { sha: commit.sha, url };
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error.status === 422 && /fast forward|reference already exists/i.test(error.detail || '')) {
        throw new Error('The branch ' + plan.branch + ' changed while this was waiting. Read the files again and redo the commit.');
      }
      if (plan.workflows && [403, 404, 422].includes(error.status)) {
        throw new Error(error.message + ' Changing files in .github/workflows needs the token’s Workflows permission (classic tokens: the workflow scope).');
      }
      throw error;
    }
  },

  async findPull(full, head, signal) {
    const owner = full.split('/')[0];
    const list = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/pulls?state=open&per_page=5&head=' + encodeURIComponent(owner + ':' + head), { signal });
    return Array.isArray(list) && list.length ? list[0] : null;
  },

  async planPull(args, signal) {
    const full = goliathGitHub.repoName(args.repo);
    const info = await goliathGitHub.repo(full, signal);
    goliathGitHub.writable(info);
    const head = goliathGitHub.cleanBranch(args.head || args.branch);
    if (!head) throw new Error('Name the branch with the changes as head.');
    const base = goliathGitHub.cleanBranch(args.base) || info.branch;
    if (head === base) throw new Error('The head and base branches are the same. Commit to a new branch first.');
    if (!await goliathGitHub.branchSha(full, head, signal)) throw new Error('There is no branch ' + head + ' in ' + full + '. Commit to it first.');
    const open = await goliathGitHub.findPull(full, head, signal);
    if (open) return { done: { text: 'Pull request #' + open.number + ' from ' + head + ' is already open: ' + open.html_url, note: '[#' + open.number + '](' + open.html_url + ')', number: open.number, url: open.html_url } };
    const compare = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/compare/' + goliathGitHub.segments(base) + '...' + goliathGitHub.segments(head), { signal });
    if (!compare || !compare.ahead_by) throw new Error(head + ' has no commits that ' + base + ' lacks, so there is nothing to merge.');
    const title = String(args.title || '').trim().slice(0, 250) || String(compare.commits?.[compare.commits.length - 1]?.commit?.message || '').split('\n')[0].slice(0, 250) || 'Changes from Goliath';
    const body = String(args.body || '').slice(0, 20000);
    const files = Array.isArray(compare.files) ? compare.files : [];
    const view = {
      title: 'Open a pull request in ' + full + ' · ' + head + ' → ' + base,
      text: title,
      notes: [compare.ahead_by + (compare.ahead_by === 1 ? ' commit · ' : ' commits · ') + files.length + (files.length === 1 ? ' file' : ' files') + '. Nothing is published until it is merged.'],
      files: files.slice(0, 30).map((file) => ({
        name: String(file.filename),
        status: file.status === 'added' ? 'new' : file.status === 'removed' ? 'delete' : '+' + (file.additions || 0) + ' −' + (file.deletions || 0),
        rows: goliathGitHub.patchRows(file.patch)
      }))
    };
    return { kind: 'pull', full, info, head, base, title, body, view };
  },

  async applyPull(plan, signal) {
    const pull = await goliathGitHub.api(goliathGitHub.repoPath(plan.full) + '/pulls', {
      signal,
      method: 'POST',
      body: { title: plan.title, head: plan.head, base: plan.base, body: plan.body }
    });
    return { number: pull.number, url: pull.html_url };
  },

  async pull(full, number, signal) {
    let pull;
    /* GitHub works out whether a pull request can merge in the background, so ask again briefly. */
    for (let attempt = 0; attempt < 5; attempt += 1) {
      pull = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/pulls/' + number, { signal, allow: [404] });
      if (!pull) throw new Error('There is no pull request #' + number + ' in ' + full + '.');
      if (pull.state !== 'open' || pull.mergeable !== null) break;
      await goliathGitHub.sleep(1500, signal);
    }
    return pull;
  },

  async planMerge(args, signal) {
    const full = goliathGitHub.repoName(args.repo);
    const info = await goliathGitHub.repo(full, signal);
    goliathGitHub.writable(info);
    let number = Number(String(args.number ?? args.pull_number ?? args.pr ?? '').replace(/^#/, ''));
    if (!Number.isInteger(number) || number < 1) {
      const head = goliathGitHub.cleanBranch(args.head || args.branch);
      const found = head ? await goliathGitHub.findPull(full, head, signal) : null;
      if (!found) throw new Error('Give the pull request number to merge.');
      number = found.number;
    }
    const pull = await goliathGitHub.pull(full, number, signal);
    if (pull.merged) return { done: { text: 'Pull request #' + number + ' is already merged.', note: '[#' + number + '](' + pull.html_url + ')' } };
    if (pull.state !== 'open') throw new Error('Pull request #' + number + ' was closed without merging.');
    if (pull.draft) throw new Error('Pull request #' + number + ' is a draft. Mark it ready for review on GitHub first.');
    if (pull.mergeable === false) {
      throw new Error('Pull request #' + number + ' has conflicts with ' + pull.base.ref + '. Read the conflicting files on ' + pull.base.ref + ', commit fixed versions to ' + pull.head.ref + ', then merge.');
    }
    let method = ['merge', 'squash', 'rebase'].includes(args.method) ? args.method : 'merge';
    if (info.methods.length && !info.methods.includes(method)) method = info.methods[0];
    const runs = await goliathGitHub.runs(full, pull.head.sha, signal).catch((error) => {
      if (signal?.aborted) throw error;
      return [];
    });
    const verdict = goliathGitHub.verdict(runs);
    const notes = [(pull.changed_files || 0) + (pull.changed_files === 1 ? ' file' : ' files') + ' · +' + (pull.additions || 0) + ' −' + (pull.deletions || 0) + ' · ' + method];
    if (pull.base.ref === info.branch) notes.push('This lands on ' + info.branch + ', the default branch' + (info.pages ? ', and redeploys its GitHub Pages site.' : ', which publishes it wherever the repository deploys from.'));
    if (verdict === 'failure') notes.push('⚠ Checks failed: ' + runs.filter((run) => run.status === 'completed' && !['success', 'skipped', 'neutral'].includes(run.conclusion)).map((run) => run.name).join(', ') + '.');
    if (verdict === 'running') notes.push('Checks are still running.');
    if (pull.mergeable_state === 'blocked') notes.push('Branch protection may block this merge.');
    const deleteBranch = args.delete_branch !== false && pull.head.repo?.full_name === full && pull.head.ref !== info.branch;
    if (deleteBranch) notes.push('Deletes the branch ' + pull.head.ref + ' afterwards.');
    const files = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/pulls/' + number + '/files?per_page=30', { signal }).catch((error) => {
      if (signal?.aborted) throw error;
      return [];
    });
    const view = {
      title: 'Merge #' + number + ' into ' + pull.base.ref + ' of ' + full,
      text: pull.title,
      notes,
      files: (Array.isArray(files) ? files : []).map((file) => ({
        name: String(file.filename),
        status: file.status === 'added' ? 'new' : file.status === 'removed' ? 'delete' : '+' + (file.additions || 0) + ' −' + (file.deletions || 0),
        rows: goliathGitHub.patchRows(file.patch)
      }))
    };
    return { kind: 'merge', full, info, number, sha: pull.head.sha, head: pull.head.ref, base: pull.base.ref, url: pull.html_url, method, deleteBranch, view };
  },

  async applyMerge(plan, signal) {
    let result;
    try {
      result = await goliathGitHub.api(goliathGitHub.repoPath(plan.full) + '/pulls/' + plan.number + '/merge', {
        signal,
        method: 'PUT',
        ms: 60000,
        body: { merge_method: plan.method, sha: plan.sha }
      });
    } catch (error) {
      if (error.status === 409) throw new Error('Pull request #' + plan.number + ' changed while this was waiting. Look at it again, then merge.');
      if (error.status === 405) throw new Error('GitHub would not merge #' + plan.number + ': ' + (error.detail || 'it is not mergeable') + '.');
      throw error;
    }
    if (!result?.merged) throw new Error('GitHub did not merge #' + plan.number + (result?.message ? ': ' + result.message : '.'));
    let deleted = false;
    if (plan.deleteBranch) {
      try {
        await goliathGitHub.api(goliathGitHub.repoPath(plan.full) + '/git/refs/heads/' + goliathGitHub.segments(plan.head), { signal, method: 'DELETE', allow: [422] });
        deleted = true;
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }
    if (plan.base === plan.info.branch) goliathGitHub.watch(plan.full, result.sha);
    return { sha: result.sha, deleted };
  },

  async planWorkflow(args, signal) {
    const full = goliathGitHub.repoName(args.repo);
    const info = await goliathGitHub.repo(full, signal);
    goliathGitHub.writable(info);
    const wanted = String(args.workflow || '').trim();
    if (!wanted) throw new Error('Name the workflow to run, by its name or file name.');
    const data = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/actions/workflows?per_page=100', { signal });
    const list = Array.isArray(data?.workflows) ? data.workflows : [];
    const lower = wanted.toLowerCase();
    const workflow = list.find((item) => String(item.id) === wanted || String(item.name).toLowerCase() === lower || String(item.path).toLowerCase().split('/').pop() === lower)
      || list.find((item) => String(item.name).toLowerCase().includes(lower));
    if (!workflow) throw new Error('No workflow named “' + wanted + '” in ' + full + '. Workflows: ' + (list.map((item) => item.name).join(', ') || 'none') + '.');
    const ref = goliathGitHub.cleanBranch(args.ref) || info.branch;
    const inputs = {};
    if (args.inputs && typeof args.inputs === 'object' && !Array.isArray(args.inputs)) {
      for (const [key, value] of Object.entries(args.inputs).slice(0, 10)) inputs[key] = String(value);
    }
    return {
      kind: 'workflow',
      full,
      info,
      id: workflow.id,
      name: String(workflow.name),
      ref,
      inputs,
      view: { title: 'Run “' + workflow.name + '” on ' + ref + ' in ' + full, text: String(workflow.path || ''), notes: Object.keys(inputs).length ? ['Inputs: ' + JSON.stringify(inputs)] : [], files: [] }
    };
  },

  async applyWorkflow(plan, signal) {
    try {
      await goliathGitHub.api(goliathGitHub.repoPath(plan.full) + '/actions/workflows/' + plan.id + '/dispatches', {
        signal,
        method: 'POST',
        body: { ref: plan.ref, inputs: plan.inputs }
      });
    } catch (error) {
      if (error.status === 422) throw new Error('“' + plan.name + '” cannot be started by hand. Its file needs a workflow_dispatch trigger. ' + (error.detail || ''));
      throw error;
    }
    return { ok: true };
  },

  /* ---------- Reads ---------- */

  async listRepos(args, signal) {
    const { saved, failed } = await goliathGitHub.refresh(signal);
    if (!saved) throw new Error('GitHub is not connected.');
    const lines = [];
    for (const account of saved.accounts) {
      lines.push((account.login || 'Account') + ':');
      if (!account.repos.length) lines.push('  (no repositories this token can change)');
      for (const repo of account.repos) {
        lines.push('  ' + repo.full_name + ' — ' + repo.branch + (repo.private ? ' · private' : '') + (repo.pushed ? ' · pushed ' + repo.pushed : '') + (repo.full_name === saved.repo ? ' · selected' : ''));
      }
    }
    const head = 'Repositories the connected accounts can change, newest push first. Selected in chat: ' + (saved.repo || 'none') + '.';
    return { text: head + '\n' + lines.join('\n') + (failed.length ? '\nCould not refresh: ' + failed.join(', ') + '.' : '') };
  },

  async selectRepo(args) {
    const wanted = String(args.repo ?? '').trim();
    if (!wanted) {
      await goliathGitHub.select('');
      return { text: 'No repository is selected now. Name one when you need it.', note: 'none' };
    }
    const found = goliathGitHub.match(wanted);
    const repo = found.repo || (found.options.length === 1 ? found.options[0] : null);
    if (!repo) {
      return {
        text: found.options.length
          ? '“' + wanted + '” could mean ' + found.options.map((item) => item.full_name).join(', ') + '. Ask the user which one.'
          : 'No connected repository matches “' + wanted + '”. Call github_list_repos to see them.',
        isError: true
      };
    }
    await goliathGitHub.select(repo.full_name);
    return { text: 'Selected ' + repo.full_name + ' (default branch ' + repo.branch + '). Goliath now works in it when no other repository is named.', note: repo.full_name };
  },

  async listFiles(args, signal) {
    const full = goliathGitHub.repoName(args.repo);
    const info = await goliathGitHub.repo(full, signal);
    const ref = String(args.ref || '').trim() || info.branch;
    const query = String(args.query || '').trim().toLowerCase();
    if (query) {
      const data = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/git/trees/' + encodeURIComponent(ref) + '?recursive=1', { signal, allow: [404, 409] });
      if (!data) throw new Error('There is no branch or commit “' + ref + '” in ' + full + ', or the repository is empty.');
      const terms = query.split(/\s+/).filter(Boolean);
      const hits = (data.tree || []).filter((item) => item.type === 'blob' && terms.every((term) => item.path.toLowerCase().includes(term)));
      const shown = hits.slice(0, 200).map((item) => item.path + (item.size != null ? ' (' + item.size + ' bytes)' : ''));
      return { text: shown.length ? hits.length + ' files in ' + full + ' at ' + ref + ' match “' + query + '”:\n' + shown.join('\n') + (hits.length > 200 ? '\n…' + (hits.length - 200) + ' more' : '') : 'No file paths in ' + full + ' at ' + ref + ' contain “' + query + '”.' };
    }
    const folder = args.path ? goliathGitHub.cleanPath(args.path) : '';
    if (args.path && !folder && !/^[./]*$/.test(String(args.path))) throw new Error('“' + args.path + '” is not a folder path inside the repository.');
    const data = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/contents' + (folder ? '/' + goliathGitHub.segments(folder) : '') + '?ref=' + encodeURIComponent(ref), { signal, allow: [404] });
    if (!data) return { text: 'There is no folder “' + (folder || '/') + '” in ' + full + ' at ' + ref + '.', isError: true };
    if (!Array.isArray(data)) return { text: (folder || '/') + ' is a file. Read it with github_read_file.' };
    const lines = data.map((item) => item.type === 'dir' ? item.path + '/' : item.path + (item.size != null ? ' (' + item.size + ' bytes)' : ''));
    return { text: full + ' at ' + ref + ', ' + (folder || 'root') + ':\n' + lines.join('\n') };
  },

  async readFile(args, signal) {
    const full = goliathGitHub.repoName(args.repo);
    const path = goliathGitHub.cleanPath(args.path);
    if (!path) throw new Error('Give a file path inside the repository.');
    const info = await goliathGitHub.repo(full, signal);
    const ref = String(args.ref || '').trim() || info.branch;
    const text = await goliathGitHub.fileText(full, path, ref, signal);
    if (text === null) return { text: 'There is no file ' + path + ' in ' + full + ' at ' + ref + '.', isError: true };
    const all = text.split('\n');
    if (all.length > 1 && all[all.length - 1] === '') all.pop();
    const first = Math.max(1, Math.floor(Number(args.start_line) || 1));
    const wantedLast = Math.floor(Number(args.end_line) || 0);
    let last = Math.min(all.length, wantedLast >= first ? wantedLast : first + 399);
    let body = all.slice(first - 1, last).join('\n');
    if (body.length > 16000) {
      const cut = body.slice(0, 16000);
      last = first + cut.split('\n').length - 2;
      body = all.slice(first - 1, last).join('\n');
    }
    if (first > all.length && all.length) return { text: path + ' has only ' + all.length + ' lines.', isError: true };
    const more = last < all.length ? '\n[continues: call github_read_file again with start_line ' + (last + 1) + ']' : '';
    return { text: path + ' in ' + full + ' at ' + ref + ' — lines ' + first + '–' + last + ' of ' + all.length + ':\n' + body + more };
  },

  async pulls(args, signal) {
    const full = goliathGitHub.repoName(args.repo);
    const number = Number(String(args.number ?? '').replace(/^#/, ''));
    if (Number.isInteger(number) && number > 0) {
      const pull = await goliathGitHub.pull(full, number, signal);
      const runs = await goliathGitHub.runs(full, pull.head.sha, signal).catch(() => []);
      const files = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/pulls/' + number + '/files?per_page=50', { signal }).catch(() => []);
      const state = pull.merged ? 'merged' : pull.state === 'open' ? (pull.draft ? 'open draft' : 'open') : 'closed';
      const mergeable = pull.mergeable === true ? 'can merge' : pull.mergeable === false ? 'has conflicts' : 'still being checked';
      const lines = [
        '#' + number + ' ' + pull.title + ' — ' + state + (pull.state === 'open' ? ', ' + mergeable : ''),
        pull.head.ref + ' → ' + pull.base.ref + ' · ' + (pull.changed_files || 0) + ' files · +' + (pull.additions || 0) + ' −' + (pull.deletions || 0) + ' · ' + pull.html_url
      ];
      if (pull.body) lines.push('Description: ' + String(pull.body).slice(0, 600));
      if (Array.isArray(files) && files.length) lines.push('Files:\n' + files.map((file) => file.filename + ' (' + file.status + ', +' + file.additions + ' −' + file.deletions + ')').join('\n'));
      lines.push(runs.length ? 'Checks:\n' + runs.map(goliathGitHub.runLine).join('\n') : 'Checks: none reported.');
      return { text: lines.join('\n') };
    }
    const state = ['open', 'closed', 'all'].includes(args.state) ? args.state : 'open';
    const list = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/pulls?per_page=20&sort=updated&direction=desc&state=' + state, { signal });
    if (!Array.isArray(list) || !list.length) return { text: 'No ' + (state === 'all' ? '' : state + ' ') + 'pull requests in ' + full + '.' };
    return { text: (state === 'all' ? 'Pull requests' : state[0].toUpperCase() + state.slice(1) + ' pull requests') + ' in ' + full + ':\n' + list.map((pull) => '#' + pull.number + ' ' + pull.title + ' — ' + pull.head.ref + ' → ' + pull.base.ref + (pull.merged_at ? ' · merged' : '') + (pull.draft ? ' · draft' : '') + ' · ' + pull.html_url).join('\n') };
  },

  async status(args, signal, progress) {
    const full = goliathGitHub.repoName(args.repo);
    const info = await goliathGitHub.repo(full, signal);
    let ref = String(args.ref ?? args.branch ?? '').trim() || info.branch;
    let pullNote = '';
    const asPull = /^#?(\d+)$/.exec(ref);
    if (asPull && !/^[0-9a-f]{7,40}$/i.test(ref)) {
      const pull = await goliathGitHub.pull(full, Number(asPull[1]), signal);
      ref = pull.merged && pull.merge_commit_sha ? pull.merge_commit_sha : pull.head.sha;
      pullNote = 'Pull request #' + asPull[1] + (pull.merged ? ' (merged)' : '') + '. ';
    }
    const commit = await goliathGitHub.commitSha(full, ref, signal);
    const wait = Math.max(0, Math.min(150, Number(args.wait_seconds) || 0));
    const started = Date.now();
    let runs = [];
    while (true) {
      runs = await goliathGitHub.runs(full, commit.sha, signal);
      const verdict = goliathGitHub.verdict(runs);
      const waited = (Date.now() - started) / 1000;
      if (!wait || waited >= wait || verdict === 'success' || verdict === 'failure' || (verdict === 'none' && waited >= 20)) break;
      progress?.(runs.length ? 'Waiting for ' + runs.filter((run) => run.status !== 'completed').map((run) => run.name).join(', ') + '…' : 'Waiting for workflows to start…');
      await goliathGitHub.sleep(6000, signal);
    }
    const verdict = goliathGitHub.verdict(runs);
    /* A publish being followed in the background hears the result now, not on its next check. */
    goliathGitHub.watched.get(full + '@' + commit.sha)?.update?.(runs);
    const lines = [pullNote + full + ' · ' + (ref === commit.sha ? '' : ref + ' at ') + goliathGitHub.short(commit.sha) + (commit.message ? ' “' + commit.message.slice(0, 100) + '”' : '')];
    if (runs.length) lines.push(...runs.map(goliathGitHub.runLine));
    else lines.push('No workflow runs for this commit' + (wait ? '.' : ' yet. They can take a few seconds to start.'));
    if (info.pages) {
      const site = await goliathGitHub.site(full, signal);
      if (site) lines.push('Live site: ' + site.url);
    }
    lines.push(verdict === 'success' ? 'Result: every workflow for this commit succeeded.'
      : verdict === 'failure' ? 'Result: something failed. Open the failed run to see why.'
        : verdict === 'running' ? 'Result: still running. Call github_status again with wait_seconds to follow it.'
          : 'Result: nothing ran for this commit.');
    return { text: lines.join('\n'), isError: verdict === 'failure' };
  },

  /* ---------- Publish tracking ---------- */

  /* Follows the workflows a commit on the default branch started, and reports to the activity log. */
  watch(full, sha, onUpdate) {
    const key = full + '@' + sha;
    if (goliathGitHub.watched.has(key)) {
      if (onUpdate) goliathGitHub.watched.get(key).listeners.add(onUpdate);
      return;
    }
    const entry = { listeners: new Set(onUpdate ? [onUpdate] : []), last: '' };
    goliathGitHub.watched.set(key, entry);
    const name = full.split('/')[1];
    const report = (state, text) => {
      if (entry.last === state + text) return;
      entry.last = state + text;
      for (const listener of entry.listeners) {
        try {
          listener({ state, text });
        } catch {
          /* A closed card is not a reason to stop. */
        }
      }
      if (state === 'running') goliathGitHub.onActivity?.('Publishing · ' + name, 'running');
      if (state === 'success') goliathGitHub.onActivity?.('Published · ' + name, 'complete');
      if (state === 'failure') goliathGitHub.onActivity?.('Publish failed · ' + name, 'error');
    };
    const started = Date.now();
    /* Reports what the runs say. Returns true once there is nothing left to wait for. */
    entry.update = (runs) => {
      if (goliathGitHub.watched.get(key) !== entry) return true;
      const verdict = goliathGitHub.verdict(runs);
      const elapsed = Date.now() - started;
      if (verdict === 'success') report('success', 'Published: ' + runs.map((run) => run.name).join(', ') + ' succeeded.');
      else if (verdict === 'failure') report('failure', 'Publishing failed: ' + runs.filter((run) => run.status === 'completed' && !['success', 'skipped', 'neutral'].includes(run.conclusion)).map((run) => run.name).join(', ') + '.');
      else if (verdict === 'running') report('running', 'Publishing: ' + runs.filter((run) => run.status !== 'completed').map((run) => run.name).join(', ') + ' running…');
      else if (elapsed > 45000) report('none', 'No workflow ran for this commit.');
      const settled = verdict === 'success' || verdict === 'failure' || (verdict === 'none' && elapsed > 45000);
      if (settled || elapsed > 20 * 60000) goliathGitHub.watched.delete(key);
      return settled;
    };
    const tick = async () => {
      if (goliathGitHub.watched.get(key) !== entry) return;
      if (Date.now() - started > 20 * 60000) {
        goliathGitHub.watched.delete(key);
        return;
      }
      let runs = null;
      try {
        runs = await goliathGitHub.runs(full, sha);
        entry.failures = 0;
      } catch {
        /* Offline or signed out: try a few more times, then stop following. */
        entry.failures = (entry.failures || 0) + 1;
        if (entry.failures >= 6) {
          goliathGitHub.watched.delete(key);
          return;
        }
      }
      if (runs && entry.update(runs)) return;
      if (goliathGitHub.watched.get(key) !== entry) return;
      setTimeout(tick, Date.now() - started < 60000 ? 5000 : 10000);
    };
    setTimeout(tick, 3000);
  },

  sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', stop);
        resolve();
      }, ms);
      function stop() {
        clearTimeout(timer);
        reject(signal.reason);
      }
      signal?.addEventListener('abort', stop, { once: true });
    });
  },

  /* ---------- Tools offered to the model ---------- */

  definitions: [
    {
      name: 'github_list_repos',
      label: 'GitHub › Repositories',
      description: 'List the repositories every connected GitHub account can change, newest first, with their default branches and which one is selected.',
      schema: { type: 'object', properties: {} },
      read: 'listRepos'
    },
    {
      name: 'github_select_repo',
      label: 'GitHub › Select repository',
      description: 'Switch the repository Goliath works in, shown on the repository chip under the command box. Use it when the user asks to switch to, use or work in a repository. Empty repo clears the choice.',
      schema: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'owner/name or just the name, as the user said it.' }
        },
        required: ['repo']
      },
      read: 'selectRepo'
    },
    {
      name: 'github_list_files',
      label: 'GitHub › Files',
      description: 'List a folder of a repository, or find files anywhere in it whose path contains query.',
      schema: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'owner/name. Defaults to the repository chosen in Settings.' },
          path: { type: 'string', description: 'Folder to list. Empty for the root.' },
          query: { type: 'string', description: 'Find files whose path contains these words, across the whole repository.' },
          ref: { type: 'string', description: 'Branch, tag or commit. Defaults to the default branch.' }
        }
      },
      read: 'listFiles'
    },
    {
      name: 'github_read_file',
      label: 'GitHub › Read file',
      description: 'Read a text file from a repository, 400 lines at a time. Read a file before you edit it.',
      schema: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'owner/name. Defaults to the repository chosen in Settings.' },
          path: { type: 'string', description: 'File path from the repository root.' },
          ref: { type: 'string', description: 'Branch, tag or commit. Defaults to the default branch.' },
          start_line: { type: 'integer', description: 'First line to read, from 1.' },
          end_line: { type: 'integer', description: 'Last line to read.' }
        },
        required: ['path']
      },
      read: 'readFile'
    },
    {
      name: 'github_commit',
      label: 'GitHub › Commit',
      description: 'Commit file changes to a branch. If the branch does not exist it is created from base. The user sees the diff and approves it first.',
      schema: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'owner/name. Defaults to the repository chosen in Settings.' },
          branch: { type: 'string', description: 'Branch to commit to. Use a new branch such as goliath/short-topic unless the user asked to commit straight to the default branch.' },
          base: { type: 'string', description: 'Branch a new branch starts from. Defaults to the default branch.' },
          message: { type: 'string', description: 'Commit message: what changed and why, in one line.' },
          files: {
            type: 'array',
            description: 'The files to change. Give each file exactly one of content, edits, or delete.',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string', description: 'File path from the repository root.' },
                content: { type: 'string', description: 'The complete new file. Use for new files and small files.' },
                edits: {
                  type: 'array',
                  description: 'Find-and-replace edits for an existing file. Each find must match the current file exactly once, spaces included.',
                  items: {
                    type: 'object',
                    properties: {
                      find: { type: 'string', description: 'Exact text now in the file, with enough lines to be unique.' },
                      replace: { type: 'string', description: 'Text to put in its place.' }
                    },
                    required: ['find', 'replace']
                  }
                },
                delete: { type: 'boolean', description: 'true to delete the file.' }
              },
              required: ['path']
            }
          }
        },
        required: ['message', 'files']
      },
      write: ['planCommit', 'applyCommit']
    },
    {
      name: 'github_open_pull_request',
      label: 'GitHub › Open pull request',
      description: 'Open a pull request from a branch with commits into the default branch (or base). The user approves it first.',
      schema: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'owner/name. Defaults to the repository chosen in Settings.' },
          head: { type: 'string', description: 'The branch with the changes.' },
          base: { type: 'string', description: 'Branch to merge into. Defaults to the default branch.' },
          title: { type: 'string', description: 'Short title saying what the change does.' },
          body: { type: 'string', description: 'What changed and why, for the reviewer.' }
        },
        required: ['head', 'title']
      },
      write: ['planPull', 'applyPull']
    },
    {
      name: 'github_pull_requests',
      label: 'GitHub › Pull requests',
      description: 'List pull requests, or with number show one: its state, whether it can merge, files and checks.',
      schema: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'owner/name. Defaults to the repository chosen in Settings.' },
          number: { type: 'integer', description: 'A pull request number to look at.' },
          state: { type: 'string', enum: ['open', 'closed', 'all'], description: 'Which pull requests to list. Defaults to open.' }
        }
      },
      read: 'pulls'
    },
    {
      name: 'github_merge',
      label: 'GitHub › Merge',
      description: 'Merge a pull request. Merging into the default branch publishes it. Use only when the user asks to merge or publish. The user approves it first.',
      schema: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'owner/name. Defaults to the repository chosen in Settings.' },
          number: { type: 'integer', description: 'The pull request number.' },
          method: { type: 'string', enum: ['merge', 'squash', 'rebase'], description: 'Defaults to merge.' },
          delete_branch: { type: 'boolean', description: 'Delete the branch after merging. Defaults to true.' }
        },
        required: ['number']
      },
      write: ['planMerge', 'applyMerge']
    },
    {
      name: 'github_status',
      label: 'GitHub › Publish status',
      description: 'Show the workflow runs (checks and deploys) for a branch, commit or pull request, and the live site. Set wait_seconds to wait for them to finish.',
      schema: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'owner/name. Defaults to the repository chosen in Settings.' },
          ref: { type: 'string', description: 'Branch, commit, or pull request number like #12. Defaults to the default branch.' },
          wait_seconds: { type: 'integer', description: 'Wait up to this many seconds (max 150) for running workflows to finish.' }
        }
      },
      read: 'status'
    },
    {
      name: 'github_run_workflow',
      label: 'GitHub › Run workflow',
      description: 'Start a GitHub Actions workflow that has a manual (workflow_dispatch) trigger, for example to redeploy. The user approves it first.',
      schema: {
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'owner/name. Defaults to the repository chosen in Settings.' },
          workflow: { type: 'string', description: 'Workflow name or file name, for example Deploy GitHub Pages or pages.yml.' },
          ref: { type: 'string', description: 'Branch to run it on. Defaults to the default branch.' },
          inputs: { type: 'object', description: 'Inputs the workflow defines, if any.' }
        },
        required: ['workflow']
      },
      write: ['planWorkflow', 'applyWorkflow']
    }
  ],

  /* The tools in the shape the chat loop uses. */
  tools() {
    if (!goliathGitHub.connected()) return [];
    return goliathGitHub.definitions.map((definition) => ({
      name: definition.name,
      label: definition.label,
      description: definition.description,
      schema: definition.schema,
      github: definition,
      write: Boolean(definition.write)
    }));
  },

  /* What the model is told when it has the tools, or the fallback block when it cannot use tools. */
  note(withTools, files) {
    const saved = goliathGitHub.read();
    if (!saved) return '';
    const chosen = saved.repo ? saved.repo + (saved.branch ? ' (default branch ' + saved.branch + ')' : '') : '';
    if (withTools) {
      const accounts = saved.logins.length > 1 ? 'GitHub accounts ' + saved.logins.join(' and ') + ' are connected. ' : 'GitHub is connected as ' + (saved.login || 'the user') + '. ';
      return accounts + (chosen
        ? 'The repository selected in chat is ' + chosen + '; use it when the user names none. '
        : 'No repository is selected in chat; when the user does not name one, ask which, or call github_list_repos. ')
        + 'If the user asks to switch or work in another repository, call github_select_repo. '
        + 'You can work on any of their repositories with the github_* tools. To change code: find and read the files first, then call github_commit on a new branch named goliath/<short-topic> (it is created for you), then github_open_pull_request. '
        + 'For an existing file, prefer edits (exact find and replace) over rewriting the whole file. '
        + 'Merge with github_merge only when the user asks to merge, ship or publish; merging into the default branch publishes it. After a merge, call github_status with wait_seconds 90 to confirm the deploy. '
        + 'The app shows the user each change and asks them, so call the tool instead of asking for permission in words. Give the pull request or commit link in your answer.';
    }
    if (!saved.repo || !saved.branch) return '';
    return goliathGitHub.editNote(saved, files);
  },

  /* The edit-block instructions, with whatever of the repository fits: its file list and the files the user means. */
  editNote(saved, files) {
    const head = 'The user connected GitHub repository ' + saved.repo + ' on branch ' + saved.branch + '.';
    const rules = ' When they ask you to create or change files in that repository, end your reply with one fenced block tagged goliath-edit containing JSON only, like '
      + '{"message":"why this change","files":[{"path":"game.js","edits":[{"find":"exact text now in the file","replace":"new text"}]},{"path":"notes.md","content":"the whole new file"}]}. '
      + 'Paths start at the repository root. For a file that already exists, use edits: each find is copied exactly from the file below, spaces included, with enough lines to match only once; everything else in the file stays as it is. '
      + 'Use content (the whole file) only for a new file. Do not add that block for a question.';
    if (!files || !files.paths) {
      const root = saved.files && saved.files.length ? ' Root entries: ' + saved.files.join(', ') + '.' : '';
      return head + root + rules;
    }
    const list = ' Its files: ' + files.paths.join(', ') + (files.more ? ', and ' + files.more + ' more.' : '.');
    const shown = files.read.length
      ? '\n\nThe current text of the files that matter for this request follows. Base every edit on it.\n' + files.read.map((file) => '\n=== ' + file.path + (file.cut ? ' (first ' + file.text.length + ' of ' + file.size + ' characters)' : '') + ' ===\n' + file.text).join('\n')
      : '';
    const missing = ' If the file you need to change is not shown in full below, do not guess its contents: name the file and ask the user to repeat the request with that file name, and it will be loaded.';
    return head + list + rules + missing + shown;
  },

  /* Text-like files, by extension. Images, fonts and archives are never read into a prompt. */
  textFile(path) {
    return !/\.(png|jpe?g|gif|webp|ico|bmp|svgz|mp3|wav|ogg|m4a|mp4|webm|mov|zip|gz|tgz|jar|apk|aab|so|dll|exe|bin|wasm|pdf|ttf|otf|woff2?|eot|keystore|jks|gguf|lock)$/i.test(path);
  },

  /* Reads blobs by sha, so an unchanged file is fetched once per session. */
  blobs: new Map(),

  /*
    What a model without tools needs to edit the chosen repository: every file path, and the text of the
    files the latest request names (or, failing that, the main ones), within budget characters.
  */
  async editContext(messages, budget, signal) {
    const saved = goliathGitHub.read();
    if (!saved || !saved.repo || !saved.branch) return null;
    const full = saved.repo;
    const data = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/git/trees/' + encodeURIComponent(saved.branch) + '?recursive=1', { signal, allow: [404, 409] });
    if (!data || !Array.isArray(data.tree)) return null;
    const blobs = data.tree.filter((item) => item && item.type === 'blob' && typeof item.path === 'string');
    const paths = [];
    let listed = 0;
    for (const item of blobs) {
      if (listed + item.path.length > Math.max(2000, budget / 5)) break;
      paths.push(item.path);
      listed += item.path.length + 2;
    }
    const asked = messages.filter((message) => message && message.role === 'user').slice(-2).map((message) => typeof message.content === 'string' ? message.content : Array.isArray(message.content) ? message.content.map((part) => part?.text || '').join(' ') : '').join('\n').toLowerCase();
    const candidates = blobs.filter((item) => goliathGitHub.textFile(item.path) && item.size < 400000);
    const named = candidates.filter((item) => {
      const path = item.path.toLowerCase();
      const base = path.split('/').pop();
      return asked.includes(path) || (base.length > 3 && new RegExp('(^|[^a-z0-9_.-])' + base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z0-9_-])').test(asked));
    });
    /* Without a named file: the page and its scripts and styles first, smallest first, then docs. */
    const rank = (path) => {
      const base = path.split('/').pop().toLowerCase();
      if (base === 'index.html') return 0;
      if (/\.(m?js|ts|jsx|tsx|css|html?)$/.test(base) && !/\.min\./.test(base) && !/(^|\/)(node_modules|dist|vendor|build)\//.test(path)) return 1;
      if (/\.(py|java|kt|go|rs|c|cpp|h|cs|rb|php|swift|json|ya?ml|toml)$/.test(base)) return 2;
      if (/^readme/.test(base)) return 3;
      return 4;
    };
    const rest = candidates.filter((item) => !named.includes(item) && rank(item.path) < 4)
      .sort((a, b) => rank(a.path) - rank(b.path) || a.size - b.size);
    const order = named.length ? named : rest;
    const read = [];
    let left = budget - listed;
    for (const item of order) {
      if (left < 600 || read.length >= 12) break;
      let text = goliathGitHub.blobs.get(item.sha);
      if (text === undefined) {
        try {
          text = await goliathGitHub.fileText(full, item.path, saved.branch, signal);
        } catch (error) {
          if (signal?.aborted) throw signal.reason ?? error;
          text = null;
        }
        if (goliathGitHub.blobs.size > 200) goliathGitHub.blobs.clear();
        goliathGitHub.blobs.set(item.sha, text);
      }
      if (typeof text !== 'string') continue;
      /* A named file is cut to fit; an unnamed one that does not fit whole is left for the user to name. */
      if (text.length > left && !named.length) continue;
      const cut = text.length > left;
      const body = cut ? text.slice(0, left) : text;
      read.push({ path: item.path, text: body, cut, size: text.length });
      left -= body.length + item.path.length + 12;
    }
    return { paths, more: blobs.length - paths.length, read };
  },

  /* Runs one tool call. Reads run at once; a change is planned, shown, approved, then made. */
  async run(entry, args, signal, hooks = {}) {
    const definition = entry.github;
    const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    try {
      if (definition.read) return await goliathGitHub[definition.read](input, signal, hooks.progress);
      const [planName, applyName] = definition.write;
      const plan = await goliathGitHub[planName](input, signal);
      if (plan.done) return { text: plan.done.text, note: plan.done.note };
      if (goliathGitHub.ask()) {
        const allowed = hooks.approve ? await hooks.approve({ label: entry.label, args: input, view: plan.view, allowAlways: false }) : false;
        if (signal?.aborted) throw signal.reason ?? new DOMException('Stopped', 'AbortError');
        if (!allowed) return { text: 'The user declined this change. Do not try it again; ask what they want instead.', isError: true, declined: true };
      }
      hooks.progress?.('Running ' + entry.label + '…');
      const done = await goliathGitHub[applyName](plan, signal);
      return goliathGitHub.describe(plan, done);
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      return { text: error?.message || 'The GitHub request failed.', isError: true };
    }
  },

  describe(plan, done) {
    if (plan.kind === 'commit') {
      const files = plan.changes.map((change) => change.path + (change.action === 'delete' ? ' (deleted)' : change.action === 'add' ? ' (new)' : '')).join(', ');
      const next = plan.direct
        ? 'This is on ' + plan.branch + ', the default branch, so it is publishing now. Call github_status with wait_seconds 90 to confirm.'
        : 'Next: open a pull request from ' + plan.branch + ' with github_open_pull_request, unless one is already open for it.';
      return { text: 'Committed ' + goliathGitHub.short(done.sha) + ' to ' + plan.branch + ' in ' + plan.full + (plan.create ? ' (new branch from ' + plan.from + ')' : '') + ': ' + files + '. ' + done.url + '\n' + next, note: '[' + goliathGitHub.short(done.sha) + '](' + done.url + ')' };
    }
    if (plan.kind === 'pull') {
      return { text: 'Opened pull request #' + done.number + ': ' + done.url + '\nIt is not merged. Merge it with github_merge when the user asks to merge or publish.', note: '[#' + done.number + '](' + done.url + ')' };
    }
    if (plan.kind === 'merge') {
      const publish = plan.base === plan.info.branch ? ' It is on ' + plan.base + ' now, so it is publishing. Call github_status with wait_seconds 90 to confirm the deploy.' : '';
      return { text: 'Merged pull request #' + plan.number + ' into ' + plan.base + ' as ' + goliathGitHub.short(done.sha) + (done.deleted ? '; deleted ' + plan.head : '') + '.' + publish, note: '[#' + plan.number + '](' + plan.url + ') merged' };
    }
    return { text: 'Started “' + plan.name + '” on ' + plan.ref + ' in ' + plan.full + '. Call github_status with wait_seconds to follow it.', note: plan.name };
  },

  /* ---------- Connecting ---------- */

  async connect(token) {
    const user = await goliathGitHub.api('/user', { token, raw: true });
    let data;
    try {
      data = JSON.parse(user.text);
    } catch {
      data = null;
    }
    if (!data || typeof data.login !== 'string' || !data.login) throw new Error('GitHub returned an unexpected account.');
    const scopes = user.headers.get('x-oauth-scopes') || '';
    const repos = await goliathGitHub.accountRepos(token);
    if (!repos.length) throw new Error('The token for ' + data.login + ' cannot change any repository. On GitHub, give it access to your repositories with Contents set to Read and write.');
    const current = goliathGitHub.read();
    const account = { token, login: data.login, scopes, repos };
    const others = (current?.accounts || []).filter((item) => item.login.toLowerCase() !== data.login.toLowerCase());
    const replaced = Boolean(current && others.length < current.accounts.length);
    const accounts = replaced
      ? current.accounts.map((item) => item.login.toLowerCase() === data.login.toLowerCase() ? account : item)
      : others.concat(account);
    const keep = current?.repo && accounts.some((item) => item.repos.some((repo) => repo.full_name === current.repo));
    const chosen = keep ? null : repos[0];
    goliathGitHub.write({
      accounts,
      repo: keep ? current.repo : chosen.full_name,
      branch: keep ? current.branch : chosen.branch,
      files: keep ? current.files : []
    });
    if (chosen) await goliathGitHub.select(chosen.full_name);
    return { account, saved: goliathGitHub.read(), replaced };
  },

  /* Classic tokens list their scopes. Fine-grained tokens do not, so nothing can be checked up front. */
  missingScopes(scopes, token) {
    if (!scopes && /^github_pat_/.test(token || '')) return [];
    if (!scopes) return [];
    const list = scopes.split(',').map((scope) => scope.trim());
    const missing = [];
    if (!list.includes('repo') && !list.includes('public_repo')) missing.push('repo');
    if (!list.includes('workflow')) missing.push('workflow');
    return missing;
  },

  async rootFiles(token, full, branch) {
    try {
      const data = await goliathGitHub.api(goliathGitHub.repoPath(full) + '/contents?ref=' + encodeURIComponent(branch), { token });
      if (!Array.isArray(data)) return [];
      return data.filter((item) => item && typeof item.name === 'string').slice(0, 40).map((item) => item.type === 'dir' ? item.name + '/' : item.name);
    } catch {
      return [];
    }
  }
};
