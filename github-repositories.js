(() => {
  const panel = document.getElementById('github-repositories');
  if (!panel) return;
  const element = (id) => panel.querySelector('#' + id);
  const summaryNote = element('github-summary-note');
  const account = element('github-account');
  const status = element('github-status');
  const list = element('github-list');
  const refresh = element('github-refresh');
  const more = element('github-more');
  const disconnect = element('github-disconnect');
  const ownerInput = element('github-owner');
  const tokenInput = element('github-token');
  const defaultOwner = ownerInput.value;
  const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const clockFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const pageSize = 10;
  let session;
  let publicOwner = defaultOwner;

  function make(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function gitHubLink(text, path) {
    const link = make('a', text);
    link.href = 'https://github.com/' + path;
    return link;
  }

  function dateLabel(value, prefix = '') {
    const date = new Date(value);
    if (!value || Number.isNaN(date.valueOf())) return;
    const time = make('time', prefix + dateFormat.format(date));
    time.dateTime = date.toISOString();
    return time;
  }

  async function get(path, current, { emptyOnConflict = false } = {}) {
    const headers = { Accept: 'application/vnd.github+json' };
    if (current.token) headers.Authorization = 'Bearer ' + current.token;
    const signal = AbortSignal.any([current.controller.signal, AbortSignal.timeout(15000)]);
    let response;
    try {
      response = await fetch('https://api.github.com' + path, {
        headers,
        signal,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store'
      });
    } catch {
      if (signal.aborted) throw signal.reason;
      throw new Error('Could not reach GitHub. Check your connection and retry.');
    }
    if (emptyOnConflict && response.status === 409) return { data: [] };
    if (response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) {
      const reset = Number(response.headers.get('x-ratelimit-reset'));
      const retry = reset > Date.now() / 1000 ? ' Retry after ' + clockFormat.format(reset * 1000) + '.' : ' Try again later.';
      throw new Error('GitHub’s request limit was reached.' + retry);
    }
    if (response.status === 401) throw new Error('GitHub rejected the token. Check that it is valid or return to public view.');
    if (response.status === 403) throw new Error('GitHub denied access. Check repository visibility or the token’s permissions.');
    if (response.status === 404) throw new Error('GitHub could not find this account or repository, or access is restricted.');
    if (!response.ok) throw new Error('GitHub returned HTTP ' + response.status + '. Try again later.');
    return { data: await response.json(), next: /rel="next"/.test(response.headers.get('link') || '') };
  }

  function renderCommits(data, path) {
    if (!Array.isArray(data)) throw new Error('GitHub returned an unexpected commit list.');
    if (!data.length) return make('p', 'No commits on this branch yet.', 'github-status');
    const commits = make('ol', '', 'repo-commits');
    for (const commit of data) {
      const sha = commit.sha;
      if (typeof sha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(sha)) continue;
      const row = make('li');
      const message = commit.commit?.message?.split('\n')[0].trim() || 'View commit';
      const metadata = make('small', sha.slice(0, 7));
      const date = dateLabel(commit.commit?.committer?.date ?? commit.commit?.author?.date);
      if (date) metadata.append(' · ', date);
      row.append(gitHubLink(message, path + '/commit/' + sha), metadata);
      commits.append(row);
    }
    return commits.childElementCount ? commits : make('p', 'No commits on this branch yet.', 'github-status');
  }

  function renderRepo(repo, path, current) {
    const card = make('details', '', 'github-repo');
    card.setAttribute('name', 'github-repository-updates');
    const summary = make('summary', '', 'repo-summary');
    const summaryText = make('span');
    const title = current.login && repo.owner.login !== current.login ? repo.full_name : repo.name;
    const metadata = make('small');
    const pushed = dateLabel(repo.pushed_at, 'Pushed ');
    if (repo.private) metadata.append('Private · ');
    metadata.append(pushed || 'No push date');
    summaryText.append(make('strong', title || repo.name), metadata);
    summary.append(summaryText);

    const content = make('div', '', 'repo-content');
    const toolbar = make('div', '', 'repo-toolbar');
    const branch = repo.default_branch || '';
    toolbar.append(make('span', branch ? branch + ' branch' : 'Default branch'), gitHubLink('Open on GitHub', path));
    const updates = make('div');
    content.append(toolbar, updates);
    card.append(summary, content);

    let busy = false;
    let loaded = false;
    card.addEventListener('toggle', async () => {
      if (!card.open || loaded || busy || current !== session) return;
      busy = true;
      const message = make('p', 'Loading commits…', 'github-status');
      message.setAttribute('role', 'status');
      updates.replaceChildren(message);
      const params = new URLSearchParams({ per_page: '5' });
      if (branch) params.set('sha', branch);
      try {
        const { data } = await get('/repos/' + path + '/commits?' + params, current, { emptyOnConflict: true });
        if (current !== session) return;
        updates.replaceChildren(renderCommits(data, path));
        loaded = true;
      } catch (error) {
        if (current !== session) return;
        message.textContent = error.name === 'TimeoutError'
          ? 'Loading commits timed out. Reopen this repository to retry.'
          : error.message + ' Reopen this repository to retry.';
        message.setAttribute('data-error', '');
      } finally {
        busy = false;
      }
    });
    card.dataset.repo = path;
    card.open = current.expanded.has(path);
    return card;
  }

  function report(message, error = false) {
    status.textContent = message;
    status.toggleAttribute('data-error', error);
  }

  async function loadPage(current) {
    if (current.loading) return;
    const keepFocus = document.activeElement === more;
    current.loading = true;
    refresh.disabled = more.disabled = true;
    report('Loading repositories…');
    try {
      if (current.token && !current.login) {
        const { data } = await get('/user', current);
        if (current !== session) return;
        if (!data.login) throw new Error('GitHub returned an unexpected account response.');
        current.login = data.login;
        account.textContent = current.login + ' · Connected';
      }
      const params = new URLSearchParams({
        sort: 'pushed',
        direction: 'desc',
        per_page: String(pageSize),
        page: String(current.page + 1)
      });
      const endpoint = current.login ? '/user/repos' : '/users/' + encodeURIComponent(current.owner) + '/repos';
      if (!current.login) params.set('type', 'owner');
      const { data, next } = await get(endpoint + '?' + params, current);
      if (current !== session) return;
      if (!Array.isArray(data)) throw new Error('GitHub returned an unexpected repository list.');
      const cards = [];
      for (const repo of data) {
        if (!repo.name || !repo.owner?.login) continue;
        const path = [repo.owner.login, repo.name].map(encodeURIComponent).join('/');
        if (current.seen.has(path)) continue;
        current.seen.add(path);
        cards.push(renderRepo(repo, path, current));
      }
      list.append(...cards);
      current.page++;
      more.hidden = !next;
      const count = current.seen.size;
      summaryNote.textContent = count + (count === 1 ? ' repository shown' : ' repositories shown');
      report(count ? '' : 'No repositories found.');
      if (keepFocus && cards.length) cards[0].querySelector('summary').focus();
    } catch (error) {
      if (current === session) {
        if (current.token && !current.login) account.textContent = 'GitHub connection unavailable';
        report(error.name === 'TimeoutError' ? 'Loading repositories timed out. Select Refresh to retry.' : error.message, true);
      }
    } finally {
      if (current === session) {
        current.loading = false;
        refresh.disabled = more.disabled = false;
      }
    }
  }

  function start(owner, token = '', { login = '', expanded = new Set() } = {}) {
    session?.controller.abort();
    session = { owner, token, login, expanded, controller: new AbortController(), page: 0, seen: new Set(), loading: false };
    list.replaceChildren();
    summaryNote.textContent = 'Recent updates';
    account.textContent = login ? login + ' · Connected' : token ? 'Connecting to GitHub…' : owner + ' · Public';
    disconnect.hidden = !token;
    more.hidden = true;
    loadPage(session);
  }

  panel.addEventListener('toggle', () => {
    if (panel.open && !session) start(publicOwner);
  });
  refresh.addEventListener('click', () => {
    const expanded = new Set([...list.querySelectorAll('.github-repo[open]')].map((card) => card.dataset.repo));
    start(session.owner, session.token, { login: session.login, expanded });
  });
  more.addEventListener('click', () => loadPage(session));
  element('github-form').addEventListener('submit', (event) => {
    event.preventDefault();
    publicOwner = ownerInput.value.trim();
    const token = tokenInput.value.trim();
    tokenInput.value = '';
    start(publicOwner, token);
  });
  disconnect.addEventListener('click', () => {
    tokenInput.value = '';
    start(publicOwner);
    ownerInput.focus();
  });
})();
