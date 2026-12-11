const surface = document.querySelector('#mind');
const ctx = surface.getContext('2d');
const motionButton = document.querySelector('#motion');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const tau = 2 * Math.PI;
const rows = 35;
const columns = 66;
const points = [];
const links = [];
const particles = [];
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
    for (let col = 0; col < columns; col++) {
      const angle = tau * col / columns;
      const width = Math.sin(latitude);
      const x = width * Math.cos(angle);
      const z = width * Math.sin(angle);
      const fold = Math.sin(16 * z + 3 * Math.sin(7 * height + side * 2) + 5 * x)
        * Math.cos(11 * height - 3 * z + Math.sin(12 * x));
      const ridge = 1 + .16 * fold + .045 * Math.sin(26 * x + 9 * height);
      const index = points.length;
      points.push({
        x: side * (.48 + .45 * x * ridge) + .013 * Math.sin(10 * z),
        y: height * .69 * ridge + .12 * Math.cos(z * 2),
        z: z * .95 * ridge,
        light: random(),
        fold
      });
      if (row > 0) links.push([index, index - columns]);
      links.push([index, offset + row * columns + (col + 1) % columns]);
      if (row > 0 && col % 3 === 0) links.push([index, offset + (row - 1) * columns + (col + 1) % columns]);
    }
  }
}
for (let i = 0; i < 115; i++) {
  const angle = random() * tau;
  const distance = 1.08 + random() * .8;
  particles.push([Math.cos(angle) * distance, (random() - .5) * 1.5, Math.sin(angle) * distance, random()]);
}
let width = 0;
let height = 0;
let turn = -.52;
let tilt = -.32;
let clock = 0;
let previous;
let frame = 0;
let paused = reducedMotion.matches;
let dragging;

function ring(cx, cy, radius, start, end, color, lineWidth = 1, flatten = 1) {
  ctx.beginPath();
  ctx.ellipse(cx, cy, radius, radius * flatten, 0, start, end);
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = color;
  ctx.stroke();
}
function draw() {
  if (!ctx || !width || !height) return;
  const cx = width / 2;
  const cy = height * .49;
  const scale = Math.min(width / 3.42, height / 2.44);
  const busy = document.body.classList.contains('processing');
  ctx.clearRect(0, 0, width, height);
  ring(cx, cy, scale * 1.17, 0, tau, '#5199d339');
  ring(cx, cy, scale * 1.04, 0, tau, '#488fbd35');
  ring(cx, cy, scale * 1.12, clock * .36, clock * .36 + 1.36, '#52caffae', 2);
  ring(cx, cy, scale * 1.12, clock * .36 + Math.PI, clock * .36 + Math.PI + .88, '#787bebb0', 2);
  ring(cx, cy + scale * .35, scale * 1.26, 0, tau, '#3d8ec26b', 1, .22);
  ring(cx, cy + scale * .35, scale * 1.26, .23, 2.6, '#6cddffa0', 1.5, .22);

  for (let i = 0; i < 120; i++) {
    const angle = i / 120 * tau;
    const r = scale * 1.2;
    const tick = i % 10 === 0 ? 8 : 3;
    ctx.beginPath();
    ctx.moveTo(cx + r * Math.cos(angle), cy + r * Math.sin(angle));
    ctx.lineTo(cx + (r + tick) * Math.cos(angle), cy + (r + tick) * Math.sin(angle));
    ctx.strokeStyle = i % 10 === 0 ? '#73c6ee96' : '#5296c958';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  const yaw = turn + clock * .27;
  const cosYaw = Math.cos(yaw);
  const sinYaw = Math.sin(yaw);
  const cosTilt = Math.cos(tilt);
  const sinTilt = Math.sin(tilt);
  function project(x, y, z) {
    const rx = x * cosYaw - z * sinYaw;
    const rz = x * sinYaw + z * cosYaw;
    const ry = y * cosTilt - rz * sinTilt;
    const depth = y * sinTilt + rz * cosTilt;
    const perspective = scale * 3.45 / (3.45 - depth);
    return [cx + rx * perspective, cy - ry * perspective, depth];
  }

  const projected = points.map(({ x, y, z }) => project(x, y, z));
  for (let layer = 0; layer < 4; layer++) {
    ctx.beginPath();
    for (const [a, b] of links) {
      const start = projected[a];
      const end = projected[b];
      const depth = (start[2] + end[2]) / 2;
      const band = Math.min(3, Math.max(0, Math.floor((depth + 1) * 2)));
      if (band !== layer) continue;
      ctx.moveTo(start[0], start[1]);
      ctx.lineTo(end[0], end[1]);
    }
    ctx.strokeStyle = ['#4e63f033', '#5486ee56', '#39b4ef75', '#75dcffa1'][layer];
    ctx.lineWidth = [.55, .65, .75, .9][layer];
    ctx.stroke();
  }
  for (let i = 0; i < points.length; i++) {
    const { light, fold, z } = points[i];
    const [x, y, depth] = projected[i];
    if (light < .91 || depth < -.2) continue;
    const pulse = Math.max(0, Math.sin(clock * (busy ? 9 : 3) - z * 8 + fold * 2)) ** 8;
    const glow = pulse * (busy ? .8 : .43);
    ctx.fillStyle = 'rgba(127,218,255,' + (.13 + glow) + ')';
    ctx.beginPath();
    ctx.arc(x, y, .75 + glow * 2.1, 0, tau);
    ctx.fill();
    if (glow > .3) {
      ctx.fillStyle = 'rgba(106,193,255,' + glow * .19 + ')';
      ctx.beginPath();
      ctx.arc(x, y, 3 + glow * 5, 0, tau);
      ctx.fill();
    }
  }
  for (const [px, py, pz, light] of particles) {
    const [x, y, depth] = project(px, py, pz);
    ctx.fillStyle = 'rgba(117,210,255,' + (.1 + light * .32) + ')';
    ctx.fillRect(x, y, 1 + Math.max(0, depth) * .8, 1 + Math.max(0, depth) * .8);
  }
}

function animate(now) {
  frame = 0;
  if (paused || !width || !height || document.hidden) return;
  if (previous !== undefined) clock += Math.min((now - previous) / 1000, .05);
  previous = now;
  draw();
  schedule();
}
function schedule() {
  if (!paused && !document.hidden && width && height && !frame) frame = requestAnimationFrame(animate);
}
function setPaused(value) {
  paused = value;
  previous = undefined;
  motionButton.textContent = paused ? 'Resume motion' : 'Pause motion';
  motionButton.setAttribute('aria-pressed', String(paused));
  schedule();
}
if (ctx) {
  new ResizeObserver(([entry]) => {
    width = entry.contentRect.width;
    height = entry.contentRect.height;
    if (!width || !height) return;
    const ratio = Math.min(devicePixelRatio || 1, 3);
    surface.width = Math.round(width * ratio);
    surface.height = Math.round(height * ratio);
    ctx.setTransform(surface.width / width, 0, 0, surface.height / height, 0, 0);
    previous = undefined;
    draw();
    schedule();
  }).observe(surface);
  motionButton.addEventListener('click', () => setPaused(!paused));
  reducedMotion.addEventListener('change', (event) => setPaused(event.matches));
  document.addEventListener('visibilitychange', () => {
    previous = undefined;
    schedule();
  });
  surface.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    dragging = [event.clientX, event.clientY];
    surface.setPointerCapture(event.pointerId);
  });
  surface.addEventListener('pointermove', (event) => {
    if (!event.isPrimary || !dragging) return;
    turn += (event.clientX - dragging[0]) * .012;
    tilt = Math.max(-1.25, Math.min(1.25, tilt + (event.clientY - dragging[1]) * .009));
    dragging = [event.clientX, event.clientY];
    if (paused) draw();
  });
  surface.addEventListener('lostpointercapture', () => { dragging = undefined; });
  setPaused(paused);
} else {
  motionButton.hidden = true;
  document.querySelector('#orbit-hint').textContent = 'RENDERER UNAVAILABLE';
}
