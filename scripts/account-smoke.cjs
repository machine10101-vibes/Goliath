// Run from repository root with Playwright. Both origins are intercepted locally.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { chromium } = require('playwright');
const origin = 'https://goliath.test/';
const project = 'https://abcdefghijklmnopqrst.supabase.co';
const html = readFileSync('index.html', 'utf8')
  .replace(/name="goliath-supabase-url" content="[^"]*"/, 'name="goliath-supabase-url" content="' + project + '"')
  .replace(/name="goliath-supabase-key" content="[^"]*"/, 'name="goliath-supabase-key" content="sb_publishable_fake"');
const user = { id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', email: 'test@example.invalid' };
const prefix = 'goliath.user.' + user.id + '.goliath.';
const errors = [];
let vault;
let row, revision = 0, refreshes = 0, fail = false;

async function device(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: width < 600 ? 568 : 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => {
    window.GoliathNative = { dashboardUnlocked(ready) {
      const shown = !document.getElementById('app').hidden && !document.body.classList.contains('locked');
      if (ready !== shown) window.updateStateMismatch = true;
      window.updateSignals ||= [];
      window.updateSignals.push(ready);
    } };
  });
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.href === origin) return route.fulfill({ contentType: 'text/html', body: html });
    if (url.origin + '/' === origin && /^\/[\w-]+\.(js|css|png)$/.test(url.pathname)) {
      return route.fulfill({ path: '.' + url.pathname });
    }
    if (url.origin === 'https://api.anthropic.com') {
      assert.equal(req.headers()['x-api-key'], 'private');
      return route.fulfill({ json: { data: [{ id: 'claude-opus-5-6' }] }, headers: { 'Access-Control-Allow-Origin': '*' } });
    }
    if (url.origin !== project) return route.abort();
    assert.equal(req.headers().apikey, 'sb_publishable_fake');
    const reply = (json, status = 200) => route.fulfill({ status, json, headers: { 'Access-Control-Allow-Origin': '*' } });
    if (url.pathname === '/auth/v1/settings') return reply({ external: { email: true } });
    if (url.pathname === '/auth/v1/signup') {
      if (fail) return reply({ error_code: 'unexpected_failure', msg: 'Error sending confirmation email' }, 500);
      return reply(user);
    }
    if (url.pathname === '/auth/v1/token') {
      const refreshing = url.searchParams.get('grant_type') === 'refresh_token';
      if (refreshing) refreshes++;
      else if (req.postDataJSON().password === 'wrong') return reply({}, 400);
      return reply({ user, access_token: 'test-token', refresh_token: 'test-refresh', expires_in: refreshing ? 3600 : 1 });
    }
    assert.equal(req.headers().authorization, 'Bearer test-token');
    if (url.pathname === '/auth/v1/user') return reply(user);
    if (url.pathname === '/auth/v1/logout') return reply({});
    if (url.pathname === '/rest/v1/goliath_connections') {
      if (req.method() !== 'POST') assert.equal(url.searchParams.get('user_id'), 'eq.' + user.id);
      if (req.method() === 'GET') return reply(vault ? [vault] : []);
      if (req.method() === 'POST' && vault) return reply({}, 409);
      if (req.method() === 'PATCH' && url.searchParams.get('revision') !== 'eq.' + vault.revision) return reply([]);
      assert.doesNotMatch(req.postData(), /private|anthropic|claude|test-token|test-refresh|test-only-password/);
      assert.deepEqual(Object.keys(req.postDataJSON()).sort(), ['ciphertext', 'nonce']);
      assert.notEqual(req.postDataJSON().nonce, vault?.nonce);
      vault = { ...req.postDataJSON(), revision: String(++revision) };
      return reply([vault]);
    }
    assert.equal(url.pathname, '/rest/v1/goliath_setups');
    if (fail) return reply({}, 503);
    if (req.method() !== 'POST') assert.equal(url.searchParams.get('user_id'), 'eq.' + user.id);
    if (req.method() === 'GET') return reply(row ? [row] : []);
    if (req.method() === 'PATCH' && url.searchParams.get('revision') !== 'eq.' + row.revision) return reply([]);
    assert.doesNotMatch(req.postData(), /private|autoRun|servers|tools|test-token|test-refresh/);
    row = { revision: String(++revision), setup: req.postDataJSON().setup };
    return reply([row]);
  });
  await page.goto(origin);
  await page.waitForSelector('#account-email');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  assert(await page.isVisible('#account-form'));
  assert(!await page.isVisible('#app'));
  assert.equal(await page.locator('#account-receive, #account-transfer').count(), 0);
  assert.equal(await page.evaluate(() => typeof setupWorkspace), 'undefined');
  assert.deepEqual(await page.evaluate(() => window.updateSignals), [false]);
  assert(await page.evaluate(() => document.querySelector('#account .sheet-body').scrollWidth <= document.querySelector('#account .sheet-body').clientWidth));
  await page.fill('#account-email', user.email);
  return page;
}

async function login(page) {
  await page.fill('#account-password', 'test-only-password');
  await Promise.all([page.waitForEvent('load'), page.click('#account-submit')]);
  await page.waitForFunction(() => document.querySelector('#account-status').textContent.startsWith('Synced'));
  assert.deepEqual(await page.evaluate(() => window.updateSignals), [true]);
  assert(!await page.evaluate(() => window.updateStateMismatch));
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
  try {
    const desk = await device(browser, 1366);
    await desk.evaluate(() => localStorage.setItem('goliath.voice', 'bright'));
    await desk.reload();
    await desk.click('#account-toggle');
    await desk.fill('#account-email', user.email);
    await desk.check('#account-copy');
    await desk.evaluate(() => localStorage.setItem('goliath.voice', 'bright'));
    fail = true;
    await desk.fill('#account-password', 'test-only-password');
    await desk.click('#account-submit');
    await desk.waitForSelector('#account-status:text("Confirmation email delivery may be unavailable")');
    assert.equal(await desk.isChecked('#account-copy'), true);
    assert.equal(await desk.evaluate(() => localStorage.getItem('goliath.voice')), 'bright');
    assert.equal(row, undefined);
    assert.deepEqual(await desk.evaluate(() => window.updateSignals), [false]);
    fail = false;
    await desk.fill('#account-password', 'test-only-password');
    await desk.click('#account-submit');
    await desk.waitForSelector('#account-status:text("Check your email")');
    assert.equal(row, undefined);
    assert.deepEqual(await desk.evaluate(() => window.updateSignals), [false]);
    assert.equal(await desk.evaluate(() => JSON.stringify(localStorage).includes('test-only-password')), false);
    await desk.reload();
    await desk.fill('#account-email', user.email);
    assert.equal(await desk.isChecked('#account-copy'), true);
    await desk.fill('#account-email', 'other@example.invalid');
    assert.equal(await desk.isChecked('#account-copy'), false);
    await desk.fill('#account-email', user.email);
    await desk.fill('#account-password', 'wrong');
    await desk.click('#account-submit');
    await desk.waitForSelector('#account-status:text("Sign-in failed")');
    assert.deepEqual(await desk.evaluate(() => window.updateSignals), [false]);
    await desk.evaluate(() => {
      localStorage.setItem('goliath.prompts.v1', JSON.stringify([{ id: 'p', name: 'Review', text: 'Review changes', secret: 'private' }]));
      localStorage.setItem('goliath.github', JSON.stringify({ accounts: [{ login: 'tester', token: 'private' }] }));
      localStorage.setItem('goliath.github.ask', '0');
      localStorage.setItem('goliath.agent', 'a');
      localStorage.setItem('goliath.speak', '0');
      localStorage.setItem('goliath.agents', JSON.stringify([{ id: 'a', name: 'Pilot', instructions: 'Guide', tools: 'all', autoRun: true, servers: ['private'] }]));
      localStorage.setItem('goliath.cloud', JSON.stringify({ active: { provider: 'anthropic', id: 'claude-opus-5-6' }, keys: { anthropic: 'private' }, models: { anthropic: ['claude-opus-5-6'] } }));
      localStorage.setItem('goliath.voice', 'bright');
    });
    assert.equal(await desk.isChecked('#account-copy'), true);
    await login(desk);
    assert.equal(await desk.evaluate(() => localStorage.getItem('goliath.pendingGuestImport.v1')), null);
    assert.equal(row.setup.model.id, 'claude-opus-5-6');
    assert.equal(refreshes, 1);
    const phone = await device(browser, 320);
    await login(phone);
    assert.equal(await phone.evaluate(k => localStorage.getItem(k + 'voice'), prefix), 'bright');
    assert.equal(await phone.evaluate(() => goliathAgents.list()[0].tools), 'none');
    assert.equal(await phone.evaluate(() => goliathAgents.list()[0].autoRun), false);
    assert.equal(await phone.evaluate(() => Object.keys(readCloudStore().keys).length), 0);
    assert.equal(await phone.evaluate(() => goliathAgents.active().id), 'a');
    assert.equal(await phone.evaluate(k => localStorage.getItem(k + 'speak'), prefix), '0');
    assert.equal(await desk.evaluate(() => Object.keys(readCloudStore().keys).length), 0);
    await desk.click('#open-account');
    await Promise.all([desk.waitForEvent('load'), desk.click('#account-restore button:has-text("GitHub")')]);
    await desk.waitForFunction(() => typeof goliathGitHub !== 'undefined' && goliathGitHub.connected());
    assert.equal(await desk.evaluate(() => localStorage.getItem(goliathGitHub.askKey)), null);
    await desk.click('#open-account');
    await Promise.all([desk.waitForEvent('load'), desk.click('#account-restore button:has-text("Claude")')]);
    await desk.waitForFunction(() => readCloudStore().active);
    assert.equal(await desk.evaluate(() => readCloudStore().active.id), 'claude-opus-5-6');
    await desk.click('#open-account');
    assert.equal(await desk.isVisible('#account-legacy'), false);
    await desk.keyboard.press('Escape');
    await phone.click('#open-account');
    await phone.click('#account-sync');
    await phone.waitForFunction(() => goliathGitHub.connected() && readCloudStore().keys.anthropic);
    await Promise.all([phone.waitForEvent('load'), phone.click('#account-logout')]);
    await phone.fill('#account-email', user.email);
    await login(phone);
    assert.equal(await phone.evaluate(() => readCloudStore().active.id), 'claude-opus-5-6');
    assert.equal(await phone.evaluate(() => goliathGitHub.read().accounts[0].token), 'private');
    assert.equal(await phone.evaluate(() => localStorage.getItem(goliathGitHub.askKey)), null);
    assert.doesNotMatch(await phone.evaluate(() => JSON.stringify([localStorage, sessionStorage])), /private|test-only-password/);
    await phone.click('#open-prompts');
    await phone.waitForSelector('#prompt-results:has-text("Review")');
    await phone.keyboard.press('Escape');
    await desk.evaluate(k => localStorage.setItem(k + 'voice', 'steady'), prefix);
    await desk.click('#open-account');
    await desk.waitForSelector('#account-status:text("Synced")');
    assert.equal(row.setup.voice, 'steady');
    await phone.evaluate(k => localStorage.setItem(k + 'speak', '1'), prefix);
    await phone.click('#open-account');
    await phone.waitForSelector('#account-push');
    assert.equal(row.setup.speak, false);
    await Promise.all([phone.waitForEvent('load'), phone.click('#account-pull')]);
    assert.equal(await phone.evaluate(k => localStorage.getItem(k + 'voice'), prefix), 'steady');
    fail = true;
    await phone.click('#open-account');
    await phone.waitForSelector('#account-status:text("Could not sync")');
    fail = false;
    await phone.click('#account-sync');
    await phone.waitForSelector('#account-status:text("Synced")');
    await Promise.all([phone.waitForEvent('load'), phone.click('#account-logout')]);
    assert.equal(await phone.evaluate(() => sessionStorage.getItem('goliath.session.v1')), null);
    assert(await phone.isVisible('#account-form'));
    assert.deepEqual(await phone.evaluate(() => window.updateSignals), [false]);
    assert(!await phone.isVisible('#app'));
    await phone.context().setOffline(true);
    await phone.waitForSelector('.login-brand .net-state[data-state=Offline]');
    await phone.fill('#account-email', user.email);
    await phone.fill('#account-password', 'invalid-local-password');
    await phone.click('#account-submit');
    await phone.waitForSelector('#account-status:text("Offline sign-in failed")');
    assert(!await phone.isVisible('#app'));
    await phone.fill('#account-password', 'test-only-password');
    await phone.click('#account-submit');
    await phone.waitForSelector('#app');
    assert.deepEqual(await phone.evaluate(() => window.updateSignals), [true]);
    assert(await phone.evaluate(() => accountSession.offline && !accountSession.access_token));
    assert(await phone.evaluate(() => goliathGitHub.connected() && readCloudStore().keys.anthropic === 'private'));
    await phone.reload();
    await phone.waitForSelector('#app');
    await phone.context().setOffline(false);
    await phone.waitForSelector('.brand .net-state[data-state=Online]');
    await phone.click('#open-account');
    await Promise.all([phone.waitForEvent('load'), phone.click('#account-logout')]);
    await phone.evaluate(() => localStorage.setItem('goliath.prompts.v1', JSON.stringify([
      { id: 'p', name: 'Do not overwrite', text: 'Old version' },
      { id: 'second', name: 'Second', text: 'Recover me' }
    ])));
    await phone.fill('#account-email', user.email);
    await login(phone);
    assert.equal(await phone.evaluate(() => readCloudStore().active.id), 'claude-opus-5-6');
    await phone.click('#open-account');
    await Promise.all([phone.waitForEvent('load'), phone.click('#account-restore button:has-text("missing prompts")')]);
    await phone.waitForFunction(() => document.querySelector('#account-status').textContent.startsWith('Synced'));
    assert.deepEqual(row.setup.prompts.map(p => p.name), ['Review', 'Second']);
    await phone.click('#workspace-jump');
    assert(await phone.evaluate(() => scrollY > 0 && document.documentElement.scrollWidth <= innerWidth));
    await phone.click('#work-new-prompt');
    await phone.waitForSelector('#prompt-editor');
    await phone.keyboard.press('Escape');
    await phone.click('#work-prompts summary');
    await phone.click('#work-prompts button:has-text("Review")');
    assert.equal(await phone.inputValue('#prompt'), 'Review changes');
    await phone.evaluate(() => {
      session.projects[0].name = 'Test launch';
      persist();
      goliathDisplay.push('Workspace activity', 'complete');
    });
    await phone.fill('#workspace-search', 'Workspace activity');
    await phone.waitForSelector('#work-activity p:has-text("Workspace activity")');
    await phone.fill('#workspace-search', 'Test launch');
    await phone.click('#work-projects button');
    assert.equal(await phone.evaluate(() => session.mode), 'project');
    assert.equal(await phone.evaluate(() => window.scrollY), 0);

    const original = vault;
    vault = { ...vault, ciphertext: (vault.ciphertext.startsWith('X') ? 'Y' : 'X') + vault.ciphertext.slice(1) };
    const locked = await device(browser, 390);
    await login(locked);
    assert(await locked.evaluate(() => !goliathGitHub.connected() && !readCloudStore().keys.anthropic));
    assert.match(await locked.textContent('#account-vault'), /locked/);
    assert.equal(vault.revision, original.revision);
    vault = original;

    await phone.evaluate(() => goliathGitHub.write(null));
    assert(await phone.evaluate(() => connectionVault.flush()));
    await desk.evaluate(() => goliathGitHub.write(null));
    assert.equal(await desk.evaluate(() => connectionVault.flush()), false);
    assert.match(await desk.textContent('#account-vault'), /elsewhere/);
    const fresh = await device(browser, 390);
    await login(fresh);
    assert.equal(await fresh.evaluate(() => goliathGitHub.connected()), false);
    assert.equal(await fresh.evaluate(() => readCloudStore().keys.anthropic), 'private');
    await fresh.click('#open-account');
    await Promise.all([fresh.waitForEvent('load'), fresh.click('#account-logout')]);
    assert.equal(await fresh.evaluate(() => sessionStorage.getItem('goliath.vault.v1')), null);
    // A returning user with account-scoped data should never need a guest import.
    vault = undefined;
    const legacy = await device(browser, 1024);
    await legacy.evaluate(k => {
      localStorage.setItem(k + 'cloud', JSON.stringify({ keys: { anthropic: 'private' }, models: { anthropic: ['claude-opus-5-6'] } }));
      localStorage.setItem(k + 'github', JSON.stringify({ accounts: [{ token: 'private', login: 'tester' }] }));
    }, prefix);
    await login(legacy);
    assert(vault?.ciphertext);
    assert(await legacy.evaluate(() => goliathGitHub.connected() && readCloudStore().keys.anthropic === 'private'));
    assert.doesNotMatch(await legacy.evaluate(() => JSON.stringify([localStorage, sessionStorage])), /private|test-only-password/);
    const forged = await device(browser, 320);
    await forged.evaluate(user => sessionStorage.setItem('goliath.session.v1', JSON.stringify({ user, offline: true })), user);
    await forged.reload().catch(() => {});
    await forged.waitForSelector('#account-email');
    assert(!await forged.isVisible('#app'));
    assert.deepEqual(await forged.evaluate(() => window.updateSignals), [false]);
    assert.deepEqual(errors, []);
    console.log('Account tests passed: signup, login, refresh, guest recovery, automatic encrypted login, mobile, conflicts, retry, guest isolation.');
  } finally { await browser.close(); }
})().catch(e => { console.error(e, errors); process.exitCode = 1; });
