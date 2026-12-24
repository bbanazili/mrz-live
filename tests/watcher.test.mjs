// node --test tests/watcher.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { DocumentWatcher, diffRatio, differentPerson, documentKey, httpReader, mergeReads, sharpness } from '../src/mrz_live/web/mrz-live.js';

const N = 64 * 36;
const table = (v = 90) => new Float32Array(N).fill(v);
const card = (share = 0.2, tone = 200) => { const a = table(); a.fill(tone, 0, Math.round(N * share)); return a; };
const noise = (a) => a.map((x, i) => x + ((i * 7) % 11) - 5);

/** The same scene for ms; answer: 'none' | 'blurred' | document key. delay: time the reader takes, ticks go on meanwhile. */
function play(w, scene, t, ms, answer, delay = 300) {
  const s = { asked: 0, fresh: 0, t, last: '' };
  let flying = null;
  for (; s.t < t + ms; s.t += 150) {
    w.tick(noise(typeof scene === 'function' ? scene(s.t) : scene), s.t);
    if (flying) {
      if (s.t < flying.t) continue;
      if (answer === 'none' || answer === 'blurred') s.last = w.unread(flying.scene, flying.thumb, s.t, answer === 'blurred') || s.last;
      else { w.saw(answer, s.t); if (w.read(flying.scene, flying.thumb, answer, s.t)) s.fresh++; }
      flying = null;
      continue;
    }
    if (w.decide(s.t) === 'read') { s.asked++; flying = { scene: w.scene, thumb: w.thumb, t: s.t + delay }; }
  }
  return s;
}
const hand = (w, t) => play(w, (x) => card(0.5, 60 + ((x / 150) % 2) * 60), t, 450, 'none').t;

test('camera noise is not a change', () => assert.equal(diffRatio(table(), noise(table())), 0));

test('an hour of empty table costs three requests', () => {
  const s = play(new DocumentWatcher(), table(), 0, 3600e3, 'none');
  assert.equal(s.asked, 3); assert.equal(s.last, 'empty');
});

test('slowly changing daylight asks nothing', () => {
  const w = new DocumentWatcher();
  play(w, table(), 0, 5000, 'none');
  assert.equal(play(w, (t) => table(90 + (t / 3600e3) * 60), 5000, 3600e3, 'none').asked, 0);
});

test('a document counts once, and again after it was taken away', () => {
  const w = new DocumentWatcher();
  let s = play(w, table(), 0, 5000, 'none');
  s = play(w, card(), s.t, 60e3, 'A'); assert.deepEqual([s.asked, s.fresh], [1, 1]);
  s = play(w, table(), s.t, 5000, 'none');
  s = play(w, card(), s.t, 5000, 'A'); assert.equal(s.fresh, 1);
});

test('a second card that looks the same in the stand is not missed', () => {
  const w = new DocumentWatcher();
  const s = play(w, card(), 0, 5000, 'A');
  assert.equal(play(w, card(), hand(w, s.t), 5000, 'B').fresh, 1);
});

test('a card swapped while the first is still being read is not missed', () => {
  const w = new DocumentWatcher();
  w.tick(card(), 0); assert.equal(w.decide(0), 'read');
  const { scene, thumb } = w;
  const t = hand(w, 150);
  assert.equal(w.read(scene, thumb, 'A'), true);
  assert.equal(play(w, card(), t, 5000, 'B').fresh, 1);
});

test('a bumped table does not repeat the document', () => {
  const w = new DocumentWatcher();
  let s = play(w, card(), 0, 3000, 'A');
  s = play(w, card(), hand(w, s.t), 3000, 'A'); assert.deepEqual([s.asked, s.fresh], [1, 0]);
});

const learned = () => {                                  // the empty table was seen twice after a document left
  const w = new DocumentWatcher();
  let s = play(w, table(), 0, 5000, 'none');
  for (let i = 0; i < 2; i++) { s = play(w, card(), s.t, 3000, 'A'); s = play(w, table(), s.t, 5000, 'none'); }
  return { w, s: play(w, card(), s.t, 3000, 'A') };
};

test('the empty table is learned: nothing is asked when a document leaves', () => {
  let { w, s } = learned();
  s = play(w, table(), s.t, 600, 'none'); assert.ok(s.asked <= 1, String(s.asked));
  s = play(w, card(), s.t, 3000, 'A'); assert.equal(s.fresh, 1);
});

test('a late frame from before the table was empty is not a new showing', () => {
  let { w, s } = learned();
  const at = s.t - 50;
  s = play(w, table(), s.t, 600, 'none');
  w.saw('A', at); assert.equal(w.read(w.scene, w.thumb, 'A', s.t, at), false);
  w.saw('A', s.t + 100); assert.equal(w.read(w.scene, w.thumb, 'A', s.t + 200, s.t + 100), true);
});

const handHeld = () => {
  const w = new DocumentWatcher(), move = (t) => w.tick(card(0.3 + (t % 900) / 3000), t);
  return { w, read: (t, k = 'A') => { move(t); w.saw(k, t); return w.read(w.scene, w.thumb, k, t); }, miss: (t, answered = t) => { move(t); w.unread(w.scene, w.thumb, answered, false, t); } };
};

test('a shaking hand is one showing; leaving for longer starts a new one', () => {
  const { read, miss } = handHeld();
  assert.equal(read(1000), true);
  for (let t = 2000; t < 60000; t += 1000) { if (t % 3000) miss(t - 500); assert.equal(read(t), false, String(t)); }
  for (const t of [60000, 60300, 60700, 61200]) miss(t);
  assert.equal(read(61400), false);                      // unseen for 1.4 s
  miss(130000); miss(130200); assert.equal(read(131500), true);
});

test('after forgetAll the document in front counts again', () => {
  const { w, read } = handHeld();
  read(1000); assert.equal(read(1300), false); w.forgetAll(); assert.equal(read(1600), true);
});

test('late answers do not stretch a short gap', () => {
  const { w, read, miss } = handHeld();
  read(1000); miss(1300, 1400); w.saw('A', 1800);        // answered at 2900, captured at 1800
  assert.equal(w.read(w.scene, w.thumb, 'A', 2900), false);
});

test('two documents in view count once each', () => {
  const { read } = handHeld();
  let n = 0;
  for (let t = 300; t < 20000; t += 300) n += read(t, t % 600 ? 'A' : 'B');
  assert.equal(n, 2);
});

test('a pause does not make the document in front new', () => {
  const { w, read, miss } = handHeld();
  read(1000); miss(1200); w.paused(10000); assert.equal(read(11500), false);
});

test('an unreadable document is not mistaken for the empty table, and attempts are limited', () => {
  const w = new DocumentWatcher();
  let s = play(w, table(), 0, 5000, 'none');
  s = play(w, card(), s.t, 60e3, 'blurred'); assert.ok(s.asked >= 5 && s.asked <= 8, String(s.asked)); assert.equal(s.last, 'unreadable');
  s = play(w, table(), s.t, 5000, 'none'); assert.equal(s.last, 'empty');
  s = play(w, card(), s.t, 3000, 'C'); assert.equal(s.fresh, 1);
});

test('constant movement slows the requests down', () => {
  const wave = (t) => card(0.1 + 0.3 * ((t / 150) % 2));
  assert.ok(play(new DocumentWatcher(), wave, 0, 600e3, 'none').asked < 600);
  assert.ok(play(new DocumentWatcher(), wave, 0, 60e3, 'A').asked < 80);
});

let scene = 0;
const read = (over, ...uncertain) => ({ document_number: 'U1', national_id: '', birth_date: '1980-01-01', given_names: 'ANNA', surname: 'KURT', ...over, uncertain, scene: ++scene });

test('an uncertain field needs other frames to become certain', () => {
  const left = (...r) => mergeReads(r).uncertain, g = 'given_names';
  assert.deepEqual(left(read({}, g), read({}, g)), [g]);
  assert.deepEqual(left(read({}, g), read({}, g), read({}, g)), []);
  const copy = read({}, g); assert.deepEqual(left(copy, copy, copy, copy), [g]);             // a motionless document has one vote
  assert.deepEqual(left(read({}, g), read({}, 'surname')), []);                              // each certain in one frame
  assert.deepEqual(left(read({}, g), read({ given_names: 'ANA' }, 'surname')), [g]);
  assert.deepEqual(left(read({}, g), read({ given_names: 'ANA' }, g), read({}, g)), [g]);
});

test('different people', () => {
  const n = 'document_number';
  assert.equal(documentKey(read({ national_id: '10000000146' })), '10000000146|1980-01-01');
  assert.equal(differentPerson(read({}), read({})), false);
  assert.equal(differentPerson(read({}), read({ document_number: 'U2' })), true);            // twins: both numbers certain
  assert.equal(differentPerson(read({}, n), read({ document_number: 'U2' })), false);        // may be a misread
  assert.equal(differentPerson(read({}, n), read({ document_number: 'U2', birth_date: '1980-01-02' })), true);
  assert.equal(differentPerson(read({}, n), read({ document_number: 'U2', given_names: 'EVA' })), true);
});

test('httpReader: only a real read counts as a read', async () => {
  const real = globalThis.fetch, asks = async (body, status) => { globalThis.fetch = async (url) => new Response(body, { status, headers: { url } }); return httpReader('/x')(null, { live: true }).catch((e) => e.code); };
  try {
    assert.equal((await asks('{"surname":"A","uncertain":[]}', 200)).surname, 'A');
    assert.equal(await asks('<html>please log in</html>', 200), 'failed');
    assert.equal(await asks('{"error":"not_sharp"}', 422), 'not_sharp');
    assert.equal(await asks('oops', 502), 'failed');
  } finally { globalThis.fetch = real; }
});

test('sharpness: sharp > blurred > flat', () => {
  const w = 96, h = 64, make = (f) => { const p = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) p.fill(f(i % w), i * 4, i * 4 + 4); return p; };
  const edge = (x) => (x % 12 < 6 ? 40 : 220), soft = (x) => { let s = 0; for (let i = -4; i <= 4; i++) s += edge(x + 12 + i); return s / 9; };
  const [a, b, c] = [edge, soft, () => 128].map((f) => sharpness(make(f), w, h));
  assert.ok(a > 4 * b && b > c && c === 0, [a, b, c].join());
});
