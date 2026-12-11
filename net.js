'use strict';
/* ==========================================================================
   BASKETBOLL — Online mod
   Tarayıcıdan tarayıcıya doğrudan bağlantı (WebRTC, PeerJS).
   - Oda sahibi (host) oyunu simüle eder: tek doğru kaynak. Tüm zar atımları
     (isabet, blok, top çalma) tek yerde, aynı kurallarla yapılır.
   - Misafir girdilerini gönderir, kendi hareketini anında tahmin eder,
     sunucu durumuyla uzlaştırır; rakibi ve topu yumuşak (interpolasyonlu) çizer.
   - Eşit şans: oda sahibinin kendi girdileri, misafirin girdisinin sunucuya
     ulaşma süresi kadar bekletilir. Böylece iki taraf da aynı gecikmeyle oynar.
   ========================================================================== */

const NET = (() => {
  const ID_PREFIX = 'basketboll-';
  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const INTERP_MS = 50;          // misafir: rakip/top için yumuşatma gecikmesi
  const MAX_DELAY_FRAMES = 8;    // oda sahibine uygulanabilecek en fazla girdi gecikmesi (kare)

  // test/ayar için: ?peerhost=localhost&peerport=9000&peerpath=/myapp&peersecure=0
  function peerOptions() {
    const q = new URLSearchParams(location.search), o = { debug: 0 };
    if (q.get('peerhost')) {
      o.host = q.get('peerhost'); o.port = +(q.get('peerport') || 9000);
      o.path = q.get('peerpath') || '/'; o.secure = q.get('peersecure') === '1';
    }
    return o;
  }

  const N = {
    active: false, role: null, isGuest: false, inGame: false,
    peer: null, ctl: null, rt: null, code: null,
    lobby: { time: 3, ready: [false, false], guest: false, chars: P_CHAR.slice() },
    rtt: 0, pingTimer: 0, connectTimer: 0, lastRecv: 0, hbTimer: 0,
    // oda sahibi
    hostQ: [], hostHeld: null, D: 0, remote: null, lastEc: 0, lastJc: 0, ack: 0, events: [], frameNo: 0,
    // misafir
    seq: 0, ec: 0, jc: 0, pending: [], snaps: [], last: null,
  };

  // ------------------------------------------------------------ yardımcılar
  const $ = id => document.getElementById(id);
  const zeroInput = () => ({ mx: 0, mz: 0, shoot: false, shootJust: false, jumpNow: false, sprint: false, defend: false });
  const r1 = v => Math.round(v * 10) / 10;
  function setStatus(id, txt) { const e = $(id); if (e) e.textContent = txt || ''; }
  function randomCode() { let c = ''; for (let i = 0; i < 6; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]; return c; }
  function sendCtl(m) { try { if (N.ctl && N.ctl.open) N.ctl.send(m); } catch (e) { } }
  function sendRt(m) { try { if (N.rt && N.rt.open) N.rt.send(m); else sendCtl(m); } catch (e) { } }
  function peerErrorText(err) {
    const t = err && err.type;
    if (t === 'peer-unavailable') return 'Oda bulunamadı. Kodu kontrol et.';
    if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') return 'Sunucuya bağlanılamadı. İnternetini kontrol et.';
    if (t === 'browser-incompatible') return 'Tarayıcın online modu desteklemiyor.';
    return 'Bağlantı hatası.';
  }

  // ------------------------------------------------------------ olay yayını (yalnızca oda sahibi)
  function emit(ev) { if (N.role === 'host' && N.inGame) N.events.push(ev); }
  const _popText = popText, _confetti = confetti, _camShake = camShake;
  popText = function (text, x, y, color, size, life) { emit(['t', text, r1(x), r1(y), color, size, life || 1.1]); return _popText(text, x, y, color, size, life); };
  confetti = function (x, y, n) { emit(['c', r1(x), r1(y), n]); return _confetti(x, y, n); };
  camShake = function (a, d) { emit(['k', a, d]); return _camShake(a, d); };
  ['bounce', 'rim', 'board', 'swish', 'cheer', 'buzzer', 'whistle', 'beep', 'whoosh', 'dunk', 'slap', 'squeak', 'ooh'].forEach(n => {
    const f = SND[n];
    SND[n] = function (...a) { emit(['s', n, a]); return f.apply(SND, a); };
  });
  function applyEvents(list) {
    for (const e of list) {
      if (e[0] === 't') _popText(e[1], e[2], e[3], e[4], e[5], e[6]);
      else if (e[0] === 'c') _confetti(e[1], e[2], e[3]);
      else if (e[0] === 'k') _camShake(e[1], e[2]);
      else if (e[0] === 's' && SND[e[1]]) SND[e[1]].apply(SND, e[2] || []);
    }
  }

  // ------------------------------------------------------------ nabız: 4 sn veri gelmezse kopmuş say
  function touch() { N.lastRecv = performance.now(); }
  function startHeartbeat(onLost) {
    touch(); clearInterval(N.hbTimer);
    N.hbTimer = setInterval(() => { if (performance.now() - N.lastRecv > 4000) { clearInterval(N.hbTimer); onLost(); } }, 1000);
  }

  // ------------------------------------------------------------ lobi
  function refreshRoom() {
    if (!N.active) return;
    $('roomCode').textContent = N.code || '------';
    const me = N.role === 'host' ? 0 : 1;
    const ch = N.lobby.chars || P_CHAR;
    const names = [(me === 0 ? 'SEN' : 'ODA SAHİBİ') + ' · ' + charName(ch[0]),
      me === 1 ? 'SEN · ' + charName(ch[1]) : (N.lobby.guest ? 'RAKİP · ' + charName(ch[1]) : 'BEKLENİYOR...')];
    for (let i = 0; i < 2; i++) {
      $('pn' + i).textContent = names[i];
      const b = $('pr' + i), present = i === 0 || N.lobby.guest;
      b.textContent = !present ? '' : (N.lobby.ready[i] ? 'HAZIR' : 'HAZIR DEĞİL');
      b.classList.toggle('on', present && N.lobby.ready[i]);
      b.style.visibility = present ? 'visible' : 'hidden';
    }
    $('readyBtn').textContent = N.lobby.ready[me] ? 'HAZIR DEĞİLİM' : 'HAZIR';
    const sb = $('startBtn');
    sb.style.display = N.role === 'host' ? '' : 'none';
    sb.classList.toggle('off', !(N.lobby.guest && N.lobby.ready[0] && N.lobby.ready[1]));
    if (N.role === 'host') setStatus('roomStatus', N.lobby.guest ? (N.rtt ? 'Gecikme: ' + Math.round(N.rtt) + ' ms' : '') : 'Kodu arkadaşına gönder, bağlanmasını bekle');
    else setStatus('roomStatus', N.lobby.ready[0] && N.lobby.ready[1] ? 'Oda sahibi başlatıyor...' : (N.rtt ? 'Gecikme: ' + Math.round(N.rtt) + ' ms' : ''));
    if (UI.cur === 'room') UI.refresh();
  }
  function broadcastLobby() { if (N.role === 'host') sendCtl({ t: 'lobby', time: N.lobby.time, ready: N.lobby.ready, guest: N.lobby.guest, chars: N.lobby.chars }); refreshRoom(); syncCharScreen(); }
  // karakter seçim ekranı açıksa rakibin seçtiğini "RAKİPTE" olarak işaretle
  function syncCharScreen() {
    if (UI.cur !== 'chars' || CS.context !== 'online') return;
    const me = N.role === 'host' ? 0 : 1;
    CS.taken = N.lobby.guest || me === 1 ? N.lobby.chars[1 - me] : null;
    updateCharButtons();
  }
  function myChar() { return validChar(SETTINGS.char) ? SETTINGS.char : P_CHAR[N.role === 'host' ? 0 : 1]; }
  function setChar(id) {
    if (!validChar(id)) return;
    if (N.role === 'host') {
      if (N.lobby.guest && N.lobby.chars[1] === id) { toast('Rakip bu karakteri seçti'); return; }
      N.lobby.chars[0] = id; N.lobby.ready[0] = false; broadcastLobby();
    } else {
      N.lobby.chars[1] = id; N.lobby.ready[1] = false; sendCtl({ t: 'char', v: id }); refreshRoom();
    }
  }

  function reset() {
    clearInterval(N.pingTimer); clearTimeout(N.connectTimer); clearInterval(N.hbTimer);
    try { if (N.peer) N.peer.destroy(); } catch (e) { }
    Object.assign(N, {
      active: false, role: null, isGuest: false, inGame: false, peer: null, ctl: null, rt: null, code: null,
      lobby: { time: 3, ready: [false, false], guest: false, chars: P_CHAR.slice() }, rtt: 0,
      hostQ: [], hostHeld: null, D: 0, remote: null, lastEc: 0, lastJc: 0, ack: 0, events: [], frameNo: 0,
      seq: 0, ec: 0, jc: 0, pending: [], snaps: [], last: null
    });
  }

  function leave(silent) {
    if (!N.active) return;
    sendCtl({ t: 'bye' });
    const wasGame = N.inGame;
    reset();
    if (wasGame) { game.state = 'menu'; game.players = []; game.mode = 0; game.localId = 0; }
    if (!silent) UI.toMenu();
  }

  // ------------------------------------------------------------ oda kur (sunucu)
  function createRoom(tries = 0) {
    reset();
    N.active = true; N.role = 'host'; N.code = randomCode();
    N.lobby.time = SETTINGS.time || 3;
    N.lobby.chars = [myChar(), otherChar(myChar(), P_CHAR[1])];
    setStatus('onlineStatus', 'Oda kuruluyor...');
    let peer;
    try { peer = new Peer(ID_PREFIX + N.code.toLowerCase(), peerOptions()); }
    catch (e) { setStatus('onlineStatus', 'Online mod başlatılamadı.'); reset(); return; }
    N.peer = peer;
    peer.on('open', () => { setStatus('onlineStatus', ''); UI.show('room'); refreshRoom(); openCharSelect('online', N.lobby.chars[0], null); });
    peer.on('error', err => {
      if (err.type === 'unavailable-id' && tries < 5) { createRoom(tries + 1); return; }
      setStatus('onlineStatus', peerErrorText(err));
      if (UI.cur === 'room') { toast(peerErrorText(err)); }
    });
    peer.on('connection', conn => {
      if (conn.label === 'ctl') {
        if (N.ctl && N.ctl.open) { conn.on('open', () => { conn.send({ t: 'full' }); setTimeout(() => conn.close(), 300); }); return; }
        N.ctl = conn;
        conn.on('open', () => {
          N.lobby.guest = true; N.lobby.ready[1] = false;
          N.lobby.chars[1] = otherChar(N.lobby.chars[0], P_CHAR[1]);
          broadcastLobby(); SND.click();
          startHeartbeat(() => { try { conn.close(); } catch (e) { } guestLeft(); });
          clearInterval(N.pingTimer);
          N.pingTimer = setInterval(() => sendCtl({ t: 'ping', ts: performance.now() }), 500);
        });
        conn.on('data', m => { touch(); onHostCtl(m); });
        conn.on('close', guestLeft);
        conn.on('error', () => { });
      } else if (conn.label === 'rt') {
        N.rt = conn;
        conn.on('data', m => { touch(); if (m && m.t === 'i' && (!N.remote || m.s > N.remote.s)) N.remote = m; });
      }
    });
    peer.on('disconnected', () => { try { peer.reconnect(); } catch (e) { } });
  }

  function guestLeft() {
    if (N.role !== 'host' || !N.lobby.guest) return;
    N.ctl = null; N.rt = null; N.remote = null;
    N.lobby.guest = false; N.lobby.ready = [false, false];
    clearInterval(N.pingTimer); clearInterval(N.hbTimer); N.rtt = 0;
    if (N.inGame) {
      N.inGame = false;
      game.state = 'menu'; game.players = []; game.mode = 0;
      toast('Rakip oyundan ayrıldı');
      UI.show('room', false);
    } else toast('Rakip odadan ayrıldı');
    refreshRoom();
  }

  function onHostCtl(m) {
    if (!m) return;
    if (m.t === 'ready') { N.lobby.ready[1] = !!m.v; broadcastLobby(); }
    else if (m.t === 'char') {
      // rakip isteği: oda sahibinin karakteriyle aynıysa başka bir karakter ver
      N.lobby.chars[1] = validChar(m.v) && m.v !== N.lobby.chars[0] ? m.v : otherChar(N.lobby.chars[0], N.lobby.chars[1]);
      N.lobby.ready[1] = false; broadcastLobby();
    }
    else if (m.t === 'pong') {
      const r = performance.now() - m.ts;
      N.rtt = N.rtt ? N.rtt * 0.8 + r * 0.2 : r;
      N.D = clamp(Math.round(N.rtt / 2 / (1000 / 60)), 0, MAX_DELAY_FRAMES);
      sendCtl({ t: 'rtt', v: N.rtt });
      if (!N.inGame) refreshRoom();
    }
    else if (m.t === 'i') { if (!N.remote || m.s > N.remote.s) N.remote = m; }
    else if (m.t === 'bye') guestLeft();
  }

  // ------------------------------------------------------------ odaya katıl (misafir)
  function joinRoom(codeRaw) {
    const code = (codeRaw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 6) { setStatus('joinStatus', '6 haneli oda kodunu gir'); return; }
    reset();
    N.active = true; N.role = 'guest'; N.isGuest = true; N.code = code;
    setStatus('joinStatus', 'Bağlanıyor...');
    let peer;
    try { peer = new Peer(peerOptions()); }
    catch (e) { setStatus('joinStatus', 'Online mod başlatılamadı.'); reset(); return; }
    N.peer = peer;
    N.connectTimer = setTimeout(() => {
      if (!(N.ctl && N.ctl.open)) { setStatus('joinStatus', 'Bağlanılamadı. Kodu ve interneti kontrol et.'); reset(); }
    }, 12000);
    peer.on('open', () => {
      const id = ID_PREFIX + code.toLowerCase();
      const ctl = peer.connect(id, { label: 'ctl', reliable: true, serialization: 'json' });
      const rt = peer.connect(id, { label: 'rt', reliable: false, serialization: 'json' });
      N.ctl = ctl; N.rt = rt;
      ctl.on('open', () => { clearTimeout(N.connectTimer); setStatus('joinStatus', ''); UI.show('room'); refreshRoom(); SND.click(); startHeartbeat(hostLeft); N.needCharSel = true; sendCtl({ t: 'char', v: myChar() }); });
      ctl.on('data', m => { touch(); onGuestCtl(m); });
      ctl.on('close', hostLeft);
      ctl.on('error', () => { });
      rt.on('data', m => { touch(); if (m && m.t === 's') pushSnap(m); });
    });
    peer.on('error', err => { setStatus('joinStatus', peerErrorText(err)); if (err.type === 'peer-unavailable') { clearTimeout(N.connectTimer); reset(); } });
  }

  function hostLeft() {
    if (N.role !== 'guest' || !N.active) return;
    const wasGame = N.inGame;
    reset();
    if (wasGame) { game.state = 'menu'; game.players = []; game.mode = 0; game.localId = 0; }
    UI.toMenu();
    toast('Oda kapandı');
  }

  function onGuestCtl(m) {
    if (!m) return;
    if (m.t === 'lobby') {
      N.lobby.time = m.time; N.lobby.ready = m.ready; N.lobby.guest = true; if (m.chars) N.lobby.chars = m.chars;
      refreshRoom(); syncCharScreen();
      if (N.needCharSel && !N.inGame) { N.needCharSel = false; openCharSelect('online', N.lobby.chars[1], N.lobby.chars[0]); }
    }
    else if (m.t === 'ping') sendCtl({ t: 'pong', ts: m.ts });
    else if (m.t === 'rtt') { N.rtt = m.v; if (!N.inGame) refreshRoom(); }
    else if (m.t === 'full') { setStatus('joinStatus', 'Oda dolu.'); reset(); UI.show('join', false); }
    else if (m.t === 'start') startGuestMatch(m.time, m.chars);
    else if (m.t === 'ev') applyEvents(m.e);
    else if (m.t === 's') pushSnap(m);
    else if (m.t === 'end') showEnd(m.sc);
    else if (m.t === 'bye') hostLeft();
  }

  // ------------------------------------------------------------ maç başlat / bitir
  function hostStart() {
    if (!(N.role === 'host' && N.lobby.guest && N.lobby.ready[0] && N.lobby.ready[1])) return;
    sendCtl({ t: 'start', time: N.lobby.time, chars: N.lobby.chars });
    N.inGame = true; N.hostQ = []; N.hostHeld = null; N.remote = null; N.lastEc = 0; N.lastJc = 0; N.events = []; N.frameNo = 0;
    UI.hide();
    startMatch({ online: true, time: N.lobby.time, chars: N.lobby.chars.slice() });
  }

  function startGuestMatch(time, chars) {
    chars = chars || N.lobby.chars || P_CHAR;
    N.inGame = true; N.seq = 0; N.ec = 0; N.jc = 0; N.pending = []; N.snaps = []; N.last = null;
    UI.hide();
    game.mode = 2; game.localId = 1; game.paused = false;
    game.duration = time * 60; game.timeLeft = game.duration; game.score = [0, 0]; game.overtime = false;
    game.players = [makePlayer(0, chars[0]), makePlayer(1, chars[1])];
    game.players[0].x = 700; game.players[1].x = 1220; game.players[0].z = game.players[1].z = 905;
    game.ball = makeBall(); game.ball.held = -2;
    game.hoops = HOOPS.map(makeHoop);
    game.particles = []; game.texts = []; game.fade = null; game.ft = null;
    game.state = 'countdown'; game.countdown = 3;
  }

  function matchEnded() {
    if (N.role === 'host') { flushEvents(); sendCtl({ t: 'end', sc: game.score.slice() }); }
    showEnd(game.score);
  }
  function showEnd(sc) {
    game.state = 'end';
    const names = playerNames(), [a, b] = sc;
    const t = $('endTitle');
    t.textContent = a === b ? 'BERABERE' : (a > b ? names[0] : names[1]) + ' KAZANDI!';
    t.style.color = a > b ? '#ff5a4a' : '#4aa8ff';
    $('endS1').textContent = a; $('endS2').textContent = b;
    $('endRe').style.display = 'none'; $('endMenu').style.display = 'none';
    setTimeout(() => { if (N.active && game.state === 'end') UI.show('end', false); }, 1400);
    setTimeout(() => backToRoom(), 5200);
  }
  function backToRoom() {
    if (!N.active) return;
    N.inGame = false;
    $('endRe').style.display = ''; $('endMenu').style.display = '';
    game.state = 'menu'; game.players = []; game.particles = []; game.texts = []; game.fade = null; game.mode = 0; game.localId = 0;
    N.lobby.ready = [false, false];
    if (N.role === 'host') broadcastLobby();
    UI.stack = []; UI.show('room', false); refreshRoom();
  }

  // ------------------------------------------------------------ oda sahibi: girdiler
  function hostLocalInput() {
    // kendi girdin, misafirin gecikmesi kadar bekletilir (eşit şans)
    N.hostQ.push(readHuman());
    let out = null;
    while (N.hostQ.length > N.D) {
      const x = N.hostQ.shift();
      if (out) { x.shootJust = x.shootJust || out.shootJust; x.jumpNow = x.jumpNow || out.jumpNow; }
      out = x;
    }
    if (out) { N.hostHeld = out; return out; }
    const h = N.hostHeld ? Object.assign({}, N.hostHeld, { shootJust: false, jumpNow: false }) : zeroInput();
    return h;
  }
  function remoteInput() {
    const m = N.remote;
    if (!m) return zeroInput();
    const inp = { mx: clamp(m.mx, -1, 1), mz: clamp(m.mz, -1, 1), shoot: !!m.sh, sprint: !!m.sp, defend: !!m.df, shootJust: m.ec > N.lastEc, jumpNow: m.jc > N.lastJc };
    N.lastEc = m.ec; N.lastJc = m.jc; N.ack = m.s;
    return inp;
  }
  function inputFor(p) { return p.id === 0 ? hostLocalInput() : remoteInput(); }

  // ------------------------------------------------------------ oda sahibi: durum gönderimi
  function flushEvents() { if (N.events.length) { sendCtl({ t: 'ev', e: N.events }); N.events = []; } }
  function snapshot() {
    const g = game, b = g.ball;
    return {
      t: 's', n: ++N.frameNo, a: N.ack,
      gs: g.state, tl: r1(g.timeLeft), cd: r1(g.countdown || 0), ot: g.overtime ? 1 : 0, sc: g.score,
      fa: g.fade ? Math.round(g.fade.a * 100) / 100 : 0,
      p: g.players.map(p => [r1(p.x), r1(p.z), r1(p.vx), r1(p.vz), p.facing, p.state, Math.round(p.stateT * 100) / 100,
        p.anim, p.frame, r1(p.jumpH), p.hasBall ? 1 : 0, Math.round(p.power * 1000) / 1000]),
      b: [r1(b.X), r1(b.Y), r1(b.H), r1(b.vx), r1(b.vy), r1(b.vh), b.held, b.state, Math.round(b.spin * 100) / 100, b.inNet === false ? -1 : b.inNet],
      h: g.hoops.map(h => [r1(h.ox), r1(h.oy)])
    };
  }
  function postTick() {
    if (!N.inGame) return;
    if (N.role === 'host') {
      flushEvents();
      sendRt(snapshot());
    }
  }

  // ------------------------------------------------------------ misafir: anlık görüntüler
  function pushSnap(m) {
    if (N.last && m.n <= N.last.n) return;   // eski/sırasız paketi at
    N.last = m;
    N.snaps.push({ at: performance.now(), s: m });
    if (N.snaps.length > 40) N.snaps.shift();
  }

  // misafirin kendi hareketi: sunucudaki 'normal' durum hareketiyle birebir aynı formül
  function stepMove(p, inp, dt) {
    const len = Math.hypot(inp.mx, inp.mz) || 1, sp = inp.sp ? SPRINT : 1;
    const tvx = (inp.mx / len) * 360 * sp, tvz = (inp.mz / len) * 175 * sp;
    const acc = Math.min(1, dt * 11);
    p.vx += (tvx - p.vx) * acc; p.vz += (tvz - p.vz) * acc;
    p.x = clamp(p.x + p.vx * dt, COURT.xMin, COURT.xMax);
    p.z = clamp(p.z + p.vz * dt, COURT.zMin, COURT.zMax);
  }

  function applyPlayer(p, a, b, k, discrete) {
    p.x = lerp(a[0], b[0], k); p.z = lerp(a[1], b[1], k);
    p.vx = b[2]; p.vz = b[3];
    p.jumpH = lerp(a[9], b[9], k);
    if (discrete) {
      p.facing = b[4]; p.state = b[5]; p.stateT = b[6]; p.anim = b[7]; p.frame = b[8];
      p.hasBall = !!b[10]; p.power = b[11];
    }
  }

  function guestUpdate(dt) {
    // 1) kendi girdini örnekle ve gönder (her sabit adımda bir)
    const inp = readHuman();
    if (inp.shootJust) N.ec++;
    if (inp.jumpNow) N.jc++;
    N.seq++;
    const pkt = { t: 'i', s: N.seq, mx: inp.mx, mz: inp.mz, sh: inp.shoot, sp: inp.sprint, df: inp.defend, ec: N.ec, jc: N.jc };
    sendRt(pkt);
    N.pending.push({ s: N.seq, mx: inp.mx, mz: inp.mz, sp: inp.sprint });
    if (N.pending.length > 240) N.pending.shift();

    updateFx(dt);
    if (!N.snaps.length) return;
    const L = N.last;

    // 2) genel durum (en güncel)
    game.state = L.gs === 'end' ? 'end' : L.gs; game.timeLeft = L.tl; game.countdown = L.cd; game.overtime = !!L.ot; game.score = L.sc;
    game.fade = L.fa > 0 ? { a: L.fa, phase: 'x' } : null;

    // 3) interpolasyon: rakip, top, potalar ~50 ms geriden yumuşak
    const rt = performance.now() - INTERP_MS;
    let A = N.snaps[0], B = N.snaps[N.snaps.length - 1], k = 1;
    for (let i = N.snaps.length - 1; i > 0; i--) {
      if (N.snaps[i - 1].at <= rt) { A = N.snaps[i - 1]; B = N.snaps[i]; k = clamp((rt - A.at) / Math.max(1, B.at - A.at), 0, 1); break; }
    }
    const sa = A.s, sb = B.s;
    applyPlayer(game.players[0], sa.p[0], sb.p[0], k, true);

    // 4) kendi oyuncun: tahmin + uzlaştırma
    const me = game.players[1], sv = L.p[1];
    const canPredict = L.gs === 'play' && sv[5] === 'normal' && !(L.fa > 0);
    // onaylanan girdileri at
    while (N.pending.length && N.pending[0].s <= L.a) N.pending.shift();
    if (canPredict) {
      const prevX = me.x, prevZ = me.z;
      me.x = sv[0]; me.z = sv[1]; me.vx = sv[2]; me.vz = sv[3];
      for (const q of N.pending) stepMove(me, q, STEP);
      // küçük düzeltmeleri yumuşat, büyükleri doğrudan al
      const ex = me.x - prevX, ez = me.z - prevZ;
      if (Math.hypot(ex, ez) < 40 && me.state === 'normal') { me.x = prevX + ex * 0.6 + me.vx * 0 ; me.z = prevZ + ez * 0.6; }
      me.state = 'normal'; me.jumpH = 0; me.hasBall = !!sv[10]; me.power = sv[11];
      // yön ve animasyon yerelde (sunucu kuralıyla aynı)
      if (Math.abs(me.vx) > 60) { const w = Math.sign(me.vx); if (w !== me.facing) { me.faceT += dt; if (me.faceT > 0.09 || Math.abs(me.vx) > 250) { me.facing = w; me.faceT = 0; } } else me.faceT = 0; }
      selectAnim(me, dt);
    } else {
      applyPlayer(me, L.p[1], L.p[1], 1, true);
    }

    // 5) top
    const b = game.ball, ba = sa.b, bb = sb.b;
    b.held = bb[6]; b.state = bb[7]; b.spin = bb[8]; b.inNet = bb[9] < 0 ? false : bb[9];
    b.X = lerp(ba[0], bb[0], k); b.Y = lerp(ba[1], bb[1], k); b.H = lerp(ba[2], bb[2], k);
    b.vx = bb[3]; b.vy = bb[4]; b.vh = bb[5];

    // 6) potalar ve file
    game.hoops.forEach((h, i) => {
      h.ox = lerp(sa.h[i][0], sb.h[i][0], k); h.oy = lerp(sa.h[i][1], sb.h[i][1], k);
      updateHoop(h, dt, true);
      if (b.inNet === h.idx) netPush(h, b.X, b.Y / DF - b.H, b.vx, -b.vh, 1);
    });
  }

  // ------------------------------------------------------------ menü eylemleri
  function act(a) {
    switch (a) {
      case 'online': UI.show('online'); setStatus('onlineStatus', typeof Peer === 'undefined' ? 'Online kütüphanesi yüklenemedi.' : ''); break;
      case 'create': if (typeof Peer !== 'undefined') createRoom(); break;
      case 'join': UI.show('join'); setStatus('joinStatus', ''); setTimeout(() => { const i = $('joinCode'); i.value = ''; i.focus(); }, 30); break;
      case 'joingo': if (typeof Peer !== 'undefined') joinRoom($('joinCode').value); break;
      case 'copy':
        try { navigator.clipboard.writeText(N.code); toast('Oda kodu kopyalandı: ' + N.code); } catch (e) { toast('Oda kodu: ' + N.code); }
        break;
      case 'ready': {
        const me = N.role === 'host' ? 0 : 1;
        N.lobby.ready[me] = !N.lobby.ready[me];
        if (N.role === 'host') broadcastLobby(); else { sendCtl({ t: 'ready', v: N.lobby.ready[1] }); refreshRoom(); }
        break;
      }
      case 'netstart': hostStart(); break;
      case 'leave': leave(false); break;
      case 'oresume': UI.hide(); break;
      case 'charpick': {
        const me = N.role === 'host' ? 0 : 1;
        openCharSelect('online', N.lobby.chars[me], (N.lobby.guest || me === 1) ? N.lobby.chars[1 - me] : null);
        break;
      }
    }
  }
  function changeTime(d) {
    if (N.role !== 'host') return;
    N.lobby.time = clamp(N.lobby.time + d, 1, 10);
    broadcastLobby();
  }

  addEventListener('beforeunload', () => { try { sendCtl({ t: 'bye' }); } catch (e) { } });

  return Object.assign(N, { setChar, act, changeTime, inputFor, postTick, guestUpdate, matchEnded, leave, refreshRoom, _reset: reset });
})();
window.NET = NET;
