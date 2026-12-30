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
let parcel;
let row, revision = 0, refreshes = 0, fail = false;

async function device(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: width < 600 ? 568 : 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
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
    if (url.pathname === '/auth/v1/logout') return reply({});
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const body = req.postDataJSON();
      assert.doesNotMatch(req.postData(), /private|anthropic|claude|test-token|test-refresh/);
      if (url.pathname.endsWith('send_connections')) {
        parcel = { ticket: 'sample-ticket', ciphertext: body.payload };
        return reply(parcel.ticket);
      }
      if (url.pathname.endsWith('get_connections')) return reply(parcel ? [parcel] : []);
      if (url.pathname.endsWith('finish_connections')) {
        assert.equal(body.expected, parcel.ticket);
        parcel = null;
        return reply(true);
      }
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
  await page.click('#open-account');
  assert(await page.evaluate(() => document.querySelector('#account .sheet-body').scrollWidth <= document.querySelector('#account .sheet-body').clientWidth));
  await page.fill('#account-email', user.email);
  return page;
}

async function login(page) {
  await page.fill('#account-password', 'test-only-password');
  await Promise.all([page.waitForEvent('load'), page.click('#account-submit')]);
  await page.waitForFunction(() => document.querySelector('#account-status').textContent.startsWith('Synced'));
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
  try {
    const desk = await device(browser, 1366);
    await desk.click('#account-toggle');
    await desk.check('#account-copy');
    await desk.evaluate(() => localStorage.setItem('goliath.voice', 'bright'));
    fail = true;
    await desk.fill('#account-password', 'test-only-password');
    await desk.click('#account-submit');
    await desk.waitForSelector('#account-status:text("Confirmation email delivery may be unavailable")');
    assert.equal(await desk.isChecked('#account-copy'), true);
    assert.equal(await desk.evaluate(() => localStorage.getItem('goliath.voice')), 'bright');
    assert.equal(row, undefined);
    fail = false;
    await desk.fill('#account-password', 'test-only-password');
    await desk.click('#account-submit');
    await desk.waitForSelector('#account-status:text("Check your email")');
    assert.equal(row, undefined);
    assert.equal(await desk.evaluate(() => JSON.stringify(localStorage).includes('test-only-password')), false);
    await desk.reload();
    await desk.click('#open-account');
    await desk.fill('#account-email', user.email);
    assert.equal(await desk.isChecked('#account-copy'), true);
    await desk.fill('#account-email', 'other@example.invalid');
    assert.equal(await desk.isChecked('#account-copy'), false);
    await desk.fill('#account-email', user.email);
    await desk.fill('#account-password', 'wrong');
    await desk.click('#account-submit');
    await desk.waitForSelector('#account-status:text("Sign-in failed")');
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
    assert.equal(await desk.evaluate(() => goliathGitHub.connected()), true);
    assert.equal(await desk.evaluate(() => localStorage.getItem(goliathGitHub.askKey)), null);
    await desk.click('#open-account');
    await Promise.all([desk.waitForEvent('load'), desk.click('#account-restore button:has-text("Claude")')]);
    assert.equal(await desk.evaluate(() => readCloudStore().active.id), 'claude-opus-5-6');
    await desk.click('#open-account');
    assert.equal(await desk.isVisible('#account-guest'), false);
    await desk.click('#account-transfer summary');
    await desk.click('#account-send button:has-text("Claude")');
    await desk.waitForSelector('#account-code');
    await desk.click('#account-cancel-transfer');
    await desk.waitForSelector('#account-transfer-status:text("Transfer canceled")');
    assert.equal(parcel, null);
    await desk.click('#account-send button:has-text("Claude")');
    await desk.waitForSelector('#account-code');
    const code = await desk.inputValue('#account-code');
    assert.equal(code.length, 39);
    assert.equal(await desk.evaluate(c => JSON.stringify(localStorage).includes(c), code), false);
    await phone.click('#open-account');
    await phone.click('#account-transfer summary');
    await phone.fill('#account-receive', '0'.repeat(32));
    await phone.click('#account-import');
    await phone.waitForSelector('#account-transfer-status:text("Transfer failed")');
    assert.equal(await phone.evaluate(() => Object.keys(readCloudStore().keys).length), 0);
    await phone.fill('#account-receive', code);
    await Promise.all([phone.waitForEvent('load'), phone.click('#account-import')]);
    assert.equal(parcel, null);
    assert.equal(await phone.evaluate(() => readCloudStore().active.id), 'claude-opus-5-6');
    assert.equal(await phone.evaluate(() => goliathGitHub.connected()), false);
    await desk.keyboard.press('Escape');
    await phone.click('#open-account');
    await phone.click('#account-transfer summary');
    await phone.fill('#account-receive', code);
    await phone.click('#account-import');
    await phone.waitForSelector('#account-transfer-status:text("No active transfer")');
    await phone.keyboard.press('Escape');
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
    assert.equal(await phone.evaluate(() => Object.keys(readCloudStore().keys).length), 0);
    assert.equal(await phone.evaluate(() => goliathAgents.list().length), 0);
    await phone.evaluate(() => localStorage.setItem('goliath.prompts.v1', JSON.stringify([
      { id: 'p', name: 'Do not overwrite', text: 'Old version' },
      { id: 'second', name: 'Second', text: 'Recover me' }
    ])));
    await phone.click('#open-account');
    await phone.fill('#account-email', user.email);
    await login(phone);
    assert.equal(await phone.evaluate(() => readCloudStore().active.id), 'claude-opus-5-6');
    await phone.click('#open-account');
    await Promise.all([phone.waitForEvent('load'), phone.click('#account-restore button:has-text("missing prompts")')]);
    await phone.waitForFunction(() => document.querySelector('#account-status').textContent.startsWith('Synced'));
    assert.deepEqual(row.setup.prompts.map(p => p.name), ['Review', 'Second']);
    assert.deepEqual(errors, []);
    console.log('Account tests passed: signup, login, refresh, guest recovery, encrypted transfer, cancellation, replay, mobile, conflicts, retry, guest isolation.');
  } finally { await browser.close(); }
})().catch(e => { console.error(e, errors); process.exitCode = 1; });
