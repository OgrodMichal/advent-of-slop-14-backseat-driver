import './style.css';
import { callText, createListener, parse, sameCall, type Call, type MicState } from './speech';
import { buildTrack, pointAt, RADIUS, type Feature, type Track } from './track';

// ---------- page ----------

const app = document.querySelector<HTMLElement>('#app');
if (app === null) throw new Error('Missing #app in index.html');
app.innerHTML = `
  <canvas id="view"></canvas>
  <div class="hud-top">
    <div class="clock"><span id="time">0:00.0</span><span id="pen"></span></div>
    <div class="stage" id="stage"></div>
    <div class="bar"><i id="prog"></i></div>
  </div>
  <div class="count" id="count"></div>
  <div class="bubble" id="bubble"></div>
  <div class="bottom">
    <div class="mic" id="mic"><span class="dot"></span><span id="heard"></span></div>
    <form id="typed" hidden>
      <input id="typed-input" autocomplete="off" spellcheck="false"
        placeholder="No mic? Type l3, r5, jump, no, go + Enter" />
    </form>
    <div class="notes" id="notes"></div>
  </div>
  <div class="panel" id="panel"></div>
`;
const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`Missing #${id}`);
  return el as T;
};
const canvas = $<HTMLCanvasElement>('view');
const ctx = canvas.getContext('2d')!;
const elTime = $('time');
const elPen = $('pen');
const elStage = $('stage');
const elProg = $('prog');
const elCount = $('count');
const elBubble = $('bubble');
const elMic = $('mic');
const elHeard = $('heard');
const elNotes = $('notes');
const elPanel = $('panel');
const elTyped = $<HTMLFormElement>('typed');
const elTypedInput = $<HTMLInputElement>('typed-input');

const params = new URLSearchParams(location.search);
const demo = params.has('demo');

// ---------- game state ----------

/** Corner speed in m/s for severity 1 to 6. */
const V = [0, 8, 11, 14.5, 18.5, 23, 27];
const VMAX = 30;
const JUMP_SPEED = 21;
const VISIBLE = 4;

type Phase = 'title' | 'countdown' | 'run' | 'finish';
let phase: Phase = 'title';
let stageNo = 1;
let track: Track = buildTrack(stageNo, 12);
let fi = 0; // the next feature the car has not reached yet
let queue: { key: string; call: Call }[] = [];
let time = 0;
let penalty = 0;
let countdown = 0;
let perfect = 0;
let crashes = 0;
let plan: { s1: number; speed: number; slide: number; s0: number } | null = null;
let air: { s0: number; len: number; height: number; hard: boolean } | null = null;
let tooLate: { call: Call; until: number } | null = null;
let now = 0;

const car = {
  s: 10,
  v: 0,
  x: 0,
  y: 0,
  h: 0,
  mode: 'rails' as 'rails' | 'off',
  offT: 0,
  offCurv: 0,
  returnS: 0,
  spin: 0,
  drift: 0,
  air: 0,
};
const cam = { x: 0, y: 0, h: 0 };

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  r: number;
}
let particles: Particle[] = [];

function expected(f: Feature): Call {
  return f.kind === 'jump' ? { kind: 'jump' } : { kind: 'corner', dir: f.dir, sev: f.sev };
}

function resetStage(): void {
  track = buildTrack(stageNo, 10 + Math.min(10, stageNo * 2));
  fi = 0;
  queue = [];
  time = 0;
  penalty = 0;
  perfect = 0;
  crashes = 0;
  plan = null;
  air = null;
  tooLate = null;
  particles = [];
  Object.assign(car, { s: 10, v: 0, mode: 'rails', spin: 0, drift: 0, air: 0 });
  placeOnRails(0);
  cam.x = car.x;
  cam.y = car.y;
  cam.h = car.h;
  elStage.textContent = `Stage ${stageNo} · Sausage Forest`;
}

function startCountdown(): void {
  resetStage();
  phase = 'countdown';
  countdown = 3.2;
  elPanel.classList.remove('show');
  say(pick(['Ready. Read me the notes!', 'Ears back. Talk to me!', 'I can’t see a thing. Go on!']), 2.6);
}

// ---------- the driver talking ----------

let bubbleUntil = 0;
function say(text: string, seconds = 2.2): void {
  elBubble.textContent = text;
  elBubble.classList.add('show');
  bubbleUntil = now + seconds;
}
function pick<T>(list: T[]): T {
  return list[Math.floor(Math.random() * list.length)]!;
}

// ---------- sound ----------

let audio: AudioContext | null = null;
function tone(freq: number, to: number, dur: number, type: OscillatorType, gain: number, delay = 0): void {
  try {
    audio ??= new AudioContext();
    if (audio.state !== 'running') {
      void audio.resume();
      return;
    }
    const t = audio.currentTime + delay;
    const osc = audio.createOscillator();
    const g = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(audio.destination);
    osc.start(t);
    osc.stop(t + dur);
  } catch {
    // no sound, no problem
  }
}
const blip = (): void => tone(760, 980, 0.07, 'sine', 0.05);
const yap = (): void => {
  tone(620, 300, 0.11, 'sawtooth', 0.08);
  tone(680, 320, 0.12, 'sawtooth', 0.08, 0.17);
};
const jingle = (): void => {
  [523, 659, 784, 1047].forEach((f, i) => tone(f, f, 0.16, 'triangle', 0.07, i * 0.13));
};

// ---------- calls from the co-driver ----------

function handleCall(key: string, call: Call): void {
  if (call.kind === 'go' || call.kind === 'again' || call.kind === 'next') {
    if (phase === 'title' && call.kind === 'go') startCountdown();
    else if (phase === 'finish') {
      if (call.kind === 'next') stageNo++;
      startCountdown();
    }
    return;
  }
  if (phase !== 'countdown' && phase !== 'run') return;

  if (call.kind === 'no') {
    const dropped = queue.pop();
    if (dropped) say(`Forget "${callText(dropped.call)}". OK.`, 1.6);
    return;
  }
  if (call.kind === 'half') {
    // The recogniser may have revised a full call down to a bare direction: leave what we have.
    if (!queue.some((q) => q.key === key)) say(`${callText(call).toUpperCase()} what?! Give me a number!`);
    return;
  }
  const known = queue.find((q) => q.key === key);
  if (known) {
    known.call = call; // the recogniser changed its mind about a call that is still waiting
    return;
  }
  if (tooLate && now < tooLate.until && sameCall(tooLate.call, call)) {
    tooLate = null;
    say(`"${callText(call)}"? Bit late for that.`);
    return;
  }
  if (queue.length >= VISIBLE || fi + queue.length >= track.features.length) {
    say(
      fi + queue.length >= track.features.length
        ? 'That’s the last one, relax.'
        : 'Slow down, I can’t remember that many!',
      1.6,
    );
    return;
  }
  queue.push({ key, call });
  blip();
}

function crash(curv: number, returnS: number, line: string): void {
  car.mode = 'off';
  car.offT = 0;
  car.offCurv = curv;
  car.returnS = returnS;
  car.v = Math.max(car.v, 15);
  plan = null;
  crashes++;
  say(line, 3);
  yap();
}

function evaluate(f: Feature): void {
  const call = queue.shift()?.call;
  const want = expected(f);
  fi++;
  if (call === undefined) {
    tooLate = { call: want, until: now + 2 };
    if (f.kind === 'jump') {
      air = { s0: f.s0 + 3, len: 46, height: 1, hard: true };
      say(pick(['A JUMP?! You could have said!', 'WE’RE FLYING! Nobody told me!']), 3);
    } else {
      crash(0, f.s1 + 3, pick(['You said nothing, so I went straight!', 'No note, no corner. Tree.', 'Hello? Co-driver?!']));
    }
    return;
  }
  if (f.kind === 'jump') {
    if (call.kind === 'jump') {
      perfect++;
      air = { s0: f.s0 + 3, len: 22, height: 0.45, hard: false };
      say(pick(['Wheee!', 'Tidy jump.', 'Ears up!']), 1.4);
    } else if (call.kind === 'corner') {
      crash(call.dir / RADIUS[call.sev]!, f.s1 + 3, `You said ${callText(call)}. It was a JUMP!`);
    }
    return;
  }
  if (call.kind === 'jump') {
    crash(0, f.s1 + 3, 'There was no jump! There was a corner!');
    return;
  }
  if (call.kind !== 'corner') return;
  if (call.dir !== f.dir) {
    crash(
      call.dir / RADIUS[call.sev]!,
      f.s1 + 3,
      `You said ${call.dir === 1 ? 'RIGHT' : 'LEFT'}. I went ${call.dir === 1 ? 'right' : 'left'}.`,
    );
    return;
  }
  const d = call.sev - f.sev;
  if (d >= 2) {
    crash(f.dir / RADIUS[call.sev]!, f.s1 + 3, `"${callText(call)}"?! That was a ${f.sev}!`);
  } else if (d === 1) {
    plan = { s0: f.s0, s1: f.s1, speed: V[f.sev]! * 0.8, slide: -f.dir };
    penalty += 1;
    say(`Tighter than a ${call.sev}! Sliding!`, 2);
  } else if (d < 0) {
    plan = { s0: f.s0, s1: f.s1, speed: V[call.sev]!, slide: 0 };
    say(pick([`That was a ${f.sev}. We crawled round it.`, `A ${call.sev}? My gran takes that faster.`]), 2.2);
  } else {
    perfect++;
    plan = { s0: f.s0, s1: f.s1, speed: V[f.sev]!, slide: 0 };
    if (Math.random() < 0.45) say(pick(['Lovely.', 'Got it.', 'Good note.', 'Woof.', 'Spot on.']), 1.1);
  }
}

// ---------- simulation ----------

function placeOnRails(lateral: number): void {
  const p = pointAt(track, car.s);
  car.x = p.x + Math.cos(p.h) * lateral;
  car.y = p.y + Math.sin(p.h) * lateral;
  car.h = p.h;
}

function spray(n: number, power: number): void {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = Math.random() * power;
    particles.push({
      x: car.x + (Math.random() - 0.5) * 2,
      y: car.y + (Math.random() - 0.5) * 2,
      vx: Math.cos(a) * sp,
      vy: Math.sin(a) * sp,
      life: 0,
      max: 0.5 + Math.random() * 0.7,
      r: 0.35 + Math.random() * 0.7,
    });
  }
}

function update(dt: number): void {
  now += dt;
  if (demo) autopilot();

  if (phase === 'countdown') {
    countdown -= dt;
    const n = Math.ceil(countdown - 0.2);
    elCount.textContent = n > 0 ? String(n) : 'GO';
    elCount.classList.add('show');
    if (countdown <= 0) {
      phase = 'run';
      setTimeout(() => elCount.classList.remove('show'), 500);
    }
  }
  if (phase === 'run') time += dt;

  if (car.mode === 'off') {
    car.offT += dt;
    car.v = Math.max(0, car.v - 15 * dt);
    car.h += car.offCurv * car.v * dt;
    car.x += Math.sin(car.h) * car.v * dt;
    car.y -= Math.cos(car.h) * car.v * dt;
    if (car.offT > 0.4) {
      car.spin += 13 * dt * Math.max(0.1, 1 - (car.offT - 0.4) / 1.2);
      if (car.v > 2) spray(3, 9);
    }
    if (car.offT > 1.7) {
      penalty += 3;
      car.mode = 'rails';
      car.s = car.returnS;
      car.v = 0;
      car.spin = 0;
      placeOnRails(0);
    }
  } else if (phase === 'run' || phase === 'finish') {
    const f = track.features[fi];
    let target = VMAX;
    if (phase === 'finish') target = 0;
    else if (plan && car.s < plan.s1) target = plan.speed;
    else if (f) {
      const c = queue[0]?.call;
      const vc = c?.kind === 'corner' ? V[c.sev]! : c?.kind === 'jump' ? JUMP_SPEED : VMAX;
      target = Math.min(VMAX, Math.sqrt(vc * vc + 2 * 14 * Math.max(0, f.s0 - car.s)));
    }
    car.v += Math.max(-24 * dt, Math.min(9 * dt, target - car.v));
    car.s = Math.min(track.length - 1, car.s + car.v * dt);
    if (phase === 'run' && f && car.s >= f.s0) evaluate(f);

    let lateral = 0;
    car.drift = 0;
    if (car.mode === 'rails') {
      if (plan && plan.slide !== 0 && car.s < plan.s1) {
        const k = Math.sin((Math.PI * (car.s - plan.s0)) / (plan.s1 - plan.s0));
        lateral = plan.slide * 2.3 * k;
        car.drift = -plan.slide * 0.45 * k;
        spray(2, 6);
      }
      if (plan && car.s >= plan.s1) plan = null;
      placeOnRails(lateral);
    }

    car.air = 0;
    if (air) {
      const k = (car.s - air.s0) / air.len;
      if (k >= 1) {
        if (air.hard) {
          penalty += 2;
          car.v = 5;
          spray(26, 12);
          yap();
          say('Ow. My undercarriage.', 2);
        } else spray(8, 5);
        air = null;
      } else if (k > 0) car.air = air.height * Math.sin(Math.PI * k);
    }

    if (phase === 'run' && car.s >= track.finish) finish();
  }

  for (const p of particles) {
    p.life += dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= 1 - 3 * dt;
    p.vy *= 1 - 3 * dt;
  }
  particles = particles.filter((p) => p.life < p.max);
  if (particles.length > 400) particles.splice(0, particles.length - 400);

  const follow = Math.min(1, dt * 9);
  cam.x += (car.x - cam.x) * follow;
  cam.y += (car.y - cam.y) * follow;
  if (car.mode === 'rails') {
    let dh = car.h - cam.h;
    while (dh > Math.PI) dh -= Math.PI * 2;
    while (dh < -Math.PI) dh += Math.PI * 2;
    cam.h += dh * Math.min(1, dt * 4.5);
  }

  if (now > bubbleUntil) elBubble.classList.remove('show');
}

function autopilot(): void {
  if (phase === 'title' && now > 0.6) startCountdown();
  if (phase !== 'countdown' && phase !== 'run') return;
  const f = track.features[fi + queue.length];
  if (f && queue.length < 2 && f.s0 - car.s < 150) {
    elMic.dataset.state = 'listening';
    elHeard.textContent = callText(expected(f));
    handleCall(`demo:${fi + queue.length}`, expected(f));
  }
}

function formatTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}

function finish(): void {
  phase = 'finish';
  jingle();
  const total = time + penalty;
  const key = `backseat-driver-best-${stageNo}`;
  let best: number | null = null;
  try {
    const stored = Number(localStorage.getItem(key));
    best = stored > 0 ? stored : null;
    if (best === null || total < best) localStorage.setItem(key, String(total));
  } catch {
    // no storage: no best time
  }
  const count = track.features.length;
  const verdict =
    perfect === count
      ? 'A flawless set of notes. Good human.'
      : crashes === 0
        ? 'No trees were harmed. Decent co-driving.'
        : crashes <= 2
          ? 'A couple of trees met. It happens.'
          : 'The driver would like a word about your reading.';
  say(crashes === 0 ? 'We made it! Treats?' : 'We made it. Mostly.', 4);
  elPanel.innerHTML = `
    <p class="kicker">Stage ${stageNo} finished</p>
    <h1>${formatTime(total)}</h1>
    <p class="sub">${verdict}</p>
    <dl>
      <div><dt>Driving</dt><dd>${formatTime(time)}</dd></div>
      <div><dt>Penalties</dt><dd>+${penalty} s</dd></div>
      <div><dt>Good notes</dt><dd>${perfect} / ${count}</dd></div>
      <div><dt>Crashes</dt><dd>${crashes}</dd></div>
      <div><dt>Best</dt><dd>${best === null ? 'first run' : formatTime(Math.min(best, total))}${
        best !== null && total < best ? ' · new!' : ''
      }</dd></div>
    </dl>
    <p class="cta">Say <b>AGAIN</b> to rerun it, or <b>NEXT</b> for a longer stage.</p>
  `;
  setTimeout(() => {
    if (phase === 'finish') elPanel.classList.add('show');
  }, 1400);
}

// ---------- drawing ----------

let W = 0;
let H = 0;
let dpr = 1;
function resize(): void {
  dpr = Math.min(2, window.devicePixelRatio || 1);
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
}
window.addEventListener('resize', resize);
resize();

const flakes = Array.from({ length: 70 }, () => ({
  x: Math.random(),
  y: Math.random(),
  r: 0.8 + Math.random() * 1.8,
  v: 0.03 + Math.random() * 0.05,
}));

function strokeRoad(i0: number, i1: number, offset: number, width: number, color: string): void {
  ctx.beginPath();
  for (let i = i0; i <= i1; i += 2) {
    const h = track.h[i]!;
    const x = track.x[i]! + Math.cos(h) * offset;
    const y = track.y[i]! + Math.sin(h) * offset;
    if (i === i0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
}

function across(s: number, draw: () => void): void {
  const p = pointAt(track, s);
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(p.h);
  draw();
  ctx.restore();
}

function drawDachshund(): void {
  const t = now;
  const speed = car.v / VMAX;
  const wag = Math.sin(t * (6 + speed * 10)) * (0.25 + speed * 0.35);
  const flap = Math.sin(t * 9) * 0.12 * speed + speed * 0.35;
  ctx.save();
  ctx.scale(0.82, 0.82);

  // wheels: four short legs
  ctx.fillStyle = '#1d2227';
  for (const [wx, wy] of [[-1.02, -1.55], [1.02, -1.55], [-1.02, 1.75], [1.02, 1.75]] as const) {
    ctx.beginPath();
    ctx.roundRect(wx - 0.28, wy - 0.55, 0.56, 1.1, 0.2);
    ctx.fill();
  }
  // tail
  ctx.strokeStyle = '#7c411c';
  ctx.lineWidth = 0.3;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, 2.6);
  ctx.quadraticCurveTo(wag * 0.5, 3.4, wag * 1.3, 4.1);
  ctx.stroke();
  // the long body
  ctx.fillStyle = '#a45c2c';
  ctx.beginPath();
  ctx.roundRect(-0.9, -2.1, 1.8, 4.9, 0.9);
  ctx.fill();
  ctx.fillStyle = '#7c411c';
  ctx.beginPath();
  ctx.roundRect(-0.5, -1.7, 1.0, 4.2, 0.5);
  ctx.fill();
  // cockpit glass and racing number
  ctx.fillStyle = '#1f2f3a';
  ctx.beginPath();
  ctx.roundRect(-0.58, 0.35, 1.16, 1.35, 0.35);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.beginPath();
  ctx.roundRect(-0.42, 0.48, 0.3, 0.9, 0.15);
  ctx.fill();
  ctx.fillStyle = '#fbf3dc';
  ctx.beginPath();
  ctx.arc(0, -0.75, 0.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#1d2a33';
  ctx.font = '800 0.62px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('14', 0, -0.72);
  // collar
  ctx.fillStyle = '#c8372d';
  ctx.fillRect(-0.86, -2.2, 1.72, 0.3);
  // floppy ears
  ctx.fillStyle = '#5a2e13';
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * 0.78, -2.55);
    ctx.rotate(side * (0.3 + flap));
    ctx.beginPath();
    ctx.ellipse(side * 0.2, 0.55, 0.4, 0.85, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // head, snout, nose, eyes
  ctx.fillStyle = '#a45c2c';
  ctx.beginPath();
  ctx.ellipse(0, -2.75, 0.8, 0.85, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#bd7744';
  ctx.beginPath();
  ctx.ellipse(0, -3.5, 0.44, 0.7, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#14100d';
  ctx.beginPath();
  ctx.arc(0, -4.08, 0.22, 0, Math.PI * 2);
  ctx.fill();
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.arc(side * 0.36, -3.02, 0.12, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function render(): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#eef3f6';
  ctx.fillRect(0, 0, W, H);

  const scale = Math.max(8, H / 48);
  const cx = W / 2;
  const cy = H * 0.6;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  ctx.rotate(-cam.h);
  ctx.translate(-cam.x, -cam.y);

  const reach = Math.hypot(W, H) / scale;
  const i0 = Math.max(0, Math.floor(car.s - reach));
  const i1 = Math.min(track.length, Math.floor(car.s + reach * 1.6));
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  strokeRoad(i0, i1, 0, 9.6, '#d2dde5');
  strokeRoad(i0, i1, 0, 8.6, '#ffffff');
  strokeRoad(i0, i1, 0, 6.6, '#8f877c');
  strokeRoad(i0, i1, -1.15, 0.8, '#7f776c');
  strokeRoad(i0, i1, 1.15, 0.8, '#7f776c');

  // start and finish
  across(17, () => {
    ctx.fillStyle = '#fbf3dc';
    for (let k = -3.3; k < 3.3; k += 1.4) ctx.fillRect(k, -0.25, 0.8, 0.5);
  });
  across(track.finish, () => {
    for (let k = 0; k < 8; k++) {
      for (let r = 0; r < 2; r++) {
        ctx.fillStyle = (k + r) % 2 === 0 ? '#14100d' : '#ffffff';
        ctx.fillRect(-3.3 + k * 0.825, -0.825 + r * 0.825, 0.825, 0.825);
      }
    }
    ctx.fillStyle = '#c8372d';
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(side * 4.6, 0, 0.7, 0, Math.PI * 2);
      ctx.fill();
    }
  });
  // crests
  for (const f of track.features) {
    if (f.kind !== 'jump' || f.s0 < i0 || f.s0 > i1) continue;
    across(f.s0 + 3, () => {
      ctx.fillStyle = '#b5ada1';
      ctx.fillRect(-3.3, -0.5, 6.6, 2.4);
      ctx.fillStyle = '#6c655c';
      ctx.fillRect(-3.3, -2.1, 6.6, 1.6);
      ctx.fillStyle = '#e2ab2f';
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(side * 4.7, -1.2);
        ctx.lineTo(side * 4.7 - 0.8, 0.5);
        ctx.lineTo(side * 4.7 + 0.8, 0.5);
        ctx.fill();
      }
    });
  }

  // snow thrown up
  for (const p of particles) {
    ctx.globalAlpha = 0.75 * (1 - p.life / p.max);
    ctx.fillStyle = '#b4c4cf';
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // the car
  ctx.save();
  ctx.translate(car.x, car.y);
  ctx.rotate(car.h + car.drift + car.spin);
  ctx.save();
  ctx.translate(0.35 + car.air * 1.6, 0.35 + car.air * 1.6);
  ctx.fillStyle = 'rgba(20,35,50,0.2)';
  ctx.beginPath();
  ctx.ellipse(0, -0.2, 1.0, 3.3, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.scale(1 + car.air * 0.38, 1 + car.air * 0.38);
  drawDachshund();
  ctx.restore();

  // trees
  for (const tr of track.trees) {
    if (tr.s < i0 - 60 || tr.s > i1 + 60) continue;
    if (Math.abs(tr.x - cam.x) > reach || Math.abs(tr.y - cam.y) > reach) continue;
    ctx.fillStyle = 'rgba(20,35,50,0.13)';
    ctx.beginPath();
    ctx.arc(tr.x + 0.7, tr.y + 0.7, tr.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = tr.tone < 0.5 ? '#1c4a38' : '#235641';
    ctx.beginPath();
    ctx.arc(tr.x, tr.y, tr.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = tr.tone < 0.5 ? '#2c6a4d' : '#357a59';
    ctx.beginPath();
    ctx.arc(tr.x, tr.y, tr.r * 0.66, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f6fafc';
    ctx.beginPath();
    ctx.arc(tr.x - tr.r * 0.12, tr.y - tr.r * 0.12, tr.r * (0.14 + tr.tone * 0.12), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // falling snow
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  for (const f of flakes) {
    const y = (f.y + now * (f.v + (car.v / VMAX) * 0.25)) % 1;
    const x = (f.x + Math.sin(now * 0.6 + f.r * 5) * 0.01 + 1) % 1;
    ctx.beginPath();
    ctx.arc(x * W, y * H, f.r, 0, Math.PI * 2);
    ctx.fill();
  }
}

// ---------- the notebook ----------

const ARROW = '<path d="M17 44V27q0-13 13-13h6"/><path d="M30 6l8 8-8 8"/>';
const HAIRPIN = '<path d="M13 44V20q0-11 11-11t11 11v12"/><path d="M27 25l8 8 8-8"/>';
const JUMP = '<path d="M4 38q20-34 40 0"/><path d="M24 6v9M18 11l6-6 6 6"/>';
function symbol(f: Feature): string {
  const body = f.kind === 'jump' ? JUMP : f.sev === 1 ? HAIRPIN : ARROW;
  const flip = f.kind === 'corner' && f.dir === -1 ? ' transform="translate(48 0) scale(-1 1)"' : '';
  return `<svg viewBox="0 0 48 48" aria-hidden="true"><g${flip}>${body}</g></svg>`;
}

let notesSignature = '';
function renderHud(): void {
  elTime.textContent = formatTime(time + penalty);
  elPen.textContent = penalty > 0 ? `incl. +${penalty} s` : '';
  elProg.style.width = `${Math.min(100, (100 * (car.s - 10)) / (track.finish - 10)).toFixed(1)}%`;

  const playing = phase === 'countdown' || phase === 'run';
  const cards: string[] = [];
  if (playing) {
    for (let j = 0; j < VISIBLE; j++) {
      const f = track.features[fi + j];
      if (!f) break;
      const dist = Math.max(0, Math.round((f.s0 - car.s) / 10) * 10);
      const call = queue[j]?.call;
      const want = expected(f);
      const label = callText(want).toUpperCase();
      const urgent = j === 0 && !call && dist < 70;
      const heard = call
        ? `<span class="heard ${sameCall(call, want) ? 'ok' : 'bad'}">driver heard: ${callText(call)}</span>`
        : `<span class="heard none">${j === 0 ? 'say it!' : 'not called yet'}</span>`;
      cards.push(
        `<div class="note${j === 0 ? ' first' : ''}${urgent ? ' urgent' : ''}">${symbol(f)}` +
          `<div class="txt"><b>${label}</b><span class="dist">${dist} m</span>${heard}</div></div>`,
      );
    }
    if (cards.length === 0) cards.push('<div class="note done"><div class="txt"><b>FLAT OUT</b><span class="dist">to the finish</span></div></div>');
  }
  const signature = cards.join('');
  if (signature !== notesSignature) {
    notesSignature = signature;
    elNotes.innerHTML = signature;
  }
}

// ---------- microphone ----------

let micState: MicState = 'idle';
let heardIsStatus = true; // the line next to the dot shows a status, not something heard
const listener = createListener(
  handleCall,
  (text) => {
    elHeard.textContent = text.length > 60 ? `…${text.slice(-60)}` : text;
  },
  (state) => {
    micState = state;
    renderMic();
  },
);

function renderMic(): void {
  elMic.dataset.state = micState;
  const typed = (micState !== 'listening' && micState !== 'idle') || params.has('type');
  elTyped.hidden = !typed;
  if (micState === 'listening') {
    if (heardIsStatus) elHeard.textContent = 'listening…';
    heardIsStatus = false;
  } else {
    heardIsStatus = true;
    elHeard.textContent =
      micState === 'unsupported' || micState === 'failed'
        ? 'this browser cannot listen'
        : micState === 'denied'
          ? 'microphone blocked'
          : micState === 'nomic'
            ? 'no microphone found'
            : 'microphone off';
  }
  const status = document.getElementById('mic-status');
  if (status) status.innerHTML = micStatusHtml();
  document.getElementById('mic-on')?.addEventListener('click', () => listener.start());
}

function micStatusHtml(): string {
  if (micState === 'listening') return '<p class="cta">Microphone is on. Say <b>GO</b>.</p>';
  if (micState === 'unsupported') {
    return '<p class="cta warn">This browser has no speech recognition. Open the page in Chrome, Edge or Safari to play by voice, or type your notes in the box below and start with <b>go</b>.</p>';
  }
  if (micState === 'denied') {
    return '<p class="cta warn">The microphone is blocked. Allow it for this page in the address bar and reload, or type your notes in the box below.</p>';
  }
  if (micState === 'failed') {
    return '<p class="cta warn">This browser could not reach its speech recognition service. That happens in embedded browsers and in some Chromium-based ones. Open the page in Chrome, Edge or Safari to play by voice, or type your notes in the box below and start with <b>go</b>.</p><button id="mic-on" type="button">Try the microphone again</button>';
  }
  if (micState === 'nomic') {
    return '<p class="cta warn">No microphone was found. Plug one in and try again, or type your notes in the box below.</p><button id="mic-on" type="button">Try the microphone again</button>';
  }
  return '<button id="mic-on" type="button">Turn on the microphone</button><p class="fine">That is the only click. After it, everything is by voice.</p>';
}

function showTitle(): void {
  elPanel.innerHTML = `
    <p class="kicker">A voice-controlled rally</p>
    <h1>Backseat Driver</h1>
    <p class="sub">Your driver is a dachshund. He is very fast and cannot see past his own nose.
    Read him the pace notes out loud and he will do exactly what you say. Exactly.</p>
    <ul class="how">
      <li><b>“Left 3”</b>, <b>“Right 5”</b><span>direction and number. 1 is a hairpin, 6 is nearly flat.</span></li>
      <li><b>“Jump”</b><span>for a crest, or he takes off.</span></li>
      <li><b>“No”</b><span>makes him forget the last note he heard.</span></li>
    </ul>
    <div id="mic-status">${micStatusHtml()}</div>
    <p class="fine">Speech is recognised by your browser, which may send the audio to its maker to transcribe.</p>
  `;
  elPanel.classList.add('show');
  renderMic();
}

elTyped.addEventListener('submit', (e) => {
  e.preventDefault();
  hear(elTypedInput.value);
  elTypedInput.value = '';
});

let typedCount = 0;
/** Feeds a phrase in as if it had been heard. Used by the typing fallback. */
function hear(text: string): void {
  elHeard.textContent = text;
  for (const call of parse(text, true)) handleCall(`typed:${typedCount++}`, call);
}
(window as unknown as { hear: typeof hear }).hear = hear;

// ---------- go ----------

resetStage();
showTitle();
if (listener.supported && !demo) listener.start(); // works straight away where the microphone is already allowed

let last = performance.now();
function frame(t: number): void {
  const dt = Math.min(0.05, (t - last) / 1000);
  last = t;
  update(dt);
  render();
  renderHud();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
