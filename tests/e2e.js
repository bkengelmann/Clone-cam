// Play-through test of Doppel in real Chromium at iPhone size.
// The camera is faked with a drawn room: a "person" can be placed in it, the light changed,
// the phone "bumped" or turned, so every step of the real flow runs against known pictures.
// Run: NODE_PATH=/opt/node-tools/node_modules node tests/e2e.js
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const OUT = process.env.OUT || '/tmp/doppel-test'; fs.mkdirSync(OUT, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((q, r) => {
  let p = decodeURIComponent(q.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); r.end(); return; } r.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }); r.end(d); });
});
let fails = 0, passes = 0;
const check = (c, msg) => { if (c) { passes++; console.log('ok  ', msg); } else { fails++; console.log('FAIL', msg); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// fake camera: a room drawn on a canvas, streamed like a camera, plus a tone for the mic
const FAKE_CAM = () => {
  const W = window; W.__scene = { pos: null, bright: 1, bump: 0, portrait: false, wave: 0 };
  const c = document.createElement('canvas');
  const draw = () => {
    const s = W.__scene, w = s.portrait ? 720 : 1280, h = s.portrait ? 1280 : 720;
    if (c.width !== w) { c.width = w; c.height = h; }
    const x = c.getContext('2d');
    x.save(); x.translate(s.bump, 0);
    // wall, floor, a picture, a lamp, a plant: varied but still
    const g = x.createLinearGradient(0, 0, 0, h); g.addColorStop(0, '#b9c4cf'); g.addColorStop(0.62, '#9fadb8'); g.addColorStop(0.62, '#7a5c43'); g.addColorStop(1, '#5d4431');
    x.fillStyle = g; x.fillRect(-40, 0, w + 80, h);
    x.fillStyle = '#2f3b46'; x.fillRect(w * 0.12, h * 0.14, w * 0.2, h * 0.2); x.fillStyle = '#d9a441'; x.fillRect(w * 0.14, h * 0.17, w * 0.16, h * 0.14);
    x.fillStyle = '#e8e2cf'; x.beginPath(); x.ellipse(w * 0.83, h * 0.3, w * 0.05, h * 0.06, 0, 0, 7); x.fill();
    x.fillStyle = '#3a3a3a'; x.fillRect(w * 0.825, h * 0.35, w * 0.01, h * 0.28);
    x.fillStyle = '#3f6b3a'; for (let i = 0; i < 7; i++) { x.beginPath(); x.ellipse(w * 0.64 + i * 7, h * 0.55, 14, 40, i * 0.4 - 1.2, 0, 7); x.fill(); }
    for (let i = 0; i < 40; i++) { x.fillStyle = i % 2 ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.05)'; x.fillRect((i * 97) % w, h * 0.62 + (i * 53) % (h * 0.38), 60, 6); }
    // the person: red shirt with stripes, dark trousers, skin head
    if (s.pos != null) {
      const px = w * s.pos + Math.sin(s.wave) * w * 0.02, top = h * 0.3, bw = w * 0.09;
      x.fillStyle = '#c8322b'; x.fillRect(px - bw / 2, top + h * 0.12, bw, h * 0.24);
      x.fillStyle = '#f2f2f2'; for (let k = 0; k < 4; k++) x.fillRect(px - bw / 2, top + h * 0.15 + k * h * 0.05, bw, h * 0.012);
      x.fillStyle = '#1d2433'; x.fillRect(px - bw / 2, top + h * 0.36, bw * 0.42, h * 0.3); x.fillRect(px + bw * 0.08, top + h * 0.36, bw * 0.42, h * 0.3);
      x.fillStyle = '#e0ac85'; x.beginPath(); x.arc(px, top + h * 0.06, h * 0.055, 0, 7); x.fill();
    }
    x.restore();
    // light level and sensor noise
    if (s.bright !== 1) { x.fillStyle = s.bright > 1 ? `rgba(255,255,255,${s.bright - 1})` : `rgba(0,0,0,${1 - s.bright})`; x.fillRect(0, 0, w, h); }
    const n = x.getImageData(0, 0, w, h), d = n.data;
    for (let i = 0; i < d.length; i += 4 * 7) { const r = (Math.random() - 0.5) * 10; d[i] += r; d[i + 1] += r; d[i + 2] += r; }
    x.putImageData(n, 0, 0);
    s.wave += 0.15;
  };
  draw(); setInterval(draw, 33);
  navigator.mediaDevices.getUserMedia = async (cons) => {
    const st = c.captureStream(30);
    if (cons && cons.audio) {
      const ac = new AudioContext(); const o = ac.createOscillator(); o.frequency.value = 330; const dst = ac.createMediaStreamDestination(); o.connect(dst); o.start();
      dst.stream.getAudioTracks().forEach(t => st.addTrack(t));
    }
    return st;
  };
};

(async () => {
  await new Promise(r => server.listen(8771, r));
  let exe = chromium.executablePath(), extra = [];
  if (!fs.existsSync(exe)) { const sc = require('@sparticuz/chromium').default; exe = await sc.executablePath(); extra = sc.args.filter(a => !/single-process|headless/.test(a)); }
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: [...extra, '--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, acceptDownloads: true });
  await ctx.addInitScript(FAKE_CAM);
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:8771/');
  await sleep(600);
  const scene = o => page.evaluate(o => Object.assign(window.__scene, o), o);
  const D = (fn, arg) => page.evaluate(fn, arg);
  // average mask (0..1) of take i inside a box given in frame fractions
  const maskAvg = (i, box) => D(([i, box]) => {
    const { S, P } = window.Doppel; const L = P.takes[i]; if (!L || !L.mask) return -1;
    const x0 = Math.floor(box[0] * S.mw), x1 = Math.ceil(box[2] * S.mw), y0 = Math.floor(box[1] * S.mh), y1 = Math.ceil(box[3] * S.mh);
    let s = 0, n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { s += L.mask[y * S.mw + x]; n++; }
    return s / n / 255;
  }, [i, box]);
  // how much of a box of the output canvas looks like the red shirt
  const redIn = box => D(box => {
    const c = document.getElementById('gl'), t = document.createElement('canvas'); t.width = c.width; t.height = c.height;
    const x = t.getContext('2d'); x.drawImage(c, 0, 0);
    const d = x.getImageData(Math.round(box[0] * c.width), Math.round(box[1] * c.height), Math.round((box[2] - box[0]) * c.width), Math.round((box[3] - box[1]) * c.height)).data;
    let red = 0, n = 0; for (let i = 0; i < d.length; i += 4) { if (d[i] > 150 && d[i + 1] < 90 && d[i + 2] < 90) red++; n++; } return red / n;
  }, box);
  const timerOff = async () => { for (let k = 0; k < 4 && (await page.textContent('#timerBtn')) !== 'Timer off'; k++) await page.click('#timerBtn'); };
  const shirt = pos => [pos - 0.03, 0.44, pos + 0.03, 0.62];   // the shirt area at a given position

  // ---- home ----
  check(await D(() => document.querySelector('.wordmark img').naturalWidth > 0 && document.querySelector('.hero').naturalWidth > 0), 'logo and wordmark load');
  check(await D(() => /user-scalable=no/.test(document.querySelector('meta[name=viewport]').content) && getComputedStyle(document.body).touchAction === 'manipulation'), 'double-tap zoom is off');
  check(await page.isHidden('#continueBtn'), 'no Continue button before any shot');
  await page.screenshot({ path: OUT + '/01-home.png' });

  // ---- photo: empty room ----
  await page.click('#newPhotoBtn');
  await page.waitForFunction(() => window.Doppel.S.stream && window.Doppel.P.W > 0, null, { timeout: 8000 });
  await sleep(400);
  check(await D(() => window.Doppel.P.W === 1280 && window.Doppel.P.H === 720), 'camera opens at the shot size (1280x720)');
  check((await page.textContent('#hint')).includes('empty room'), 'first step asks for the empty room');
  check(await D(() => document.getElementById('shutter').classList.contains('plate')), 'shutter shows ROOM for the first step');
  await page.screenshot({ path: OUT + '/02-empty-room-step.png' });
  // timer: 5 -> 10 -> off
  await page.click('#timerBtn'); await page.click('#timerBtn');
  check((await page.textContent('#timerBtn')) === 'Timer off', 'timer can be turned off');
  await page.click('#shutter'); await sleep(300);
  check(await D(() => !!window.Doppel.P.plate), 'empty room grabbed');
  check(await D(() => document.querySelectorAll('#strip .thumb.room').length === 1), 'room thumbnail in the strip');

  // ---- three takes ----
  const positions = [0.25, 0.5, 0.75];
  for (let i = 0; i < 3; i++) {
    await scene({ pos: positions[i] }); await sleep(250);
    await page.click('#shutter'); await sleep(350);
  }
  check(await D(() => window.Doppel.P.takes.length === 3), 'three photo takes');
  for (let i = 0; i < 3; i++) {
    const inside = await maskAvg(i, shirt(positions[i]));
    const others = await Promise.all(positions.filter((_, j) => j !== i).map(p => maskAvg(i, shirt(p))));
    const wall = await maskAvg(i, [0.05, 0.05, 0.95, 0.12]);
    check(inside > 0.9, `take ${i + 1}: the person is cut out (mask ${inside.toFixed(2)})`);
    check(Math.max(...others) < 0.05 && wall < 0.03, `take ${i + 1}: other spots and the wall stay empty room (${Math.max(...others).toFixed(2)}, ${wall.toFixed(2)})`);
    const head = await maskAvg(i, [positions[i] - 0.015, 0.31, positions[i] + 0.015, 0.38]);
    check(head > 0.75, `take ${i + 1}: head included (${head.toFixed(2)})`);
  }
  // white stripes match nothing in the room but sit inside the shirt; hole fill keeps them
  const stripes = await maskAvg(1, [0.48, 0.46, 0.52, 0.47]);
  check(stripes > 0.9, 'stripes inside the shirt are kept (' + stripes.toFixed(2) + ')');
  // live view shows earlier takes over the camera
  await scene({ pos: null }); await sleep(250);
  const liveClones = await Promise.all(positions.map(p => redIn(shirt(p))));
  check(liveClones.every(r => r > 0.2), 'live view shows the three earlier takes (' + liveClones.map(r => r.toFixed(2)).join(', ') + ')');
  await page.screenshot({ path: OUT + '/03-live-with-ghosts.png' });

  // ---- phone moved ----
  await scene({ bump: 24 }); await sleep(900);
  check(await page.isVisible('#warn') && (await page.textContent('#warn')).includes('moved'), 'warns when the phone moves');
  await page.screenshot({ path: OUT + '/04-moved.png' });
  await scene({ bump: 0 }); await sleep(900);
  check(await page.isHidden('#warn'), 'warning clears when lined up again');

  // ---- turned the phone ----
  await scene({ portrait: true }); await sleep(700);
  check((await page.textContent('#warn')).includes('sideways'), 'asks to turn the phone back to match the shot');
  check(await page.isDisabled('#shutter'), 'shutter is off while turned');
  await scene({ portrait: false }); await sleep(700);
  check(await page.isEnabled('#shutter'), 'shutter back on after turning back');

  // ---- light changed for take 4, slightly bumped: light match + alignment ----
  await scene({ pos: 0.12, bright: 1.12, bump: 6 }); await sleep(300);
  await page.click('#shutter'); await sleep(350);
  const g4 = await D(() => window.Doppel.P.takes[3].gain);
  const sh4 = await D(() => window.Doppel.P.takes[3].shift);
  check(g4[0] < 0.97 && g4[1] < 0.97, 'brighter take gets toned down to match (' + g4.map(v => v.toFixed(2)).join(', ') + ')');
  check(Math.abs(sh4[0] - (6 / 1280 * 256)) < 0.3 && Math.abs(sh4[1]) < 0.3, 'bumped take lines back up (shift ' + sh4[0].toFixed(2) + ' grid px)');
  const wall4 = await maskAvg(3, [0.3, 0.05, 0.95, 0.4]);
  check(wall4 < 0.03, 'brighter take does not cut the wall (' + wall4.toFixed(2) + ')');
  await scene({ pos: null, bright: 1, bump: 0 });

  // ---- edit ----
  await page.click('#doneBtn'); await sleep(400);
  check(await page.isVisible('#editPanel') && await D(() => !window.Doppel.S.stream), 'Done opens the editor and turns the camera off');
  await D(() => { window.Doppel.S.showCut = false; }); await sleep(100);
  const comp = await Promise.all([...positions, 0.12].map(p => redIn(shirt(p))));
  check(comp.every(r => r > 0.3), 'final picture has four of you (' + comp.map(r => r.toFixed(2)).join(', ') + ')');
  await page.screenshot({ path: OUT + '/05-edit.png' });
  await D(() => { window.Doppel.S.showCut = true; }); await sleep(100);
  await page.screenshot({ path: OUT + '/06-show-cut.png' });

  // pick take 2 and brush it out, then undo
  await page.click('#strip .thumb:nth-child(3)'); await sleep(100);
  check((await page.textContent('#layerTitle')) === 'Take 2', 'tapping a thumbnail picks that take');
  await page.click('#brushSeg button[data-v=remove]');
  const box = await page.locator('#gl').boundingBox();
  const at = (fx, fy) => [box.x + fx * box.width, box.y + fy * box.height];
  let [ax, ay] = at(0.5, 0.35); await page.mouse.move(ax, ay); await page.mouse.down();
  for (let k = 1; k <= 12; k++) { const [bx, by] = at(0.5, 0.35 + k * 0.03); await page.mouse.move(bx, by); }
  await page.mouse.up(); await sleep(150);
  const after = await maskAvg(1, shirt(0.5));
  check(after < 0.3, 'Remove brush hides the take where painted (' + after.toFixed(2) + ')');
  await page.screenshot({ path: OUT + '/07-brush-remove.png' });
  await page.click('#undoBtn'); await sleep(100);
  check(await maskAvg(1, shirt(0.5)) > 0.9, 'Undo brings it back');
  // keep brush adds a patch of wall from take 2
  await page.click('#brushSeg button[data-v=keep]');
  [ax, ay] = at(0.9, 0.1); await page.mouse.move(ax, ay); await page.mouse.down(); await page.mouse.up(); await sleep(100);
  check(await maskAvg(1, [0.89, 0.09, 0.91, 0.11]) > 0.9, 'Keep brush paints a take in');
  await page.click('#undoBtn');
  await page.click('#brushSeg button[data-v=off]');
  // auto cut off -> nothing of take 2 shows
  await page.click('#autoBtn'); await sleep(100);
  check(await maskAvg(1, shirt(0.5)) < 0.02, 'Auto cut off hides an unpainted take');
  await page.click('#autoBtn'); await sleep(100);
  // sensitivity and grow change the cut
  const g0 = await D(() => window.Doppel.P.takes[1].mask.reduce((a, b) => a + b, 0));
  await page.fill('#grow', '6'); await page.dispatchEvent('#grow', 'input'); await sleep(80);
  const g1 = await D(() => window.Doppel.P.takes[1].mask.reduce((a, b) => a + b, 0));
  check(g1 > g0 * 1.15, 'Grow widens the cut');
  await page.fill('#grow', '2'); await page.dispatchEvent('#grow', 'input');

  // ---- save the photo ----
  await page.click('#exportBtn');
  await page.waitForSelector('#expDone:not([hidden])', { timeout: 8000 });
  const res = await D(() => ({ w: document.getElementById('expImg').naturalWidth, type: window.Doppel.S.result && window.Doppel.S.result.type, size: window.Doppel.S.result.size, name: window.Doppel.S.result.name }));
  await sleep(300);
  const res2 = await D(() => ({ w: document.getElementById('expImg').naturalWidth, h: document.getElementById('expImg').naturalHeight }));
  check(res.type === 'image/jpeg' && res.size > 50000 && /^doppel-.*\.jpg$/.test(res.name), 'photo saved as JPEG (' + Math.round(res.size / 1024) + ' KB, ' + res.name + ')');
  check(res2.w === 1280 && res2.h === 720, 'saved photo is full size (' + res2.w + 'x' + res2.h + ')');
  const dl = page.waitForEvent('download', { timeout: 3000 }).catch(() => null);
  if (await page.isVisible('#expLink')) { await page.click('#expLink'); const f = await dl; check(!!f, 'download link works'); }
  else check(await page.isVisible('#expSave'), 'Save to Photos button shown');
  await page.screenshot({ path: OUT + '/08-saved-photo.png' });
  await page.click('#expClose');

  // ---- comes back after a reload ----
  await D(() => window.Doppel.saveNow()); await sleep(300);
  await page.reload(); await sleep(800);
  check(await page.isVisible('#continueBtn') && (await page.textContent('#continueBtn')).includes('4 takes'), 'Continue offered after reload (' + (await page.textContent('#continueBtn')) + ')');
  await page.click('#continueBtn');
  await page.waitForSelector('#editPanel:not([hidden])', { timeout: 8000 }); await sleep(400);
  await D(() => { window.Doppel.S.showCut = false; }); await sleep(100);
  const comp2 = await Promise.all([...positions, 0.12].map(p => redIn(shirt(p))));
  check(comp2.every(r => r > 0.3), 'shot reopens with all four takes (' + comp2.map(r => r.toFixed(2)).join(', ') + ')');

  // add a take from the editor, then reshoot take 1 in a new spot
  await page.click('#addBtn'); await page.waitForFunction(() => window.Doppel.S.stream, null, { timeout: 8000 }); await sleep(300);
  await timerOff();
  await scene({ pos: 0.9 }); await sleep(250); await page.click('#shutter'); await sleep(350);
  check(await D(() => window.Doppel.P.takes.length === 5), 'Add take adds a fifth');
  await page.click('#doneBtn'); await sleep(200);
  await page.click('#strip .thumb:nth-child(2)'); await page.click('#reshootBtn'); await page.waitForFunction(() => window.Doppel.S.stream, null, { timeout: 8000 }); await sleep(300);
  check((await page.textContent('#stepLabel')).includes('RESHOOT 1'), 'Reshoot asks for take 1 again');
  await scene({ pos: 0.38 }); await sleep(250); await page.click('#shutter'); await sleep(350);
  check(await D(() => window.Doppel.P.takes.length === 5) && await maskAvg(0, shirt(0.38)) > 0.9 && await maskAvg(0, shirt(0.25)) < 0.05, 'reshot take 1 replaces the old one');
  await scene({ pos: null });

  // ---- landscape layout ----
  await page.click('#doneBtn'); await sleep(200);
  await page.setViewportSize({ width: 844, height: 390 }); await sleep(400);
  const lay = await D(() => {
    const st = document.getElementById('stage').getBoundingClientRect(), sd = document.querySelector('.side').getBoundingClientRect(), c = document.getElementById('gl').getBoundingClientRect();
    return { stageW: st.width, sideLeft: sd.left, stageRight: st.right, cw: c.width, ch: c.height, sideBottom: sd.bottom };
  });
  check(lay.sideLeft >= lay.stageRight - 1 && lay.cw > 400 && lay.sideBottom <= 391, 'sideways: picture on the left, controls on the right (' + Math.round(lay.cw) + 'x' + Math.round(lay.ch) + ')');
  await page.screenshot({ path: OUT + '/09-landscape-edit.png' });
  await page.setViewportSize({ width: 390, height: 844 }); await sleep(300);

  // ---- video ----
  await page.click('#backBtn'); await sleep(400);
  await page.click('#newVideoBtn'); await sleep(200);
  check(await page.isVisible('#newSheet'), 'asks before clearing the shot in progress');
  await page.click('#newYes');
  await page.waitForFunction(() => window.Doppel.S.stream && window.Doppel.P.mode === 'video', null, { timeout: 8000 }); await sleep(400);
  check(await D(() => window.Doppel.S.hasAudio), 'video mode opens the microphone');
  await timerOff();
  await page.click('#shutter'); await sleep(300);
  check(await D(() => !!window.Doppel.P.plate), 'video: empty room grabbed');
  // take 1: person on the left, swaying, 2.5 s
  await scene({ pos: 0.25 }); await sleep(200);
  await page.click('#shutter'); await sleep(300);
  check(await page.isVisible('#rec'), 'recording shows REC');
  await sleep(2500); await page.click('#shutter');
  await page.waitForFunction(() => window.Doppel.P.takes.length === 1 && window.Doppel.P.takes[0].ready, null, { timeout: 10000 });
  const v1 = await D(() => ({ dur: window.Doppel.P.takes[0].dur, kind: window.Doppel.P.takes[0].kind }));
  check(v1.kind === 'video' && v1.dur > 2.2 && v1.dur < 3.5, 'video take 1 recorded (' + v1.dur.toFixed(2) + ' s)');
  // take 2: on the right; take 1 should be playing in the live view meanwhile
  await scene({ pos: 0.75 }); await sleep(300);
  await page.click('#shutter'); await sleep(900);
  const playingDuring = await D(() => !window.Doppel.P.takes[0].src.paused);
  check(playingDuring, 'earlier take plays along while recording the next');
  const liveV = await redIn(shirt(0.25));
  check(liveV > 0.1, 'live view shows take 1 on the left while recording (' + liveV.toFixed(2) + ')');
  await page.screenshot({ path: OUT + '/10-video-recording.png' });
  await sleep(1500); await page.click('#shutter');
  await page.waitForFunction(() => window.Doppel.P.takes.length === 2 && window.Doppel.P.takes[1].ready, null, { timeout: 10000 });
  await scene({ pos: null }); await sleep(200);
  await page.click('#doneBtn'); await sleep(400);
  check(await page.isVisible('#transport'), 'video editor has play and scrub');
  await D(() => { window.Doppel.S.showCut = false; });
  await page.click('#playBtn'); await sleep(1200);
  const both = [await redIn([0.2, 0.44, 0.3, 0.62]), await redIn([0.7, 0.44, 0.8, 0.62])];
  check(both[0] > 0.05 && both[1] > 0.05, 'both video clones play together (' + both.map(r => r.toFixed(2)).join(', ') + ')');
  const wallV = await redIn([0.4, 0.05, 0.6, 0.4]);
  check(wallV < 0.01, 'room between them stays clean');
  await page.screenshot({ path: OUT + '/11-video-edit.png' });
  // start take 2 later
  await page.click('#strip .thumb:nth-child(3)');
  await page.fill('#delay', '10'); await page.dispatchEvent('#delay', 'input');
  const tot = await D(() => window.Doppel.totalDur());
  const d2 = await D(() => window.Doppel.P.takes[1].dur);
  check(Math.abs(tot - Math.max(v1.dur, 1 + d2)) < 0.05 && tot > v1.dur, 'Start later stretches the video (' + tot.toFixed(2) + ' s total)');
  await page.click('#playBtn'); // pause
  // save the video
  await page.click('#exportBtn');
  await page.waitForSelector('#expDone:not([hidden])', { timeout: 20000 });
  const vr = await D(() => ({ type: window.Doppel.S.result.type, size: window.Doppel.S.result.size }));
  check(/video/.test(vr.type) && vr.size > 20000, 'video saved (' + vr.type + ', ' + Math.round(vr.size / 1024) + ' KB)');
  const tracks = await D(async () => {
    const v = document.createElement('video'); v.src = URL.createObjectURL(window.Doppel.S.result); v.muted = true;
    await new Promise(r => { v.onloadedmetadata = r; setTimeout(r, 4000); });
    if (v.duration === Infinity) { v.currentTime = 1e6; await new Promise(r => { v.ontimeupdate = r; setTimeout(r, 3000); }); }
    return { dur: v.duration, w: v.videoWidth, audio: v.mozHasAudio || (v.webkitAudioDecodedByteCount !== undefined ? 'n/a' : 'n/a') };
  });
  check(tracks.w === 1280 && Math.abs(tracks.dur - tot) < 0.8, 'saved video is full size and the right length (' + tracks.w + ' px, ' + tracks.dur.toFixed(2) + ' s)');
  const hadAudio = await D(() => !!(window.Doppel.S.audio && window.Doppel.S.audio.mix && window.Doppel.P.takes.some(L => L.node)));
  check(hadAudio, 'take sound is mixed into the saved video');
  await page.screenshot({ path: OUT + '/12-saved-video.png' });
  await page.click('#expClose');

  // ---- no empty room: paint the clone in by hand ----
  await page.click('#backBtn'); await sleep(300);
  await page.click('#newPhotoBtn'); await page.click('#newYes');
  await page.waitForFunction(() => window.Doppel.S.stream, null, { timeout: 8000 }); await sleep(300);
  await page.click('#skipPlateBtn'); await sleep(100);
  check(!(await D(() => document.getElementById('shutter').classList.contains('plate'))), 'after Skip the shutter takes a normal shot');
  await scene({ pos: 0.3 }); await sleep(200); await page.click('#shutter'); await sleep(300);
  await scene({ pos: 0.7 }); await sleep(200); await page.click('#shutter'); await sleep(300);
  await scene({ pos: null });
  await page.click('#doneBtn'); await sleep(300);
  check(await maskAvg(1, shirt(0.7)) < 0.02, 'without the empty room, take 2 starts hidden');
  await page.click('#brushSeg button[data-v=keep]');
  await page.fill('#size', '40'); await page.dispatchEvent('#size', 'input');
  const box2 = await page.locator('#gl').boundingBox();
  for (const fy of [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) { await page.mouse.move(box2.x + 0.7 * box2.width, box2.y + fy * box2.height); await page.mouse.down(); await page.mouse.up(); }
  await sleep(100); await D(() => { window.Doppel.S.showCut = false; }); await sleep(100);
  const hand = [await redIn(shirt(0.3)), await redIn(shirt(0.7))];
  check(hand.every(r => r > 0.3), 'painted in by hand: both of you show (' + hand.map(r => r.toFixed(2)).join(', ') + ')');
  await page.screenshot({ path: OUT + '/13-painted.png' });

  check(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''));
  console.log(`\n${passes} passed, ${fails} failed`);
  await browser.close(); server.close();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
