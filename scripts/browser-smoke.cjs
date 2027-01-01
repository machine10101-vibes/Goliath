// Optional integration check. Run with Playwright and Chromium available, from the repo root.
// Local fixtures only. No provider, GitHub or device credentials are needed.
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

async function signIn(page, url = pathToFileURL('index.html').href) {
  const user = { id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', email: 'smoke@example.invalid' };
  const rows = new Map();
  await page.route('https://*.supabase.co/**', route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const reply = json => route.fulfill({ json, headers: { 'Access-Control-Allow-Origin': '*' } });
    if (path === '/auth/v1/token') return reply({ user, access_token: 'fixture', refresh_token: 'fixture', expires_in: 3600 });
    if (path === '/auth/v1/user') return reply(user);
    if (req.method() !== 'GET') rows.set(path, { ...req.postDataJSON(), revision: String(Date.now()) });
    return reply(rows.has(path) ? [rows.get(path)] : []);
  });
  await page.goto(url);
  await page.fill('#account-email', user.email);
  await page.fill('#account-password', 'smoke-password');
  await page.click('#account-submit');
  await page.waitForSelector('#app');
}

async function checkLegacyUpgrade(browser) {
  const assets = 'https://appassets.androidplatform.net/www/';
  const site = 'https://machine10101-vibes.github.io/Goliath/';
  const page = await browser.newPage({ userAgent: 'GoliathApp/14', viewport: { width: 360, height: 760 } });
  await page.addInitScript(() => { window.GoliathNative = {}; });
  await page.route(assets + '**', route => {
    const file = new URL(route.request().url()).pathname.slice('/www/'.length);
    return /^[\w.-]+$/.test(file) ? route.fulfill({ path: file }) : route.abort();
  });
  const requests = [];
  await page.route(site + '**', route => {
    const url = route.request().url();
    if (url === site + 'version.json') return route.fulfill({
      json: { versionCode: 16, versionName: '1.4.10' }, headers: { 'Access-Control-Allow-Origin': '*' }
    });
    if (url.includes('.apk')) requests.push(url);
    return route.fulfill({ status: 204 });
  });
  const started = page.waitForRequest(site + 'goliath.apk?v=16');
  await signIn(page, assets + 'index.html');
  await page.waitForSelector('#app-update-link[hidden]', {state:'attached', timeout:5000});
  await started;
  assert.deepEqual(requests, [site + 'goliath.apk?v=16']);
  assert.equal(await page.textContent('#apk-installed'), '1.4.8');
  await page.evaluate(() => window.goliathApplyStatus({phase: 'update', detail: 'Downloading App update…', percent: 42}));
  assert.match(await page.textContent('[data-update-label]'), /42%/);
  await page.reload();
  await page.waitForSelector('#app-update-link');
  assert.equal(requests.length, 1);
  await page.evaluate(() => window.goliathApplyStatus({phase: 'error', title: 'App update', detail: 'Download failed.'}));
  await page.evaluate(() => document.getElementById('settings').close());
  await Promise.all([page.waitForRequest(site + 'goliath.apk?v=16'), page.click('#app-update-link')]);
  assert.deepEqual(requests, Array(2).fill(site + 'goliath.apk?v=16'));
  await page.evaluate(() => window.goliathApplyStatus({phase: 'idle', detail: 'Confirm the install prompt to update Goliath.'}));
  assert.match(await page.textContent('[data-update-label]'), /Confirm the install/);
  await page.close();
  console.log('Legacy Android handoff, progress, reload protection and retry passed.');
}

async function checkAndroidUpdates(browser) {
  const site = 'https://machine10101-vibes.github.io/Goliath/';
  const page = await browser.newPage({ userAgent: 'GoliathApp/13' });
  let code = 13;
  await page.route(site + '**', route => {
    if (!route.request().url().endsWith('/version.json') || !code) return route.abort();
    return route.fulfill({ json: { versionCode: code, versionName: 'fixture' },
      headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await signIn(page);
  // A new dashboard may ship before the matching release file.
  await page.waitForSelector('#download-apk[href$="?v=13"]', { state: 'attached' });
  assert.equal(await page.isVisible('#app-update'), false);
  code = 14;
  await page.reload();
  await page.waitForSelector('#app-update');
  for (const link of ['#app-update-link', '#download-apk']) {
    assert.equal(await page.getAttribute(link, 'href'), site + 'goliath.apk?v=14');
  }
  code = 0;
  await page.reload();
  await page.waitForSelector('#app');
  await page.evaluate(() => androidRelease);
  assert.equal(await page.isVisible('#app-update'), false);
  await page.close();
  const auto = await browser.newPage({ userAgent: 'GoliathApp/15' });
  await auto.route(site + '**', route => route.fulfill({
    json: { versionCode: 16, versionName: 'future' }, headers: { 'Access-Control-Allow-Origin': '*' }
  }));
  await signIn(auto);
  await auto.waitForSelector('#download-apk[href$="?v=16"]', { state: 'attached' });
  assert.equal(await auto.isVisible('#app-update'), false);
  assert.equal(await auto.textContent('#download-apk'), 'Check for updates');
  assert.match(await auto.textContent('#apps-current'), /automatically/);
  assert.equal(await auto.textContent('#apk-installed'), '1.4.9');
  assert.equal(await auto.textContent('#apk-state'), 'New version available');
  await auto.evaluate(() => window.goliathApplyStatus({phase: 'update', percent: 42, detail: 'Downloading'}));
  assert.match(await auto.textContent('#apk-state'), /42%/);
  await auto.close();
  const current = await browser.newPage({ userAgent: 'GoliathApp/16 GoliathVersion/1.4.10', viewport: { width: 320, height: 568 } });
  await current.route(site + '**', route => route.fulfill({
    json: { versionCode: 16, versionName: '1.4.10' }, headers: { 'Access-Control-Allow-Origin': '*' }
  }));
  await signIn(current);
  await current.evaluate(() => openSettings('settings-apps'));
  await current.waitForSelector('#apk-state[data-state=current]');
  assert.equal(await current.textContent('#apk-installed'), '1.4.10');
  assert.equal(await current.textContent('#apk-state'), 'Up to date');
  assert(await current.locator('#settings-apps').evaluate(node => node.scrollWidth <= node.clientWidth));
  await current.close();
  const simple = await browser.newPage({ userAgent: 'GoliathApp/18 GoliathVersion/1.4.12', viewport: { width: 320, height: 568 } });
  await simple.route(site + '**', route => route.fulfill({
    json: { versionCode: 19, versionName: '1.4.13' }, headers: { 'Access-Control-Allow-Origin': '*' }
  }));
  await signIn(simple);
  await simple.evaluate(() => openSettings('settings-apps'));
  await simple.waitForSelector('#apk-status #download-apk');
  const step = (apkState, apkPercent = -1) => simple.evaluate(status => window.goliathApplyStatus(status),
    {phase: 'idle', detail: '', apkState, apkPercent});
  await step('downloading', 62);
  assert(await simple.isHidden('#download-apk'));
  assert.equal(await simple.getAttribute('#apk-meter', 'value'), '62');
  assert.match(await simple.textContent('#apk-state'), /62%/);
  await step('verifying');
  assert(await simple.isHidden('#apk-meter'));
  await step('permission');
  assert.equal(await simple.textContent('#download-apk'), 'Allow installs');
  assert(await simple.locator('#settings-apps').evaluate(node => node.scrollWidth <= node.clientWidth));
  await simple.keyboard.press('Escape');
  assert.equal(await simple.textContent('#app-update-link'), 'Allow installs');
  await step('ready');
  assert(await simple.isVisible('#app-update-link'));
  assert.equal(await simple.textContent('#app-update-link'), 'Install');
  assert(await simple.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await step('retry');
  assert(await simple.isHidden('#app-update'));
  assert.equal(await simple.textContent('#download-apk'), 'Retry');
  await step('current');
  assert.equal(await simple.textContent('#download-apk'), 'Check for updates');
  await simple.close();
  console.log('Android automatic update UI, legacy mirror and offline checks passed.');
}

async function check(browser, width, height) {
  const page = await browser.newPage({
    viewport: { width, height }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: 'reduce'
  });
  const errors = [];
  const requests = [];
  let hold = false;
  let releaseScan;
  const scanGate = new Promise((resolve) => { releaseScan = resolve; });
  let releaseReply;
  const replyGate = new Promise((resolve) => { releaseReply = resolve; });
  page.setDefaultTimeout(4000);
  page.on('pageerror', (error) => { errors.push(error.message); console.error(error); });
  await page.route(/^https?:/, async (route) => {
    const url = new URL(route.request().url());
    if (url.port === '11434' && url.pathname === '/api/tags') {
      if (hold) await scanGate;
      return route.fulfill({ json: { models: [{ name: 'test-llm:7b' }] } });
    }
    if (url.port === '11434' && url.pathname === '/api/show') {
      return route.fulfill({ json: { capabilities: ['tools'] } });
    }
    if (url.port === '11434' && url.pathname === '/api/chat') {
      const data = route.request().postDataJSON();
      requests.push(data);
      const prompt = data.messages.at(-1).content;
      if (prompt === 'wait') await replyGate;
      const answer = prompt === 'long' ? 'A long message.\n\n'.repeat(140) : '## Result\n\nThe fixture responded.\n\n- One\n- Two\n\n```js\nreturn true;\n```';
      return route.fulfill({
        contentType: 'application/x-ndjson',
        body: JSON.stringify({ message: { role: 'assistant', content: answer }, done: true, eval_count: 25 }) + '\n'
      });
    }
    return route.abort();
  });
  const click = (selector) => page.locator(selector).click();
  const text = (selector) => page.locator(selector).textContent();
  const fill = (selector, value) => page.fill(selector, value);
  const esc = () => page.keyboard.press('Escape');
  const send = async (value) => {
    await fill('#prompt', value);
    await click('#run');
    await page.waitForSelector('#feedback[data-state=complete]', { state: 'attached' });
    await page.waitForSelector('.turn:last-child[data-role=assistant][data-status=complete]');
    assert.equal(await page.inputValue('#prompt'), '');
  };
  const snapshot = async (name) => {
    if (process.env.GOLIATH_SHOTS) await page.screenshot({ path: process.env.GOLIATH_SHOTS + '/' + name + width + '.png' });
  };
  const fits = async () => {
    const layout = await page.evaluate(() => {
      const items = [...document.querySelectorAll('.top, .composer-row, .dock, .quick, .settings-body, .sheet-body, footer, #thread')];
      return items.filter((item) => item.clientWidth && (item.scrollWidth > item.clientWidth + 2 ||
        item.getBoundingClientRect().bottom > innerHeight + 1 && item.id !== 'thread')).map((item) => item.className);
    });
    assert.deepEqual(layout, [], 'Unexpected overflow in ' + layout.join(', ') + ' at ' + width);
  };

  await signIn(page);
  await fits();
  if (await page.isVisible('#speak-toggle[aria-pressed=true]')) await click('#speak-toggle');
  await click('#quick button:first-child');
  assert.match(await page.inputValue('#prompt'), /implementation/);
  await click('#command-manage');
  await snapshot('connect');
  for (const key of await page.locator('#settings-select option').evaluateAll((options) => options.map((option) => option.value))) {
    if (width <= 760) await page.selectOption('#settings-select', key);
    else await click('#settings-nav [data-page="' + key + '"]');
    assert(await page.isVisible('#' + key));
    await fits();
  }
  await esc();
  await page.keyboard.press('Control+k');
  await fill('#command-search', 'connect github');
  await page.keyboard.press('Enter');
  assert(await page.isVisible('#github-token'));
  await esc();
  hold = true;
  await fill('#prompt', 'no stale prompt');
  await click('#run');
  await click('#stop');
  releaseScan();
  await page.waitForSelector('#run');
  assert.equal(await text('#command-target'), 'Select model');
  assert.equal(requests.length, 0);
  hold = false;
  await click('#command-manage');
  await click('#discover-models');
  await page.waitForSelector('#settings', { state: 'hidden' });
  assert.match(await text('#command-target'), /test-llm/i);
  await send('temporary question');
  assert.match(await text('#thread'), /fixture responded/);
  assert.equal(await page.evaluate(() => localStorage.getItem(profileKey('goliath.records.v1')).includes('temporary question')), false);
  await snapshot('reply');
  await fits();

  await click('#save-chat');
  await fill('#project-name', 'Alpha');
  await fill('#project-instructions', 'Be concise.');
  await snapshot('projects');
  await fits();
  await esc();
  await fill('#prompt', 'alpha draft');
  await click('#mode-project');
  await click('#mode-chat');
  assert.equal(await page.inputValue('#prompt'), '');
  await fill('#prompt', 'temporary draft');
  await click('#mode-project');
  await fill('#project-search', 'fixture responded');
  await click('#project-results button');
  assert.equal(await page.inputValue('#prompt'), 'alpha draft');
  await send('follow up');
  assert.equal(requests.at(-1).messages[0].content, 'Be concise.');
  assert.equal(requests.at(-1).messages.length, 4);
  await click('#project-chip');
  await click('#thread-branch');
  await send('long');
  await page.locator('#console-body').evaluate((node) => { node.scrollTop = 0; });
  await click('#jump-latest');
  await page.waitForSelector('#jump-latest', { state: 'hidden' });
  await fill('#prompt', 'wait');
  await click('#run');
  await page.waitForSelector('[data-streaming]');
  await click('#open-activity');
  await esc();
  assert(await page.isVisible('#stop'), 'Closing a dialog should not stop a generation.');
  await click('#stop');
  releaseReply();
  await page.waitForSelector('#feedback[data-state=stopped]');
  await page.reload();
  await page.waitForSelector('#app');
  assert.equal(await text('#project-chip-name'), 'Alpha');
  assert.match(await text('#thread'), /follow up/);
  assert.equal(await page.locator('#thread-id option').count(), 2);
  await click('#workspace-jump');
  await fill('#prompt', 'Unfinished example');
  await click('[data-filter="drafts"]');
  assert.match(await text('#work-projects details button[aria-current] small'), /Unfinished example/);
  assert(await page.isHidden('#work-prompts'));
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await click('[data-filter="activity"]');
  assert(await page.isHidden('#work-projects'));
  await click('[data-filter="all"]');
  await fill('#workspace-search', 'follow up');
  assert.match(await text('#work-projects details button[aria-current] small'), /follow up/i);
  assert.equal(await text('#work-projects button[aria-current] small mark'), 'follow up');
  await click('#work-projects button[aria-current]');
  assert.match(await text('#thread .search-hit'), /follow up/);
  assert.equal(await page.inputValue('#prompt'), 'Unfinished example');
  await fill('#prompt', '');
  await click('#workspace-jump');
  await fill('#workspace-search', 'missing-workspace-item');
  assert.match(await text('#workspace-status'), /Nothing found/);
  await esc();
  assert.equal(await page.inputValue('#workspace-search'), '');
  assert.equal(await page.locator('#work-prompts').evaluate(node => node.open), false);
  await click('#workspace-back');
  await page.selectOption('#agent-pick', '__manage');
  await click('#agent-templates button:first-child');
  assert.equal(await page.inputValue('#agent-name'), 'Planner');
  assert.equal(await page.inputValue('#agent-tools'), 'none');
  await click('#agent-save');
  await esc();
  await send('make a plan');
  assert.match(requests.at(-1).messages[0].content, /You are Planner/);
  assert.deepEqual(requests.at(-1).tools.map((tool) => tool.function.name), ['update_plan']);
  await fits();
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Dashboard checks passed at ' + width + '×' + height);
}

// A model with a saved key asks for one tool twice, then another tool.
// Approval for one tool must expire before the next command.
async function checkApprovals(browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 710 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  const calls = [];
  const turns = ['read', 'read', 'write', null, 'read', null];
  await page.addInitScript(() => {
    localStorage.setItem('goliath.user.aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa.goliath.cloud', JSON.stringify({
      keys: { openai: 'fixture' }, models: { openai: ['test-model'] },
      active: { provider: 'openai', id: 'test-model' }
    }));
    localStorage.setItem('goliath.user.aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa.goliath.mcp', JSON.stringify([{ id: 'n', url: 'https://notes.example/mcp', name: 'Notes' }]));
  });
  await page.route(/^https?:/, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'notes.example') {
      const { method, id, params } = route.request().postDataJSON();
      if (method === 'notifications/initialized') return route.fulfill({ status: 202 });
      if (method === 'tools/call') calls.push(params.name);
      const result = method === 'initialize' ? { capabilities: { tools: {} } }
        : method === 'tools/list' ? { tools: [{ name: 'read' }, { name: 'write' }] }
        : { content: [{ type: 'text', text: 'example' }] };
      return route.fulfill({ json: { jsonrpc: '2.0', id, result } });
    }
    if (url.hostname === 'api.openai.com') {
      if (url.pathname.endsWith('/models')) return route.fulfill({ json: { data: [{ id: 'test-model' }] } });
      const name = turns.shift();
      const delta = name ? { tool_calls: [{
        index: 0, id: 'call_' + turns.length, function: { name: 'Notes__' + name, arguments: JSON.stringify({ text: 'X'.repeat(900) + ' end' }) }
      }] } : { content: 'Done.' };
      const chunk = { choices: [{ delta, finish_reason: name ? 'tool_calls' : 'stop' }] };
      return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n' });
    }
    return route.abort();
  });
  await signIn(page);
  const card = page.locator('.tool-approval');
  await page.fill('#prompt', 'First');
  await page.click('#run');
  assert.match(await card.locator('pre').textContent(), / end/);
  await card.getByText('Allow this tool for this run').click();
  await card.getByText(/Notes › write/).waitFor();
  await card.getByText('Deny').click();
  await page.waitForSelector('#run');
  await page.fill('#prompt', 'Second');
  await page.click('#run');
  await card.getByText(/Notes › read/).waitFor();
  await card.getByText('Deny').click();
  await page.waitForSelector('#run');
  assert.deepEqual(calls, ['read', 'read']);
  assert.equal(turns.length, 0);
  // A missing pinned key must not redirect a prompt to another connected provider.
  await page.evaluate(() => {
    localStorage.setItem('goliath.user.aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa.goliath.agents', JSON.stringify([{ id: 'one', name: 'Pinned', model: 'cloud:anthropic:fixture' }]));
    localStorage.setItem('goliath.user.aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa.goliath.agent', 'one');
  });
  await page.reload();
  await page.waitForSelector('#app');
  await page.fill('#prompt', 'Keep my draft');
  await page.click('#run');
  await page.waitForSelector('#pinned-model');
  assert.equal(await page.inputValue('#prompt'), 'Keep my draft');
  await page.close();
  console.log('Scoped approvals and missing model checks passed.');
}

// Exercise provider selection, retries and persistence together with a controllable endpoint.
async function checkRecovery(browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (error) => { errors.push(error.message); console.error(error); });
  page.setDefaultTimeout(5500);
  const sent = [];
  let delayRefresh = false;
  let interrupted = false;
  await page.route(/^https?:/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname !== 'api.openai.com') return route.abort();
    if (url.pathname.endsWith('/models')) {
      if (delayRefresh) await new Promise((resolve) => setTimeout(resolve, 500));
      return route.fulfill({ json: { data: Array.from({ length: 50 }, (_, i) => ({ id: 'gpt-test-' + i })) } });
    }
    const body = request.postDataJSON();
    sent.push({ ...body, key: request.headers().authorization });
    if (interrupted) {
      const chunk = { choices: [{ delta: { content: 'Only half a reply' } }] };
      return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify(chunk) + '\n' });
    }
    return route.fulfill({ json: { choices: [{ message: { content: 'Answer ' + sent.length }, finish_reason: 'stop' }] } });
  });
  const click = (selector) => page.locator(selector).click();
  const draft = () => page.inputValue('#prompt');
  const snapshot = async (name) => {
    if (process.env.GOLIATH_SHOTS) await page.screenshot({ path: process.env.GOLIATH_SHOTS + '/' + name + '390.png' });
  };
  async function connect(key) {
    await click('#command-manage');
    await click('#add-cloud-key');
    await page.selectOption('#cloud-provider', 'openai');
    await page.fill('#cloud-key', key);
    await click('#cloud-form button');
    await page.waitForFunction(() => document.getElementById('cloud-key').value === '');
    await click('#choose-cloud');
  }
  async function send(text) {
    await page.fill('#prompt', text);
    await click('#run');
    await page.waitForSelector('#run');
  }
  const regenerate = async () => {
    await page.locator('.turn:last-child').getByText('Regenerate', { exact: true }).click();
    await page.waitForSelector('#run');
  };
  await signIn(page);
  await page.fill('#prompt', 'Check for regressions.');
  await click('#open-prompts');
  await click('#prompt-from-draft');
  await page.fill('#prompt-name', 'Review');
  await click('#prompt-save');
  await snapshot('templates');
  await click('#saved-prompts [data-close]');
  await page.reload();
  await page.waitForSelector('#app');
  await page.fill('#prompt', 'File A');
  await click('#open-prompts');
  await page.fill('#prompt-search', 'regressions');
  await click('#prompt-results button:first-child');
  assert.equal(await draft(), 'Check for regressions.\n\nFile A');
  await connect('fixture-one');
  await snapshot('models');
  await page.fill('#model-search', 'openai 48');
  await page.keyboard.press('Enter');
  assert.equal(await page.textContent('#command-target'), 'gpt-test-48');
  assert.equal(sent.length, 0);
  await click('#run');
  await page.waitForSelector('#run');
  assert.equal(sent[0].key, 'Bearer fixture-one');
  await click('#save-chat');
  await page.keyboard.press('Escape');
  await connect('fixture-two');
  await page.keyboard.press('Escape');
  await regenerate();
  assert.equal(sent[1].key, 'Bearer fixture-two');
  assert.equal(sent[1].model, 'gpt-test-48');
  await snapshot('versions');
  await click('[aria-label="Previous reply"]');
  await page.reload();
  await page.waitForSelector('#app');
  assert.match(await page.textContent('.turn:last-child'), /Answer 1/);
  await click('[aria-label="Next reply"]');
  assert.match(await page.textContent('.turn:last-child'), /Answer 2/);
  interrupted = true;
  await regenerate();
  assert.match(await page.textContent('.turn:last-child'), /Answer 2/);
  await send('Do not repeat');
  assert.equal(await page.getAttribute('.turn:last-child', 'data-status'), 'stopped');
  interrupted = false;
  await send('Different question');
  assert.deepEqual(sent.at(-1).messages.map((entry) => entry.content), ['Check for regressions.\n\nFile A', 'Answer 2', 'Different question']);
  await page.fill('#prompt', 'Draft A');
  await page.locator('.turn[data-role=user]').first().getByText('Edit', { exact: true }).click();
  await snapshot('editing');
  await click('#cancel-edit');
  assert.equal(await draft(), 'Draft A');
  await page.keyboard.press('Control+k');
  await page.fill('#command-search', 'Review');
  await page.keyboard.press('Enter');
  assert.equal(await draft(), 'Check for regressions.\n\nDraft A');
  await click('#open-prompts');
  await click('#prompt-results button:last-child');
  await click('#prompt-delete');
  await click('#prompt-delete');
  assert.equal(await page.locator('#prompt-results button').count(), 0);
  await page.keyboard.press('Escape');
  // Leave the response open, then reload as a phone or browser closing the page might do.
  const sentBeforeReload = sent.length;
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = (url, options) => {
      if (!String(url).endsWith('/chat/completions')) return original(url, options);
      const chunk = { choices: [{ delta: { content: 'In progress when closed' } }] };
      return Promise.resolve(new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(chunk) + '\n'));
        }
      }), { headers: { 'Content-Type': 'text/event-stream' } }));
    };
  });
  await page.fill('#prompt', 'Interrupted task');
  await click('#run');
  await page.locator('[data-streaming]').getByText('In progress when closed').waitFor();
  await page.reload();
  await page.waitForSelector('#app');
  assert.match(await page.textContent('.turn:last-child[data-status=stopped]'), /In progress when closed/);
  assert.equal(sent.length, sentBeforeReload);
  await page.locator('.turn:last-child').getByText('Retry', { exact: true }).click();
  await page.waitForSelector('#run');
  assert.equal(sent.at(-1).messages.at(-1).content, 'Interrupted task');
  assert.equal(sent.length, sentBeforeReload + 1);
  await click('#command-manage');
  await click('#add-cloud-key');
  delayRefresh = true;
  await click('#cloud-list button:first-child');
  await click('#cloud-list [data-role="remove"]');
  await page.waitForTimeout(600);
  assert.equal(await page.textContent('#command-target'), 'Select model');
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('goliath.user.aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa.goliath.cloud')).keys), {});
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Saved prompts, cloud picker, key rotation, removal, reply versions and recovery checks passed.');
}

async function checkCatalog(browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const requests = [];
  let offline = false;
  await page.addInitScript(() => {
    if (!localStorage.getItem('goliath.user.aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa.goliath.cloud')) localStorage.setItem('goliath.user.aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa.goliath.cloud', JSON.stringify({
      keys: { anthropic: 'fixture' }, models: { anthropic: ['claude-opus-5-5'] },
      active: { provider: 'anthropic', id: 'claude-opus-5-5' }
    }));
  });
  await page.route(/^https?:/, (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'api.anthropic.com') requests.push(url.pathname);
    if (offline || url.hostname !== 'api.anthropic.com' || url.pathname !== '/v1/models') return route.abort();
    const cursor = url.searchParams.get('after_id');
    if (!cursor) return route.fulfill({ json: { data: [{ id: 'claude-opus-5-5' }], has_more: true, last_id: 'claude-opus-5-5' } });
    if (cursor !== 'claude-opus-5-5') return route.abort();
    const data = Array.from({ length: 805 }, (_, i) => ({ id: 'fixture-' + i }));
    data.push({ id: 'claude-opus-5-6' }, { id: 'claude-opus-5-5' }, { id: 'z-last' });
    return route.fulfill({ json: { data, has_more: false } });
  });
  await signIn(page);
  await page.click('#command-manage');
  await page.waitForFunction(() => document.getElementById('model-count').textContent === '808 models');
  assert.equal(await page.textContent('#command-target'), 'claude-opus-5-5');
  await page.click('#favorite-model');
  assert.equal(await page.getAttribute('#favorite-model', 'aria-pressed'), 'true');
  await page.selectOption('#model-source', 'favorites');
  assert.equal(await page.textContent('#model-count'), '1 model');
  await page.selectOption('#model-source', '');
  for (const value of ['Opus 5.6', 'opus-5-6', 'Claude Opus 5.6', 'OPUS5.6']) {
    await page.fill('#model-search', value);
    assert.equal(await page.textContent('#model-results button span'), 'claude-opus-5-6');
  }
  await page.keyboard.press('Enter');
  assert.equal(await page.textContent('#command-target'), 'claude-opus-5-6');
  assert.deepEqual(requests, ['/v1/models', '/v1/models']);
  offline = true;
  await page.reload();
  await page.waitForSelector('#app');
  await page.click('#command-manage');
  await page.selectOption('#model-source', 'favorites');
  assert.equal(await page.textContent('#model-results button span'), 'claude-opus-5-5');
  await page.selectOption('#model-source', '');
  await page.fill('#model-search', 'z-last');
  assert.equal(await page.textContent('#model-results button span'), 'z-last');
  await page.click('#settings-close');
  await page.keyboard.press('Control+k');
  await page.fill('#command-search', 'fixture-');
  await page.click('#command-results button:has-text("Show more")');
  assert(await page.locator('#command-results button').count() > 61);
  await page.fill('#command-search', 'fixture-80');
  assert.equal(await page.textContent('#command-results button span'), 'fixture-80');
  await page.fill('#command-search', 'Opus 5.6');
  assert.equal(await page.textContent('#command-results button span'), 'claude-opus-5-6');
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Automatic catalog refresh, pagination, version search and offline cache passed.');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    await checkLegacyUpgrade(browser);
    await checkAndroidUpdates(browser);
    await checkCatalog(browser);
    await checkRecovery(browser);
    await checkApprovals(browser);
    for (const [w, h] of [[1440, 900], [390, 844], [320, 568], [768, 640]]) await check(browser, w, h);
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
