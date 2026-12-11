function setupDevices(hub) {
  const form = document.getElementById('device-form');
  const hostInput = document.getElementById('device-host');
  const portInput = document.getElementById('device-port');
  const tokenInput = document.getElementById('device-token');
  const findButton = document.getElementById('discover-device-models');
  const lanFindButton = document.getElementById('discover-lan-device');
  const paired = document.getElementById('device-paired');
  const pairedName = document.getElementById('device-paired-name');
  let pending;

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
    if (access) {
      access.textContent = phone
        ? (model.endpoint.addressSpace === 'loopback' ? 'PocketPal · this device' : 'PocketPal · LAN')
        : (model ? 'This device' : 'Unavailable');
    }
  }

  findButton.addEventListener('click', (event) => {
    event.preventDefault();
    hub.scanThisDevice();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    pending?.abort();
    let endpoint;
    try {
      endpoint = readPhoneEndpoint(hostInput.value, portInput.value, tokenInput.value.trim());
    } catch (error) {
      hub.setChoices([], error instanceof TypeError
        ? 'Enter the other phone’s Wi-Fi IPv4 address or the http URL from PocketPal.'
        : error.message, true);
      return;
    }
    const request = new AbortController();
    pending = request;
    lanFindButton.disabled = true;
    hub.setChoices([], 'Looking for the loaded model on that phone…');
    const timer = setTimeout(() => request.abort(new DOMException('The phone did not answer in time.', 'TimeoutError')), 30000);
    try {
      const data = await requestLocalModel(endpoint, endpoint.provider.list, request.signal);
      if (pending !== request) return;
      const models = data && endpoint.provider.models(data);
      if (!Array.isArray(models)) throw new Error('PocketPal did not return a model list. Confirm Local API server is running.');
      const ids = [...new Set(models.filter((id) => typeof id === 'string' && id.trim()))];
      if (!ids.length) {
        hub.setChoices([], 'No model is loaded. Open Qwen 3.5 4B (or another chat model) in PocketPal and keep the app in front.', true);
        return;
      }
      const hit = { endpoint, ids, label: 'PocketPal', device: { kind: 'android', app: 'PocketPal' } };
      const choices = ids.map((id) => modelChoice(hit, id));
      hub.setChoices(choices, ids.length === 1
        ? 'Found ' + ids[0] + ' on that phone.'
        : 'Select the loaded model and choose Use model.');
      if (choices.length === 1) hub.connect(choices[0]);
    } catch (error) {
      if (pending === request) hub.setChoices([], error.message, true);
    } finally {
      clearTimeout(timer);
      if (pending === request) {
        pending = undefined;
        lanFindButton.disabled = false;
      }
    }
  });

  document.getElementById('activate-device-model').addEventListener('click', () => {
    hub.connectFromSelect(document.getElementById('device-model-id'));
  });

  document.getElementById('disconnect-device').addEventListener('click', () => {
    hub.disconnect();
    tokenInput.value = '';
    findButton.focus();
  });

  hub.onChange(renderPaired);
}
