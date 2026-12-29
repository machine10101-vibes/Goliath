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
  /* A download running outside the phone engine (a desktop model pulled into Ollama). */
  let task = null;
  let modelName = '';
  let linkName = '';
  let response = '';
  let responseState = 'complete';

  // Project rippling latitude lines onto a sphere. The wide background moves at a
  // lower frame rate and is completely idle while a conversation is open.
  const orb = (() => {
    const surface = document.getElementById('orb');
    const signal = document.getElementById('signal');
    const ctx = surface?.getContext('2d');
    const sky = signal?.getContext('2d');
    if (!ctx || !sky) return { pulse() {}, set() {} };
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const { PI, cos, sin, abs, min, max } = Math;
    const TAU = 2 * PI;
    const state = { speaking: false, thinking: false, listening: false, error: false };
    const stars = Array.from({ length: 580 }, () => [Math.random(), Math.random(), Math.random()]);
    let energy = 0;
    let impulse = 0;
    let angle = 0;
    let tilt = 0;
    let gaze = 0;
    let time = 0;
    let quality = 1;
    let last = 0;
    let lastSky = 0;
    let redraw = true;
    let width = 0;
    let height = 0;
    let size = 0;
    let cost = 0;
    let frames = 0;

    function resize() {
      size = surface.clientHeight;
      width = signal.clientWidth;
      height = signal.clientHeight;
      const density = min(2, window.devicePixelRatio || 1);
      for (const [pen, w, h, scale] of [[ctx, size, size, density], [sky, width, height, min(density, 1.5)]]) {
        pen.canvas.width = Math.round(w * scale);
        pen.canvas.height = Math.round(h * scale);
        pen.setTransform(scale, 0, 0, scale, 0, 0);
      }
      redraw = true;
    }
    if (window.ResizeObserver) {
      const observer = new ResizeObserver(resize);
      observer.observe(surface);
      observer.observe(signal);
    }
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', (event) => {
      if (!motion.matches) gaze = (event.clientX / window.innerWidth - 0.5) * 0.6;
    }, { passive: true });
    resize();

    function spectrum(pen, x, y, w, h) {
      const ink = pen.createLinearGradient(x, y, w, h);
      const colors = state.error ? ['#ff9679', '#ff476b', '#d63698']
        : state.listening ? ['#70ffd5', '#09e9df', '#198fff']
        : state.thinking ? ['#1be4ff', '#7765ff', '#d25aff']
        : ['#24edff', '#188bff', '#9262ff'];
      colors.forEach((color, i) => ink.addColorStop(i / 2, color));
      return ink;
    }

    function drawSky() {
      sky.clearRect(0, 0, width, height);
      const mid = height / 2;
      const gradient = spectrum(sky, width * 0.1, 0, width * 0.9, 0);
      sky.fillStyle = gradient;
      for (const [x, y, z] of stars) {
        const r = 0.5 + z * z * 1.4;
        sky.globalAlpha = (0.4 + 0.25 * sin(time + x * 700)) * sin(PI * y) ** 2;
        sky.fillRect(x * width, y * height, r, r);
      }
      // The envelope fades toward the edges and narrows at the core.
      const lines = Math.round(34 * quality);
      const steps = min(210, Math.ceil(width / 6));
      sky.strokeStyle = gradient;
      for (let family = 0; family < 2; family++) {
        for (let row = 0; row <= lines; row++) {
          const f = row / lines;
          const phase = time * 0.37 + f * 1.6 + family * 3.8;
          sky.beginPath();
          for (let i = 0; i <= steps; i++) {
            const u = i / steps - 0.5;
            const shape = sin(PI * u * 2);
            const wave = sin(u * 13 + phase) + 0.45 * cos(u * 27 - phase * 1.3) + 0.6 * (f - 0.5);
            const y = mid + size * (0.092 + energy * 0.04) * shape * wave + size * 0.035 * sin(u * 21 + phase);
            const x = width * i / steps;
            sky.lineTo(x, y);
            if ((i * 7 + row * 31 + family) % 11 === 0) {
              sky.globalAlpha = 0.35 * abs(shape);
              sky.fillRect(x, y + sin(i * row) * 6, 1.4, 1.4);
            }
          }
          sky.globalAlpha = (row === 0 ? 0.29 : 0.04 + 0.047 * f) * (family ? 0.65 : 1);
          sky.lineWidth = row === 0 ? 1 : 0.7;
          sky.stroke();
        }
      }
      sky.globalAlpha = 1;
    }

    function drawSphere() {
      const c = size / 2;
      const small = size < 110;
      const radius = size * (small ? 0.378 : 0.309) * (1 + 0.012 * sin(time * 1.6) + energy * 0.038);
      const gradient = spectrum(ctx, c - radius, c - radius * 0.65, c + radius, c + radius * 0.65);
      ctx.clearRect(0, 0, size, size);
      ctx.save();
      ctx.translate(c, c);
      function arc(r, from = 0, to = TAU) {
        ctx.beginPath();
        ctx.arc(0, 0, r, from, to);
        ctx.stroke();
      }
      const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, c);
      halo.addColorStop(0, '#091838');
      halo.addColorStop(0.48, '#0b2857');
      halo.addColorStop(0.63, '#1257ab65');
      halo.addColorStop(1, '#046dff00');
      ctx.fillStyle = halo;
      ctx.fillRect(-c, -c, size, size);
      ctx.restore();
      ctx.strokeStyle = ctx.fillStyle = gradient;
      ctx.globalCompositeOperation = 'lighter';
      const scale = size / 380;
      if (!small) {
        ctx.save();
        ctx.translate(c, c);
        // Precise concentric scales and moving contact points frame the organic surface.
        const ring = size * 0.403;
        ctx.strokeStyle = ctx.fillStyle = state.error ? '#ff7098' : '#56cfff';
        ctx.lineWidth = 0.7;
        ctx.globalAlpha = 0.25;
        arc(ring);
        ctx.globalAlpha = 0.15;
        arc(size * 0.462);
        ctx.rotate(angle * 0.14);
        ctx.beginPath();
        for (let i = 0; i < 180; i++) {
          const theta = i * TAU / 180;
          const length = (i % 15 === 0 ? 8 : 2) * scale;
          ctx.moveTo(cos(theta) * (ring + 3), sin(theta) * (ring + 3));
          ctx.lineTo(cos(theta) * (ring + 3 + length), sin(theta) * (ring + 3 + length));
        }
        ctx.globalAlpha = 0.4;
        ctx.stroke();
        for (let i = 0; i < 5; i++) {
          const a = i * TAU / 5 + angle * (i % 2 ? 0.08 : -0.19);
          const r = i % 2 ? ring : size * 0.462;
          ctx.globalAlpha = 0.65;
          arc(r, a - 0.29, a);
          ctx.shadowBlur = 9;
          ctx.shadowColor = '#41cdff';
          ctx.beginPath();
          ctx.arc(r * cos(a), r * sin(a), 2 * scale, 0, TAU);
          ctx.fill();
          ctx.shadowBlur = 0;
        }
        ctx.restore();
      }

      // Each family wraps around a differently tilted axis. A small radial wave
      // brings adjacent strands together, forming bright ridges under additive light.
      const rows = small ? 18 : Math.floor(85 * quality);
      const steps = small ? 44 : Math.floor(170 * Math.sqrt(quality));
      const roll = -0.5 + tilt + sin(angle * 0.33) * 0.32;
      for (let layer = 0; layer < 2; layer++) {
        const pitch = sin(angle * 0.56 + layer * 2) * 0.38 + 0.28;
        const cr = cos(roll + layer * 1.34);
        const sr = sin(roll + layer * 1.34);
        const cp = cos(pitch);
        const sp = sin(pitch);
        for (let row = 1; row < rows; row++) {
          const phi = row / rows * PI;
          const a = cos(phi);
          const b = sin(phi);
          ctx.beginPath();
          for (let i = 0; i <= steps; i++) {
            const u = TAU * i / steps;
            const wave = sin(3 * u + angle + 5 * a) + 0.52 * sin(5 * u - 7 * a - angle * 0.75);
            const h = a + b * b * (0.145 + energy * 0.09) * wave;
            const r = b * (1 + 0.058 * wave * a + 0.028 * sin(6 * u + angle * 2 - 9 * a));
            const x = cos(u) * r;
            const z = sin(u) * r;
            const y = h * cp + z * sp;
            const depth = z * cp - h * sp;
            const k = radius * (1 + 0.085 * depth) * (layer ? 0.97 : 1);
            const sx = c + (x * cr - y * sr) * k;
            const sy = c + (x * sr + y * cr) * k;
            ctx.lineTo(sx, sy);
            if (!small && (i + row + layer) % 3 === 0) {
              const light = 0.4 + 0.33 * depth + 0.15 * sin(i * 18.4 + row * 21.7);
              ctx.globalAlpha = min(1, max(0.04, light));
              const dot = scale * (1.05 + light);
              ctx.fillRect(sx, sy, dot, dot);
            }
          }
          ctx.globalAlpha = (row % 11 === 1 ? 0.58 : 0.18) * (layer ? 0.7 : 1) + energy * 0.045;
          ctx.lineWidth = max(0.45, scale * (row % 11 === 1 ? 1 : 0.63));
          ctx.stroke();
        }
      }

      // Add soft light using a blurred copy of the actual filaments.
      ctx.globalAlpha = 0.58 + energy * 0.3;
      ctx.filter = 'blur(' + max(2, 7 * scale) + 'px)';
      ctx.drawImage(surface, 0, 0, size, size);
      ctx.filter = 'none';
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    }

    function frame(now) {
      requestAnimationFrame(frame);
      if (document.hidden || (motion.matches && !redraw)) return;
      const active = state.thinking || state.speaking || state.listening || impulse > 0.1;
      if (!redraw && now - last < (active ? 28 : size < 110 ? 84 : 46)) return;
      const dt = min(0.15, (now - last) / 1000);
      last = now;
      if (!size) return;
      const start = performance.now();
      if (!motion.matches) {
        time += dt;
        const level = state.speaking ? 0.25 + 0.23 * abs(sin(time * 10)) : state.listening ? 0.22 : state.thinking ? 0.15 : 0;
        energy += (max(impulse, level) - energy) * min(1, dt * 8);
        impulse *= Math.exp(-dt * 4);
        angle += dt * (0.49 + energy * 2.3 + (state.thinking ? 0.75 : 0));
        tilt += (gaze - tilt) * min(1, dt * 2.5);
      }
      if (width && (redraw || now - lastSky > 95)) {
        drawSky();
        lastSky = now;
      }
      drawSphere();
      redraw = false;
      cost += performance.now() - start;
      if (++frames === 20) {
        quality = max(0.48, min(1, quality + (cost > 220 ? -0.12 : cost < 120 ? 0.04 : 0)));
        cost = frames = 0;
      }
    }
    requestAnimationFrame(frame);
    return {
      set(name, value) {
        if (state[name] !== Boolean(value)) redraw = true;
        state[name] = Boolean(value);
      },
      pulse(amount = 0.3) { impulse = min(1, impulse + amount); }
    };
  })();
  const voiceButton = document.getElementById('voice');
  const talkButton = document.getElementById('voice-chat');
  if (typeof MutationObserver === 'function' && (voiceButton || talkButton)) {
    const syncListening = () => orb.set('listening', Boolean(
      voiceButton?.hasAttribute('data-listening') || talkButton?.hasAttribute('data-listening')
    ));
    const observer = new MutationObserver(syncListening);
    for (const node of [voiceButton, talkButton]) {
      if (node) observer.observe(node, { attributes: true, attributeFilter: ['data-listening'] });
    }
  }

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
      entry.node = item;
      paintProgress(entry);
      return item;
    }));
  }

  /* A running entry with progress carries a bar and a line of detail under its title. It is updated in place,
     so the entry does not slide in again on every tick. */
  function paintProgress(entry) {
    const item = entry.node;
    if (!item) return;
    let box = item.querySelector('.log-progress');
    if (typeof entry.percent !== 'number') {
      box?.remove();
      return;
    }
    if (!box) {
      box = document.createElement('div');
      box.className = 'log-progress';
      const bar = document.createElement('div');
      bar.className = 'meter';
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-valuemin', '0');
      bar.setAttribute('aria-valuemax', '100');
      bar.append(document.createElement('span'));
      const note = document.createElement('small');
      box.append(bar, note);
      item.append(box);
    }
    const bar = box.firstElementChild;
    const busy = entry.percent < 0;
    bar.classList.toggle('busy', busy);
    bar.firstElementChild.style.width = busy ? '' : Math.max(0, Math.min(100, entry.percent)) + '%';
    if (busy) bar.removeAttribute('aria-valuenow');
    else bar.setAttribute('aria-valuenow', String(entry.percent));
    box.lastElementChild.textContent = entry.note || (busy ? 'Starting…' : entry.percent + '%');
  }

  /* progress(title, percent, note) puts a bar under the running log entry with that title; percent -1 shows a
     busy bar. progress(title, null, state) ends it and settles the entry as complete or error. */
  function progress(title, percent, note) {
    const text = String(title || '').trim();
    const entry = log.find((item) => item.title === text && item.state === 'running');
    if (typeof percent !== 'number') {
      if (task && task.title === text) task = null;
      if (entry) {
        delete entry.percent;
        delete entry.note;
        entry.state = note === 'error' ? 'error' : 'complete';
        if (entry.node) entry.node.dataset.state = entry.state;
        paintProgress(entry);
      }
      render();
      return;
    }
    task = { title: text, percent, note: note || '' };
    if (entry) {
      entry.percent = percent;
      entry.note = note || '';
      paintProgress(entry);
    }
    render();
  }

  function push(title, state) {
    const text = String(title || '').trim();
    if (!text) return;
    const stateName = state || 'complete';
    const previous = log[0];
    if (previous && previous.title === text && previous.state === stateName) return;
    log.unshift({ title: text, state: stateName, time: stamp() });
    log.length = Math.min(log.length, 40);
    paintLog();
    render();
  }

  function setModel(name, link) {
    if (modelName !== (name || '') || linkName !== (link || '')) {
      response = '';
      orb.set('error', false);
    }
    modelName = name || '';
    linkName = name ? (link || '') : '';
    render();
  }

  function commandState(title, running) {
    command = running ? { title: title || 'Command', state: 'running' } : null;
    orb.set('thinking', running);
    if (running) {
      response = '';
      orb.set('error', false);
    }
    render();
  }

  function showReply(text, state) {
    response = String(text || '').trim();
    responseState = state === 'error' ? 'error' : 'complete';
    orb.set('error', responseState === 'error');
    orb.pulse(0.5);
    if (response) push(response.length > 180 ? response.slice(0, 177) + '…' : response, responseState);
    render();
  }

  /* Each status around the orb shows a small label over its value, and lights up when it is live. */
  function stat(node, name, value, live) {
    if (!node) return;
    let label = node.firstElementChild;
    let text = label && label.nextElementSibling;
    if (!text) {
      label = document.createElement('i');
      text = document.createElement('b');
      node.replaceChildren(label, text);
    }
    const previous = text.textContent;
    label.textContent = name;
    text.textContent = value;
    node.title = name + ' · ' + value;
    if (previous && previous !== value) {
      /* Restart the flash: the value changed, so the label lights up and its trace pulses into the core. */
      node.removeAttribute('data-flash');
      void node.offsetWidth;
      node.setAttribute('data-flash', '');
    }
    node.toggleAttribute('data-live', live);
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
        : task
          ? { phase: 'download', title: task.title, detail: task.title + (task.note ? ' · ' + task.note : ''), percent: task.percent }
          : response
          ? { phase: responseState, title: 'Reply', detail: response, percent: -1 }
          : native.phase === 'ready' || native.phase === 'error'
            ? native
            : modelName ? { phase: 'ready', title: modelName, detail: linkName, percent: -1 }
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
    const engine = { download: 'downloading', update: 'updating', loading: 'loading', ready: 'ready', error: 'needs attention' }[native.phase];
    stat(engineNode, 'Engine', engine || (command ? 'working' : 'standing by'), engine === 'ready' || Boolean(command));
    stat(modelNode, 'Model', modelName || 'none loaded', Boolean(modelName));
    const link = linkName || (native.phase === 'ready' ? 'on this phone' : '');
    stat(linkNode, 'Link', link || 'not connected', Boolean(link));
    document.body.dataset.core = view.phase;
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
    progress,
    setModel,
    commandState,
    showReply,
    pulse: (amount) => orb.pulse(amount),
    speaking: (value) => orb.set('speaking', value),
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
    if (native.title && !linkName) modelName = native.title;
    const phaseChanged = native.phase !== previousPhase;
    if (phaseChanged && !command) {
      response = '';
      orb.set('error', native.phase === 'error');
    }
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
