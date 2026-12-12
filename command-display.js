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

  /* The orb: a wireframe sphere inside segmented rings and a particle halo, drawn on a 2D canvas.
     It moves with Goliath's output: each streamed word and each spoken word adds energy. */
  const orb = (() => {
    const canvas = document.getElementById('orb');
    const ctx = canvas && canvas.getContext && canvas.getContext('2d');
    if (!ctx) return { pulse() {}, set() {} };
    const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const state = { speaking: false, listening: false, thinking: false, error: false };
    let size = 0;
    let energy = 0;
    let target = 0;
    let clock = 0;
    let spin = 0;
    let lastFrame = 0;
    let lastDraw = 0;

    function unit(v) {
      const n = Math.hypot(v[0], v[1], v[2]);
      return [v[0] / n, v[1] / n, v[2] / n];
    }
    const g = (1 + Math.sqrt(5)) / 2;
    function mesh(depth) {
      const points = [[-1, g, 0], [1, g, 0], [-1, -g, 0], [1, -g, 0], [0, -1, g], [0, 1, g], [0, -1, -g], [0, 1, -g], [g, 0, -1], [g, 0, 1], [-g, 0, -1], [-g, 0, 1]].map(unit);
      let faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
      for (let level = 0; level < depth; level += 1) {
        const mids = new Map();
        const mid = (a, b) => {
          const key = a < b ? a + ':' + b : b + ':' + a;
          if (!mids.has(key)) {
            mids.set(key, points.length);
            points.push(unit([points[a][0] + points[b][0], points[a][1] + points[b][1], points[a][2] + points[b][2]]));
          }
          return mids.get(key);
        };
        const next = [];
        for (const [a, b, c] of faces) {
          const ab = mid(a, b);
          const bc = mid(b, c);
          const ca = mid(c, a);
          next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
        }
        faces = next;
      }
      const seen = new Set();
      const edges = [];
      for (const [a, b, c] of faces) {
        for (const [m, n] of [[a, b], [b, c], [c, a]]) {
          const key = m < n ? m + ':' + n : n + ':' + m;
          if (!seen.has(key)) {
            seen.add(key);
            edges.push([m, n]);
          }
        }
      }
      return {
        points,
        edges,
        phases: points.map((point, index) => index * 2.399 + point[1] * 3),
        projected: points.map(() => [0, 0, 0])
      };
    }
    /* A finer mesh when the orb is large enough to show it. */
    const coarse = mesh(2);
    let fine = null;
    const segments = 44;
    const levels = [new Float32Array(segments), new Float32Array(segments)];
    const halo = [0, 1, 2].map((ring) => {
      const dots = [];
      const count = 300 + ring * 50;
      for (let i = 0; i < count; i += 1) {
        dots.push({
          angle: (i / count) * Math.PI * 2 + Math.random() * 0.02,
          drift: (Math.random() - 0.5) * (Math.random() < 0.12 ? 3.2 : 1),
          size: Math.random() < 0.2 ? 1.6 : 1
        });
      }
      return dots;
    });

    /* Two tilted orbits circle the sphere; their dots pass behind it and in front of it. */
    const orbits = [
      { tilt: 0.34, roll: 0.36, speed: 0.55, radius: 1.58, dots: Array.from({ length: 14 }, (_, i) => i / 14 + Math.random() * 0.02) },
      { tilt: 0.46, roll: -0.5, speed: -0.4, radius: 1.36, dots: Array.from({ length: 9 }, (_, i) => i / 9 + Math.random() * 0.03) }
    ];
    function orbitPoint(orbit, angle, R, c) {
      const r = R * orbit.radius;
      const x0 = Math.cos(angle) * r;
      const z0 = Math.sin(angle) * r;
      const y0 = -z0 * Math.sin(orbit.tilt);
      const z = z0 * Math.cos(orbit.tilt);
      const cr = Math.cos(orbit.roll);
      const sr = Math.sin(orbit.roll);
      return [c + x0 * cr - y0 * sr, c + x0 * sr + y0 * cr, z / r];
    }
    function orbitPass(front, R, c, tone, e) {
      const steps = 120;
      for (const orbit of orbits) {
        ctx.lineWidth = front ? 1.4 : 0.9;
        ctx.strokeStyle = 'rgba(' + tone + ',' + (front ? 0.62 + e * 0.38 : 0.22).toFixed(3) + ')';
        ctx.beginPath();
        let open = false;
        for (let i = 0; i <= steps; i += 1) {
          const [x, y, z] = orbitPoint(orbit, (i / steps) * Math.PI * 2, R, c);
          if ((z > 0) === front) {
            if (open) ctx.lineTo(x, y); else ctx.moveTo(x, y);
            open = true;
          } else {
            open = false;
          }
        }
        ctx.stroke();
        for (const dot of orbit.dots) {
          const [x, y, z] = orbitPoint(orbit, dot * Math.PI * 2 + spin * orbit.speed, R, c);
          if ((z > 0) !== front) continue;
          const size = (front ? 1.6 : 1) * (1 + z * 0.5) * (1 + e * 0.8) * Math.max(1, R / 90);
          ctx.fillStyle = 'rgba(' + (front ? '235,253,255' : tone) + ',' + (front ? 0.95 : 0.4) + ')';
          ctx.beginPath();
          ctx.arc(x, y, size, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    function fit() {
      const box = canvas.getBoundingClientRect();
      const next = Math.round(Math.min(box.width, box.height));
      if (!next || next === size) return;
      size = next;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(size * ratio);
      canvas.height = Math.round(size * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    }

    function draw(time) {
      const s = size;
      const c = s / 2;
      const e = energy;
      const tone = state.error ? '255,170,200' : '79,224,200';
      ctx.clearRect(0, 0, s, s);

      const glow = ctx.createRadialGradient(c, c, s * 0.1, c, c, s * 0.5);
      glow.addColorStop(0, 'rgba(' + tone + ',' + (0.1 + e * 0.16).toFixed(3) + ')');
      glow.addColorStop(1, 'rgba(' + tone + ',0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, s, s);

      /* Particle halo: three rippling rings that swell with energy. */
      for (let ring = 0; ring < halo.length; ring += 1) {
        const base = s * (0.385 + ring * 0.027);
        const turn = spin * (ring === 1 ? -0.05 : 0.04);
        ctx.fillStyle = 'rgba(' + tone + ',' + (0.6 - ring * 0.13).toFixed(2) + ')';
        for (const dot of halo[ring]) {
          const angle = dot.angle + turn;
          const wave = Math.sin(angle * 3 + time * 0.8 + ring) * 0.028
            + Math.sin(angle * 7 - time * 1.3 + ring * 2) * 0.011 * (1 + e * 4)
            + Math.sin(angle * 13 + time * 2.1 + ring) * 0.036 * e;
          const radius = Math.min(base * (1 + wave) + dot.drift * s * 0.007 * (1 + e * 2), s * 0.495);
          ctx.fillRect(c + Math.cos(angle) * radius, c + Math.sin(angle) * radius, dot.size, dot.size);
        }
      }

      /* Guide rings and the two rows of segments that light up like a level meter. */
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(' + tone + ',0.22)';
      for (const radius of [0.352, 0.243]) {
        ctx.beginPath();
        ctx.arc(c, c, s * radius, 0, Math.PI * 2);
        ctx.stroke();
      }
      const step = (Math.PI * 2) / segments;
      for (let row = 0; row < 2; row += 1) {
        const radius = s * (row ? 0.322 : 0.277);
        const turn = spin * (row ? -0.07 : 0.1);
        ctx.lineWidth = s * (row ? 0.026 : 0.04);
        for (let i = 0; i < segments; i += 1) {
          const start = i * step + turn;
          const rest = 0.2 + 0.26 * Math.sin(i * step * (row ? 3 : 2) - time * 0.6 + row * 1.7);
          const level = Math.max(rest, levels[row][i]);
          ctx.strokeStyle = 'rgba(' + (state.error ? '214,90,140' : '46,176,222') + ',' + Math.max(0.07, Math.min(1, 0.1 + level * 0.9)).toFixed(3) + ')';
          ctx.beginPath();
          ctx.arc(c, c, radius, start + step * 0.09, start + step * 0.91);
          ctx.stroke();
        }
      }

      /* The sphere: rotate, let the surface ripple with energy, draw far edges faint and near edges bright. */
      const { points, edges, phases, projected } = s >= 200 ? (fine || (fine = mesh(3))) : coarse;
      const breathe = 1 + 0.025 * Math.sin(time * 1.5) + e * 0.07;
      const R = s * 0.185 * breathe;
      const yaw = spin * 0.32;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const cosX = Math.cos(0.38);
      const sinX = Math.sin(0.38);
      for (let i = 0; i < points.length; i += 1) {
        const p = points[i];
        const swell = 1 + e * 0.1 * Math.sin(time * 7 + phases[i]);
        const z0 = -p[0] * sinY + p[2] * cosY;
        const x = (p[0] * cosY + p[2] * sinY) * swell;
        const y = (p[1] * cosX - z0 * sinX) * swell;
        const z = p[1] * sinX + z0 * cosX;
        const depth = 1 + z * 0.1;
        projected[i][0] = c + x * R * depth;
        projected[i][1] = c + y * R * depth;
        projected[i][2] = z;
      }
      orbitPass(false, R, c, tone, e);
      const body = ctx.createRadialGradient(c - R * 0.3, c - R * 0.35, R * 0.1, c, c, R);
      body.addColorStop(0, '#12404a');
      body.addColorStop(1, '#04141a');
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.arc(c, c, R, 0, Math.PI * 2);
      ctx.fill();
      const bands = [[-2, 0, 0.07], [0, 0.4, 0.45], [0.4, 0.75, 0.7], [0.75, 2, 0.95]];
      ctx.lineWidth = s < 200 ? 0.6 : 0.75;
      for (const [near, far, alpha] of bands) {
        ctx.strokeStyle = 'rgba(232,250,252,' + alpha + ')';
        ctx.beginPath();
        for (const [a, b] of edges) {
          const z = (projected[a][2] + projected[b][2]) / 2;
          if (z < near || z >= far) continue;
          ctx.moveTo(projected[a][0], projected[a][1]);
          ctx.lineTo(projected[b][0], projected[b][1]);
        }
        ctx.stroke();
      }
      const rim = state.error ? '255,190,214' : state.listening ? '115,230,255' : '255,255,255';
      ctx.strokeStyle = 'rgba(' + rim + ',' + (0.16 + e * 0.2).toFixed(3) + ')';
      ctx.lineWidth = Math.max(4, s * 0.03);
      ctx.beginPath();
      ctx.arc(c, c, R * 1.02, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(' + rim + ',0.96)';
      ctx.lineWidth = Math.max(1.4, s * 0.009);
      ctx.beginPath();
      ctx.arc(c, c, R * 1.02, 0, Math.PI * 2);
      ctx.stroke();
      orbitPass(true, R, c, tone, e);
    }

    function frame(now) {
      requestAnimationFrame(frame);
      if (document.hidden) {
        lastFrame = now;
        return;
      }
      const lively = energy > 0.02 || target > 0.02 || state.speaking || state.listening || state.thinking;
      if (now - lastDraw < (calm ? 120 : lively ? 15 : 30)) return;
      const dt = Math.min(0.1, (now - (lastFrame || now)) / 1000);
      lastFrame = now;
      lastDraw = now;
      fit();
      if (!size) return;
      clock += dt;
      const time = calm ? clock * 0.25 : clock;
      if (state.speaking) {
        /* Speech has no readable waveform in the browser, so shape a syllable-like rhythm while it talks. */
        target = Math.max(target, 0.3 + 0.38 * Math.abs(Math.sin(clock * 9.5)) * (0.55 + 0.45 * Math.sin(clock * 2.3 + 1)) + Math.random() * 0.08);
      } else if (state.listening) {
        target = Math.max(target, 0.2 + 0.1 * Math.sin(clock * 4));
      } else if (state.thinking) {
        target = Math.max(target, 0.1 + 0.04 * Math.sin(clock * 6));
      }
      energy += (target - energy) * Math.min(1, dt * (target > energy ? 16 : 5));
      target *= Math.pow(0.02, dt);
      spin += dt * (calm ? 0.2 : 1) * (1 + energy * 4 + (state.thinking ? 2.5 : 0));
      const fade = Math.pow(0.03, dt);
      for (const row of levels) {
        for (let i = 0; i < segments; i += 1) {
          row[i] *= fade;
          if (Math.random() < energy * dt * 9) row[i] = Math.max(row[i], energy * (0.55 + Math.random() * 0.6));
        }
      }
      draw(time);
    }
    requestAnimationFrame(frame);

    return {
      pulse(amount) {
        target = Math.min(1, target + (typeof amount === 'number' ? amount : 0.3));
      },
      set(name, value) {
        state[name] = Boolean(value);
      }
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
    orb.set('thinking', running);
    if (running) orb.set('error', false);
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
    label.textContent = name;
    text.textContent = value;
    node.title = name + ' · ' + value;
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
