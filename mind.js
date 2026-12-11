(() => {
  const surface = document.querySelector('#mind');
  const context = surface.getContext('2d');
  const controls = document.querySelector('#scene-controls');
  const motionButton = document.querySelector('#motion');
  const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');

  if (!context) {
    surface.hidden = true;
    document.querySelector('#axis').hidden = true;
    document.querySelector('#scene-fallback').hidden = false;
    return;
  }

  const tau = 2 * Math.PI;
  const rows = 40;
  const columns = 72;
  const points = [];
  const links = [];
  const bridges = [];
  const particles = [];
  const initialTurn = -1.09;
  const initialTilt = -.22;
  let seed = 42;
  function random() {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 4294967296;
  }

  for (const side of [-1, 1]) {
    const offset = points.length;
    for (let row = 0; row <= rows; row++) {
      const latitude = Math.PI * row / rows;
      const height = Math.cos(latitude);
      const radius = Math.sin(latitude);
      for (let col = 0; col < columns; col++) {
        const angle = tau * col / columns;
        const x = radius * Math.cos(angle);
        const z = radius * Math.sin(angle);
        const fold = Math.sin(17 * z + 3 * Math.sin(7 * height + side * 1.7) + 5 * x)
          * Math.cos(12 * height - 3 * z + Math.sin(12 * x));
        const ridge = 1 + .1 * fold + .024 * Math.sin(26 * x + 9 * height);
        const index = points.length;
        const inner = .39 + .54 * x * ridge;
        const lowerContour = .13 * Math.max(0, -height) * (1 - z);
        points.push({
          x: side * Math.max(.023, inner) * (1 - .2 * z ** 2),
          y: height * .67 * ridge + lowerContour + .09 * Math.cos(z * 2.2),
          z: z * 1.08 * ridge,
          light: random(),
          fold
        });
        if (row > 0) links.push([index, index - columns]);
        if (row > 0 && row < rows) links.push([index, offset + row * columns + (col + 1) % columns]);
        if (row > 0 && col % 4 === 0) links.push([index, offset + (row - 1) * columns + (col + 1) % columns]);
        if (side > 0 && row > 8 && row < 32 && col > 23 && col < 49 && random() < .033) {
          bridges.push([index - offset, index, random()]);
        }
      }
    }
  }

  function addLowerMesh(rowCount, columnCount, shape) {
    const offset = points.length;
    for (let row = 0; row <= rowCount; row++) {
      const latitude = Math.PI * row / rowCount;
      const radius = Math.sin(latitude);
      const y = Math.cos(latitude);
      for (let col = 0; col < columnCount; col++) {
        const angle = tau * col / columnCount;
        const index = points.length;
        const position = shape(radius * Math.cos(angle), y, radius * Math.sin(angle), angle);
        points.push({ ...position, light: random(), fold: 0 });
        if (row > 0) links.push([index, index - columnCount]);
        if (row > 0 && row < rowCount) links.push([index, offset + row * columnCount + (col + 1) % columnCount]);
      }
    }
  }
  addLowerMesh(17, 42, (x, y, z, angle) => {
    const folds = 1 + Math.sin(angle * 9 + y * 7) * .08;
    return { x: x * .49 * folds, y: -.35 + y * .22 * folds, z: -.57 + z * .32 * folds };
  });
  addLowerMesh(11, 28, (x, y, z) => ({
    x: x * .14, y: -.48 + y * .29, z: -.37 + y * .14 + z * .15
  }));

  for (let i = 0; i < 125; i++) {
    const angle = random() * tau;
    const distance = 1.04 + random() * .85;
    particles.push([Math.cos(angle) * distance, (random() - .5) * 1.58, Math.sin(angle) * distance, random()]);
  }

  const projected = points.map(() => new Float32Array(3));
  const particlePosition = new Float32Array(3);
  const surfaceColors = ['#6665f025', '#756fee46', '#489cef60', '#5ad1fa91', '#a3eeffbb'];
  let width = 0;
  let height = 0;
  let turn = initialTurn;
  let tilt = initialTilt;
  let elapsed = 0;
  let lastFrame;
  let frame = 0;
  let paused = motionPreference.matches;
  let pointer;
  let scale = 1;
  let cx = 0;
  let cy = 0;
  let glow;

  function ring(radius, start, end, color, lineWidth = 1, flatten = 1, offset = 0) {
    context.beginPath();
    context.ellipse(cx, cy + offset, radius, radius * flatten, 0, start, end);
    context.lineWidth = lineWidth;
    context.strokeStyle = color;
    context.stroke();
  }

  function drawReticle(busy) {
    const rotation = elapsed * .31;
    ring(scale * 1.16, 0, tau, '#5a9ad947');
    ring(scale * 1.04, 0, tau, '#589bd13f');
    ring(scale * 1.105, rotation, rotation + 1.3, busy ? '#b398ff' : '#59ddffc9', 2);
    ring(scale * 1.105, rotation + Math.PI, rotation + Math.PI + .76, '#9b8bffcc', 2);
    ring(scale * 1.3, 0, tau, '#438fc560', 1, .24, scale * .47);
    ring(scale * 1.22, .2, 2.8, '#6cddff82', 1, .24, scale * .47);
    ring(scale * .83, 0, tau, '#438fc54b', 1, .24, scale * .67);

    for (const major of [false, true]) {
      const radius = scale * 1.19;
      const length = major ? 8 : 3;
      context.beginPath();
      for (let i = 0; i < 120; i++) {
        if ((i % 10 === 0) !== major) continue;
        const angle = i / 120 * tau;
        const x = Math.cos(angle);
        const y = Math.sin(angle);
        context.moveTo(cx + radius * x, cy + radius * y);
        context.lineTo(cx + (radius + length) * x, cy + (radius + length) * y);
      }
      context.strokeStyle = major ? '#80c8f9b7' : '#5296c970';
      context.lineWidth = 1;
      context.stroke();
    }
  }

  function draw() {
    if (!width || !height) return;
    const busy = document.body.classList.contains('processing');
    context.clearRect(0, 0, width, height);
    context.fillStyle = glow;
    context.fillRect(0, 0, width, height);
    drawReticle(busy);

    const yaw = turn + elapsed * .225;
    const cosYaw = Math.cos(yaw);
    const sinYaw = Math.sin(yaw);
    const cosTilt = Math.cos(tilt);
    const sinTilt = Math.sin(tilt);
    function project(x, y, z, output) {
      const rx = x * cosYaw - z * sinYaw;
      const rz = x * sinYaw + z * cosYaw;
      const ry = y * cosTilt - rz * sinTilt;
      const depth = y * sinTilt + rz * cosTilt;
      const perspective = scale * 3.8 / (3.8 - depth);
      output[0] = cx + rx * perspective;
      output[1] = cy - ry * perspective;
      output[2] = depth;
    }

    for (let i = 0; i < points.length; i++) {
      const { x, y, z } = points[i];
      project(x, y, z, projected[i]);
    }
    const bands = surfaceColors.map(() => new Path2D());
    for (const [a, b] of links) {
      const start = projected[a];
      const end = projected[b];
      const depth = (start[2] + end[2]) / 2;
      const band = bands[Math.min(4, Math.max(0, Math.floor((depth + 1) * 2.5)))];
      band.moveTo(start[0], start[1]);
      band.lineTo(end[0], end[1]);
    }
    for (let i = 0; i < bands.length; i++) {
      context.strokeStyle = surfaceColors[i];
      context.lineWidth = .56 + i * .095;
      context.stroke(bands[i]);
    }

    const waveSpeed = busy ? 8 : 3;
    for (let i = 0; i < points.length; i++) {
      const { light, fold, z } = points[i];
      const [x, y, depth] = projected[i];
      if (light < .925 || depth < -.28) continue;
      const pulse = Math.max(0, Math.sin(elapsed * waveSpeed - z * 8 + fold * 2)) ** 9;
      const intensity = pulse * (busy ? .86 : .55);
      if (intensity > .28) {
        context.beginPath();
        context.fillStyle = 'rgba(110,184,255,' + intensity * .19 + ')';
        context.arc(x, y, 3 + intensity * 5, 0, tau);
        context.fill();
      }
      context.beginPath();
      context.fillStyle = 'rgba(183,235,255,' + (.15 + intensity) + ')';
      context.arc(x, y, .75 + intensity * 1.65, 0, tau);
      context.fill();
    }

    for (const [a, b, phase] of bridges) {
      const progress = (elapsed * (busy ? .95 : .31) + phase) % 1;
      const start = projected[a];
      const end = projected[b];
      const opacity = Math.sin(progress * Math.PI) * (busy ? .85 : .36);
      context.strokeStyle = 'rgba(169,145,255,' + opacity * .37 + ')';
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(start[0], start[1]);
      context.lineTo(end[0], end[1]);
      context.stroke();
      context.fillStyle = 'rgba(213,194,255,' + opacity + ')';
      context.beginPath();
      context.arc(start[0] + (end[0] - start[0]) * progress, start[1] + (end[1] - start[1]) * progress, busy ? 2.5 : 1.6, 0, tau);
      context.fill();
    }

    for (const [px, py, pz, light] of particles) {
      project(px, py, pz, particlePosition);
      const [x, y, depth] = particlePosition;
      const size = 1 + Math.max(0, depth) * .95;
      context.fillStyle = 'rgba(130,210,255,' + (.13 + light * .48) + ')';
      context.fillRect(x, y, size, size);
    }
  }

  function animate(now) {
    frame = 0;
    if (paused || !width || !height || document.hidden) return;
    if (lastFrame !== undefined) elapsed += Math.min((now - lastFrame) / 1000, .1);
    lastFrame = now;
    draw();
    schedule();
  }

  function stopFrame() {
    cancelAnimationFrame(frame);
    frame = 0;
    lastFrame = undefined;
  }

  function schedule() {
    if (!paused && !document.hidden && width && height && !frame) frame = requestAnimationFrame(animate);
  }

  function setPaused(value) {
    paused = value;
    motionButton.textContent = paused ? 'Resume motion' : 'Pause motion';
    motionButton.setAttribute('aria-pressed', String(paused));
    if (paused) stopFrame();
    else schedule();
  }

  function resize() {
    width = surface.clientWidth;
    height = surface.clientHeight;
    if (!width || !height) {
      stopFrame();
      return;
    }
    const ratio = Math.min(devicePixelRatio || 1, 3);
    surface.width = Math.round(width * ratio);
    surface.height = Math.round(height * ratio);
    context.setTransform(surface.width / width, 0, 0, surface.height / height, 0, 0);
    scale = Math.min(width / 2.82, height / 2.54);
    cx = width / 2;
    cy = height * .49;
    glow = context.createRadialGradient(cx, cy, 0, cx, cy, scale * 1.26);
    glow.addColorStop(0, '#2b74ab42');
    glow.addColorStop(.52, '#2c6ab029');
    glow.addColorStop(1, '#0b173000');
    draw();
    schedule();
  }

  function rotate(yaw, pitch) {
    turn += yaw;
    tilt = Math.max(-1.15, Math.min(1.15, tilt + pitch));
    if (paused) draw();
  }

  function reset() {
    turn = initialTurn;
    tilt = initialTilt;
    elapsed = 0;
    if (paused) draw();
  }

  new ResizeObserver(resize).observe(surface);
  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopFrame();
    else schedule();
  });
  new MutationObserver(() => {
    if (paused) draw();
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  surface.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    surface.setPointerCapture(pointer.id);
  });
  surface.addEventListener('pointermove', (event) => {
    if (event.pointerId !== pointer?.id) return;
    rotate((event.clientX - pointer.x) * .012, (event.clientY - pointer.y) * .009);
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    surface.addEventListener(type, (event) => {
      if (event.pointerId === pointer?.id) pointer = undefined;
    });
  }
  const arrows = {
    ArrowLeft: [-.14, 0], ArrowRight: [.14, 0],
    ArrowUp: [0, -.11], ArrowDown: [0, .11]
  };
  surface.addEventListener('keydown', (event) => {
    if (event.key === 'Home') {
      event.preventDefault();
      reset();
    } else if (Object.hasOwn(arrows, event.key)) {
      event.preventDefault();
      rotate(...arrows[event.key]);
    }
  });

  controls.hidden = false;
  motionButton.addEventListener('click', () => setPaused(!paused));
  document.querySelector('#reset-orbit').addEventListener('click', reset);
  motionPreference.addEventListener('change', (event) => setPaused(event.matches));
  setPaused(paused);
})();
