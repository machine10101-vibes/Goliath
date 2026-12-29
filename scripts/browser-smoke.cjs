// Optional integration check. Run with Playwright and Chromium available, from the repo root.
// Local fixtures only. No provider, GitHub or device credentials are needed.
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

async function check(browser, width, height) {
  const page = await browser.newPage({
    viewport: { width, height }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: 'reduce'
  });
  const errors = [];
  const requests = [];
  let hold = false;
  page.setDefaultTimeout(4000);
  page.on('pageerror', (error) => { errors.push(error.message); console.error(error); });
  await page.route(/^https?:/, async (route) => {
    const url = new URL(route.request().url());
    if (url.port === '11434' && url.pathname === '/api/tags') {
      if (hold) await new Promise((resolve) => setTimeout(resolve, 350));
      return route.fulfill({ json: { models: [{ name: 'test-llm:7b' }] } });
    }
    if (url.port === '11434' && url.pathname === '/api/show') {
      return route.fulfill({ json: { capabilities: ['tools'] } });
    }
    if (url.port === '11434' && url.pathname === '/api/chat') {
      const data = route.request().postDataJSON();
      requests.push(data);
      const prompt = data.messages.at(-1).content;
      if (prompt === 'wait') await new Promise((resolve) => setTimeout(resolve, 450));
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

  await page.goto(pathToFileURL('index.html').href);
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
  await page.waitForTimeout(420);
  assert.equal(await text('#command-target'), 'Select model');
  assert.equal(requests.length, 0);
  hold = false;
  await click('#command-manage');
  await click('#discover-models');
  await page.waitForSelector('#settings', { state: 'hidden' });
  assert.match(await text('#command-target'), /test-llm/i);
  await send('temporary question');
  assert.match(await text('#thread'), /fixture responded/);
  assert.equal(await page.evaluate(() => localStorage.getItem('goliath.records.v1').includes('temporary question')), false);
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
  await page.waitForSelector('#feedback[data-state=stopped]');
  await page.reload();
  assert.equal(await text('#project-chip-name'), 'Alpha');
  assert.match(await text('#thread'), /follow up/);
  assert.equal(await page.locator('#thread-id option').count(), 2);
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
    localStorage.setItem('goliath.cloud', JSON.stringify({
      keys: { openai: 'fixture' }, models: { openai: ['test-model'] },
      active: { provider: 'openai', id: 'test-model' }
    }));
    localStorage.setItem('goliath.mcp', JSON.stringify([{ id: 'n', url: 'https://notes.example/mcp', name: 'Notes' }]));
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
      const name = turns.shift();
      const delta = name ? { tool_calls: [{
        index: 0, id: 'call_' + turns.length, function: { name: 'Notes__' + name, arguments: JSON.stringify({ text: 'X'.repeat(900) + ' end' }) }
      }] } : { content: 'Done.' };
      const chunk = { choices: [{ delta, finish_reason: name ? 'tool_calls' : 'stop' }] };
      return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n' });
    }
    return route.abort();
  });
  await page.goto(pathToFileURL('index.html').href);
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
    localStorage.setItem('goliath.agents', JSON.stringify([{ id: 'one', name: 'Pinned', model: 'cloud:anthropic:fixture' }]));
    localStorage.setItem('goliath.agent', 'one');
  });
  await page.reload();
  await page.fill('#prompt', 'Keep my draft');
  await page.click('#run');
  await page.waitForSelector('#pinned-model');
  assert.equal(await page.inputValue('#prompt'), 'Keep my draft');
  await page.close();
  console.log('Scoped approvals and missing model checks passed.');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    await checkApprovals(browser);
    for (const [w, h] of [[1440, 900], [390, 844], [320, 568], [768, 640]]) await check(browser, w, h);
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
