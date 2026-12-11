function setupDevices(hub) {
  const form = document.getElementById('device-form');
  const hostInput = document.getElementById('device-host');
  const portInput = document.getElementById('device-port');
  const tokenInput = document.getElementById('device-token');
  const findButton = document.getElementById('discover-device-models');
  const selection = document.getElementById('device-model-selection');
  const modelSelect = document.getElementById('device-model-id');
  const status = document.getElementById('device-status');
  const paired = document.getElementById('device-paired');
  const pairedName = document.getElementById('device-paired-name');
  let pending;
  let catalog;

  function report(message, error = false) {
    status.textContent = message;
    status.dataset.state = error ? 'error' : 'idle';
  }

  function resetDiscovery() {
    pending?.abort();
    pending = undefined;
    findButton.disabled = false;
    catalog = undefined;
    selection.hidden = true;
  }

  function renderPaired(model) {
    const phone = model?.device?.kind === 'android';
    paired.hidden = !phone;
    pairedName.textContent = phone ? model.id : '';
    const note = phone
      ? model.id + ' on PocketPal'
      : 'Unpaired';
    const tag = phone ? 'Paired' : 'Unpaired';
    for (const prefix of ['overview', 'panel']) {
      const noteNode = document.getElementById(prefix + '-mobile-note');
      const tagNode = document.getElementById(prefix + '-mobile-tag');
      if (noteNode) noteNode.textContent = note;
      if (tagNode) tagNode.textContent = tag;
    }
    const access = document.getElementById('device-access');
    if (access) access.textContent = phone ? 'PocketPal · LAN' : 'Unavailable';
  }

  for (const input of [hostInput, portInput, tokenInput]) {
    input.addEventListener('input', () => {
      resetDiscovery();
      report('');
    });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    resetDiscovery();
    let endpoint;
    try {
      endpoint = readPhoneEndpoint(hostInput.value, portInput.value, tokenInput.value.trim());
    } catch (error) {
      report(error instanceof TypeError ? 'Enter the phone’s Wi-Fi IPv4 address or the http URL from PocketPal.' : error.message, true);
      return;
    }
    const request = new AbortController();
    pending = request;
    findButton.disabled = true;
    report('Looking for the loaded model on the phone…');
    const timer = setTimeout(() => request.abort(new DOMException('The phone did not answer in time.', 'TimeoutError')), 30000);
    try {
      const data = await requestLocalModel(endpoint, endpoint.provider.list, request.signal);
      if (pending !== request) return;
      const models = data && endpoint.provider.models(data);
      if (!Array.isArray(models)) throw new Error('PocketPal did not return a model list. Confirm Local API server is running.');
      const ids = [...new Set(models.filter((id) => typeof id === 'string' && id.trim()))];
      if (!ids.length) {
        report('No model is loaded. Open Qwen 3.5 4B (or another chat model) in PocketPal and keep the app in front.', true);
        return;
      }
      modelSelect.replaceChildren(...ids.map((id) => new Option(id, id)));
      const current = hub.getActive();
      if (current?.device && ids.includes(current.id)) modelSelect.value = current.id;
      catalog = endpoint;
      selection.hidden = false;
      report(ids.length === 1
        ? 'Found ' + ids[0] + '. Choose Use phone model to run prompts through it.'
        : 'Select the loaded model and choose Use phone model.');
    } catch (error) {
      if (pending === request) report(error.message, true);
    } finally {
      clearTimeout(timer);
      if (pending === request) {
        pending = undefined;
        findButton.disabled = false;
      }
    }
  });

  document.getElementById('activate-device-model').addEventListener('click', () => {
    if (!catalog || !modelSelect.value) return;
    hub.connect({
      endpoint: catalog,
      id: modelSelect.value,
      device: { kind: 'android', app: 'PocketPal' }
    });
    report('Phone model connected. Prompts now run on the loaded PocketPal model.');
  });

  document.getElementById('disconnect-device').addEventListener('click', () => {
    hub.disconnect();
    tokenInput.value = '';
    resetDiscovery();
    report('Phone disconnected. Commands are back in simulation mode.');
    findButton.focus();
  });

  hub.onChange(renderPaired);
}
