const byId = (id) => document.getElementById(id);
const clock = byId('clock');
const clockFormat = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium', timeZone: 'UTC' });
const timestamp = (date) => clockFormat.format(date) + ' UTC';

function updateClock() {
  const now = new Date();
  clock.dateTime = now.toISOString();
  clock.textContent = timestamp(now);
}
updateClock();
setInterval(updateClock, 1000);

const views = {
  overview: { title: 'Mission control' },
  connectors: {
    title: 'Connectors',
    description: 'Connector inventory for this simulation. Live connector and MCP access require a backend.',
    rows: [
      ['⌘', 'GitHub', 'Repository tools', 'Demo'],
      ['◇', 'Workspace files', 'Local file tools', 'Demo'],
      ['⊞', 'MCP servers', 'Transport unconfigured', 'Offline']
    ]
  },
  devices: {
    title: 'Devices',
    description: 'Desktop and mobile devices require a companion app and an approved pairing.',
    rows: [
      ['▱', 'Desktop', 'No desktop companion connected', 'Unpaired'],
      ['▯', 'Mobile', 'No mobile companion connected', 'Unpaired']
    ]
  },
  activity: { title: 'Activity', description: 'The latest events in this demo session.' }
};
const dashboard = byId('dashboard');
const detail = byId('detail');
const title = byId('view-title');
const activity = [{ title: 'Dashboard ready', time: new Date() }];
const preview = byId('activity-preview');
let currentView;

function renderActivity(list, limit) {
  list.replaceChildren(...activity.slice(0, limit).map((event) => {
    const row = document.createElement('li');
    if (event.result) row.dataset.result = event.result;
    const label = document.createElement('span');
    label.className = 'activity-title';
    label.textContent = event.title;
    const stamp = document.createElement('time');
    stamp.dateTime = event.time.toISOString();
    stamp.textContent = timestamp(event.time);
    row.append(label, stamp);
    return row;
  }));
}

function renderDetail(view, name) {
  const description = document.createElement('p');
  description.textContent = view.description;
  detail.append(description);
  if (name === 'activity') {
    const list = document.createElement('ol');
    list.className = 'activity';
    detail.append(list);
    renderActivity(list, 40);
    return;
  }
  for (const [symbol, title, note, status] of view.rows) {
    const row = document.createElement('div');
    row.className = 'entry';
    const icon = document.createElement('b');
    icon.className = 'icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = symbol;
    const content = document.createElement('div');
    const subtitle = document.createElement('small');
    subtitle.textContent = note;
    content.append(title, subtitle);
    const badge = document.createElement('span');
    badge.className = 'tag';
    badge.textContent = status;
    row.append(icon, content, badge);
    detail.append(row);
  }
}

function renderView(moveFocus = false) {
  const fragment = location.hash.slice(1);
  const name = Object.hasOwn(views, fragment) ? fragment : 'overview';
  if (currentView === name && !moveFocus) return;
  currentView = name;
  const view = views[name];
  const period = document.createElement('span');
  period.textContent = '.';
  title.replaceChildren(view.title, period);
  document.title = name === 'overview' ? 'Goliath — Command Center' : view.title + ' — Goliath';
  const overview = name === 'overview';
  dashboard.classList.toggle('workspace', !overview);
  for (const id of ['core', 'resources', 'telemetry']) byId(id).hidden = !overview;
  for (const link of document.querySelectorAll('nav [data-view]')) {
    if (link.dataset.view === name) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  detail.hidden = overview;
  detail.replaceChildren();
  if (!overview) renderDetail(view, name);
  if (moveFocus) {
    title.focus({ preventScroll: true });
    title.scrollIntoView({ block: 'nearest' });
  }
}

document.querySelector('.top').addEventListener('click', handleNavigation);
dashboard.addEventListener('click', handleNavigation);
function handleNavigation(event) {
  const link = event.target.closest('a[href^="#"]');
  if (!link || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (location.hash !== link.hash) history.pushState(null, '', link.hash);
  renderView(true);
}
window.addEventListener('hashchange', () => {
  if (location.hash !== '#main') renderView();
});
renderView();
renderActivity(preview, 3);

function record(title, result) {
  activity.unshift({ title, result, time: new Date() });
  activity.length = Math.min(activity.length, 40);
  renderActivity(preview, 3);
  if (currentView === 'activity') renderActivity(detail.querySelector('ol'), 40);
}

const form = byId('command-form');
const promptInput = byId('prompt');
const runButton = byId('run');
const stopButton = byId('stop');
const feedback = byId('feedback');
let activeRun = null;
let completed = 0;

for (const button of document.querySelectorAll('[data-prompt]')) {
  button.addEventListener('click', () => {
    promptInput.value = button.dataset.prompt;
    promptInput.focus();
  });
}

function setFeedback(state, message) {
  feedback.dataset.state = state;
  feedback.textContent = message;
}

function setRunning(running) {
  const transferFocus = document.activeElement === (running ? runButton : stopButton);
  runButton.hidden = running;
  stopButton.hidden = !running;
  if (transferFocus) (running ? stopButton : runButton).focus({ preventScroll: true });
  byId('core-state').textContent = running ? 'Processing' : 'Standby';
  byId('core-caption').textContent = running ? 'Simulating execution' : 'Awaiting command';
  document.body.classList.toggle('processing', running);
}

function resultFor(command) {
  if (/\b(?:mcp|connectors?)\b/i.test(command)) return 'Simulation complete. GitHub and workspace files are examples. MCP transport is unconfigured.';
  if (/\b(?:devices?|phones?|desktops?|mobile)\b/i.test(command)) return 'Simulation complete. Desktop and mobile are unpaired.';
  if (/\b(?:github|workspace)\b/i.test(command)) return 'Simulation complete. A live workspace summary requires a GitHub connection.';
  return 'Simulation complete. The command was recorded in Activity.';
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (activeRun) return;
  const command = promptInput.value.trim();
  if (!command) {
    setFeedback('error', 'Enter a command to run a simulation.');
    promptInput.focus();
    return;
  }
  record('Queued · ' + command, 'queued');
  setRunning(true);
  setFeedback('running', 'Running simulation…');
  activeRun = {
    command,
    timeout: setTimeout(() => finishRun('complete'), 1350)
  };
});

function finishRun(result) {
  if (!activeRun) return;
  const { command, timeout } = activeRun;
  clearTimeout(timeout);
  activeRun = null;
  setRunning(false);
  if (result === 'stopped') {
    setFeedback('stopped', 'Simulation stopped.');
    record('Stopped · ' + command, 'stopped');
    return;
  }
  byId('task-count').textContent = String(++completed);
  setFeedback('complete', resultFor(command));
  record('Completed · ' + command, 'complete');
}
stopButton.addEventListener('click', () => finishRun('stopped'));
form.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && activeRun) {
    event.preventDefault();
    finishRun('stopped');
  }
});
