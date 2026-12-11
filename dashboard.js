const byId = (id) => document.getElementById(id);
const activity = [{ title: 'Dashboard initialized', time: new Date() }];
const clockFormat = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium', timeZone: 'UTC' });
const clock = byId('clock');
function updateClock() {
  const now = new Date();
  clock.dateTime = now.toISOString();
  clock.textContent = clockFormat.format(now) + ' UTC';
}
updateClock();
setInterval(updateClock, 1000);

let view = 'Overview';
let timer;
let completed = 0;
const detail = byId('detail');
const workspaces = {
  Connectors: {
    description: 'Preview the tools available to Goliath through connectors and MCP.',
    rows: [
      ['GitHub', 'Example tools for browsing repositories and reviewing changes.', 'DEMO'],
      ['Workspace files', 'Example tools for opening and organizing files.', 'DEMO'],
      ['MCP servers', 'No MCP transport configured for this deployment.', 'OFFLINE']
    ]
  },
  Devices: {
    description: 'Review desktop and mobile pairing status.',
    rows: [
      ['Desktop', 'A desktop companion would handle approved device actions.', 'UNPAIRED'],
      ['Mobile', 'A mobile companion would expose supported device actions.', 'UNPAIRED']
    ]
  }
};
function renderActivity(list, limit) {
  list.replaceChildren(...activity.slice(0, limit).map(({ title, time }) => {
    const row = document.createElement('li');
    const stamp = document.createElement('small');
    stamp.textContent = clockFormat.format(time) + ' UTC';
    row.append(title, stamp);
    return row;
  }));
}
function renderView() {
  byId('view-title').replaceChildren(view === 'Overview' ? 'Mission control' : view);
  const period = document.createElement('span');
  period.textContent = '.';
  byId('view-title').append(period);
  byId('overview').hidden = view !== 'Overview';
  detail.hidden = view === 'Overview';
  for (const button of document.querySelectorAll('nav button')) {
    button.setAttribute('aria-pressed', String(button.dataset.tab === view));
  }
  detail.replaceChildren();
  if (view === 'Activity') {
    const list = document.createElement('ol');
    list.className = 'activity';
    detail.append(list);
    renderActivity(list, 40);
  }
  const workspace = workspaces[view];
  if (workspace) {
    const description = document.createElement('p');
    description.textContent = workspace.description;
    detail.append(description);
    for (const [name, note, status] of workspace.rows) {
      const row = document.createElement('div');
      row.className = 'entry';
      const content = document.createElement('div');
      const subtitle = document.createElement('small');
      subtitle.textContent = note;
      content.append(name, subtitle);
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = status;
      row.append(content, tag);
      detail.append(row);
    }
  }
}
function record(title) {
  activity.unshift({ title, time: new Date() });
  activity.length = Math.min(activity.length, 40);
  renderActivity(byId('activity-preview'), 3);
  if (view === 'Activity') renderActivity(detail.querySelector('ol'), 40);
}
for (const button of document.querySelectorAll('[data-tab]')) {
  button.addEventListener('click', () => {
    view = button.dataset.tab;
    renderView();
    document.querySelector('nav [aria-pressed="true"]').focus({ preventScroll: true });
  });
}
const promptInput = byId('prompt');
for (const button of document.querySelectorAll('[data-prompt]')) {
  button.addEventListener('click', () => {
    promptInput.value = button.dataset.prompt;
    promptInput.focus();
  });
}
function setRunning(running) {
  byId('run').disabled = running;
  byId('stop').hidden = !running;
  byId('core-state').textContent = running ? 'PROCESSING' : 'STANDBY';
  byId('core-caption').textContent = running ? 'Simulating execution' : 'Awaiting command';
  document.body.classList.toggle('processing', running);
}
function resultFor(command) {
  if (/device|phone|desktop/i.test(command)) return 'Simulation complete. Desktop and mobile are unpaired.';
  if (/mcp|connector/i.test(command)) return 'Simulation complete. GitHub and workspace files are example connectors.';
  if (/github|workspace/i.test(command)) return 'Simulation complete. A live workspace summary requires a GitHub connection.';
  return 'Simulation complete. The command was recorded in Activity.';
}
byId('command-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const command = promptInput.value.trim();
  if (!command || timer !== undefined) return;
  record('Queued demo: ' + command);
  setRunning(true);
  byId('feedback').textContent = 'Running simulation…';
  timer = setTimeout(() => {
    timer = undefined;
    setRunning(false);
    byId('task-count').textContent = String(++completed);
    byId('feedback').textContent = resultFor(command);
    record('Simulation completed');
  }, 1450);
});
byId('stop').addEventListener('click', () => {
  clearTimeout(timer);
  timer = undefined;
  setRunning(false);
  byId('feedback').textContent = 'Simulation stopped.';
  record('Simulation stopped');
  byId('run').focus();
});
renderActivity(byId('activity-preview'), 3);
