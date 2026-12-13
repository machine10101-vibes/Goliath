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

  /* The orb: a glass sphere with a lit core, a nested inner mesh, rings of hexagon cells and level segments,
     comet orbits and a particle halo, drawn on a 2D canvas. It is alive all the time (breathing, a slow
     heartbeat, a gaze that follows the pointer) and it moves with Goliath's output: every streamed word
     sends a ripple of light across the surface, kicks the halo like a spectrum and throws sparks. */
  const orb = (() => {
    const canvas = document.getElementById('orb');
    const ctx = canvas && canvas.getContext && canvas.getContext('2d');
    if (!ctx) return { pulse() {}, set() {} };
    const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const TAU = Math.PI * 2;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const lerp = (a, b, t) => a + (b - a) * t;
    const rgb = (a, b, t) => [0, 1, 2].map((k) => Math.round(lerp(a[k], b[k], clamp(t, 0, 1)))).join(',');
    const TEAL = [79, 224, 200];
    const ROSE = [255, 170, 200];
    const BLUE = [46, 176, 222];
    const DEEP_ROSE = [214, 90, 140];
    const VIOLET = [150, 132, 255];
    const WHITE = [255, 255, 255];
    const ICE = [115, 230, 255];
    const state = { speaking: false, listening: false, thinking: false, error: false };
    const mood = { speaking: 0, listening: 0, thinking: 0, error: 0 };
    const look = { x: 0, y: 0, tx: 0, ty: 0, until: 0 };
    const rot = { cosY: 1, sinY: 0, cosX: 1, sinX: 0 };
    let size = 0;
    let energy = 0;
    let target = 0;
    let clock = 0;
    let spin = 0;
    let beat = 0;
    let nextBeat = 2.2;
    let dubAt = 0;
    let nextSyllable = 0;
    let nextFire = 0;
    let sparkDebt = 0;
    let lastFrame = 0;
    let lastDraw = 0;
    let lastRipple = 0;
    let lastWave = 0;
    let quality = 1;
    let cost = 0;
    let costFrames = 0;
    let gap = 16;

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
        projected: points.map(() => [0, 0, 0]),
        glow: new Float32Array(points.length)
      };
    }
    const coarse = mesh(2);
    const inner = mesh(1);
    let fine = null;

    const segments = 44;
    const levels = [new Float32Array(segments), new Float32Array(segments)];
    const bands = 48;
    const voice = new Float32Array(bands);
    const kick = new Float32Array(bands);
    const hexCount = 28;

    const haloSpecs = [{ n: 440, r: 0.385 }, { n: 380, r: 0.408 }, { n: 320, r: 0.431 }, { n: 240, r: 0.454 }];
    const halo = haloSpecs.map((spec) => ({
      r: spec.r,
      dots: Array.from({ length: spec.n }, (_, i) => ({
        angle: (i / spec.n) * TAU + (Math.random() - 0.5) * 0.03,
        drift: (Math.random() - 0.5) * (Math.random() < 0.12 ? 3.2 : 1),
        size: Math.random() < 0.2 ? 1.6 : 1
      }))
    }));
    const sparkles = Array.from({ length: 26 }, () => {
      const ring = Math.floor(Math.random() * halo.length);
      return { ring, index: Math.floor(Math.random() * halo[ring].dots.length), phase: Math.random() * TAU, rate: 0.6 + Math.random() * 1.6 };
    });

    /* Three tilted orbits circle the sphere; their dots pass behind it and in front of it and trail short comet tails. */
    const orbits = [
      { tilt: 0.34, roll: 0.36, speed: 0.55, radius: 1.58, dots: Array.from({ length: 14 }, (_, i) => i / 14 + Math.random() * 0.02) },
      { tilt: 0.46, roll: -0.5, speed: -0.4, radius: 1.36, dots: Array.from({ length: 9 }, (_, i) => i / 9 + Math.random() * 0.03) },
      { tilt: 0.9, roll: 1.15, speed: 0.8, radius: 1.17, dots: Array.from({ length: 5 }, (_, i) => i / 5 + Math.random() * 0.05) }
    ];
    function orbitPoint(orbit, angle, R, cx, cy) {
      const r = R * orbit.radius;
      const x0 = Math.cos(angle) * r;
      const z0 = Math.sin(angle) * r;
      const tilt = orbit.tilt + look.y * 0.12;
      const y0 = -z0 * Math.sin(tilt);
      const z = z0 * Math.cos(tilt);
      const roll = orbit.roll + look.x * 0.12;
      const cr = Math.cos(roll);
      const sr = Math.sin(roll);
      return [cx + x0 * cr - y0 * sr, cy + x0 * sr + y0 * cr, z / r];
    }
    function orbitPass(front, R, cx, cy, tone, e, px, small) {
      const steps = 120;
      for (let index = 0; index < orbits.length; index += 1) {
        const orbit = orbits[index];
        ctx.lineWidth = (front ? 1.4 : 0.9) * (index === 2 ? 0.7 : 1) * (small ? 0.6 : 1);
        ctx.strokeStyle = 'rgba(' + tone + ',' + (front ? 0.5 + e * 0.4 : 0.2).toFixed(3) + ')';
        ctx.beginPath();
        let open = false;
        for (let i = 0; i <= steps; i += 1) {
          const [x, y, z] = orbitPoint(orbit, (i / steps) * TAU, R, cx, cy);
          if ((z > 0) === front) {
            if (open) ctx.lineTo(x, y); else ctx.moveTo(x, y);
            open = true;
          } else {
            open = false;
          }
        }
        ctx.stroke();
        const sign = orbit.speed < 0 ? -1 : 1;
        for (const dot of orbit.dots) {
          for (let tail = small ? 0 : 3; tail >= 0; tail -= 1) {
            const [x, y, z] = orbitPoint(orbit, dot * TAU + spin * orbit.speed - sign * tail * 0.05, R, cx, cy);
            if ((z > 0) !== front) continue;
            const head = tail === 0;
            const dotSize = (head ? 1.7 : 1.1 - tail * 0.18) * (1 + z * 0.5) * (1 + e * 0.8) * px;
            ctx.fillStyle = 'rgba(' + (front && head ? '235,253,255' : tone) + ',' + (head ? (front ? 0.95 : 0.45) : 0.34 - tail * 0.08) + ')';
            ctx.beginPath();
            ctx.arc(x, y, Math.max(0.5, dotSize), 0, TAU);
            ctx.fill();
          }
        }
      }
    }

    /* Ripples of light travel across the sphere's surface; sparks fly off it; shockwaves leave through the rings. */
    const ripples = [];
    const sparks = [];
    const waves = [];
    function spawnRipple(power, width, speed) {
      if (ripples.length >= 4) ripples.shift();
      let best = null;
      let bestZ = -9;
      for (let k = 0; k < 4; k += 1) {
        const p = coarse.points[Math.floor(Math.random() * coarse.points.length)];
        const z = p[1] * rot.sinX + (-p[0] * rot.sinY + p[2] * rot.cosY) * rot.cosX;
        if (z > bestZ) {
          bestZ = z;
          best = p;
        }
      }
      ripples.push({ o: best, born: clock, speed: speed || 2.6, width: (width || 0.3) * 0.7, power: Math.min(0.9, power), life: 1.3 });
    }
    function spawnSparks(count, inward) {
      for (let i = 0; i < count && sparks.length < 150; i += 1) {
        const life = 0.8 + Math.random() * 0.9;
        sparks.push(inward
          ? { a: Math.random() * TAU, r: 0.49, vr: -(0.1 + Math.random() * 0.12), va: (Math.random() - 0.5) * 0.5, life, max: life, size: 1.3 }
          : { a: Math.random() * TAU, r: 0.2, vr: 0.07 + Math.random() * 0.2, va: (Math.random() - 0.5) * 0.7, life, max: life, size: Math.random() < 0.25 ? 2 : 1.2 });
      }
    }
    function spawnWave(power) {
      if (waves.length >= 5) waves.shift();
      waves.push({ born: clock, power });
    }

    /* The orb looks toward the pointer, and wanders slowly when nobody is pointing. */
    function aim(event) {
      if (calm) return;
      const box = canvas.getBoundingClientRect();
      if (!box.width) return;
      look.tx = clamp((event.clientX - (box.left + box.width / 2)) / Math.max(window.innerWidth * 0.5, 1), -1, 1);
      look.ty = clamp((event.clientY - (box.top + box.height / 2)) / Math.max(window.innerHeight * 0.5, 1), -1, 1);
      look.until = clock + 4;
    }
    window.addEventListener('pointermove', aim, { passive: true });
    window.addEventListener('pointerdown', aim, { passive: true });

    let usedRatio = 0;
    function fit() {
      const box = canvas.getBoundingClientRect();
      const next = Math.round(Math.min(box.width, box.height));
      const ratio = Math.min(window.devicePixelRatio || 1, quality < 0.6 ? 1.25 : 2);
      if (!next || (next === size && ratio === usedRatio)) return;
      size = next;
      usedRatio = ratio;
      canvas.width = Math.round(size * ratio);
      canvas.height = Math.round(size * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    }

    function hexagon(x, y, radius, turn) {
      ctx.beginPath();
      for (let k = 0; k < 6; k += 1) {
        const a = turn + (k * TAU) / 6;
        if (k) ctx.lineTo(x + Math.cos(a) * radius, y + Math.sin(a) * radius); else ctx.moveTo(x + Math.cos(a) * radius, y + Math.sin(a) * radius);
      }
      ctx.closePath();
    }

    function draw(time) {
      const s = size;
      const c = s / 2;
      const e = energy;
      const px = clamp(s / 300, 0.55, 2);
      const small = s < 140;
      const density = clamp(s / 340, 0.3, 1) * quality;
      const detailed = s >= 140;
      const tone = rgb(TEAL, ROSE, mood.error);
      const blue = rgb(rgb(BLUE, VIOLET, mood.thinking * 0.7).split(',').map(Number), DEEP_ROSE, mood.error);
      ctx.clearRect(0, 0, s, s);
      ctx.globalCompositeOperation = 'source-over';

      const glowBack = ctx.createRadialGradient(c, c, s * 0.08, c, c, s * 0.5);
      glowBack.addColorStop(0, 'rgba(' + tone + ',' + (0.1 + e * 0.16 + beat * 0.05).toFixed(3) + ')');
      glowBack.addColorStop(1, 'rgba(' + tone + ',0)');
      ctx.fillStyle = glowBack;
      ctx.fillRect(0, 0, s, s);

      /* Halo: four rings of particles. They twinkle, ripple, and the voice spectrum pushes them outward. */
      ctx.globalCompositeOperation = 'lighter';
      for (let ring = 0; ring < halo.length; ring += 1) {
        const spec = halo[ring];
        const base = s * spec.r * (1 - 0.035 * mood.listening + 0.012 * beat);
        const turn = spin * (ring % 2 ? -0.05 : 0.04) * (1 + ring * 0.15);
        const count = Math.floor(spec.dots.length * density);
        for (let group = 0; group < 3; group += 1) {
          const twinkle = 0.5 + 0.5 * Math.sin(time * (1.1 + group * 0.7) + group * 2 + ring);
          ctx.fillStyle = 'rgba(' + tone + ',' + ((0.58 - ring * 0.1) * (0.55 + 0.45 * twinkle)).toFixed(3) + ')';
          for (let i = group; i < count; i += 3) {
            const dot = spec.dots[i];
            const angle = dot.angle + turn;
            const pos = (((angle / TAU) % 1) + 1) % 1 * bands;
            const b0 = Math.floor(pos) % bands;
            const frac = pos - Math.floor(pos);
            const b1 = (b0 + 1) % bands;
            const level = Math.max(voice[b0] * (1 - frac) + voice[b1] * frac, kick[b0] * (1 - frac) + kick[b1] * frac);
            const wave = Math.sin(angle * 3 + time * 0.8 + ring) * 0.028
              + Math.sin(angle * 7 - time * 1.3 + ring * 2) * 0.011 * (1 + e * 4)
              + Math.sin(angle * 13 + time * 2.1 + ring) * 0.036 * e
              + level * 0.075;
            const radius = Math.min(base * (1 + wave) + dot.drift * s * 0.007 * (1 + e * 2), s * 0.497);
            ctx.fillRect(c + Math.cos(angle) * radius, c + Math.sin(angle) * radius, dot.size * px, dot.size * px);
          }
        }
      }
      if (detailed) {
        for (const sparkle of sparkles) {
          const spec = halo[sparkle.ring];
          const dot = spec.dots[sparkle.index];
          const flash = Math.pow(Math.max(0, Math.sin(time * sparkle.rate + sparkle.phase)), 10);
          if (flash < 0.05) continue;
          const angle = dot.angle + spin * (sparkle.ring % 2 ? -0.05 : 0.04) * (1 + sparkle.ring * 0.15);
          const radius = s * spec.r * (1 + Math.sin(angle * 3 + time * 0.8 + sparkle.ring) * 0.028);
          ctx.fillStyle = 'rgba(225,255,250,' + (flash * 0.9).toFixed(3) + ')';
          ctx.fillRect(c + Math.cos(angle) * radius - px, c + Math.sin(angle) * radius - px, 2.4 * px, 2.4 * px);
        }
      }
      for (const spark of sparks) {
        const alpha = Math.pow(clamp(spark.life / spark.max, 0, 1), 0.8);
        ctx.fillStyle = 'rgba(' + (spark.vr < 0 ? rgb(ICE, ROSE, mood.error) : '210,255,250') + ',' + (alpha * 0.9).toFixed(3) + ')';
        ctx.fillRect(c + Math.cos(spark.a) * spark.r * s, c + Math.sin(spark.a) * spark.r * s, spark.size * px, spark.size * px);
      }
      ctx.globalCompositeOperation = 'source-over';

      for (const wave of waves) {
        const t = (clock - wave.born) / 1.15;
        const radius = s * (0.2 + 0.28 * (1 - (1 - t) * (1 - t)));
        ctx.strokeStyle = 'rgba(' + tone + ',' + ((1 - t) * (1 - t) * 0.55 * wave.power).toFixed(3) + ')';
        ctx.lineWidth = (1 + 2.2 * wave.power * (1 - t)) * px;
        ctx.beginPath();
        ctx.arc(c, c, radius, 0, TAU);
        ctx.stroke();
      }

      /* Guide rings, a ring of hexagon cells, two rows of level segments and a few sweeping arcs. */
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(' + tone + ',0.22)';
      for (const radius of [0.352, 0.243]) {
        ctx.beginPath();
        ctx.arc(c, c, s * radius, 0, TAU);
        ctx.stroke();
      }
      const step = TAU / segments;
      const comet = (((spin * 1.5) % TAU) + TAU) % TAU;
      if (detailed) {
        const hexRadius = s * 0.0215;
        ctx.lineWidth = 0.8;
        for (let i = 0; i < hexCount; i += 1) {
          const angle = (i / hexCount) * TAU - spin * 0.03;
          const seg = Math.floor(((((i / hexCount) - spin * 0.03 / TAU) % 1) + 1) % 1 * segments) % segments;
          const lit = Math.max(levels[0][seg] * 0.9, Math.max(0, 1 - Math.abs(Math.atan2(Math.sin(angle - comet), Math.cos(angle - comet))) * 2.2) * mood.thinking);
          hexagon(c + Math.cos(angle) * s * 0.226, c + Math.sin(angle) * s * 0.226, hexRadius, angle + Math.PI / 6);
          if (lit > 0.35) {
            ctx.fillStyle = 'rgba(' + blue + ',' + (lit * 0.22).toFixed(3) + ')';
            ctx.fill();
          }
          ctx.strokeStyle = 'rgba(' + (lit > 0.35 ? '150,236,255' : blue) + ',' + (0.12 + lit * 0.55).toFixed(3) + ')';
          ctx.stroke();
        }
      }
      for (let row = 0; row < 2; row += 1) {
        const radius = s * (row ? 0.322 : 0.277);
        const turn = spin * (row ? -0.07 : 0.1);
        ctx.lineWidth = s * (row ? 0.026 : 0.04);
        for (let i = 0; i < segments; i += 1) {
          const start = i * step + turn;
          const mid = start + step / 2;
          const rest = 0.2 + 0.26 * Math.sin(i * step * (row ? 3 : 2) - time * 0.6 + row * 1.7);
          const scan = Math.exp(-Math.pow(Math.atan2(Math.sin(mid - comet * (row ? -1 : 1)), Math.cos(mid - comet * (row ? -1 : 1))), 2) / 0.07) * mood.thinking;
          const bars = mood.speaking * e * (0.5 + 0.5 * Math.sin(i * 1.7 + time * 11 + row * 2)) * 0.6;
          const level = clamp(Math.max(rest, levels[row][i], scan, bars), 0, 1);
          ctx.strokeStyle = 'rgba(' + (level > 0.85 ? '150,236,255' : blue) + ',' + Math.max(0.07, Math.min(1, 0.1 + level * 0.9)).toFixed(3) + ')';
          ctx.beginPath();
          ctx.arc(c, c, radius, start + step * 0.09, start + step * 0.91);
          ctx.stroke();
        }
      }
      if (detailed) {
        for (const [radius, speed, share, width] of [[0.37, 0.7, 0.17, 1.6], [0.246, -0.9, 0.12, 1.2], [0.302, 0.5, 0.2, 1.3]]) {
          const from = spin * speed + radius * 20;
          const length = TAU * (share + e * 0.12);
          ctx.strokeStyle = 'rgba(' + tone + ',' + (0.45 + e * 0.4).toFixed(3) + ')';
          ctx.lineWidth = width * px;
          ctx.beginPath();
          ctx.arc(c, c, s * radius, from, from + length);
          ctx.stroke();
          ctx.fillStyle = 'rgba(235,255,252,0.9)';
          ctx.beginPath();
          ctx.arc(c + Math.cos(from + length) * s * radius, c + Math.sin(from + length) * s * radius, 1.6 * px, 0, TAU);
          ctx.fill();
        }
      }

      /* The sphere. Light ripples are worked out first so the surface can bulge where they pass. */
      const data = s < 110 ? inner : s >= 200 && quality > 0.65 ? (fine || (fine = mesh(3))) : coarse;
      const { points, edges, phases, projected, glow } = data;
      glow.fill(0);
      for (let index = ripples.length - 1; index >= 0; index -= 1) {
        const ripple = ripples[index];
        const age = clock - ripple.born;
        if (age > ripple.life) {
          ripples.splice(index, 1);
          continue;
        }
        const power = (1 - age / ripple.life) * ripple.power;
        const front = age * ripple.speed;
        const o = ripple.o;
        const w2 = ripple.width * ripple.width;
        for (let i = 0; i < points.length; i += 1) {
          const p = points[i];
          const d = Math.acos(clamp(p[0] * o[0] + p[1] * o[1] + p[2] * o[2], -1, 1)) - front;
          const lit = power * Math.exp(-(d * d) / w2);
          if (lit > glow[i]) glow[i] = lit;
        }
      }
      for (let i = 0; i < points.length; i += 1) {
        const shimmer = Math.pow(Math.max(0, Math.sin(time * 1.3 + phases[i] * 5)), 14) * 0.5;
        if (shimmer > glow[i]) glow[i] = shimmer;
      }

      const breathe = 1 + 0.022 * Math.sin(time * 1.4) + 0.012 * Math.sin(time * 2.9 + 1) + e * 0.07 + beat * 0.03;
      const R = s * 0.185 * breathe;
      const cx = c + look.x * s * 0.012;
      const cy = c + look.y * s * 0.01;
      const yaw = spin * 0.32 + look.x * 0.55;
      const pitch = 0.38 + look.y * 0.3;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const cosX = Math.cos(pitch);
      const sinX = Math.sin(pitch);
      rot.cosY = cosY;
      rot.sinY = sinY;
      rot.cosX = cosX;
      rot.sinX = sinX;
      const squash = mood.speaking * 0.045 + e * 0.03;
      const sx = 1 + squash * Math.sin(time * 9.1);
      const sy = 1 + squash * Math.sin(time * 7.7 + 1.3);
      const swellAmount = e * 0.06;
      const jitter = mood.error * 0.06;
      for (let i = 0; i < points.length; i += 1) {
        const p = points[i];
        const swell = 1 + swellAmount * Math.sin(time * 7 + phases[i]) + jitter * Math.sin(time * 31 + phases[i] * 3) + glow[i] * 0.035;
        const z0 = -p[0] * sinY + p[2] * cosY;
        const x = (p[0] * cosY + p[2] * sinY) * swell;
        const y = (p[1] * cosX - z0 * sinX) * swell;
        const z = p[1] * sinX + z0 * cosX;
        const depth = 1 + z * 0.1;
        projected[i][0] = cx + x * R * depth * sx;
        projected[i][1] = cy + y * R * depth * sy;
        projected[i][2] = z;
      }

      orbitPass(false, R, cx, cy, tone, e, px, small);
      const body = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.35, R * 0.1, cx, cy, R);
      body.addColorStop(0, '#14444f');
      body.addColorStop(1, '#03141b');
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.ellipse(cx, cy, R * sx, R * sy, 0, 0, TAU);
      ctx.fill();

      /* A light inside the glass, with a smaller mesh turning the other way and shifting as the gaze moves. */
      const coreAlpha = 0.15 + 0.32 * e + 0.1 * beat + 0.07 * mood.thinking;
      ctx.globalCompositeOperation = 'lighter';
      const core = ctx.createRadialGradient(cx - look.x * R * 0.12, cy - look.y * R * 0.1, 0, cx, cy, R * 0.95);
      core.addColorStop(0, 'rgba(' + rgb(WHITE, ICE, 0.35) + ',' + coreAlpha.toFixed(3) + ')');
      core.addColorStop(0.45, 'rgba(' + tone + ',' + (coreAlpha * 0.32).toFixed(3) + ')');
      core.addColorStop(1, 'rgba(' + tone + ',0)');
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.ellipse(cx, cy, R * sx, R * sy, 0, 0, TAU);
      ctx.fill();
      if (detailed) {
        const innerYaw = -spin * 0.55 + look.x * 0.9;
        const innerPitch = 0.6 - look.y * 0.25;
        const iCosY = Math.cos(innerYaw);
        const iSinY = Math.sin(innerYaw);
        const iCosX = Math.cos(innerPitch);
        const iSinX = Math.sin(innerPitch);
        const innerR = R * 0.5 * (1 + 0.06 * Math.sin(time * 2.6) + e * 0.2 + beat * 0.08);
        const icx = cx - look.x * R * 0.1;
        const icy = cy - look.y * R * 0.08;
        const ip = inner.projected;
        for (let i = 0; i < inner.points.length; i += 1) {
          const p = inner.points[i];
          const z0 = -p[0] * iSinY + p[2] * iCosY;
          ip[i][0] = icx + (p[0] * iCosY + p[2] * iSinY) * innerR;
          ip[i][1] = icy + (p[1] * iCosX - z0 * iSinX) * innerR;
          ip[i][2] = p[1] * iSinX + z0 * iCosX;
        }
        ctx.lineWidth = 0.7;
        for (const [near, far, alpha] of [[-2, 0, 0.1], [0, 2, 0.34]]) {
          ctx.strokeStyle = 'rgba(' + rgb(ICE, ROSE, mood.error) + ',' + (alpha + e * 0.3).toFixed(3) + ')';
          ctx.beginPath();
          for (const [a, b] of inner.edges) {
            const z = (ip[a][2] + ip[b][2]) / 2;
            if (z < near || z >= far) continue;
            ctx.moveTo(ip[a][0], ip[a][1]);
            ctx.lineTo(ip[b][0], ip[b][1]);
          }
          ctx.stroke();
        }
        ctx.fillStyle = 'rgba(235,255,252,' + (0.55 + e * 0.4).toFixed(3) + ')';
        for (let i = 0; i < inner.points.length; i += 1) {
          if (ip[i][2] > 0.1) ctx.fillRect(ip[i][0] - 0.6, ip[i][1] - 0.6, 1.4, 1.4);
        }
      }
      ctx.globalCompositeOperation = 'source-over';

      /* The outer mesh: far edges faint, near edges bright, then edges and nodes lit by passing ripples. */
      const edgeBands = [[-2, 0, 0.07], [0, 0.4, 0.45], [0.4, 0.75, 0.7], [0.75, 2, 0.95]];
      ctx.lineWidth = s < 200 ? 0.6 : 0.75;
      for (const [near, far, alpha] of edgeBands) {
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
      ctx.globalCompositeOperation = 'lighter';
      for (const [low, high, color, alpha, width] of [[0.08, 0.25, tone, 0.35, 1], [0.25, 0.55, '110,235,240', 0.55, 1.1], [0.55, 9, '170,250,250', 0.8, 1.4]]) {
        ctx.strokeStyle = 'rgba(' + color + ',' + alpha + ')';
        ctx.lineWidth = width * Math.max(1, px * 0.8);
        ctx.beginPath();
        for (const [a, b] of edges) {
          const lit = Math.max(glow[a], glow[b]);
          if (lit < low || lit >= high || projected[a][2] + projected[b][2] < -0.2) continue;
          ctx.moveTo(projected[a][0], projected[a][1]);
          ctx.lineTo(projected[b][0], projected[b][1]);
        }
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(205,250,248,0.35)';
      for (let i = 0; i < points.length; i += 1) {
        if (projected[i][2] > 0.15) ctx.fillRect(projected[i][0] - 0.5, projected[i][1] - 0.5, px > 1.2 ? 1.6 : 1.1, px > 1.2 ? 1.6 : 1.1);
      }
      for (const [low, color, radius] of [[0.2, '150,245,250', 1], [0.5, '235,255,255', 1.5]]) {
        ctx.fillStyle = 'rgba(' + color + ',0.95)';
        ctx.beginPath();
        for (let i = 0; i < points.length; i += 1) {
          if (glow[i] < low || (low === 0.2 && glow[i] >= 0.5) || projected[i][2] < -0.1) continue;
          ctx.moveTo(projected[i][0] + radius * px, projected[i][1]);
          ctx.arc(projected[i][0], projected[i][1], radius * px, 0, TAU);
        }
        ctx.fill();
      }

      /* Glass: a bright edge, a soft highlight and a bloom that grows with energy. */
      const fresnel = ctx.createRadialGradient(cx, cy, R * 0.7, cx, cy, R * 1.02);
      fresnel.addColorStop(0, 'rgba(' + tone + ',0)');
      fresnel.addColorStop(1, 'rgba(' + tone + ',' + (0.3 + e * 0.35).toFixed(3) + ')');
      ctx.fillStyle = fresnel;
      ctx.beginPath();
      ctx.ellipse(cx, cy, R * sx, R * sy, 0, 0, TAU);
      ctx.fill();
      const shine = ctx.createRadialGradient(cx - R * 0.4, cy - R * 0.42, 0, cx - R * 0.4, cy - R * 0.42, R * 0.42);
      shine.addColorStop(0, 'rgba(255,255,255,0.22)');
      shine.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = shine;
      ctx.beginPath();
      ctx.ellipse(cx, cy, R * sx, R * sy, 0, 0, TAU);
      ctx.fill();
      const bloom = ctx.createRadialGradient(cx, cy, R, cx, cy, R * 1.75);
      bloom.addColorStop(0, 'rgba(' + tone + ',' + ((0.14 + e * 0.28 + beat * 0.06) * (small ? 0.6 : 1)).toFixed(3) + ')');
      bloom.addColorStop(1, 'rgba(' + tone + ',0)');
      ctx.fillStyle = bloom;
      ctx.fillRect(0, 0, s, s);
      ctx.globalCompositeOperation = 'source-over';
      const rim = rgb(rgb(WHITE, ICE, mood.listening).split(',').map(Number), ROSE, mood.error);
      const flicker = mood.error ? 0.55 + 0.45 * Math.abs(Math.sin(time * 23) * Math.sin(time * 7.3)) : 1;
      ctx.strokeStyle = 'rgba(' + rim + ',' + ((0.16 + e * 0.2) * flicker).toFixed(3) + ')';
      ctx.lineWidth = Math.max(4, s * 0.03);
      ctx.beginPath();
      ctx.ellipse(cx, cy, R * 1.02 * sx, R * 1.02 * sy, 0, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(' + rim + ',' + (0.96 * flicker).toFixed(3) + ')';
      ctx.lineWidth = Math.max(1.4, s * 0.009);
      ctx.beginPath();
      ctx.ellipse(cx, cy, R * 1.02 * sx, R * 1.02 * sy, 0, 0, TAU);
      ctx.stroke();
      orbitPass(true, R, cx, cy, tone, e, px, small);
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
      const since = now - lastDraw;
      lastDraw = now;
      if (lively && since < 200) gap = gap * 0.9 + since * 0.1;
      fit();
      if (!size) return;
      const began = performance.now();
      clock += dt;
      const time = calm ? clock * 0.25 : clock;

      for (const key of Object.keys(mood)) mood[key] += ((state[key] ? 1 : 0) - mood[key]) * Math.min(1, dt * 4);
      if (clock > look.until) {
        look.tx = 0.35 * Math.sin(clock * 0.23);
        look.ty = 0.25 * Math.sin(clock * 0.31 + 1);
      }
      look.x += (look.tx - look.x) * Math.min(1, dt * 3);
      look.y += (look.ty - look.y) * Math.min(1, dt * 3);

      if (state.speaking) {
        /* Speech has no readable waveform in the browser, so shape a syllable-like rhythm while it talks. */
        target = Math.max(target, 0.3 + 0.38 * Math.abs(Math.sin(clock * 9.5)) * (0.55 + 0.45 * Math.sin(clock * 2.3 + 1)) + Math.random() * 0.08);
        if (!calm && clock > nextSyllable) {
          nextSyllable = clock + 0.11 + Math.random() * 0.12;
          spawnRipple(0.4 + Math.random() * 0.25, 0.24 + Math.random() * 0.1, 2.8);
          spawnSparks(2, false);
        }
      } else if (state.listening) {
        target = Math.max(target, 0.2 + 0.1 * Math.sin(clock * 4));
        if (!calm) {
          sparkDebt += dt * 16;
          spawnSparks(Math.floor(sparkDebt), true);
          sparkDebt -= Math.floor(sparkDebt);
        }
      } else if (state.thinking) {
        target = Math.max(target, 0.1 + 0.04 * Math.sin(clock * 6));
        if (!calm && clock > nextFire) {
          nextFire = clock + 0.28 + Math.random() * 0.3;
          spawnRipple(0.6, 0.22, 3.4);
        }
      } else if (!calm) {
        /* Idle heartbeat: a soft double pulse every few seconds. */
        if (clock > nextBeat) {
          nextBeat = clock + 4.5 + Math.random() * 3;
          dubAt = clock + 0.3;
          beat = 1;
          target = Math.max(target, 0.1);
          spawnRipple(0.55, 0.34, 2.2);
          spawnWave(0.35);
        }
        if (dubAt && clock > dubAt) {
          dubAt = 0;
          beat = Math.max(beat, 0.6);
          spawnRipple(0.35, 0.3, 2.4);
        }
      }
      beat *= Math.pow(0.04, dt);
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
      const decay = Math.pow(0.01, dt);
      for (let k = 0; k < bands; k += 1) {
        const level = energy * (0.5 + 0.5 * Math.sin(k * 0.9 + time * 7.3)) * (0.45 + 0.55 * Math.sin(k * 0.37 - time * 4.1)) * (0.6 + 0.8 * mood.speaking);
        voice[k] += (Math.max(0, level) - voice[k]) * Math.min(1, dt * 18);
        kick[k] *= decay;
      }
      for (let index = sparks.length - 1; index >= 0; index -= 1) {
        const spark = sparks[index];
        spark.life -= dt;
        spark.r += spark.vr * dt;
        spark.a += spark.va * dt;
        if (spark.life <= 0 || spark.r < 0.19) sparks.splice(index, 1);
      }
      for (let index = waves.length - 1; index >= 0; index -= 1) {
        if (clock - waves[index].born > 1.15) waves.splice(index, 1);
      }

      draw(time);

      /* Keep the frame cheap on slow phones: shed particles when drawing runs long, win them back when it is quick. */
      cost = cost * 0.9 + (performance.now() - began) * 0.1;
      costFrames += 1;
      if (costFrames >= 20) {
        costFrames = 0;
        const slow = cost > 9 || (lively && gap > 38);
        if (slow && quality > 0.4) quality = Math.max(0.4, quality - (cost > 20 || gap > 55 ? 0.3 : 0.15));
        else if (!slow && cost < 4 && (!lively || gap < 24) && quality < 1) quality = Math.min(1, quality + 0.05);
        canvas.dataset.quality = quality.toFixed(2);
      }
    }
    requestAnimationFrame(frame);

    return {
      pulse(amount) {
        const a = typeof amount === 'number' ? amount : 0.3;
        target = Math.min(1, target + a);
        if (calm) return;
        if (a >= 0.12 && clock - lastRipple > 0.09) {
          lastRipple = clock;
          spawnRipple(0.3 + a * 0.6, 0.26 + Math.random() * 0.1, 2.6 + Math.random() * 0.8);
        }
        for (let n = 1 + Math.floor(a * 6); n > 0; n -= 1) {
          const k = Math.floor(Math.random() * bands);
          kick[k] = Math.max(kick[k], Math.min(1, a * 1.6 + Math.random() * 0.25));
        }
        spawnSparks(Math.min(8, 1 + Math.floor(a * 14)), false);
        if (a >= 0.3 && clock - lastWave > 0.3) {
          lastWave = clock;
          spawnWave(Math.min(1, a + 0.3));
        }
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
