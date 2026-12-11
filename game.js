'use strict';
/* ==========================================================================
   BASKETBOLL — 1'e 1 sokak basketbolu
   Saf JavaScript + Canvas. Dış bağımlılık yok, çevrimdışı çalışır.
   ========================================================================== */

// ---------------------------------------------------------------- sabitler
const W = 1920, H = 1080;
const DF = 3;                 // derinlik çarpanı (ekrandaki z -> dünya mesafesi)
const MIDZ = 857;             // potaların zemindeki derinlik çizgisi (ekran y)
const COURT = { xMin: 150, xMax: 1770, zMin: 780, zMax: 1030 };
const RIM_H = 424;            // çemberin yerden yüksekliği (px)
const RIM_R = 45;             // çember yarıçapı
const RIM_RY = 11;            // çemberin ekrandaki dikey yarıçapı (perspektif)
const BALL_R = 18;
const GRAV = 1500;
const VMIN = 600, VMAX = 1650; // şut hızı aralığı
const CHARGE_T = 1.25;         // güç çubuğunun dolma süresi (sn)
const FORGIVE = 0.65;          // zamanlama hatası affı (küçük = kolay)
const G_SCALE = 0.90;          // sprite ölçeği
const NET_LEN = 86;
const FT_X = [960, 960];       // serbest atış: orta sahadan
const DUNK_RANGE = 235;        // smaç için potaya en fazla uzaklık (dünya birimi)
const BJUMP_T = 0.78;          // topla zıplama havada kalma süresi
const P_COLORS = ['#ff4a4a', '#3fa9ff'];   // P1 kırmızı (sol/kırmızı pota tarafı), P2 lacivert-mavi (sağ/mavi pota tarafı)
const P_CHAR = (typeof DEFAULT_CHARS !== 'undefined' ? DEFAULT_CHARS : ['B', 'A']).slice();   // varsayılanlar: [1. oyuncu, 2. oyuncu/bot]
const NEEDED_ANIMS = ['idle', 'idle_ball', 'run', 'run_ball', 'defend', 'reach', 'jump', 'shoot', 'jump_ball', 'jumpshot', 'dunk'];
// oyunda kullanılabilir karakterler: listede olan ve tüm animasyonları işlenmiş olanlar
const CHAR_LIST = (typeof CHARACTERS !== 'undefined' ? CHARACTERS : [{ id: 'A', ad: 'A' }, { id: 'B', ad: 'B' }])
  .filter(c => NEEDED_ANIMS.every(a => SPRITE_META[c.id + '_' + a]));
const charName = id => { const c = CHAR_LIST.find(c => c.id === id); return c ? c.ad : id; };
const validChar = id => CHAR_LIST.some(c => c.id === id);
function otherChar(id, pref) { if (pref && pref !== id && validChar(pref)) return pref; const c = CHAR_LIST.find(c => c.id !== id); return c ? c.id : id; }

const HOOPS = [
  { x: 320.7, dir: 1, board: 'boardL' },   // sol pota (Oyuncu 2 buraya atar)
  { x: 1597.9, dir: -1, board: 'boardR' }  // sağ pota (Oyuncu 1 buraya atar)
];

// ---------------------------------------------------------------- yardımcılar
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a, b) => a + Math.random() * (b - a);
const gauss = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const depthScale = z => 1 + (z - MIDZ) * 0.0011;

// ---------------------------------------------------------------- canvas
const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const stage = document.getElementById('stage');

function fitStage() {
  const s = Math.min(innerWidth / W, innerHeight / H);
  stage.style.width = Math.round(W * s) + 'px';
  stage.style.height = Math.round(H * s) + 'px';
  stage.style.setProperty('--u', (H * s / 100 * uiScale()).toFixed(2) + 'px');
}
addEventListener('resize', fitStage);   // ilk çağrı ayarlar yüklendikten sonra

// ---------------------------------------------------------------- görseller
const IMG = {};
const IMG_LIST = ['saha.jpg', 'boardL.png', 'boardR.png', 'top.png'].concat(Object.keys(SPRITE_META).map(k => k + '.png'));
let loaded = 0;
function loadImages(done) {
  IMG_LIST.forEach(f => {
    const im = new Image();
    im.onload = () => { if (++loaded === IMG_LIST.length) done(); };
    im.onerror = () => { console.error('Görsel yüklenemedi: ' + f); if (++loaded === IMG_LIST.length) done(); };
    im.src = 'assets/' + f;
    IMG[f.replace(/\.(png|jpg)$/, '')] = im;
  });
}

// ---------------------------------------------------------------- ayarlar
const SETTINGS = Object.assign({ screen: 0, winsize: 0, sound: 0, vol: 8, uiscale: 2, mode: 0, diff: 1, time: 3, move: 0, binds: {} },
  (() => { try { return JSON.parse(localStorage.getItem('basketboll_ayar') || '{}'); } catch (e) { return {}; } })());
if (SETTINGS.sound === 1 && SETTINGS.volMigrated !== true) { SETTINGS.vol = 0; }
SETTINGS.volMigrated = true;
const UI_SCALES = [0.8, 0.9, 1.0, 1.1, 1.2, 1.3];
const uiScale = () => UI_SCALES[clamp(SETTINGS.uiscale | 0, 0, UI_SCALES.length - 1)];
const masterVol = () => Math.pow(clamp(SETTINGS.vol, 0, 10) / 10, 1.6) * 1.0;   // algısal eğri
fitStage();
function saveSettings() { try { localStorage.setItem('basketboll_ayar', JSON.stringify(SETTINGS)); } catch (e) { } }

// ---------------------------------------------------------------- ses
// Sesler önceden fiziksel modellerle sentezlendi (sounds.js). Burada: varyasyon, perde,
// stereo konum (sahadaki x), seyirci ambiyansı ve son katta kompresör.
const SND = {
  ac: null, master: null, sfx: null, ambGain: null, comp: null, buf: {}, ready: false, ambSrc: null, ambLevel: 0.18, last: {},
  init() {
    if (this.ac) { if (this.ac.state === 'suspended') this.ac.resume(); return; }
    try {
      const ac = this.ac = new (window.AudioContext || window.webkitAudioContext)();
      this.comp = ac.createDynamicsCompressor();
      this.comp.threshold.value = -16; this.comp.knee.value = 10; this.comp.ratio.value = 4; this.comp.attack.value = 0.004; this.comp.release.value = 0.18;
      this.master = ac.createGain(); this.master.gain.value = masterVol();
      this.comp.connect(this.master); this.master.connect(ac.destination);
      this.sfx = ac.createGain(); this.sfx.gain.value = 0.8; this.sfx.connect(this.comp);
      this.ambGain = ac.createGain(); this.ambGain.gain.value = 0; this.ambGain.connect(this.comp);
      this.load();
    } catch (e) { this.ac = null; }
  },
  load() {
    if (typeof SOUND_DATA === 'undefined') return;
    const jobs = [];
    for (const [k, list] of Object.entries(SOUND_DATA)) {
      this.buf[k] = [];
      list.forEach(b64 => {
        const bin = atob(b64), u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        jobs.push(new Promise(res => this.ac.decodeAudioData(u8.buffer, d => { this.buf[k].push(d); res(); }, () => res())));
      });
    }
    Promise.all(jobs).then(() => { this.ready = true; this.startAmbience(); });
  },
  applyVolume() { if (this.master) this.master.gain.setTargetAtTime(masterVol(), this.ac.currentTime, 0.03); },
  // ad: ses grubu, vol: 0..1, x: sahadaki yatay konum (stereo), rate: perde
  play(name, vol = 1, x = null, rate = 1, minGap = 0) {
    if (!this.ac || !this.ready || SETTINGS.vol <= 0) return;
    const list = this.buf[name]; if (!list || !list.length) return;
    const now = this.ac.currentTime;
    if (minGap && this.last[name] && now - this.last[name] < minGap) return;
    this.last[name] = now;
    // aynı varyasyonu art arda çalma
    let i = Math.floor(Math.random() * list.length);
    if (list.length > 1 && i === this.last[name + '#']) i = (i + 1) % list.length;
    this.last[name + '#'] = i;
    const src = this.ac.createBufferSource(); src.buffer = list[i];
    src.playbackRate.value = rate * (1 + (Math.random() - 0.5) * 0.07);
    const g = this.ac.createGain(); g.gain.value = vol;
    src.connect(g);
    if (x !== null && x !== undefined && this.ac.createStereoPanner) {
      const p = this.ac.createStereoPanner(); p.pan.value = clamp((x - 960) / 960 * 0.75, -0.75, 0.75);
      g.connect(p); p.connect(this.sfx);
    } else g.connect(this.sfx);
    src.start(now);
  },
  startAmbience() {
    if (!this.buf.ambience || !this.buf.ambience.length || this.ambSrc) return;
    const s = this.ac.createBufferSource(); s.buffer = this.buf.ambience[0]; s.loop = true;
    s.connect(this.ambGain); s.start(); this.ambSrc = s;
    this.setAmbience(this.ambLevel);
  },
  setAmbience(v) { this.ambLevel = v; if (this.ambGain) this.ambGain.gain.setTargetAtTime(v, this.ac.currentTime, 0.6); },
  // ---- oyun sesleri (imzalar eski çağrılarla uyumlu)
  bounce(v = 1, x) { this.play('bounce', 0.18 + 0.82 * clamp(v, 0, 1), x, 0.96 + 0.08 * (1 - v)); },
  rim(v = 1, x) { this.play('rim', 0.25 + 0.75 * clamp(v, 0, 1), x, 1, 0.05); },
  board(v = 1, x) { this.play('board', 0.3 + 0.7 * clamp(v, 0, 1), x, 1, 0.05); },
  swish(x) { this.play('swish', 0.9, x); },
  dunk(x) { this.play('dunk', 1, x); },
  slap(x, v = 1) { this.play('slap', 0.6 + 0.4 * v, x); },
  squeak(x, v = 1) { this.play('squeak', 0.22 + 0.3 * v, x, 1, 0.12); },
  cheer(big) { this.play(big ? 'bigcheer' : 'cheer', big ? 0.95 : 0.8); },
  ooh() { this.play('ooh', 0.7, null, 1, 0.8); },
  buzzer() { this.play('buzzer', 0.75); },
  whistle(long) { this.play(long ? 'whistlelong' : 'whistle', 0.6); },
  beep(f = 880) { this.play(f > 1000 ? 'beephi' : 'beep', 0.5); },
  whoosh(x) { this.play('whoosh', 0.55, x); },
  click() { this.play('click', 0.5); }
};

// ---------------------------------------------------------------- girdi
const keys = new Set(), justPressed = new Set();
const GAME_KEYS = ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'NumpadEnter', 'ShiftLeft', 'ShiftRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyE', 'Tab'];
const SPRINT = 1.32; // hızlı koşu çarpanı
addEventListener('keydown', e => {
  SND.init();
  if (e.target && e.target.tagName === 'INPUT') { if (e.key === 'Enter' && window.NET) NET.act('joingo'); if (e.key === 'Escape') UI.back(); return; }
  if (pendingFullscreen) { pendingFullscreen = false; goFullscreen(); }
  if (GAME_KEYS.includes(e.code) || UI.capture || BIND_ACTIONS.some(a => CONTROLS[a].includes(e.code))) e.preventDefault();
  lastKeyChar = e.key || '';
  if (!e.repeat) justPressed.add(e.code);
  keys.add(e.code);
  if (!e.repeat) UI.onKey(e.code);
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('blur', () => keys.clear());
addEventListener('mousedown', () => { SND.init(); if (pendingFullscreen) { pendingFullscreen = false; goFullscreen(); } });

// tek oyunculu kontroller (Kontroller ekranından değiştirilebilir, kaydedilir)
const CONTROLS = {};
const DEFAULT_BINDS = { shoot: 'KeyE', jump: 'Space', sprint: 'ShiftLeft', defend: 'KeyQ' };
const BIND_ACTIONS = ['shoot', 'jump', 'sprint', 'defend'];
const MOVE_SETS = [
  { up: ['KeyW'], down: ['KeyS'], left: ['KeyA'], right: ['KeyD'] },
  { up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'] }
];
function getBind(a) { const b = SETTINGS.binds || {}; return b[a] || DEFAULT_BINDS[a]; }
function pairKeys(code) {   // sol/sağ Shift, Ctrl, Alt ikisi de çalışsın
  const m = code.match(/^(Shift|Control|Alt|Meta)(Left|Right)$/);
  return m ? [m[1] + 'Left', m[1] + 'Right'] : [code];
}
function moveKeys(i = SETTINGS.move || 0) { const s = MOVE_SETS[i]; return [...s.up, ...s.down, ...s.left, ...s.right]; }
function applyControls() {
  Object.assign(CONTROLS, MOVE_SETS[SETTINGS.move || 0]);
  for (const a of BIND_ACTIONS) CONTROLS[a] = pairKeys(getBind(a));
}
// atanan tuşlar hareket tuşlarıyla çakışırsa varsayılana dön
function fixBinds() {
  const mk = moveKeys(); SETTINGS.binds = SETTINGS.binds || {};
  for (const a of BIND_ACTIONS) if (mk.includes(getBind(a)) || getBind(a) === 'Escape') delete SETTINGS.binds[a];
  const seen = {};
  for (const a of BIND_ACTIONS) { const k = getBind(a); if (seen[k]) delete SETTINGS.binds[a]; seen[getBind(a)] = 1; }
}
const KEY_NAMES = { Space: 'SPACE', ShiftLeft: 'SHIFT', ShiftRight: 'SHIFT', ControlLeft: 'CTRL', ControlRight: 'CTRL', AltLeft: 'ALT', AltRight: 'ALT GR',
  Enter: 'ENTER', NumpadEnter: 'ENTER', Tab: 'TAB', CapsLock: 'CAPS LOCK', Backspace: 'BACKSPACE', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  MetaLeft: 'WIN', MetaRight: 'WIN', ContextMenu: 'MENÜ', Insert: 'INSERT', Delete: 'DELETE', Home: 'HOME', End: 'END', PageUp: 'PAGE UP', PageDown: 'PAGE DOWN' };
let lastKeyChar = '';
function keyName(code) {
  if (KEY_NAMES[code]) return KEY_NAMES[code];
  const nm = SETTINGS.keyNames && SETTINGS.keyNames[code];   // klavyedeki gerçek karakter (Türkçe Q: Ş, Ğ, Ü, Ö, Ç...)
  if (nm) return nm;
  let m;
  if ((m = code.match(/^Key(.)$/))) return m[1] === 'I' ? 'I' : m[1];
  if ((m = code.match(/^Digit(\d)$/))) return m[1];
  if ((m = code.match(/^Numpad(.+)$/))) return 'NUM ' + m[1].replace('Add', '+').replace('Subtract', '-').replace('Multiply', '*').replace('Divide', '/').replace('Decimal', ',');
  return code.toUpperCase();
}
fixBinds(); applyControls();
const anyKey = list => list.some(k => keys.has(k));
const anyJust = list => list.some(k => justPressed.has(k));

function readHuman() {
  const c = CONTROLS, inp = { mx: 0, mz: 0, shoot: false, shootJust: false, jumpNow: false, sprint: false, defend: false };
  if (UI.cur) return inp;   // bir menü açıkken oyuncu hareket etmesin
  if (anyKey(c.left)) inp.mx -= 1;
  if (anyKey(c.right)) inp.mx += 1;
  if (anyKey(c.up)) inp.mz -= 1;
  if (anyKey(c.down)) inp.mz += 1;
  inp.shoot = anyKey(c.shoot); inp.shootJust = anyJust(c.shoot);
  inp.jumpNow = anyJust(c.jump);
  inp.sprint = anyKey(c.sprint);
  inp.defend = anyKey(c.defend);
  return inp;
}

// ---------------------------------------------------------------- oyun durumu
const game = {
  state: 'menu',   // menu | countdown | play | scored | end
  paused: false,
  mode: 0,         // 0: insan vs bot, 1: insan vs insan
  diff: 1,
  duration: 180, timeLeft: 180, overtime: false, buzzerPending: false,
  score: [0, 0],
  stateT: 0,
  players: [], ball: null, hoops: [],
  particles: [], texts: [],
  shake: 0, shakeT: 0,
  hintT: 0,
  countdown: 0,
  lastScorer: -1
};

// ---------------------------------------------------------------- pota & file
function makeHoop(def, idx) {
  const C = 14, R = 5, nodes = [];
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
    const a = (c / C) * Math.PI * 2, f = 1 - 0.3 * (r / (R - 1));
    const rx = def.x + RIM_R * f * Math.cos(a), ry = (MIDZ - RIM_H) + RIM_RY * f * Math.sin(a) + r * (NET_LEN / (R - 1));
    nodes.push({ r, c, a, rx, ry, x: rx, y: ry, vx: 0, vy: 0 });
  }
  return { idx, x: def.x, dir: def.dir, board: def.board, C, R, nodes, ox: 0, oy: 0, vx: 0, vy: 0, boardX: def.x - def.dir * 52 };
}

function updateHoop(h, dt, nodesOnly) {
  // çember/pano yay sistemi
  const k = 260, c = 7;
  if (!nodesOnly) {
    h.vx += (-k * h.ox - c * h.vx) * dt; h.vy += (-k * h.oy - c * h.vy) * dt;
    h.ox += h.vx * dt; h.oy += h.vy * dt;
  }
  const t = performance.now() / 1000;
  for (const n of h.nodes) {
    if (n.r === 0) { n.x = n.rx + h.ox; n.y = n.ry + h.oy; n.vx = n.vy = 0; continue; }
    const lag = 1 - n.r * 0.12;
    const sway = Math.sin(t * 1.7 + n.c * 0.4 + h.idx) * 0.6 * n.r;
    const tx = n.rx + h.ox * lag + sway, ty = n.ry + h.oy * lag;
    n.vx += ((tx - n.x) * 160 - n.vx * 7) * dt;
    n.vy += ((ty - n.y) * 160 - n.vy * 7) * dt;
    n.x += n.vx * dt; n.y += n.vy * dt;
  }
}

function netPush(h, bx, by, bvx, bvy, strength) {
  for (const n of h.nodes) {
    if (n.r === 0) continue;
    const dx = n.x - bx, dy = n.y - by, d = Math.hypot(dx, dy);
    const reach = BALL_R + 16;
    if (d < reach) {
      const f = (1 - d / reach) * strength;
      n.vx += (dx / (d || 1)) * 260 * f + bvx * 0.25 * f;
      n.vy += (dy / (d || 1)) * 200 * f + Math.max(0, bvy) * 0.45 * f;
    }
  }
}

function hoopHit(h, ix, iy) { h.vx += ix; h.vy += iy; }

// ---------------------------------------------------------------- oyuncu
function makePlayer(id, ch) {
  return {
    id, char: (ch && validChar(ch)) ? ch : P_CHAR[id], x: 0, z: 900, vx: 0, vz: 0, facing: id === 0 ? 1 : -1,
    hasBall: false, state: 'normal', stateT: 0, power: 0, jumpH: 0,
    anim: 'idle', animT: 0, frame: 0, lastFrame: -1,
    attack: id === 0 ? 1 : 0, // hücum ettiği pota indeksi
    isBot: false, lunge: null, cd: 0, noPickup: 0, stealDone: false, jumpBlocked: false, defHeldT: -1, defJumped: false, moving: false, animHold: 0, faceT: 0, travel: false, jvx: 0, jvz: 0, relDone: false, dunkHoop: -1, dk: null,
    input: { mx: 0, mz: 0, shoot: false, shootJust: false, jumpNow: false, sprint: false },
    ai: { timer: 0, spot: null, targetPower: 0, shooting: false, jumpAt: -1, decided: false, track: { x: 0, z: 0 }, reactT: 0, rethink: 0 }
  };
}

function resetPositions(ballTo) {
  const [a, b] = game.players;
  Object.assign(a, { x: 700, z: 905, vx: 0, vz: 0, facing: 1, hasBall: false, state: 'normal', stateT: 0, jumpH: 0, cd: 0, noPickup: 0, travel: false, dk: null });
  Object.assign(b, { x: 1220, z: 905, vx: 0, vz: 0, facing: -1, hasBall: false, state: 'normal', stateT: 0, jumpH: 0, cd: 0, noPickup: 0, travel: false, dk: null });
  a.ai.spot = b.ai.spot = null; a.ai.shooting = b.ai.shooting = false;
  const ball = game.ball;
  ball.scored = false; ball.inNet = false; ball.shooter = -1;
  if (ballTo === undefined || ballTo < 0) {
    // hava atışı: top ortadan havaya
    Object.assign(ball, { held: -1, X: 960, Y: 905 * DF, H: 210, vx: 0, vy: 0, vh: 640, state: 'loose', age: 0 });
  } else {
    const p = game.players[ballTo];
    giveBall(p);
  }
}

function giveBall(p) {
  const ball = game.ball;
  for (const q of game.players) q.hasBall = false;
  p.hasBall = true; ball.held = p.id; ball.state = 'held'; ball.scored = false; ball.inNet = false; ball.dunk = false; ball.rimHit = false;
  p.ai.spot = null; p.ai.shooting = false; p.ai.timer = 0;
}

function opponent(p) { return game.players[1 - p.id]; }

function setState(p, s) { p.state = s; p.stateT = 0; }

function shotParams(p, rx, rz, h0) {
  // potaya olan yatay mesafe ve ideal hız
  const hoop = game.hoops[p.attack];
  const dX = hoop.x - rx, dY = (MIDZ - rz) * DF;
  const D = Math.max(1, Math.hypot(dX, dY));
  const dh = RIM_H - h0;
  let th = clamp(62 - D * 0.012, 48, 62) * Math.PI / 180;
  th = Math.max(th, Math.atan((dh + 60) / D));
  th = Math.min(th, 82 * Math.PI / 180);
  const denom = 2 * Math.cos(th) ** 2 * (D * Math.tan(th) - dh);
  const v = Math.sqrt(GRAV * D * D / Math.max(denom, 1));
  const pStar = clamp((v - VMIN) / (VMAX - VMIN), 0, 1);
  return { D, dX, dY, th, v, pStar };
}

function relFrame(p, sheet) {
  const balls = SPRITE_META[p.char + '_' + sheet].balls;
  for (let i = 3; i < 6; i++) if (balls[i]) return i;
  return 3;
}
function inAir(p) { return p.state === 'bjump' || p.state === 'ashoot' || p.state === 'arelease'; }
function releaseOffset(p) {
  const sheet = inAir(p) ? 'jumpshot' : 'shoot';
  const m = SPRITE_META[p.char + '_' + sheet].balls[relFrame(p, sheet)];
  const sc = G_SCALE * depthScale(p.z) * (SHEET_SCALE[p.char + '_' + sheet] || 1);
  return { x: p.x + m[0] * sc * p.facing, h: -m[1] * sc + (inAir(p) ? p.jumpH : 0) };
}

function idealPower(p) {
  const r = releaseOffset(p);
  return shotParams(p, r.x, p.z, r.h).pStar;
}

function releaseShot(p) {
  const ball = game.ball, opp = opponent(p);
  // tam atış anında doğru zamanlanmış blok: top havada çalınır
  if (opp.state === 'jump' && !opp.jumpBlocked && opp.jumpH > 14 && Math.hypot(opp.x - p.x, (opp.z - p.z) * DF) < 230) {
    opp.jumpBlocked = true;   // bu zıplamadaki tek blok hakkı
    if (Math.random() < blockOdds(opp)) {
      defenderTakesBall(opp, 'BLOK!');
      return;
    }
  }
  const r = releaseOffset(p);
  const sp = shotParams(p, r.x, p.z, r.h);
  // zamanlama: ideal güce olan fark
  const pEff = sp.pStar + (p.power - sp.pStar) * FORGIVE;
  let v = VMIN + pEff * (VMAX - VMIN);
  // savunma baskısı
  let contest = 1;
  const hoop = game.hoops[p.attack];
  const ddx = opp.x - p.x, ddz = (opp.z - p.z) * DF, dd = Math.hypot(ddx, ddz);
  const inFront = Math.sign(ddx) === Math.sign(hoop.x - p.x);
  if (dd < (inFront ? 150 : 90)) contest += (1 - dd / (inFront ? 150 : 90)) * 0.75;
  if (opp.state === "jump" && dd < 200) contest += 0.4;
  const sigV = (0.011 + sp.D * 0.000006) * contest;
  const sigA = 0.016 * contest;
  v *= 1 + gauss() * sigV;
  const ang = Math.atan2(sp.dY, sp.dX) + gauss() * sigA;
  const vh = v * Math.sin(sp.th), vxy = v * Math.cos(sp.th);
  Object.assign(ball, {
    held: -1, state: 'shot', shooter: p.id, pts: game.state === 'freethrow' ? 1 : shotPoints(p), X: r.x, Y: p.z * DF, H: r.h,
    vx: vxy * Math.cos(ang), vy: vxy * Math.sin(ang), vh, age: 0, scored: false, inNet: false, spin: 0
  });
  p.hasBall = false; p.noPickup = 0.35; ball.rimHit = false;
  SND.whoosh(p.x);
}

// atış bölgesi: pota altındaki boyalı alan + yarım daire = 1, kendi hücum yarı sahası = 2, orta çizginin ötesi = 3
function shotPoints(p) {
  const hoop = game.hoops[p.attack];
  const x = hoop.dir === 1 ? p.x : 1920 - p.x, z = p.z;   // sol potaya göre ayna
  if (x > 960) return 3;
  const ftX = 555 + (z - 810) * (470 - 555) / 90;      // serbest atış çizgisi (perspektif eğik)
  const inKey = z >= 803 && z <= 907 && x <= ftX;
  const inCircle = ((x - 512) / 132) ** 2 + ((z - 856) / 38) ** 2 <= 1;
  return inKey || inCircle ? 1 : 2;
}

const TAP_T = 0.16; // bundan kısa basış = kol uzatma, uzun basış = zıplayıp blok

function faceOpponent(p) {
  const opp = opponent(p), dx = opp.x - p.x;
  if (Math.abs(dx) > 8 && Math.abs(dx) < 300) p.facing = Math.sign(dx);
}
// savunma hamlelerinde rakibe/topa doğru atılım
function lungeTo(p, tx, tz, maxD, stopD, T, vmax) {
  const dx = tx - p.x, dzw = (tz - p.z) * DF, d = Math.hypot(dx, dzw);
  p.lunge = null;
  if (d < maxD && d > stopD) {
    const v = Math.min(vmax, (d - stopD) / T);
    p.lunge = { vx: dx / d * v, vz: dzw / d * v / DF, T };
  }
}
function doReach(p) {
  setState(p, 'reach'); p.stealDone = false; faceOpponent(p); p.cd = 0.5;
  const o = opponent(p);
  p.reachDist = Math.hypot(o.x - p.x, (o.z - p.z) * DF);
  lungeTo(p, o.x, o.z, 170, 70, 0.14, 300);   // sadece küçük bir adım
}
// top çalma şansı: topa olan mesafeye ve yöne göre orantılı
function stealOdds(p, o) {
  const bx = o.x + o.facing * 30, bd = Math.hypot(bx - p.x, (o.z - p.z) * DF);   // top, rakibin yüzü dönük tarafında
  const behind = Math.sign(p.x - o.x) !== o.facing && Math.abs(p.x - o.x) > 15;
  if (behind) return 0;                                 // arkadan top çalınamaz
  const maxD = 125;
  if (bd > maxD || (p.reachDist || 0) > 175) return 0;
  const distF = bd <= 60 ? 1 : 1 - (bd - 60) / (maxD - 60) * 0.65;
  return stealChance(p) * distF * (behind ? 0.85 : 1);
}
function doJump(p) {
  setState(p, 'jump'); p.jumpBlocked = false; faceOpponent(p); p.cd = 0.8;
  const o = opponent(p), b = game.ball;
  p.jumpDist = Math.hypot(o.x - p.x, (o.z - p.z) * DF);   // zıplama anındaki mesafe
  if (b.held < 0 && b.held !== -2) {
    // top kimsede değil (havada ya da yerde): topun gideceği yere atıl
    const la = b.state === 'shot' && b.age < 0.4 ? 0.2 : 0.3;
    lungeTo(p, clamp(b.X + b.vx * la, COURT.xMin, COURT.xMax), clamp((b.Y + b.vy * la) / DF, COURT.zMin, COURT.zMax), 650, 20, 0.32, 620);
  }
  else if (o.hasBall || o.state === 'release' || o.state === 'arelease') lungeTo(p, o.x, o.z, 340, 58, 0.32, 560);
  else p.lunge = null;
}

// savunma oyuncusu topu yakalar (blok ya da çalma sonrası)
function defenderTakesBall(p, text) {
  const opp = opponent(p);
  opp.hasBall = false; opp.noPickup = 0.6;
  giveBall(p);
  popText(text, p.x, p.z - 400, text === 'BLOK!' ? '#ffdd55' : P_COLORS[p.id], text === 'BLOK!' ? 90 : 64);
  if (text === 'BLOK!') { camShake(10, 0.3); SND.slap(p.x, 1); SND.ooh(); } else SND.slap(p.x, 0.45);
}

function blockChance(p) { return p.isBot ? [0.45, 0.6, 0.75, 0.85][game.diff] : 0.75; }
// zıplama anındaki mesafeye ve zamanlamaya göre blok şansı
// smaç bloğu: normal bloktan daha toleranslı
function dunkBlockOdds(d) {
  if (!inFront(d)) return 0;
  const dist = d.jumpDist === undefined ? 0 : d.jumpDist;
  const distF = dist < 180 ? 1 : clamp(1 - (dist - 180) / 220 * 0.5, 0.45, 1);
  const timeF = d.jumpH > 35 ? 1 : 0.8;
  if (d.isBot) return Math.min(0.45, blockChance(d) * distF * timeF);   // bot için sınırlı
  return Math.min(0.92, blockChance(d) * 1.1 * distF * timeF);
}
function inFront(d) {   // savunmacı, atıcının yüzünün dönük olduğu tarafta mı
  const s = opponent(d);
  return (d.x - s.x) * s.facing > -12;
}
function blockOdds(d) {
  if (!inFront(d)) return 0;
  const dist = d.jumpDist === undefined ? 0 : d.jumpDist;
  const distF = dist < 120 ? 1 : clamp(1 - (dist - 120) / 200 * 0.55, 0.3, 1);
  const timeF = d.jumpH > 55 ? 1 : d.jumpH > 30 ? 0.75 : 0.45;
  return blockChance(d) * distF * timeF;
}

function stealChance(p) {
  if (p.isBot) return [0.3, 0.42, 0.55, 0.62][game.diff];
  return 0.55;
}

function rimDist(p) {
  const h = game.hoops[p.attack];
  return Math.hypot(h.x - p.x, (MIDZ - p.z) * DF);
}
function canDunk(p) {
  const h = game.hoops[p.attack];
  return rimDist(p) < DUNK_RANGE && (p.x - h.x) * h.dir > -25;
}
function startDunk(p) {
  const h = game.hoops[p.attack];
  setState(p, 'dunk');
  p.dunkHoop = h.idx;
  p.facing = -h.dir;
  p.dk = { x0: p.x, z0: p.z, h0: p.jumpH, slammed: false };
  p.vx = p.vz = 0;
}
// smaç sırasında asılma noktası (eller çemberin önünde)
function hangPose(p) {
  const h = game.hoops[p.dunkHoop];
  const z = MIDZ + 8, ds = depthScale(z);
  const sc = G_SCALE * ds * (SHEET_SCALE[p.char + '_jump'] || 1);
  const tp = SPRITE_META[p.char + '_jump'].tops;
  const topH = (tp ? tp[3] : 420) * sc;                       // zıplama karesi 3: kollar yukarıda, el ucu
  return { x: h.x + h.dir * (RIM_R * 0.55 + 22 * sc), z, jumpH: RIM_H + 36 - topH };
}
function slamBall(p) {
  const h = game.hoops[p.dunkHoop], ball = game.ball;
  Object.assign(ball, { held: -1, state: 'shot', shooter: p.id, X: h.x + h.dir * 6, Y: MIDZ * DF, H: RIM_H + 34,
    vx: -h.dir * 20, vy: 0, vh: -720, age: 0, scored: false, inNet: false, spin: 0, dunk: true });
  p.hasBall = false; p.noPickup = 0.8;
  hoopHit(h, -h.dir * 30, 230);
  SND.dunk(h.x);
}
function travelViolation(p) {
  if (game.state !== 'play') return;
  p.travel = false;
  game.state = 'violation'; game.stateT = 0;
  game.violator = p.id;
  p.vx = p.vz = 0;
  popText('ADIM HATASI!', 960, 360, '#ffcc33', 120);
  SND.whistle(true);
}

function updatePlayer(p, dt) {
  const inp = p.input, opp = opponent(p), ball = game.ball;
  p.cd = Math.max(0, p.cd - dt); p.noPickup = Math.max(0, p.noPickup - dt);
  p.stateT += dt;
  const ftShooter = game.state === 'freethrow' && game.ft && game.ft.shooter === p.id && game.ft.phase === 'aim';
  const fading = !!(game.fade && game.fade.phase);
  const canAct = (game.state === 'play' || ftShooter) && !fading;
  let speedMul = p.isBot ? [0.82, 0.92, 1.0, 1.08][game.diff] : 1;
  let tvx = 0, tvz = 0;
  const wantJump = !!inp.jumpNow;
  // E: topsuzken bas-çek = kol uzatıp top çalmayı dene
  const wantReach = p.isBot ? !!inp.reachNow : (!!inp.shootJust && !p.hasBall);

  switch (p.state) {
    case 'normal': {
      const len = Math.hypot(inp.mx, inp.mz) || 1;
      const sp = speedMul * (inp.sprint ? SPRINT : 1);
      p.defending = !!inp.defend && !p.hasBall && canAct;
      const dsp = p.defending ? 0.82 : 1;   // savunma duruşu: biraz yavaş ama sağlam
      tvx = (inp.mx / len) * 360 * (p.defending ? dsp : sp);
      tvz = (inp.mz / len) * 175 * (p.defending ? dsp : sp);
      // topu süren, savunmadaki rakibin üstüne doğru gidemez (geçmek zorlaşır)
      if (p.hasBall && opp.defending) {
        const dx = opp.x - p.x, dz = (opp.z - p.z) * DF, dd = Math.hypot(dx, dz);
        if (dd < 175 && dd > 0.1) {
          const nx = dx / dd, nz = dz / dd, toward = tvx * nx + tvz * DF * nz;
          if (toward > 0) { const k = 0.85 * (1 - Math.max(0, dd - 105) / 70); tvx -= nx * toward * k; tvz -= nz * toward * k / DF; }
          tvx *= 0.88; tvz *= 0.88;   // baskı altında yavaşlar
        }
      }
      if (!canAct || game.state === 'freethrow') { tvx = tvz = 0; }
      // adım hatası: topla zıplayıp şut atmadan indikten sonra hareket/zıplama
      if (p.travel && p.hasBall && game.state === 'play' && (Math.hypot(inp.mx, inp.mz) > 0.1 || wantJump)) { travelViolation(p); tvx = tvz = 0; break; }
      if (!p.hasBall) p.travel = false;
      if (canAct && p.hasBall && inp.shootJust) { setState(p, 'gather'); p.power = 0; }
      else if (canAct && p.hasBall && wantJump && game.state === 'play' && !p.travel) {
        setState(p, 'bjump'); p.jvx = p.vx * 0.9; p.jvz = p.vz * 0.9; p.travel = false;
      }
      else if (canAct && !p.hasBall && p.cd <= 0) { if (wantJump) doJump(p); else if (wantReach) doReach(p); }
      break;
    }
    case 'gather': case 'charge': {
      p.power = clamp((p.stateT + (p.state === 'charge' ? 0.14 : 0)) / CHARGE_T, 0, 1);
      if (p.state === 'gather' && p.stateT >= 0.14) { p.state = 'charge'; p.stateT = 0; }
      const hoop = game.hoops[p.attack];
      p.facing = Math.sign(hoop.x - p.x) || p.facing;
      if (!inp.shoot || p.stateT > 2.2) { releaseShot(p); setState(p, 'release'); }
      break;
    }
    case 'release':
      p.travel = false;
      if (p.stateT > 0.5) setState(p, 'normal');
      break;
    case 'bjump': {
      // topla zıplama: kalkış (0.1) + havada + iniş
      const t = p.stateT, up = 0.1;
      const u = clamp((t - up) / (BJUMP_T - up), 0, 1);
      p.jumpH = t < up ? 0 : Math.sin(Math.PI * u) * 105;
      tvx = p.jvx; tvz = p.jvz;
      if (t > up + 0.02 && u < 0.92 && inp.shootJust && game.state === 'play') {
        if (canDunk(p)) { startDunk(p); break; }
        setState(p, 'ashoot'); p.power = 0; p.jvx *= 0.5; p.jvz *= 0.5; break;
      }
      if (u >= 1) { p.jumpH = 0; setState(p, 'bland'); if (p.hasBall && game.state === 'play') travelViolation(p); }
      break;
    }
    case 'bland':
      if (p.stateT > 0.14) setState(p, 'normal');
      break;
    case 'ashoot': {
      // havada şut: basılı tutarken hafifçe asılı kal
      p.power = clamp(p.stateT / CHARGE_T, 0, 1);
      p.jumpH = Math.max(0, p.jumpH - (20 + p.stateT * 90) * dt);
      tvx = p.jvx; tvz = p.jvz;
      const hoop = game.hoops[p.attack];
      p.facing = Math.sign(hoop.x - p.x) || p.facing;
      if (!inp.shoot || p.jumpH <= 4) { setState(p, 'arelease'); p.relDone = false; }
      break;
    }
    case 'arelease': {
      const rf = relFrame(p, 'jumpshot');
      if (!p.relDone && p.stateT >= (rf > 3 ? 0.06 : 0)) { p.relDone = true; releaseShot(p); p.travel = false; }
      p.jumpH = Math.max(0, p.jumpH - (140 + p.stateT * 900) * dt);
      if (p.jumpH <= 0 && p.stateT > 0.25) { if (p.stateT > 0.42) setState(p, 'normal'); }
      break;
    }
    case 'dunk': {
      const h = game.hoops[p.dunkHoop], hp = hangPose(p), t = p.stateT, dk = p.dk;
      const RISE = 0.3, HANG = 0.75;
      const opp3 = opponent(p);
      if (t < RISE && !dk.blocked && opp3.state === 'jump' && opp3.jumpH > 12 && !opp3.jumpBlocked &&
          Math.hypot(opp3.x - p.x, (opp3.z - p.z) * DF) < 230 && (opp3.jumpBlocked = true) && Math.random() < dunkBlockOdds(opp3)) {
        // smaç bloklandı: savunmacı topu kapar, hücumcu düşer
        dk.blocked = true; opp3.jumpBlocked = true;
        defenderTakesBall(opp3, 'BLOK!');
        p.stateT = RISE + HANG; dk.slammed = true;
      }
      if (t < RISE && !dk.blocked) {
        const k = t / RISE, e = 1 - (1 - k) * (1 - k);
        p.x = lerp(dk.x0, hp.x, e); p.z = lerp(dk.z0, hp.z, e);
        p.jumpH = lerp(dk.h0, hp.jumpH + 40, e);
      } else if (t < RISE + HANG && !dk.blocked) {
        if (!dk.slammed) {
          dk.slammed = true; slamBall(p);
          camShake(26, 0.6);
          popText('SMAÇ!', h.x + h.dir * 260, MIDZ - RIM_H - 120, '#ffcc33', 150, 1.6);
        }
        // çembere asılı: çemberle birlikte sallan
        const k = Math.min(1, (t - RISE) / 0.08);
        p.x = hp.x + h.ox; p.z = hp.z;
        p.jumpH = lerp(hp.jumpH + 40, hp.jumpH, k) - h.oy + Math.sin((t - RISE) * 9) * 2;
      } else {
        // bırak ve düş
        if (!dk.fall) { dk.fall = true; dk.vh = 0; p.x += h.dir * 6; }
        dk.vh -= GRAV * 1.1 * dt; p.jumpH = Math.max(0, p.jumpH + dk.vh * dt);
        if (p.jumpH <= 0) { if (!dk.landT) dk.landT = t; if (t - dk.landT > 0.16) { setState(p, 'normal'); p.dk = null; } }
      }
      tvx = tvz = 0; p.vx = p.vz = 0;
      break;
    }
    case 'jump': {
      const T = 0.74;
      p.jumpH = Math.sin(Math.PI * clamp(p.stateT / T, 0, 1)) * 72;
      if (p.lunge) { const k = p.stateT < p.lunge.T ? 1 : Math.max(0, 1 - (p.stateT - p.lunge.T) / 0.15); tvx = p.lunge.vx * k; tvz = p.lunge.vz * k; }
      // blok kontrolü
      if (!p.jumpBlocked && ball.state === 'shot' && ball.shooter !== p.id && ball.age < 0.5) {
        const sc = G_SCALE * depthScale(p.z);
        const hx = p.x + p.facing * 22 * sc, hh = (350 * sc) + p.jumpH;
        const d = Math.hypot(ball.X - hx, ball.Y - p.z * DF, (ball.H - hh) * 1.0);
        if (d < 80 || (Math.abs(ball.X - hx) < 55 && Math.abs(ball.Y - p.z * DF) < 70 && ball.H > hh - 70 && ball.H < hh + 40)) {
          p.jumpBlocked = true;
          if (Math.random() < blockOdds(p)) defenderTakesBall(p, 'BLOK!');
        }
      }
      if (p.stateT > T) { p.jumpH = 0; setState(p, 'normal'); }
      break;
    }
    case 'reach': {
      if (p.lunge) { const k = p.stateT < p.lunge.T ? 1 : Math.max(0, 1 - (p.stateT - p.lunge.T) / 0.1); tvx = p.lunge.vx * k; tvz = p.lunge.vz * k; }
      if (!p.stealDone && p.stateT > 0.14) {
        p.stealDone = true;
        const dx = opp.x - p.x, dz = (opp.z - p.z) * DF;
        if (opp.hasBall && (opp.state === 'normal' || opp.state === 'gather') && Math.abs(dz) < 95 && Math.random() < stealOdds(p, opp)) {
          if (opp.state === 'gather') setState(opp, 'normal');
          defenderTakesBall(p, 'TOP ÇALINDI!');
        }
      }
      if (p.stateT > 0.45) setState(p, 'normal');
      break;
    }
  }

  // hareket (yumuşak ivme)
  const acc = Math.min(1, dt * (p.state === 'normal' ? 11 : (p.state === 'bjump' || p.state === 'ashoot' || p.state === 'arelease' || (p.lunge && (p.state === 'jump' || p.state === 'reach'))) ? 30 : 6));
  p.vx += (tvx - p.vx) * acc; p.vz += (tvz - p.vz) * acc;
  p.x = clamp(p.x + p.vx * dt, COURT.xMin, COURT.xMax);
  p.z = clamp(p.z + p.vz * dt, COURT.zMin, COURT.zMax);
  // yön: yürüdüğü yöne döner; savunmada dururken rakibe bakar
  if (p.state === 'normal') {
    const opp2 = opponent(p);
    const defending = !p.hasBall && opp2.hasBall && Math.abs(opp2.x - p.x) < 420 && game.state === 'play';
    let want = p.facing;
    if (p.defending && Math.abs(opp2.x - p.x) > 12) want = Math.sign(opp2.x - p.x);   // savunmada hep rakibe dönük
    else if (Math.abs(p.vx) > 60) want = Math.sign(p.vx);
    else if (defending && Math.hypot(p.vx, p.vz) < 40 && Math.abs(opp2.x - p.x) > 12) want = Math.sign(opp2.x - p.x);
    if (want !== p.facing) { p.faceT += dt; if (p.faceT > 0.09 || Math.abs(p.vx) > 250) { p.facing = want; p.faceT = 0; } }
    else p.faceT = 0;
  }

  // yerdeki topu al
  if (!p.hasBall && ball.held < 0 && p.noPickup <= 0 && game.state === 'play' && (p.state === 'normal' || p.state === 'reach' || p.state === 'jump')) {
    const dx = ball.X - p.x, dz = ball.Y - p.z * DF;
    const reachH = 150 + p.jumpH * 2.2;
    const freshEnemyShot = ball.state === 'shot' && ball.shooter >= 0 && ball.shooter !== p.id && ball.age < 0.6;
    if (!freshEnemyShot && Math.abs(dx) < 64 && Math.abs(dz) < 230 && ball.H < reachH) {
      if (p.state !== 'normal') setState(p, 'normal'), p.jumpH = 0;
      giveBall(p);
      SND.bounce(0.45, p.x);
    }
  }

  selectAnim(p, dt);
}

// oyuncunun o anki durumuna göre animasyon/kare seçimi
function selectAnim(p, dt) {
  const opp = opponent(p);
  // animasyon seçimi
  const speed = Math.hypot(p.vx, p.vz * 1.6);
  if (p.moving ? speed < 35 : speed > 80) p.moving = !p.moving; // histerezis: eşikte titremesin
  const moving = p.moving;
  let anim, fps = 8, frame = null;
  if (p.state === 'gather') { anim = 'shoot'; frame = p.stateT < 0.07 ? 0 : 1; }
  else if (p.state === 'charge') { anim = 'shoot'; frame = 2; }
  else if (p.state === 'release') { anim = 'shoot'; frame = p.stateT < 0.1 ? 3 : p.stateT < 0.26 ? 4 : 5; }
  else if (p.state === 'jump') { anim = 'jump'; frame = Math.min(5, Math.floor(p.stateT / 0.74 * 6)); }
  else if (p.state === 'reach') { anim = 'reach'; frame = Math.min(5, Math.floor(p.stateT / 0.45 * 6)); }
  else if (p.state === 'bjump') {
    anim = 'jump_ball'; const u = (p.stateT - 0.1) / (BJUMP_T - 0.1);
    frame = p.stateT < 0.1 ? 0 : u < 0.2 ? 1 : u < 0.42 ? 2 : u < 0.62 ? 3 : 4;
  }
  else if (p.state === 'bland') { anim = 'jump_ball'; frame = 5; }
  else if (p.state === 'ashoot') { anim = 'jumpshot'; frame = p.stateT < 0.06 ? 1 : 2; }
  else if (p.state === 'arelease') {
    anim = 'jumpshot'; const rf = relFrame(p, 'jumpshot');
    frame = p.jumpH <= 0 && p.stateT > 0.25 ? 5 : (p.relDone ? Math.min(4, rf + (p.stateT > 0.2 ? 1 : 0)) : 3);
    if (frame === 3 && rf === 3 && p.relDone && p.stateT > 0.12) frame = 4;
  }
  else if (p.state === 'dunk') {
    const t = p.stateT;
    if (t < 0.3) { anim = 'dunk'; frame = t < 0.08 ? 1 : t < 0.2 ? 2 : 3; }
    else if (t < 1.05) { anim = 'jump'; frame = 3; }
    else { anim = 'jump'; frame = p.jumpH > 0 ? 4 : 5; }
  }
  else if (p.hasBall) { anim = moving ? 'run_ball' : 'idle_ball'; fps = moving ? 4 + speed / 360 * 4.6 : 8; }
  else if (p.defending && p.state === 'normal') { anim = 'defend'; fps = moving ? 7 : 3; }
  else { anim = moving ? 'run' : 'idle'; fps = moving ? 4 + speed / 360 * 4.6 : 5; }
  // hareket pozları arasında çok kısa geçişleri engelle (durum pozları hariç)
  const loco = a => a === 'run' || a === 'run_ball' || a === 'idle' || a === 'idle_ball' || a === 'defend';
  p.animHold += dt;
  if (frame === null && loco(p.anim) && loco(anim) && anim !== p.anim && p.animHold < 0.14 && (p.anim === 'defend') === (anim === 'defend') && ((p.anim.endsWith('_ball')) === (anim.endsWith('_ball')))) anim = p.anim;
  if (anim !== p.anim) {
    // aynı döngünün toplu/topsuz hali: adım fazını koru
    const pair = (x, y) => x.replace('_ball', '') === y.replace('_ball', '');
    if (!pair(anim, p.anim)) p.animT = 0;
    p.anim = anim; p.animHold = 0;
  }
  if (frame === null) { p.animT += dt * fps; frame = Math.floor(p.animT) % 6; }
  if ((anim === 'idle_ball' || anim === 'run_ball') && frame === 2 && p.lastFrame !== 2 && !(window.NET && NET.isGuest)) SND.bounce(0.32, p.x);
  p.frame = frame; p.lastFrame = frame;
}

function separatePlayers() {
  const [a, b] = game.players;
  const dx = b.x - a.x, dz = (b.z - a.z) * DF;
  const d = Math.hypot(dx, dz), min = (a.defending || b.defending) ? 118 : 104;
  if (d < min && d > 0.01) {
    const push = (min - d) / 2;
    const nx = dx / d, nz = dz / d;
    a.x -= nx * push; b.x += nx * push;
    a.z -= nz * push / DF; b.z += nz * push / DF;
    a.z = clamp(a.z, COURT.zMin, COURT.zMax); b.z = clamp(b.z, COURT.zMin, COURT.zMax);
  }
}

// ---------------------------------------------------------------- yapay zeka
function updateBot(p, dt) {
  const ai = p.ai, opp = opponent(p), ball = game.ball, inp = p.input;
  const d = game.diff;
  inp.mx = 0; inp.mz = 0; inp.shootJust = false; inp.jumpNow = false; inp.reachNow = false; inp.sprint = false;
  inp.defend = d >= 1 && opp.hasBall && Math.hypot(opp.x - p.x, (opp.z - p.z) * DF) < 260;   // bot da savunma duruşuna geçer
  ai.timer += dt;
  // serbest atış
  if (game.state === 'freethrow' && game.ft && game.ft.shooter === p.id) {
    if (game.ft.phase !== 'aim') { inp.shoot = false; return; }
    if (ai.shooting) { inp.shoot = p.power < ai.targetPower || p.state === 'gather'; return; }
    ai.ftWait -= dt;
    if (ai.ftWait <= 0 && p.state === 'normal') {
      ai.targetPower = clamp(idealPower(p) + gauss() * [0.07, 0.045, 0.03, 0.017][game.diff], 0.02, 1);
      ai.shooting = true; inp.shootJust = true; inp.shoot = true;
    }
    return;
  }
  if (game.state !== 'play') { inp.shoot = false; return; }
  // havadayken: smaç ya da havada şut
  if (p.state === 'bjump') {
    if (!ai.airPressed && p.stateT > (ai.dunking ? 0.16 : 0.26)) {
      ai.airPressed = true; inp.shootJust = true; inp.shoot = true;
      ai.err = gauss() * [0.085, 0.05, 0.035, 0.02][game.diff];
    }
    return;
  }
  if (p.state === 'ashoot') { inp.shoot = p.power < clamp(idealPower(p) + (ai.err || 0), 0.02, 1); return; }
  if (p.state === 'dunk' || p.state === 'arelease' || p.state === 'bland') { inp.shoot = false; return; }
  const moveTo = (tx, tz, tol = 14) => {
    const dx = tx - p.x, dz = (tz - p.z) * 2;
    if (Math.abs(dx) > tol) inp.mx = clamp(dx / 60, -1, 1);
    if (Math.abs(dz) > tol) inp.mz = clamp(dz / 60, -1, 1);
    return Math.abs(dx) <= tol && Math.abs(dz) <= tol;
  };
  const hoop = game.hoops[p.attack];
  const toHoop = Math.sign(hoop.x - p.x) || 1;

  if (p.hasBall) {
    if (ai.shooting) {
      inp.shoot = p.power < ai.targetPower || p.state === 'gather';
      if (p.state === 'normal' || p.state === 'release') ai.shooting = false;
      return;
    }
    inp.shoot = false;
    if (!ai.spot) {
      ai.dunkMode = Math.random() < [0.18, 0.28, 0.38, 0.42][d];
      const dist = ai.dunkMode ? 120 : [rand(120, 760), rand(110, 640), rand(110, 560), rand(110, 900)][d];
      ai.spot = { x: hoop.x + hoop.dir * dist, z: ai.dunkMode ? MIDZ + rand(-25, 25) : rand(800, 1015) };
      ai.timer = 0; ai.rethink = 0;
    }
    if (ai.dunkMode) {
      inp.sprint = true;
      moveTo(ai.spot.x, ai.spot.z, 10);
      const toward = (hoop.x - p.x) * p.vx > 0;
      if (p.state === 'normal' && rimDist(p) < 215 && rimDist(p) > 90 && toward && Math.abs(p.vx) > 200) {
        inp.jumpNow = true; ai.dunking = true; ai.airPressed = false;
      } else if (ai.timer > 4) ai.dunkMode = false;
      return;
    }
    inp.sprint = Math.hypot(ai.spot.x - p.x, (ai.spot.z - p.z) * DF) > 260 && d > 0;
    const arrived = moveTo(ai.spot.x, ai.spot.z, 18);
    // rakip çok yakın ve önündeyse yer değiştir
    const odx = opp.x - p.x, odz = (opp.z - p.z) * DF;
    const blocked = Math.abs(odx) < 110 && Math.abs(odz) < 80 && Math.sign(odx) === toHoop;
    if ((arrived || ai.timer > 3.2) && p.state === 'normal') {
      if (blocked && ai.rethink < 2 && Math.random() < (d === 3 ? 0.5 : 0.7)) {
        ai.rethink++; ai.timer = 1.2;
        ai.spot = { x: p.x + rand(-160, 160), z: p.z > 905 ? rand(790, 860) : rand(950, 1015) };
      } else {
        if (Math.random() < 0.3) { inp.jumpNow = true; ai.dunking = false; ai.airPressed = false; return; } // havada şut
        const ideal = idealPower(p);
        const err = [0.085, 0.05, 0.03, 0.017][d];
        ai.targetPower = clamp(ideal + gauss() * err, 0.02, 1);
        ai.shooting = true; inp.shootJust = true; inp.shoot = true;
      }
    }
    return;
  }

  inp.shoot = false;
  if (opp.hasBall) {
    // savunma: rakiple pota arası
    const oppHoop = game.hoops[opp.attack];
    const dir = Math.sign(oppHoop.x - opp.x) || 1;
    ai.reactT -= dt;
    if (ai.reactT <= 0) {
      ai.reactT = [0.32, 0.2, 0.12, 0.05][d] * rand(0.7, 1.3);
      ai.track.x = opp.x + dir * [120, 100, 88, 78][d];
      ai.track.z = opp.z;
    }
    inp.sprint = Math.hypot(ai.track.x - p.x, (ai.track.z - p.z) * DF) > 200;
    moveTo(ai.track.x, ai.track.z, 10);
    const dx = opp.x - p.x, dz = (opp.z - p.z) * DF, dist = Math.hypot(dx, dz);
    // şut blok
    const nearRimJump = (opp.state === 'bjump' || opp.state === 'dunk') && rimDist(opp) < 280;
    if (d === 3 && (opp.state === 'gather' || opp.state === 'charge' || opp.state === 'ashoot' || nearRimJump)) {
      // uzman: şutun bırakılacağı anı güç çubuğundan tahmin edip zıpla; smaçta hemen zıpla
      const ideal = (opp.state === 'gather' || opp.state === 'charge' || opp.state === 'ashoot') ? idealPower(opp) : 0;
      const soon = nearRimJump ? true : opp.power > ideal - 0.17;
      if (!ai.decided && soon && dist < 300 && p.cd <= 0) {
        ai.decided = true;
        if (Math.random() < 0.95) inp.jumpNow = true;
      }
    } else if (opp.state === 'gather' || opp.state === 'charge' || opp.state === 'ashoot' || nearRimJump) {
      if (!ai.decided) {
        ai.decided = true;
        if (dist < 190 && Math.random() < [0.3, 0.5, 0.7][d]) ai.jumpAt = [rand(0.3, 0.55), rand(0.18, 0.38), rand(0.1, 0.26)][d];
        else ai.jumpAt = -1;
      }
      if (ai.jumpAt >= 0) { ai.jumpAt -= dt; if (ai.jumpAt <= 0 && p.cd <= 0) { inp.jumpNow = true; ai.jumpAt = -1; } }
    } else {
      ai.decided = false;
      // top çalma denemesi
      if (opp.state === 'normal' && Math.abs(dx) < 110 && Math.abs(dz) < 80 && p.cd <= 0 && Math.random() < [0.35, 0.7, 1.0, 1.7][d] * dt) inp.reachNow = true;
    }
    return;
  }
  ai.decided = false;
  // serbest top: topa koş
  if (ball.held < 0) {
    let tx = ball.X, tz = ball.Y / DF;
    if (ball.H > 120) { tx += ball.vx * 0.35; tz += ball.vy / DF * 0.35; }
    const bd = Math.hypot(tx - p.x, (tz - p.z) * DF);
    inp.sprint = (bd > 140 && d > 0) || d === 3;
    if (d === 3 && p.state === 'normal' && p.cd <= 0) {
      const enemyShot = ball.state === 'shot' && ball.shooter === opp.id;
      // rakibin yeni şutuna atıl (blok), ya da havadaki topa/ribaunda atılıp kap
      if (enemyShot && ball.age < 0.3 && Math.hypot(ball.X - p.x, ball.Y - p.z * DF) < 300) inp.jumpNow = true;
      else if (!(enemyShot && ball.age < 0.6) && ball.H > 90 && ball.H < 340 && ball.vh < 0 && bd < 260) inp.jumpNow = true;
    }
    moveTo(clamp(tx, COURT.xMin, COURT.xMax), clamp(tz, COURT.zMin, COURT.zMax), 6);
  }
}

// ---------------------------------------------------------------- top fiziği
function makeBall() { return { held: -1, X: 960, Y: 905 * DF, H: 200, vx: 0, vy: 0, vh: 0, state: 'loose', age: 0, shooter: -1, scored: false, inNet: false, spin: 0 }; }

function updateBall(dt) {
  const b = game.ball;
  if (b.held >= 0) {
    const p = game.players[b.held];
    b.X = p.x + p.facing * 25; b.Y = p.z * DF; b.H = 60;
    return;
  }
  b.age += dt;
  const steps = 5, h = dt / steps;
  for (let s = 0; s < steps; s++) {
    const pH = b.H;
    b.vh -= GRAV * h;
    if (b.state !== 'shot') b.vy = 0;                                    // serbest top sadece yatayda hareket eder
    else if (b.rimHit || b.scored || b.inNet) b.vy = (MIDZ * DF - b.Y) * 6; // çembere değdiyse pota hizasına otur, sıkışmasın
    if (b.state === 'shot' && b.age > 2.6 && Math.abs(b.H - RIM_H) < 60 && !b.scored) { b.vh = Math.max(b.vh, 260); b.vx += (b.X < 960 ? 1 : -1) * 120 * h; } // yine de takılırsa çemberden düşür
    b.X += b.vx * h; b.Y += b.vy * h; b.H += b.vh * h;
    b.spin += (b.vx * 0.012) * h * 6;
    for (const hoop of game.hoops) collideHoop(b, hoop, pH, h);
    // zemin
    if (b.H < BALL_R) {
      b.H = BALL_R;
      if (b.vh < -60) {
        SND.bounce(clamp(-b.vh / 700, 0.15, 1), b.X);
        if (b.state === 'shot' && b.rimHit && !b.scored && game.state === 'play' && Math.random() < 0.6) SND.ooh();
        b.vh = -b.vh * 0.62; b.vx *= 0.86; b.vy *= 0.86;
      } else b.vh = 0;
      if (b.state === 'shot') {
        b.state = 'loose'; b.dunk = false;
        if (game.state === 'freethrow' && game.ft && game.ft.phase === 'flight' && !game.ft.result) game.ft.result = 'miss';
      }
    }
    if (b.H <= BALL_R + 0.5) { const f = Math.max(0, 1 - 1.3 * h); b.vx *= f; b.vy *= f; }
    // sınırlar (çit)
    if (b.X < 40) { b.X = 40; b.vx = Math.abs(b.vx) * 0.5; }
    if (b.X > 1880) { b.X = 1880; b.vx = -Math.abs(b.vx) * 0.5; }
    if (b.Y < 762 * DF) { b.Y = 762 * DF; b.vy = Math.abs(b.vy) * 0.5; }
    if (b.Y > 1045 * DF) { b.Y = 1045 * DF; b.vy = -Math.abs(b.vy) * 0.5; }
  }
}

function collideHoop(b, hoop, prevH, dt) {
  const cx = hoop.x, cy = MIDZ * DF;
  const qx = b.X - cx, qy = b.Y - cy, rho = Math.hypot(qx, qy);
  if (rho > RIM_R + BALL_R + 70 || Math.abs(b.H - RIM_H) > 200) return;

  // pano
  const bxp = hoop.boardX;
  if (hoop.dir === 1 ? (b.X - BALL_R < bxp && b.vx < 0 && b.X > bxp - 40) : (b.X + BALL_R > bxp && b.vx > 0 && b.X < bxp + 40)) {
    if (Math.abs(b.Y - cy) < 120 && b.H > RIM_H - 28 && b.H < RIM_H + 165) {
      b.X = bxp + hoop.dir * BALL_R;
      const imp = Math.abs(b.vx);
      b.vx = -b.vx * 0.58; b.vh *= 0.9; b.vy *= 0.9;
      if (imp > 80) { SND.board(clamp(imp / 900, 0.2, 1), hoop.x); hoopHit(hoop, -hoop.dir * imp * 0.015, imp * 0.004); }
    }
  }

  // çember (torus)
  const nx0 = rho > 1e-4 ? qx / rho : 1, ny0 = rho > 1e-4 ? qy / rho : 0;
  const px = cx + nx0 * RIM_R, py = cy + ny0 * RIM_R;
  const dx = b.X - px, dy = b.Y - py, dh = b.H - RIM_H;
  const dist = Math.hypot(dx, dy, dh), minD = BALL_R + 2.5;
  if (dist < minD && dist > 1e-4) {
    const nx = dx / dist, ny = dy / dist, nh = dh / dist;
    b.X += nx * (minD - dist); b.Y += ny * (minD - dist); b.H += nh * (minD - dist);
    const vn = b.vx * nx + b.vy * ny + b.vh * nh;
    if (vn < 0) {
      const e = 0.5;
      b.vx -= (1 + e) * vn * nx; b.vy -= (1 + e) * vn * ny; b.vh -= (1 + e) * vn * nh;
      b.vx *= 0.93; b.vy *= 0.93; b.vh *= 0.93;
      const imp = -vn;
      if (imp > 60) {
        SND.rim(clamp(imp / 700, 0.15, 1), hoop.x);
        if (imp > 250) b.rimHit = true;
        hoopHit(hoop, nx * -imp * 0.02, imp * 0.05 * (nh < 0 ? 1 : 0.5));
      }
      // çemberde takılı kalmasın
      if (Math.hypot(b.vx, b.vy, b.vh) < 40) { b.vx += rand(-60, 60); b.vy += rand(-60, 60); }
    }
  }

  // sayı kontrolü: çember düzleminden aşağı doğru geçiş
  if (!b.scored && prevH >= RIM_H && b.H < RIM_H && b.vh < 0 && rho < RIM_R - BALL_R * 0.35) {
    b.scored = true; b.inNet = hoop.idx; onScore(hoop);
  }
  // filenin içinden geçiş
  if (b.inNet === hoop.idx && b.H < RIM_H + 5 && b.H > RIM_H - NET_LEN - 10) {
    const k = Math.min(1, dt * 6);
    b.X += (cx - b.X) * k; b.Y += (cy - b.Y) * k;
    b.vx *= 1 - dt * 6; b.vy *= 1 - dt * 6;
    if (b.vh < -260) b.vh += (-260 - b.vh) * Math.min(1, dt * 9);
    const sx = b.X, sy = b.Y / DF - b.H;
    netPush(hoop, sx, sy, b.vx, -b.vh, 1);
  } else if (b.inNet === hoop.idx && b.H <= RIM_H - NET_LEN - 10) {
    b.inNet = false;
  }
  // dışarıdan file teması (kaçan şutlar)
  if (b.inNet !== hoop.idx && rho < RIM_R + BALL_R + 4 && b.H < RIM_H && b.H > RIM_H - NET_LEN) {
    netPush(hoop, b.X, b.Y / DF - b.H, b.vx * 0.5, -b.vh * 0.5, 0.35);
  }
}

// ---------------------------------------------------------------- sayı & efektler
function onScore(hoop) {
  const scorer = game.players.find(p => p.attack === hoop.idx);
  const dunk = !!game.ball.dunk;
  const pts = dunk ? 2 : (game.ball.pts || 2);
  game.score[scorer.id] += pts;
  game.lastScorer = scorer.id;
  const rx = hoop.x, ry = MIDZ - RIM_H;
  confetti(rx, ry + 20, dunk ? 200 : 130);
  if (!dunk) { camShake(16, 0.5); hoopHit(hoop, rand(-40, 40), 90); }
  popText('+' + pts, rx + hoop.dir * (dunk ? 260 : 40), ry - (dunk ? -5 : 70), P_COLORS[scorer.id], (dunk ? 80 : 110) * (pts === 3 ? 1.15 : 1));
  if (!dunk) SND.swish(rx); SND.cheer(dunk);
  if (game.state === 'freethrow' && game.ft) { game.ft.result = 'made'; }
  else if (game.state === 'play') { game.state = 'scored'; game.stateT = 0; game.scoreWait = dunk ? 2.0 : 1.25; }
}

function confetti(x, y, n) {
  const cols = ['#ff4d4d', '#ffd23f', '#3fa9ff', '#5cff8a', '#ff7bf2', '#ffffff', '#ff9a3c'];
  for (let i = 0; i < n; i++) {
    const a = rand(-Math.PI, 0), sp = rand(250, 900);
    game.particles.push({ x: x + rand(-20, 20), y: y + rand(-10, 10), vx: Math.cos(a) * sp * 0.8, vy: Math.sin(a) * sp - 150,
      rot: rand(0, 6.28), vr: rand(-14, 14), w: rand(7, 14), h: rand(4, 8), c: cols[i % cols.length], life: rand(1.6, 2.6), t: 0 });
  }
}

function popText(text, x, y, color, size, life = 1.1) { game.texts.push({ text, x, y, color, size, t: 0, life }); }
function camShake(amp, dur) { game.shake = Math.max(game.shake, amp); game.shakeT = dur; game.shakeDur = dur; }

function updateFx(dt) {
  for (const p of game.particles) {
    p.t += dt; p.vy += 900 * dt; p.vx *= 1 - dt * 1.6; p.vy *= 1 - dt * 1.2;
    p.x += p.vx * dt + Math.sin(p.t * 6 + p.rot) * 30 * dt; p.y += p.vy * dt; p.rot += p.vr * dt;
  }
  game.particles = game.particles.filter(p => p.t < p.life);
  for (const t of game.texts) t.t += dt;
  game.texts = game.texts.filter(t => t.t < t.life);
  if (game.shakeT > 0) game.shakeT -= dt;
}

// ---------------------------------------------------------------- geçişler (fade)
function startFade(cb) {
  if (game.fade && game.fade.phase) return;
  game.fade = { phase: 'out', a: game.fade ? game.fade.a : 0, cb, hold: 0 };
}
function updateFade(dt) {
  const f = game.fade; if (!f || !f.phase) return;
  if (f.phase === 'out') { f.a += dt / 0.32; if (f.a >= 1) { f.a = 1; f.phase = 'hold'; const cb = f.cb; f.cb = null; if (cb) cb(); } }
  else if (f.phase === 'hold') { f.hold += dt; if (f.hold > 0.14) f.phase = 'in'; }
  else if (f.phase === 'in') { f.a -= dt / 0.4; if (f.a <= 0) { f.a = 0; f.phase = null; } }
}
function drawFade() {
  const f = game.fade; if (!f || f.a <= 0) return;
  const a = f.a * f.a * (3 - 2 * f.a);
  ctx.save(); ctx.globalAlpha = a; ctx.fillStyle = '#120b07'; ctx.fillRect(0, 0, W, H); ctx.restore();
}

// adım hatası sonrası serbest atış
function setupFreeThrow(shooterId, violatorId) {
  const s = game.players[shooterId], v = game.players[violatorId], hoop = game.hoops[s.attack];
  game.state = 'freethrow'; game.stateT = 0;
  game.ft = { shooter: shooterId, violator: violatorId, phase: 'aim', result: null, t: 0 };
  for (const p of game.players) Object.assign(p, { vx: 0, vz: 0, state: 'normal', stateT: 0, jumpH: 0, travel: false, cd: 0, noPickup: 0, dk: null });
  Object.assign(s, { x: FT_X[hoop.idx], z: MIDZ, facing: -hoop.dir });
  Object.assign(v, { x: FT_X[hoop.idx] + hoop.dir * 230, z: 1010, facing: -hoop.dir });  // atıcının arkasında, kenarda
  s.ai.shooting = false; s.ai.ftWait = rand(0.9, 1.4);
  const ball = game.ball; ball.scored = false; ball.inNet = false; ball.shooter = -1; ball.dunk = false;
  giveBall(s);
  popText('SERBEST ATIŞ', 960, 330, '#ffffff', 80);
  SND.whistle();
}
function restartFrom(playerId) {
  // oyuncu kendi (savunduğu) potasının önünden topla başlar
  const p = game.players[playerId], o = opponent(p), own = game.hoops[o.attack];
  for (const q of game.players) Object.assign(q, { vx: 0, vz: 0, state: 'normal', stateT: 0, jumpH: 0, travel: false, cd: 0, noPickup: 0, dk: null, hasBall: false });
  Object.assign(p, { x: own.x + own.dir * 230, z: 905, facing: own.dir });
  Object.assign(o, { x: own.x + own.dir * 560, z: 905, facing: -own.dir });
  p.ai.spot = o.ai.spot = null; p.ai.shooting = o.ai.shooting = false;
  const ball = game.ball; ball.scored = false; ball.inNet = false; ball.shooter = -1; ball.dunk = false;
  giveBall(p);
  game.ft = null; game.state = 'play'; game.stateT = 0;
}

// ---------------------------------------------------------------- maç akışı
function startMatch(opts) {
  opts = opts || {};
  game.mode = opts.online ? 2 : 0; game.localId = 0; game.diff = SETTINGS.diff;
  game.duration = (opts.time || SETTINGS.time) * 60; game.timeLeft = game.duration;
  game.overtime = false; game.buzzerPending = false;
  game.score = [0, 0];
  const myChar = validChar(SETTINGS.char) ? SETTINGS.char : P_CHAR[0];
  const chars = opts.chars || [myChar, otherChar(myChar, P_CHAR[1])];
  game.chars = chars;
  game.players = [makePlayer(0, chars[0]), makePlayer(1, chars[1])];
  game.players[1].isBot = game.mode === 0;
  game.ball = makeBall();
  game.hoops = HOOPS.map(makeHoop);
  game.particles = []; game.texts = []; game.fade = null; game.ft = null;
  resetPositions(-1);
  game.ball.state = 'held'; game.ball.held = -2; // geri sayımda top gizli
  game.state = 'countdown'; game.stateT = 0; game.countdown = 3; game.paused = false;
  game.hintT = 0;
  SND.beep(660);
}

function endMatch() {
  game.state = 'end';
  SND.buzzer(); setTimeout(() => SND.cheer(true), 500);
  const [a, b] = game.score;
  const names = playerNames();
  const t = document.getElementById('endTitle');
  t.textContent = a > b ? names[0] + ' KAZANDI!' : names[1] + ' KAZANDI!';
  t.style.color = a > b ? '#ff5a4a' : '#4aa8ff';
  document.getElementById('endS1').textContent = a;
  document.getElementById('endS2').textContent = b;
  if (window.NET && NET.inGame) { NET.matchEnded(); return; }
  setTimeout(() => { if (game.state === 'end') UI.show('end'); }, 1400);
}

function playerNames() { if (game.mode === 2) return game.localId === 0 ? ['SEN', 'RAKİP'] : ['RAKİP', 'SEN']; return game.mode === 0 ? ['SEN', 'BOT'] : ['OYUNCU 1', 'OYUNCU 2']; }

function timeUp() {
  if (game.score[0] === game.score[1]) {
    game.overtime = true;
    SND.buzzer();
    popText('ALTIN SAYI!', 960, 330, '#ffd23f', 110);
  } else endMatch();
}

function update(dt) {
  const amb = game.state === 'menu' ? 0.12 : 0.3;
  if (amb !== SND.ambLevel) SND.setAmbience(amb);
  if (game.paused) return;
  if (window.NET && NET.isGuest && NET.inGame) { NET.guestUpdate(dt); return; }
  game.stateT += dt;
  for (const h of game.hoops) updateHoop(h, dt);
  updateFx(dt);
  updateFade(dt);

  if (game.state === 'menu') { updateAttract(dt); return; }
  if (game.state === 'countdown') {
    const prev = Math.ceil(game.countdown);
    game.countdown -= dt;
    const now = Math.ceil(game.countdown);
    if (now !== prev && now > 0) SND.beep(660);
    if (game.countdown <= 0) {
      game.state = 'play'; game.stateT = 0;
      resetPositions(-1);
      SND.whistle();
      popText('BAŞLA!', 960, 520, '#ffffff', 130);
    }
  }

  for (const p of game.players) {
    if (p.frozen) p.input = { mx: 0, mz: 0, shoot: p.frozen === 'hold', shootJust: false, jumpNow: false, sprint: false }; // test amaçlı
    else if (p.isBot) updateBot(p, dt);
    else p.input = (window.NET && NET.inGame) ? NET.inputFor(p) : readHuman();
    // serbest atışta sadece atıcı şut tuşunu kullanır, diğer her şey kilitli
    if (game.state === 'freethrow') {
      const isS = game.ft && game.ft.shooter === p.id && game.ft.phase === 'aim';
      p.input = Object.assign({}, p.input, { mx: 0, mz: 0, jumpNow: false, sprint: false });
      if (!isS) { p.input.shoot = false; p.input.shootJust = false; }
    }
    if (game.state === 'violation' || game.state === 'scored') p.input = Object.assign({}, p.input, { mx: 0, mz: 0, jumpNow: false, shootJust: false });
  }
  for (const p of game.players) updatePlayer(p, dt);
  separatePlayers();
  if (game.ball.held !== -2) updateBall(dt);

  // serbest atış akışı
  if (game.state === 'freethrow' && game.ft) {
    const ft = game.ft, sh = game.players[ft.shooter];
    // top elden çıktı: herkes serbest, girerse normal sayı akışı, girmezse oyun topun düştüğü yerden sürer
    if (ft.phase === 'aim' && !sh.hasBall && game.ball.held < 0) { game.ft = null; game.state = 'play'; game.stateT = 0; }
    if (ft.phase === 'flight') {
      ft.t += dt;
      if (ft.result || ft.t > 4) { ft.phase = 'done'; ft.t = 0; }
    } else if (ft.phase === 'done') {
      ft.t += dt;
      if (ft.t > (ft.result === 'made' ? 1.1 : 0.7)) {
        const v = ft.violator;
        if (game.overtime && ft.result === 'made') { startFade(() => endMatch()); ft.phase = 'end'; }
        else { ft.phase = 'end'; startFade(() => restartFrom(v)); }
      }
    }
  }
  if (game.state === 'violation' && game.stateT > 1.2 && !(game.fade && game.fade.phase)) {
    const v = game.violator;
    game.state = 'violationWait';
    startFade(() => setupFreeThrow(1 - v, v));
  }

  if (game.state === 'play' || game.state === 'scored') {
    if (!game.overtime && game.timeLeft > 0 && !(game.fade && game.fade.phase)) {
      game.timeLeft -= dt;
      if (game.timeLeft <= 0) {
        game.timeLeft = 0;
        // havadaki şut sayılır (buzzer beater)
        if (game.ball.state === 'shot') game.buzzerPending = true;
        else if (game.state === 'play') timeUp();
        else game.buzzerPending = true;
        SND.buzzer();
      }
    }
    if (game.buzzerPending && game.state === 'play' && game.ball.state !== 'shot') { game.buzzerPending = false; timeUp(); }
  }
  if (game.state === 'scored' && game.stateT > (game.scoreWait || 1.25) && !(game.fade && game.fade.phase)) {
    if (game.overtime || (game.timeLeft <= 0)) { game.buzzerPending = false; endMatch(); return; }
    game.state = 'scoredWait';
    const conceded = 1 - game.lastScorer;
    // yeni raund: yumuşak geçiş
    startFade(() => { resetPositions(conceded); game.state = 'play'; game.stateT = 0; });
  }
}

// menü arka planı: oyuncular hafifçe dolaşır
function updateAttract(dt) {
  if (!game.players.length) {
    game.players = [makePlayer(0), makePlayer(1)];
    game.ball = makeBall(); game.hoops = HOOPS.map(makeHoop);
    game.players[0].x = 640; game.players[1].x = 1280;
    giveBall(game.players[0]);
  }
  const t = performance.now() / 1000;
  game.players.forEach((p, i) => {
    p.input = { sprint: false, jumpNow: false, mx: Math.sin(t * 0.5 + i * 2) > 0.6 ? 1 : Math.sin(t * 0.5 + i * 2) < -0.6 ? -1 : 0, mz: Math.sin(t * 0.37 + i) * 0.6, shoot: false, shootJust: false };
    p.x = clamp(p.x, 500, 1420);
  });
  for (const p of game.players) {
    const s = game.state; game.state = 'play'; updatePlayer(p, dt); game.state = s;
    p.x = clamp(p.x, 480, 1440);
  }
  separatePlayers();
  if (game.ball.held < 0) giveBall(game.players[0]);
}

// ---------------------------------------------------------------- çizim
function drawSprite(name, frame, x, y, facing, sc, c = ctx) {
  const m = SPRITE_META[name], im = IMG[name];
  if (!m || !im) return;
  sc *= SHEET_SCALE[name] || 1;
  c.save();
  c.translate(x, y);
  c.scale(facing * sc * ((typeof SHEET_SXR !== 'undefined' && SHEET_SXR[name]) || 1), sc);
  c.drawImage(im, frame * m.w, 0, m.w, m.h, -m.ax, -m.ay, m.w, m.h);
  c.restore();
}

// ---------------------------------------------------------------- karakter seçim ekranı (kayan şerit)
const CS = { sel: 0, pos: 0, context: 'bot', taken: null, last: 0 };
const charCanvas = document.getElementById('charCanvas');
const cctx = charCanvas ? charCanvas.getContext('2d') : null;
function openCharSelect(context, current, taken) {
  CS.context = context; CS.taken = taken || null;
  const i = CHAR_LIST.findIndex(c => c.id === current);
  CS.sel = i >= 0 ? i : 0; CS.pos = CS.sel; CS.last = performance.now();
  UI.show('chars', context !== 'online');
  updateCharButtons();
}
function updateCharButtons() {
  const ok = document.getElementById('charOk'); if (!ok) return;
  const c = CHAR_LIST[CS.sel], isTaken = c && c.id === CS.taken;
  ok.classList.toggle('off', !!isTaken);
  document.getElementById('charPrev').classList.toggle('off', CS.sel <= 0);
  document.getElementById('charNext').classList.toggle('off', CS.sel >= CHAR_LIST.length - 1);
}
function charStep(d) {
  const n = clamp(CS.sel + d, 0, CHAR_LIST.length - 1);
  if (n !== CS.sel) { CS.sel = n; SND.click(); updateCharButtons(); }
}
function charConfirm() {
  const c = CHAR_LIST[CS.sel]; if (!c || c.id === CS.taken) return;
  SETTINGS.char = c.id; saveSettings(); SND.click();
  if (CS.context === 'online') { if (window.NET) NET.setChar(c.id); UI.show('room', false); }
  else { UI.hide(); startMatch(); }
}
function charBack() {
  if (CS.context === 'online') UI.show('room', false); else UI.back();
}
function drawCharCarousel() {
  if (!cctx) return;
  const now = performance.now(), dt = Math.min(0.05, (now - CS.last) / 1000); CS.last = now;
  CS.pos += (CS.sel - CS.pos) * Math.min(1, dt * 10);
  const Wc = charCanvas.width, Hc = charCanvas.height, ground = Hc - 48, t = now / 1000;
  cctx.clearRect(0, 0, Wc, Hc);
  // çizim sırası: uzaktakiler önce, seçili en son
  const order = CHAR_LIST.map((c, i) => i).sort((a, b) => Math.abs(b - CS.pos) - Math.abs(a - CS.pos));
  for (const i of order) {
    const c = CHAR_LIST[i], off = i - CS.pos, ao = Math.abs(off);
    if (ao > 2.6) continue;
    const x = Wc / 2 + off * 440, sc = 1.4 * (1 - Math.min(ao, 1.6) * 0.32), alpha = 1 - Math.min(ao, 2) * 0.36;
    const taken = c.id === CS.taken;
    cctx.save(); cctx.globalAlpha = alpha * (taken ? 0.45 : 1);
    // gölge + seçili halka
    cctx.fillStyle = 'rgba(0,0,0,.35)'; cctx.beginPath(); cctx.ellipse(x, ground, 95 * sc, 20 * sc, 0, 0, Math.PI * 2); cctx.fill();
    if (ao < 0.5) {
      cctx.strokeStyle = '#ffcc33'; cctx.lineWidth = 7; cctx.beginPath(); cctx.ellipse(x, ground, 105 * sc, 24 * sc, 0, 0, Math.PI * 2); cctx.stroke();
    }
    const fr = Math.floor(t * 7 + i * 2) % 6;
    drawSprite(c.id + '_idle', fr, x, ground, off > 0.3 ? -1 : 1, sc, cctx);
    // isim
    const top = ground - (SPRITE_META[c.id + '_idle'].ay * (SHEET_SCALE[c.id + '_idle'] || 1) * sc) - 26;
    const size = Math.round(ao < 0.5 ? 64 : 40);
    cctx.font = size + 'px Oyun, "Arial Black", sans-serif'; cctx.textAlign = 'center'; cctx.textBaseline = 'middle';
    cctx.lineJoin = 'round'; cctx.lineWidth = size / 5.5; cctx.strokeStyle = INK;
    cctx.strokeText(c.ad, x, top); cctx.fillStyle = ao < 0.5 ? '#ffcc33' : '#fff1d6'; cctx.fillText(c.ad, x, top);
    cctx.restore();
    if (taken) {
      cctx.save(); cctx.globalAlpha = alpha;
      cctx.font = '34px Oyun, "Arial Black", sans-serif'; cctx.textAlign = 'center'; cctx.textBaseline = 'middle';
      const w = cctx.measureText('RAKİPTE').width + 30;
      cctx.fillStyle = INK; roundRectOn(cctx, x - w / 2, ground - 210 * sc, w, 50, 12); cctx.fill();
      cctx.fillStyle = '#ff5a4a'; cctx.fillText('RAKİPTE', x, ground - 210 * sc + 27);
      cctx.restore();
    }
  }
}
function roundRectOn(c, x, y, w, h, r) {
  c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
}

function drawPlayer(p) {
  const sc = G_SCALE * depthScale(p.z);
  drawSprite(p.char + '_' + p.anim, p.frame, p.x, p.z - p.jumpH, p.facing, sc);
}

function drawPlayerFloor(p) {
  const ds = depthScale(p.z);
  ctx.save();
  ctx.globalAlpha = 0.35 * (1 - p.jumpH / 200);
  ctx.fillStyle = '#000';
  ctx.beginPath(); ctx.ellipse(p.x, p.z + 2, 62 * ds, 15 * ds, 0, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 0.85;
  ctx.strokeStyle = P_COLORS[p.id]; ctx.lineWidth = 4;
  ctx.beginPath(); ctx.ellipse(p.x, p.z + 2, 56 * ds, 13 * ds, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
}

function drawPlayerTag(p) {
  if (game.state === 'menu' || p.state === 'dunk') return;
  const sc = G_SCALE * depthScale(p.z);
  const key = p.char + '_' + p.anim;
  const top = p.z - p.jumpH - Math.min(SPRITE_META[key].ay * (SHEET_SCALE[key] || 1), 420) * sc - 8;
  const label = p.id === (game.localId || 0) ? 'SEN' : (game.mode === 2 ? 'RAKİP' : 'BOT');
  ctx.save();
  ctx.font = '24px Oyun, "Arial Black", sans-serif';
  const w = ctx.measureText(label).width + 22, h = 32;
  const ks = uiScale(); ctx.translate(p.x, top); ctx.scale(ks, ks); ctx.translate(-p.x, -top);
  ctx.lineJoin = 'round';
  const path = () => { roundRect(p.x - w / 2, top - h - 8, w, h, 10); };
  ctx.beginPath(); ctx.moveTo(p.x - 9, top - 10); ctx.lineTo(p.x + 9, top - 10); ctx.lineTo(p.x, top + 2); ctx.closePath();
  ctx.fillStyle = INK; ctx.fill();
  path(); ctx.fillStyle = TEAM_FILL[p.id]; ctx.fill(); ctx.lineWidth = 4; ctx.strokeStyle = INK; ctx.stroke();
  outlinedText(label, p.x, top - h / 2 - 6, 24, '#fff', INK, 5);
  ctx.restore();
}

function drawPowerMeter(p) {
  if (p.state !== 'gather' && p.state !== 'charge' && p.state !== 'ashoot') return;
  const sc = G_SCALE * depthScale(p.z);
  const bw = 26, bh = 180, bx = p.x - p.facing * 100 * sc - bw / 2, by = p.z - p.jumpH - 340 * sc;
  const ideal = idealPower(p), band = 0.055;
  ctx.save(); ctx.lineJoin = 'round';
  const ks = uiScale(); ctx.translate(bx + bw / 2, by + bh); ctx.scale(ks, ks); ctx.translate(-(bx + bw / 2), -(by + bh));
  roundRect(bx - 6, by - 6 + 6, bw + 12, bh + 12, 10); ctx.fillStyle = INK; ctx.fill();
  roundRect(bx - 6, by - 6, bw + 12, bh + 12, 10); ctx.fillStyle = INK; ctx.fill();
  roundRect(bx, by, bw, bh, 5); ctx.fillStyle = '#fff1d6'; ctx.fill();
  ctx.save(); roundRect(bx, by, bw, bh, 5); ctx.clip();
  const lo = clamp(ideal - band, 0, 1), hi = clamp(ideal + band, 0, 1);
  ctx.fillStyle = '#8be36a'; ctx.fillRect(bx, by + bh * (1 - hi), bw, bh * (hi - lo));
  const g = ctx.createLinearGradient(0, by + bh, 0, by);
  g.addColorStop(0, '#ffcc33'); g.addColorStop(0.55, '#ff7a1f'); g.addColorStop(1, '#e8392f');
  ctx.fillStyle = g; ctx.fillRect(bx, by + bh * (1 - p.power), bw, bh * p.power);
  ctx.fillStyle = 'rgba(255,255,255,.35)'; ctx.fillRect(bx + 4, by, 5, bh);
  ctx.restore();
  // hedef işareti
  const ty = by + bh * (1 - ideal);
  ctx.fillStyle = '#5fd13a'; ctx.strokeStyle = INK; ctx.lineWidth = 3.5;
  roundRect(bx - 12, ty - 4, bw + 24, 8, 4); ctx.fill(); ctx.stroke();
  ctx.restore();
}

function drawBall() {
  const b = game.ball;
  if (b.held >= 0) {
    const q = game.players[b.held];
    if (q && q.state === 'jump') {
      const sc = G_SCALE * depthScale(q.z), r = BALL_R * 1.15 * depthScale(q.z);
      ctx.drawImage(IMG.top, q.x + q.facing * 18 * sc - r, q.z - q.jumpH - 455 * sc - r, r * 2, r * 2);
    }
    return;
  }
  if (b.held === -2) return;
  const sy = b.Y / DF - b.H, ds = depthScale(b.Y / DF);
  const r = BALL_R * 1.15 * ds;   // görsel boyut (karakter elindeki topla aynı)
  ctx.save();
  ctx.translate(b.X, sy); ctx.rotate(b.spin);
  ctx.drawImage(IMG.top, -r, -r, r * 2, r * 2);
  ctx.restore();
}

function drawBallShadow() {
  const b = game.ball;
  if (b.held >= 0 || b.held === -2) return;
  const z = b.Y / DF, k = clamp(1 - b.H / 700, 0.25, 1);
  ctx.save(); ctx.globalAlpha = 0.35 * k; ctx.fillStyle = '#000';
  ctx.beginPath(); ctx.ellipse(b.X, z + 2, 20 * k, 6 * k, 0, 0, Math.PI * 2); ctx.fill(); ctx.restore();
}

function drawHoopBack(h) {
  const im = IMG[h.board], pos = BOARD_POS[h.board];
  ctx.drawImage(im, pos[0] + h.ox * 0.45, pos[1] + h.oy * 0.3);
  const cx = h.x + h.ox, cy = MIDZ - RIM_H + h.oy;
  // bağlantı braketi
  ctx.fillStyle = '#9c3a1c';
  ctx.fillRect(cx - h.dir * RIM_R - (h.dir === 1 ? 16 : -4) - 6, cy - 4, 18, 10);
  drawNet(h, false);
  // çemberin arka yarısı
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#3a1408'; ctx.lineWidth = 9;
  ctx.beginPath(); ctx.ellipse(cx, cy, RIM_R, RIM_RY, 0, Math.PI, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = '#e4561d'; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.ellipse(cx, cy, RIM_R, RIM_RY, 0, Math.PI, Math.PI * 2); ctx.stroke();
}

function drawHoopFront(h) {
  drawNet(h, true);
  const cx = h.x + h.ox, cy = MIDZ - RIM_H + h.oy;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#3a1408'; ctx.lineWidth = 10;
  ctx.beginPath(); ctx.ellipse(cx, cy, RIM_R, RIM_RY, 0, 0, Math.PI); ctx.stroke();
  ctx.strokeStyle = '#f06428'; ctx.lineWidth = 6;
  ctx.beginPath(); ctx.ellipse(cx, cy, RIM_R, RIM_RY, 0, 0, Math.PI); ctx.stroke();
  ctx.strokeStyle = 'rgba(255,200,150,.7)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.ellipse(cx, cy - 1, RIM_R - 2, RIM_RY - 2, 0, 0.3, Math.PI - 0.3); ctx.stroke();
}

function drawNet(h, front) {
  const C = h.C, R = h.R, N = (r, c) => h.nodes[r * C + ((c % C) + C) % C];
  const segs = [];
  for (let r = 0; r < R - 1; r++) for (let c = 0; c < C; c++) {
    const a = N(r, c), b1 = N(r + 1, c + 1), b2 = N(r + 1, c - 1);
    for (const b of [b1, b2]) {
      const isFront = Math.sin(a.a) + Math.sin(b.a) > 0;
      if (isFront === front) segs.push([a, b]);
    }
  }
  if (front) for (let c = 0; c < C; c++) { const a = N(R - 1, c), b = N(R - 1, c + 1); if (Math.sin(a.a) + Math.sin(b.a) > 0) segs.push([a, b]); }
  ctx.lineCap = 'round';
  for (const pass of [[front ? 'rgba(30,32,40,.85)' : 'rgba(30,32,40,.6)', 4.5], [front ? '#f4f4f4' : '#c9c9c9', 2.2]]) {
    ctx.strokeStyle = pass[0]; ctx.lineWidth = pass[1];
    ctx.beginPath();
    for (const [a, b] of segs) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
    ctx.stroke();
  }
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

const INK = '#1b120d';
const TEAM_FILL = ['#e8392f', '#2d8cf0'], TEAM_DARK = ['#a81f18', '#1a5fae'];
const scoreBump = [0, 0];
let lastScores = [0, 0];

function outlinedText(txt, x, y, size, fill, stroke = INK, sw = size / 7, align = 'center') {
  ctx.font = size + 'px Oyun, "Arial Black", sans-serif';
  ctx.textAlign = align; ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round'; ctx.lineWidth = sw; ctx.strokeStyle = stroke; ctx.strokeText(txt, x, y);
  ctx.fillStyle = fill; ctx.fillText(txt, x, y);
}

function polyPath(pts) { ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]); ctx.closePath(); }

function drawScoreboard() {
  const k0 = uiScale();
  ctx.save(); ctx.translate(W / 2, 0); ctx.scale(k0, k0); ctx.translate(-W / 2, 0);
  drawScoreboardInner();
  ctx.restore();
}
function drawScoreboardInner() {
  const names = playerNames();
  const cx = W / 2, top = 20;
  for (let i = 0; i < 2; i++) {
    if (game.score[i] !== lastScores[i]) scoreBump[i] = 1;
    scoreBump[i] = Math.max(0, scoreBump[i] - 1 / 40);
  }
  lastScores = game.score.slice();
  const holder = game.ball && game.ball.held >= 0 && game.state !== 'menu' ? game.ball.held : -1;
  ctx.save();
  ctx.lineJoin = 'round';
  // yan paneller
  for (let i = 0; i < 2; i++) {
    const s = i === 0 ? -1 : 1;
    const inner = cx + s * 100, outer = cx + s * 440, y0 = top + 16, y1 = top + 100;
    const pts = [[inner, y0], [outer, y0], [outer + s * 22, y1], [inner, y1]];
    // sert gölge
    ctx.save(); ctx.translate(0, 8); polyPath(pts); ctx.fillStyle = INK; ctx.fill(); ctx.restore();
    polyPath(pts); ctx.fillStyle = TEAM_FILL[i]; ctx.fill();
    // üst parlama şeridi
    ctx.save(); polyPath(pts); ctx.clip();
    ctx.fillStyle = 'rgba(255,255,255,.16)'; ctx.fillRect(Math.min(inner, outer) - 40, y0, 400, 22);
    ctx.fillStyle = TEAM_DARK[i]; ctx.fillRect(Math.min(inner, outer) - 40, y1 - 12, 400, 12);
    ctx.restore();
    polyPath(pts); ctx.lineWidth = 6; ctx.strokeStyle = INK; ctx.stroke();
    // isim
    const nameX = outer - s * 24;
    outlinedText(names[i], nameX, top + 56, 34, '#fff', INK, 7, i === 0 ? 'left' : 'right');
    // topa sahip olan
    if (holder === i) {
      ctx.font = '34px Oyun, "Arial Black", sans-serif';
      const w = ctx.measureText(names[i]).width;
      const bx = nameX - s * (w + 30);
      ctx.beginPath(); ctx.arc(bx, top + 56, 15, 0, Math.PI * 2); ctx.fillStyle = INK; ctx.fill();
      ctx.drawImage(IMG.top, bx - 13, top + 43, 26, 26);
    }
    // skor kutusu
    const bw = 104, bh = 74, bx = cx + s * 112 + (i === 0 ? -bw : 0), by = top + 21;
    const k = 1 + scoreBump[i] * 0.25;
    ctx.save(); ctx.translate(bx + bw / 2, by + bh / 2); ctx.scale(k, k);
    roundRect(-bw / 2, -bh / 2, bw, bh, 12); ctx.fillStyle = INK; ctx.fill();
    roundRect(-bw / 2 + 6, -bh / 2 + 6, bw - 12, bh - 12, 8); ctx.fillStyle = '#2a1d16'; ctx.fill();
    outlinedText(String(game.score[i]), 0, 3, 60, scoreBump[i] > 0 ? '#fff' : '#ffcc33', INK, 0);
    ctx.restore();
  }
  // orta saat
  const cw = 200, ch = 122, x0 = cx - cw / 2, y0 = top;
  roundRect(x0, y0 + 8, cw, ch, 20); ctx.fillStyle = INK; ctx.fill();
  roundRect(x0, y0, cw, ch, 20); ctx.fillStyle = '#ff7a1f'; ctx.fill();
  ctx.lineWidth = 6; ctx.strokeStyle = INK; ctx.stroke();
  roundRect(x0 + 14, y0 + 14, cw - 28, 70, 12); ctx.fillStyle = INK; ctx.fill();
  // top çizgileri (basketbol dokusu)
  ctx.save(); roundRect(x0, y0, cw, ch, 20); ctx.clip();
  ctx.strokeStyle = 'rgba(27,18,13,.55)'; ctx.lineWidth = 4;
  ctx.beginPath(); ctx.moveTo(x0, y0 + 102); ctx.lineTo(x0 + cw, y0 + 102); ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, y0 + 175, 80, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke();
  ctx.restore();
  let tstr, tcol = '#ffcc33';
  if (game.overtime) { tstr = 'UZATMA'; }
  else {
    const t = Math.ceil(game.timeLeft);
    tstr = String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
    if (game.timeLeft < 10.5 && game.timeLeft > 0 && Math.floor(game.timeLeft * 2) % 2 === 0) tcol = '#ff5a4a';
  }
  outlinedText(tstr, cx, y0 + 51, game.overtime ? 38 : 52, tcol, INK, 0);
  ctx.restore();
}

function drawHint() {
  if (game.hintT <= 0) return;
  const a = clamp(game.hintT, 0, 1);
  const txt = game.mode === 0
    ? 'HAREKET: WASD / Yön tuşları   ·   ŞUT: SPACE / ENTER (basılı tut)   ·   E / SHIFT: bas-çek = top çal, basılı tut = blok'
    : 'P1:  WASD · SPACE şut · E savunma          P2:  Yön tuşları · ENTER şut · SHIFT savunma      (savunma: bas-çek = top çal, basılı tut = blok)';
  ctx.save(); ctx.globalAlpha = a;
  ctx.font = '24px Lilita, \"Arial Black\", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const w = ctx.measureText(txt).width + 50;
  ctx.fillStyle = 'rgba(10,12,18,.75)'; roundRect(W / 2 - w / 2, H - 70, w, 46, 12); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.fillText(txt, W / 2, H - 47);
  ctx.restore();
}

function drawTexts() {
  for (const t of game.texts) {
    const k = t.t / t.life;
    const s = k < 0.15 ? 0.6 + k / 0.15 * 0.5 : 1.1 - Math.min(0.1, (k - 0.15));
    ctx.save();
    ctx.globalAlpha = k > 0.7 ? (1 - k) / 0.3 : 1;
    ctx.translate(t.x, t.y - k * 40); ctx.scale(s * uiScale(), s * uiScale());
    ctx.font = `${t.size}px Oyun, "Arial Black", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round'; ctx.rotate(-0.04);
    ctx.fillStyle = INK; ctx.lineWidth = t.size / 6; ctx.strokeStyle = INK;
    ctx.strokeText(t.text, 0, t.size * 0.09); ctx.fillText(t.text, 0, t.size * 0.09);
    ctx.strokeText(t.text, 0, 0);
    ctx.fillStyle = t.color; ctx.fillText(t.text, 0, 0);
    ctx.restore();
  }
}

function drawCountdown() {
  if (game.state !== 'countdown') return;
  const n = Math.ceil(game.countdown), f = game.countdown - Math.floor(game.countdown);
  ctx.save();
  ctx.globalAlpha = clamp(f * 2, 0, 1);
  ctx.translate(W / 2, H / 2 - 40); const s = 1 + (1 - f) * 0.4; ctx.scale(s, s);
  ctx.font = '200px Lilita, \"Arial Black\", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round'; ctx.lineWidth = 30; ctx.strokeStyle = INK; ctx.fillStyle = INK;
  ctx.strokeText(n, 0, 18); ctx.fillText(n, 0, 18); ctx.strokeText(n, 0, 0);
  ctx.fillStyle = '#ffcc33'; ctx.fillText(n, 0, 0);
  ctx.restore();
}

function render() {
  ctx.save();
  if (game.shakeT > 0) {
    const k = game.shakeT / (game.shakeDur || 1), a = game.shake * k;
    ctx.translate(rand(-a, a), rand(-a, a));
  }
  ctx.drawImage(IMG.saha, -20, -20, W + 40, H + 40 * (H / W) * 0 + 40);
  // zemin katmanı
  for (const p of game.players) drawPlayerFloor(p);
  drawBallShadow();
  // derinliğe göre sıralı çizim
  const list = [];
  for (const h of game.hoops) {
    list.push({ z: MIDZ - 0.5, f: () => drawHoopBack(h) });
    list.push({ z: MIDZ + 0.5, f: () => drawHoopFront(h) });
  }
  for (const p of game.players) list.push({ z: p.z, f: () => drawPlayer(p) });
  const b = game.ball;
  if (b && b.held >= 0 && game.players[b.held] && game.players[b.held].state === 'jump') list.push({ z: game.players[b.held].z + 0.02, f: drawBall });
  if (b && b.held < 0 && b.held !== -2) {
    let bz = b.Y / DF;
    for (const h of game.hoops) if (Math.abs(b.X - h.x) < RIM_R + BALL_R + 20 && b.H > RIM_H - NET_LEN - 20 && b.H < RIM_H + 60 && Math.abs(bz - MIDZ) < 30) bz = MIDZ + clamp((bz - MIDZ) * 0.01, -0.4, 0.4);
    list.push({ z: bz + 0.01, f: drawBall });
  }
  list.sort((a, b) => a.z - b.z);
  for (const it of list) it.f();
  for (const p of game.players) { drawPlayerTag(p); drawPowerMeter(p); }
  // konfeti
  for (const p of game.particles) {
    ctx.save(); ctx.globalAlpha = clamp((p.life - p.t) / 0.5, 0, 1);
    ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.scale(1, Math.abs(Math.cos(p.t * 8 + p.rot)) * 0.8 + 0.2);
    ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore();
  }
  drawTexts();
  ctx.restore();
  if (game.state !== 'menu') { drawScoreboard(); drawCountdown(); }
  drawFade();
  if (UI.cur === 'chars') drawCharCarousel();
}

// ---------------------------------------------------------------- ekran / pencere
let pendingFullscreen = false;
function goFullscreen() {
  const el = document.documentElement;
  if (!document.fullscreenElement && el.requestFullscreen) el.requestFullscreen().catch(() => { pendingFullscreen = true; });
}
function exitFullscreen() { if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => { }); }
document.addEventListener('fullscreenchange', () => {
  const fs = !!document.fullscreenElement;
  if ((SETTINGS.screen === 1) !== fs) { SETTINGS.screen = fs ? 1 : 0; saveSettings(); UI.refresh(); }
});
const WIN_SIZES = [[1280, 720], [1600, 900], [1920, 1080]];
function applyWindowSize(showToast) {
  if (document.fullscreenElement) return;
  const [w, h] = WIN_SIZES[SETTINGS.winsize];
  const dw = Math.max(0, outerWidth - innerWidth), dh = Math.max(0, outerHeight - innerHeight);
  const before = innerWidth;
  try {
    const ow = Math.min(w + dw, screen.availWidth), oh = Math.min(h + dh, screen.availHeight);
    window.resizeTo(ow, oh);
    window.moveTo(Math.max(0, (screen.availWidth - ow) / 2), Math.max(0, (screen.availHeight - oh) / 2));
  } catch (e) { }
  if (showToast) setTimeout(() => {
    if (Math.abs(innerWidth - before) < 2 && Math.abs(innerWidth - w) > 4)
      toast('Bu ayar için oyunu "BasketBoll - Oyna" ile aç');
  }, 400);
}
let toastTimer = 0;
function toast(msg) {
  const t = document.getElementById('toast'); t.textContent = msg; t.style.display = 'block';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.style.display = 'none', 3800);
}

// ---------------------------------------------------------------- menüler
const OPTIONS = {
  diff: ['Kolay', 'Normal', 'Zor', 'Uzman'],
  time: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => n + ' dk'),
  screen: ['Pencereli', 'Tam Ekran'],
  winsize: WIN_SIZES.map(s => s[0] + ' × ' + s[1]),
  vol: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => n === 0 ? 'KAPALI' : '%' + n * 10),
  move: ['W A S D', 'YÖN TUŞLARI'],
  uiscale: UI_SCALES.map(v => '%' + Math.round(v * 100))
};
const UI = {
  cur: 'main', sel: 0, stack: [],
  capture: null,
  items() { return [...document.querySelectorAll('#scr-' + this.cur + ' .btn, #scr-' + this.cur + ' .opt, #scr-' + this.cur + ' .kb')].filter(e => !e.classList.contains('dis') && e.offsetParent !== null); },
  show(name, push = true) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('on'));
    if (name) { document.getElementById('scr-' + name).classList.add('on'); }
    if (push && this.cur && name && this.cur !== name) this.stack.push(this.cur);
    this.cur = name; this.sel = 0; this.refresh();
  },
  hide() { document.querySelectorAll('.screen').forEach(s => s.classList.remove('on')); this.cur = null; this.stack = []; },
  refresh() {
    document.querySelectorAll('.opt').forEach(o => {
      const k = o.dataset.opt;
      if (k === 'otime') { o.querySelector('b').textContent = (window.NET ? NET.lobby.time : 3) + ' dk'; o.classList.toggle('dis', !(window.NET && NET.role === 'host')); return; }
      if (!k || !OPTIONS[k]) return;
      let v = SETTINGS[k];
      if (k === 'time') v = SETTINGS.time - 1;
      o.querySelector('b').textContent = OPTIONS[k][v];
    });
    refreshControls();
    if (!this.cur) return;
    const it = this.items();
    this.sel = clamp(this.sel, 0, it.length - 1);
    document.querySelectorAll('.btn, .opt, .kb').forEach(e => e.classList.remove('sel'));
    if (it[this.sel]) it[this.sel].classList.add('sel');
  },
  change(opt, d) {
    if (opt === 'otime') { if (window.NET) NET.changeTime(d); SND.click(); return; }
    const n = OPTIONS[opt].length;
    if (opt === 'time') SETTINGS.time = clamp(SETTINGS.time + d, 1, 10);
    else if (opt === 'vol' || opt === 'uiscale') SETTINGS[opt] = clamp(SETTINGS[opt] + d, 0, n - 1);
    else if (opt === 'move') { SETTINGS.move = (SETTINGS.move + d + n) % n; fixBinds(); applyControls(); }
    else SETTINGS[opt] = (SETTINGS[opt] + d + n) % n;
    saveSettings(); if (opt === 'vol') SND.applyVolume(); if (opt === 'uiscale') fitStage(); SND.click();
    if (opt === 'screen') { if (SETTINGS.screen === 1) goFullscreen(); else { exitFullscreen(); setTimeout(() => applyWindowSize(false), 300); } }
    if (opt === 'winsize') { if (SETTINGS.screen === 1) { SETTINGS.screen = 0; exitFullscreen(); setTimeout(() => applyWindowSize(true), 350); } else applyWindowSize(true); }
    this.refresh();
  },
  act(a) {
    SND.click();
    switch (a) {
      case 'play': this.show('mode'); break;
      case 'settings': this.show('settings'); break;
      case 'howto': this.show('howto'); break;
      case 'back': this.back(); break;
      case 'quit':
        window.close();
        setTimeout(() => toast('Alt + F4 ile çık'), 250);
        break;
      case 'start': openCharSelect('bot', validChar(SETTINGS.char) ? SETTINGS.char : P_CHAR[0]); break;
      case 'charok': charConfirm(); break;
      case 'charback': charBack(); break;
      case 'charprev': charStep(-1); break;
      case 'charnext': charStep(1); break;
      case 'resume': this.hide(); game.paused = false; break;
      case 'restart': this.hide(); startMatch(); break;
      case 'menu': this.toMenu(); break;
      case 'bot': this.show('setup'); break;
      case 'bind_shoot': case 'bind_jump': case 'bind_sprint': case 'bind_defend': this.capture = a.slice(5); this.refresh(); break;
      case 'binddefault': SETTINGS.move = 0; SETTINGS.binds = {}; applyControls(); saveSettings(); this.refresh(); toast('Varsayılan tuşlar yüklendi'); break;
      default: if (window.NET) NET.act(a);
    }
  },
  back() {
    const prev = this.stack.pop() || 'main';
    this.show(prev, false);
  },
  toMenu() {
    if (window.NET && NET.active) NET.leave(true);
    game.state = 'menu'; game.paused = false; game.players = []; game.particles = []; game.texts = [];
    this.stack = []; this.show('main', false);
  },
  onKey(code) {
    if (this.capture) {   // tuş atama: bir sonraki basılan tuş
      const a = this.capture; this.capture = null;
      if (code !== 'Escape') {
        if (moveKeys().includes(code)) toast('Bu tuş hareket için kullanılıyor');
        else {
          const old = getBind(a);
          for (const b of BIND_ACTIONS) if (b !== a && pairKeys(getBind(b)).includes(code)) SETTINGS.binds[b] = old;   // çakışırsa yer değiştir
          SETTINGS.binds[a] = code;
          if (lastKeyChar.length === 1 && lastKeyChar !== ' ') { SETTINGS.keyNames = SETTINGS.keyNames || {}; SETTINGS.keyNames[code] = lastKeyChar.toLocaleUpperCase('tr'); }
          applyControls(); saveSettings();
        }
      }
      justPressed.clear(); keys.delete(code); this.refresh(); return;
    }
    if (this.cur === null) {
      if (code === 'Escape' && window.NET && NET.inGame) { this.show('opause', false); return; }
      if (code === 'Escape' && ['play', 'countdown', 'scored', 'scoredWait', 'violation', 'violationWait', 'freethrow'].includes(game.state)) { game.paused = true; this.show('pause', false); }
      return;
    }
    if (this.cur === 'chars') {
      if (code === 'ArrowLeft' || code === 'KeyA') charStep(-1);
      else if (code === 'ArrowRight' || code === 'KeyD') charStep(1);
      else if (code === 'Enter' || code === 'Space' || code === 'NumpadEnter') charConfirm();
      else if (code === 'Escape') charBack();
      justPressed.clear(); return;
    }
    const it = this.items(); const el = it[this.sel];
    if (code === 'ArrowUp' || code === 'KeyW') { this.sel = (this.sel - 1 + it.length) % it.length; SND.click(); this.refresh(); }
    else if (code === 'ArrowDown' || code === 'KeyS' || code === 'Tab') { this.sel = (this.sel + 1) % it.length; SND.click(); this.refresh(); }
    else if ((code === 'ArrowLeft' || code === 'KeyA') && el && el.dataset.opt) this.change(el.dataset.opt, -1);
    else if ((code === 'ArrowRight' || code === 'KeyD') && el && el.dataset.opt) this.change(el.dataset.opt, 1);
    else if (code === 'Enter' || code === 'Space' || code === 'NumpadEnter') {
      if (!el) return;
      if (el.dataset.act) this.act(el.dataset.act); else if (el.dataset.opt) this.change(el.dataset.opt, 1);
    }
    else if (code === 'Escape') {
      if (this.cur === 'opause') { this.hide(); return; }
      if (this.cur === 'room') { if (window.NET) NET.act('leave'); return; }
      if (this.cur === 'end' && window.NET && NET.active) return;
      if (this.cur === 'pause') this.act('resume');
      else if (this.cur !== 'main' && this.cur !== 'end') this.back();
    }
    justPressed.clear(); // menü tuşları oyuna sızmasın
  }
};
document.querySelectorAll('.carr').forEach(b => b.addEventListener('click', () => UI.act(b.dataset.act)));
document.querySelectorAll('.btn').forEach(b => {
  b.addEventListener('click', () => UI.act(b.dataset.act));
  b.addEventListener('mouseenter', () => { const i = UI.items().indexOf(b); if (i >= 0) { UI.sel = i; UI.refresh(); } });
});
document.querySelectorAll('.kb').forEach(b => {
  b.addEventListener('click', () => { if (!UI.capture) UI.act(b.dataset.act); });
  b.addEventListener('mouseenter', () => { const i = UI.items().indexOf(b); if (i >= 0) { UI.sel = i; UI.refresh(); } });
});
document.querySelectorAll('.opt').forEach(o => {
  o.addEventListener('click', e => {
    const r = o.getBoundingClientRect();
    UI.change(o.dataset.opt, e.clientX < r.left + r.width * 0.55 && e.target.classList.contains('arr') ? -1 : 1);
  });
  o.querySelector('.arr').addEventListener('click', e => { e.stopPropagation(); UI.change(o.dataset.opt, -1); });
  o.querySelectorAll('.arr')[1].addEventListener('click', e => { e.stopPropagation(); UI.change(o.dataset.opt, 1); });
  o.addEventListener('mouseenter', () => { const i = UI.items().indexOf(o); if (i >= 0) { UI.sel = i; UI.refresh(); } });
});

// Kontroller ekranı: tuş isimlerini doldur
function refreshControls() {   // (savunma tuşu dahil)
  const K = c => '<kbd>' + keyName(c) + '</kbd>';
  for (const a of BIND_ACTIONS) {
    const el = document.querySelector('.kb[data-act="bind_' + a + '"] .kv');
    if (el) el.innerHTML = UI.capture === a ? '<em>TUŞA BAS…</em>' : K(getBind(a));
  }
  document.querySelectorAll('[data-key]').forEach(el => {
    const k = el.dataset.key;
    el.innerHTML = k === 'move' ? [CONTROLS.up[0], CONTROLS.left[0], CONTROLS.down[0], CONTROLS.right[0]].map(K).join('') : K(getBind(k));
  });
}

// ---------------------------------------------------------------- döngü
let last = 0, acc = 0;
const STEP = 1 / 60;   // sabit simülasyon adımı (online için iki tarafta aynı)
function frame(t) {
  const dt = Math.min(0.1, (t - last) / 1000 || STEP);
  last = t; acc += dt;
  let n = 0;
  while (acc >= STEP && n < 5) {
    if (game.hintT > 0 && !game.paused && game.state !== 'menu') game.hintT -= STEP;
    update(STEP);
    if (window.NET && NET.inGame) NET.postTick(STEP);
    justPressed.clear();
    acc -= STEP; n++;
  }
  if (n === 5) acc = 0;
  render();
  requestAnimationFrame(frame);
}

loadImages(() => Promise.all([document.fonts.load('40px Oyun'), document.fonts.load('40px Oyun', 'ŞĞİÜÇÖışğ')]).catch(() => { }).then(() => {
  UI.show('main', false);
  if (SETTINGS.screen === 1) pendingFullscreen = true;
  else if (SETTINGS.winsize !== 0) applyWindowSize(false);
  requestAnimationFrame(t => { last = t; frame(t); });
}));

// test/hata ayıklama için
window.__BB = { CHAR_LIST, CS, openCharSelect, charStep, charConfirm, selectAnim, makePlayer, makeBall, makeHoop, HOOPS, readHuman, opponent, startDunk: p => startDunk(p), doJump: p => doJump(p), doReach: p => doReach(p), game, startMatch, update, render, SETTINGS, UI, shotParams, idealPower, releaseShot, setState, updateBall, updateHoop, giveBall, resetPositions, shotPoints };
