(() => {
  const phaseNode = document.getElementById('hud-phase');
  const percentNode = document.getElementById('hud-percent');
  const detailNode = document.getElementById('hud-detail');
  const logNode = document.getElementById('hud-log');
  const meter = document.getElementById('hud-meter');
  const meterBar = document.getElementById('hud-meter-bar');
  const engineNode = document.getElementById('hud-engine');
  const modelNode = document.getElementById('hud-model');
  const linkNode = document.getElementById('hud-link');
  if (!phaseNode || !logNode) return;

  const log = [];
  let native = { phase: 'idle', detail: 'Awaiting command', percent: -1, title: '', done: 0, total: 0 };
  let command = null;
  let modelName = '';
  let linkName = '';
  let response = '';
  let responseState = 'complete';

  function stamp() {
    return new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  }

  function paintLog() {
    logNode.replaceChildren(...log.map((entry) => {
      const item = document.createElement('li');
      item.dataset.state = entry.state;
      const time = document.createElement('time');
      time.textContent = entry.time;
      const label = document.createElement('span');
      label.textContent = entry.title;
      item.append(time, label);
      return item;
    }));
  }

  function push(title, state) {
    const text = String(title || '').trim();
    if (!text) return;
    const stateName = state || 'complete';
    const previous = log[0];
    if (previous && previous.title === text && previous.state === stateName) return;
    log.unshift({ title: text, state: stateName, time: stamp() });
    log.length = Math.min(log.length, 6);
    paintLog();
    render();
  }

  function setModel(name, link) {
    modelName = name || '';
    linkName = name ? (link || '') : '';
    render();
  }

  function commandState(title, running) {
    command = running ? { title: title || 'Command', state: 'running' } : null;
    render();
  }

  function showReply(text, state) {
    response = String(text || '').trim();
    responseState = state === 'error' ? 'error' : 'complete';
    if (response) push(response.length > 180 ? response.slice(0, 177) + '…' : response, responseState);
    render();
  }

  function applyMeter(node, bar, percent, busy) {
    if (!node || !bar) return;
    const active = busy || (typeof percent === 'number' && percent >= 0);
    node.hidden = !active;
    node.classList.toggle('busy', !!busy);
    bar.style.width = busy || percent < 0 ? '' : Math.max(0, Math.min(100, percent)) + '%';
  }

  function render() {
    const deviceBusy = native.phase === 'download' || native.phase === 'update' || native.phase === 'loading';
    const view = deviceBusy
      ? native
      : command
        ? { phase: 'running', title: command.title, detail: 'Generating a reply…', percent: -1 }
        : response
          ? { phase: responseState, title: 'Reply', detail: response, percent: -1 }
          : native.phase === 'ready' || native.phase === 'error'
            ? native
            : { phase: 'idle', title: 'Standby', detail: 'Awaiting command', percent: -1 };
    const label = view.phase === 'download' ? 'DOWNLOAD'
      : view.phase === 'update' ? 'UPDATE'
        : view.phase === 'loading' ? 'LOADING'
          : view.phase === 'running' ? 'RUNNING'
            : view.phase === 'ready' ? 'READY'
              : view.phase === 'complete' ? 'COMPLETE'
                : view.phase === 'error' ? 'CHECK' : 'STANDBY';
    phaseNode.textContent = label;
    percentNode.textContent = typeof view.percent === 'number' && view.percent >= 0 ? view.percent + '%' : '';
    detailNode.textContent = view.detail || view.title || 'Awaiting command';
    applyMeter(meter, meterBar, view.percent, view.phase === 'loading');
    if (engineNode) {
      const engine = { download: 'downloading', update: 'updating', loading: 'loading', ready: 'ready', error: 'needs attention' }[native.phase];
      engineNode.textContent = engine ? 'Engine · ' + engine : command ? 'Engine · working' : 'Engine · standing by';
    }
    if (modelNode) modelNode.textContent = modelName ? 'Model · ' + modelName : 'Model · none loaded';
    if (linkNode) linkNode.textContent = 'Link · ' + (linkName || (native.phase === 'ready' ? 'on this phone' : 'not connected'));
    const core = document.getElementById('core-state');
    const caption = document.getElementById('core-caption');
    if (core && (deviceBusy || !command)) core.textContent = label.charAt(0) + label.slice(1).toLowerCase();
    if (caption && (deviceBusy || !command)) caption.textContent = detailNode.textContent;
    const status = document.getElementById('model-download-status');
    const modelMeter = document.getElementById('model-meter');
    const modelBar = document.getElementById('model-meter-bar');
    if (status && (native.phase === 'download' || native.phase === 'loading' || native.phase === 'ready' || native.phase === 'error' || native.phase === 'update')) {
      status.textContent = native.detail;
      status.dataset.state = native.phase === 'error' ? 'error' : 'idle';
    }
    applyMeter(modelMeter, modelBar, native.phase === 'loading' ? -1 : native.percent, native.phase === 'loading');
  }

  window.goliathDisplay = {
    push,
    setModel,
    commandState,
    showReply,
    phase: () => native.phase
  };
  window.goliathApplyStatus = (status) => {
    if (!status || typeof status !== 'object') return;
    const previous = native.detail;
    const previousPhase = native.phase;
    native = {
      phase: status.phase || 'idle',
      detail: status.detail || '',
      percent: typeof status.percent === 'number' ? status.percent : -1,
      title: status.title || '',
      done: status.done || 0,
      total: status.total || 0
    };
    if (native.title) modelName = native.title;
    const phaseChanged = native.phase !== previousPhase;
    if (native.detail && native.detail !== previous && (
      (phaseChanged && (native.phase === 'loading' || native.phase === 'download' || native.phase === 'update' || native.phase === 'ready' || native.phase === 'error'))
      || native.percent === 0 || native.percent === 100
    )) {
      const state = native.phase === 'error' ? 'error' : native.phase === 'loading' || native.phase === 'download' || native.phase === 'update' ? 'running' : 'complete';
      push(native.detail, state);
    }
    render();
    if (native.phase === 'ready' && previousPhase !== 'ready') window.goliathConnectModel?.();
  };
  render();
})();
