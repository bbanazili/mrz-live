// mrz-live: hands-free MRZ scanning from a live camera. No dependencies. MIT, https://github.com/sistekbilisim/mrz-live
//
// The video is watched in the browser; the reader is only asked when something in front of the camera moved. While a
// document is coming in, the sharpest frames race each other and the first certain read wins.
const TICK = 150;                      // the picture is checked this often (ms); this is not a request
const THUMB_W = 64, THUMB_H = 36;
const PIXEL = 20;                      // grey difference that counts as "changed" (camera noise is about 5)
const MOTION = 0.015;                  // share of changed pixels between two ticks: something moved
const OTHER_SCENE = 0.03;              // two still pictures further apart than this are different scenes
const RACERS = 3, SEND_EVERY = 150;    // frames being read at the same time / between two sends (ms)
const DOUBT_WAIT = 900;                // an uncertain read waits this long for a certain one (ms)
const GONE = 1500;                     // a document unseen for this long was taken away; shorter gaps are a shaking hand (ms)
const BLANK = 500;                     // frames without an MRZ for this long: the document left (ms)
const TIMEOUT = 8000;                  // a hanging request must not stop the scanner (ms)
const CENTER = 0.72;                   // only the middle of the frame is read: the room behind it only disturbs
const TRIES = 3, TRIES_BLURRED = 5, FOCUS_TIME = 2000;   // attempts on one still scene; longer while the camera may still be focusing
const SKIPS = 5;                       // a known empty table is skipped at most this many times in a row
const VOTES = 3;                       // this many separate scenes must agree before an uncertain field counts as certain
const REMEMBER = 15000;                // late frames of a document emitted within this time do not emit it again (ms)

/** Share of pixels that differ between two thumbnails (0..1). */
export function diffRatio(a, b) {
  if (!a || !b) return 1;
  let n = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > PIXEL) n++;
  return n / a.length;
}

/** Sharpness of RGBA pixels (variance of the Laplacian, green channel). Only meaningful between frames of one scene. */
export function sharpness(p, w, h) {
  let n = 0, sum = 0, squares = 0;
  const dx = 8, dy = w * 8;            // two pixels away
  for (let y = 2; y < h - 2; y += 2) {
    for (let i = (y * w + 2) * 4 + 1, end = (y * w + w - 2) * 4; i < end; i += 8) {
      const l = 4 * p[i] - p[i - dx] - p[i + dx] - p[i - dy] - p[i + dy];
      sum += l; squares += l * l; n++;
    }
  }
  return n ? squares / n - (sum / n) ** 2 : 0;
}

/** Decides which frames are worth reading and whether a read is a newly shown document. Pure logic, no camera.
 *  The trigger is MOTION, not a different picture: the backs of two ID cards look the same in a thumbnail. */
export class DocumentWatcher {
  constructor() {
    this.thumb = null; this.scene = 1; this.doneScene = 0; this.movingSince = 0;
    this.key = ''; this.readThumb = null;                        // last document read, and its picture
    this.empty = null; this.emptyVotes = 0; this.skipped = 0;    // the empty table, learned when a document leaves
    this.missing = false;
    this.present = new Map();                                    // key -> { seen: last frame with it, gone: first later frame without it (0: in front) }
    this.notBefore = 0; this.backoff = 0; this.wasBlurred = false;
    this.triedScene = 0; this.tries = 0; this.triesSince = 0; this.blanks = 0; this.blankSince = 0;
  }

  tick(thumb, t) {
    const moved = !!this.thumb && diffRatio(thumb, this.thumb) > MOTION;
    this.thumb = thumb;
    if (moved) { this.scene++; this.movingSince ||= t; } else this.movingSince = 0;
  }

  /** The tab was hidden, the document may have changed: look once more. */
  wake() { this.scene++; }

  /** Show this document again as if it were new. */
  forget(key) { this.key = ''; this.present.delete(key); }

  /** Whatever is read next is new, for example after a form was cleared. */
  forgetAll() { this.key = ''; this.present.clear(); }

  /** Reading was paused for ms: the document did not leave during that time. */
  paused(ms) { for (const x of this.present.values()) if (x.gone) x.gone += ms; }

  #isEmpty(thumb) { return !!this.empty && diffRatio(thumb, this.empty) < OTHER_SCENE; }

  /** -> 'same' | 'wait' | 'read' */
  decide(t) {
    if (this.scene === this.doneScene) {
      this.backoff = 0;
      if (this.#isEmpty(this.thumb)) for (let i = 0; i < this.empty.length; i++) this.empty[i] += (this.thumb[i] - this.empty[i]) * 0.02;   // daylight changes
      return 'same';
    }
    if (!this.movingSince && this.emptyVotes >= 2 && this.skipped < SKIPS && this.#isEmpty(this.thumb)) {
      this.skipped++; this.key = ''; this.doneScene = this.scene;
      for (const x of this.present.values()) { x.seen = t; x.gone = t - GONE; }   // surely gone, but a late older frame is not a new showing
      return 'same';
    }
    return t < this.notBefore ? 'wait' : 'read';
  }

  /** The frame captured at `at` showed document `key` ('' = no MRZ). Capture time counts, not the time of the answer. */
  saw(key, at) {
    for (const [k, x] of this.present) {
      if (x.gone && at - x.gone >= GONE) this.present.delete(k);
      else if (k !== key) { if (!x.gone && at > x.seen) x.gone = at; }
      else if (at >= x.seen && at >= x.gone) { x.seen = at; x.gone = 0; }
    }
  }

  /** scene, thumb: as they were when the frame was captured. Call saw() first. -> true: newly shown document */
  read(scene, thumb, key, t = 0, at = t) {
    const isNew = !this.present.has(key);
    if (isNew) this.present.set(key, { seen: at, gone: 0 });
    this.missing = false;
    this.doneScene = scene; this.readThumb = thumb; this.key = key;
    this.blanks = this.skipped = 0;
    if (isNew) this.backoff = this.notBefore = 0;
    else this.notBefore = t + Math.min(this.backoff < 10 ? 350 : 600, 200 * 1.2 ** this.backoff++);   // the same document waved about
    if (this.#isEmpty(thumb)) { this.empty = null; this.emptyVotes = 0; }   // what looked empty held a document
    return isNew;
  }

  /** blurred: an MRZ is there but not sharp. -> '' keep trying | 'empty' nothing in front | 'unreadable' gave up on this scene */
  unread(scene, thumb, t, blurred, at = t) {
    if (blurred) this.blanks = 0;
    else {
      this.missing = true; this.saw('', at);
      if (!this.blanks++) this.blankSince = t;
      if (this.blanks >= 2 && t - this.blankSince >= BLANK) this.key = '';
    }
    if (blurred !== this.wasBlurred) { this.wasBlurred = blurred; this.backoff = 0; }
    this.notBefore = t + (blurred ? Math.min(600, 40 * 1.3 ** this.backoff++) : Math.min(1000, 60 * 1.18 ** this.backoff++));
    if (scene !== this.triedScene) { this.triedScene = scene; this.tries = 0; this.triesSince = t; }
    if (++this.tries < (blurred ? TRIES_BLURRED : TRIES) || (blurred && t - this.triesSince < FOCUS_TIME)) return '';
    this.doneScene = scene;
    if (blurred) return 'unreadable';
    this.key = '';
    const left = !!this.readThumb && diffRatio(thumb, this.readThumb) >= OTHER_SCENE;
    this.readThumb = null;
    if (this.#isEmpty(thumb)) { if (left) this.emptyVotes++; this.skipped = 0; return 'empty'; }
    if (!this.empty || left) { this.empty = Float32Array.from(thumb); this.emptyVotes = 1; return 'empty'; }
    return 'unreadable';
  }
}

export const documentKey = (r) => `${r.national_id || r.document_number}|${r.birth_date}`;

const certain = (r, field) => !!r[field] && !r.uncertain.includes(field);

/** Are these reads surely of two different people? An uncertain document number may be the same person misread. */
export const differentPerson = (a, b) => documentKey(a) !== documentKey(b)
  && ((!a.uncertain.includes('document_number') && !b.uncertain.includes('document_number'))
    || a.birth_date !== b.birth_date
    || (certain(a, 'given_names') && certain(b, 'given_names') && a.given_names !== b.given_names));

/** Several reads of one document -> the cleanest one. A field stops being uncertain when another frame read the same
 *  without doubt, or when VOTES separate scenes (r.scene) agree; frames of a motionless document are copies, one vote. */
export function mergeReads(reads) {
  const best = reads.reduce((a, b) => (b.uncertain.length < a.uncertain.length ? b : a));
  const uncertain = best.uncertain.filter((field) => {
    const same = reads.filter((r) => r[field] === best[field]);
    return new Set(same.map((r) => r.scene)).size < VOTES && !same.some((r) => !r.uncertain.includes(field));
  });
  return { ...best, uncertain };
}

/** Default reader: POSTs the JPEG to `url` (see server.py). Your own must return the same JSON or throw an Error whose
 *  code is 'not_found', 'not_sharp', 'busy' or anything else for a failure. */
export const httpReader = (url = '/read', init = {}) => async (jpeg, { live, signal }) => {
  const res = await fetch(url + (live ? '?live=1' : ''), { method: 'POST', body: jpeg, signal, ...init });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(body.uncertain)) throw Object.assign(new Error(body.message || `Unexpected answer (HTTP ${res.status})`), { code: body.error || 'failed' });   // also a login page sent with 200
  return body;
};

const now = () => performance.now();
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** new MrzScanner({ video, read, onRead, onStatus })
 *  onRead(result, { update }): once per shown document. update: the same document again, now without uncertain fields.
 *  After 'unreadable' the next read is always reported, so the page can clear its form at that point.
 *  onStatus(code, message): starting | ready | reading | not_sharp | read | unreadable | error | camera_lost | stopped */
export class MrzScanner {
  #run = 0; #on = false; #stream = null; #timer = 0; #forced = 0; #presses = 0; #paused = false; #steady = ''; #shown = '';
  #thumb = document.createElement('canvas');
  #buffers = Array.from({ length: 6 }, () => document.createElement('canvas'));
  #encoding = new Set(); #best = null; #still = null;

  constructor({ video, read = httpReader(), onRead, onStatus = () => {} }) {
    Object.assign(this, { video, read, onRead, onStatus });
  }

  /** Opens the camera and starts scanning. Rejects with the getUserMedia error (NotAllowedError, NotFoundError, ...). */
  async start(deviceId = '') {
    this.stop();
    const run = this.#run;
    this.#on = true;
    this.#set('starting');
    const open = (id) => navigator.mediaDevices.getUserMedia({
      audio: false, video: { width: { ideal: 1920 }, height: { ideal: 1080 }, ...(id ? { deviceId: { exact: id } } : {}) } });
    const release = (s) => s.getTracks().forEach((x) => x.stop());
    const idOf = (s) => s.getVideoTracks()[0]?.getSettings().deviceId;
    let stream;
    try {
      stream = await open(deviceId).catch((e) => { if (!deviceId || e?.name === 'NotAllowedError') throw e; return open(''); });   // the saved camera was unplugged
      if (!deviceId) {                                           // virtual cameras often come first
        const list = await this.cameras(), virtual = (x) => /virtual/i.test(x?.label || '');
        const real = virtual(list.find((x) => x.deviceId === idOf(stream))) && list.find((x) => !virtual(x));
        if (real) { release(stream); stream = await open(real.deviceId); }
      }
      if (run !== this.#run) { release(stream); return; }
      this.#stream = stream; this.video.srcObject = stream;
      const track = stream.getVideoTracks()[0];
      if (track.getCapabilities?.().focusMode?.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      track.addEventListener('ended', () => { if (run === this.#run) { this.stop(); this.#set('camera_lost'); } });
      await this.video.play();
    } catch (e) {
      if (stream) release(stream);
      if (run !== this.#run) return;                             // stopped or restarted meanwhile
      this.stop();
      throw e;
    }
    if (run === this.#run) this.#scan(run).catch((e) => { if (run === this.#run) { this.stop(); this.#set('error', String(e?.message || e)); } });
  }

  /** Turns the camera off and clears the last frames from memory. */
  stop() {
    this.#run++; this.#forced = 0; this.#paused = false;
    clearInterval(this.#timer);
    this.#stream?.getTracks().forEach((t) => t.stop());
    const wasOn = this.#on;
    this.#on = false;
    this.#stream = null; this.video.srcObject = null;
    if (wasOn) this.#set('stopped');
    this.#best = this.#still = null;
    for (const c of [this.#thumb, ...this.#buffers]) c.width = 0;
  }

  /** True from start() on, also while the camera is still opening. */
  get active() { return this.#on; }
  get deviceId() { return this.#stream?.getVideoTracks()[0]?.getSettings().deviceId || ''; }

  /** Keeps the picture but reads nothing, for example while a dialog is open. */
  pause() { this.#paused = true; this.#forced = 0; }
  resume() { this.#paused = false; }

  /** Read what is in front now, even if it did not move or was already read. */
  capture() { this.#forced = ++this.#presses; this.#best = this.#still = null; this.#show('reading'); }

  async cameras() { return (await navigator.mediaDevices.enumerateDevices()).filter((x) => x.kind === 'videoinput'); }

  #show(code, message = '') { if (this.#shown !== code + message) { this.#shown = code + message; this.onStatus(code, message); } }
  #set(code, message = '') { this.#steady = [code, message]; this.#show(code, message); }

  #thumbnail() {
    const c = this.#thumb;
    if (c.width !== THUMB_W) { c.width = THUMB_W; c.height = THUMB_H; }
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(this.video, 0, 0, THUMB_W, THUMB_H);
    const p = g.getImageData(0, 0, THUMB_W, THUMB_H).data, grey = new Float32Array(THUMB_W * THUMB_H);
    for (let i = 0; i < grey.length; i++) grey[i] = 0.299 * p[i * 4] + 0.587 * p[i * 4 + 1] + 0.114 * p[i * 4 + 2];
    return grey;
  }

  /** A hand-held document shakes: frames are collected all the time and only the sharpest is sent. */
  #collect(watcher, between) {
    const W = this.video.videoWidth, H = this.video.videoHeight;
    const c = this.#buffers.find((x) => x !== this.#best?.canvas && x !== this.#still?.canvas && !this.#encoding.has(x));
    if (!c || !W || !watcher.thumb) return;
    if (between && diffRatio(this.#thumbnail(), watcher.thumb) > MOTION) return;   // changed since the last tick: unclear which scene this is
    const w = Math.round(W * CENTER), h = Math.round(H * CENTER);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(this.video, (W - w) >> 1, (H - h) >> 1, w, h, 0, 0, w, h);
    const x = { canvas: c, sharp: sharpness(g.getImageData(0, 0, w, h).data, w, h), scene: watcher.scene, thumb: watcher.thumb };
    if (!this.#best || x.sharp > this.#best.sharp) this.#best = x;
    if (!this.#still || this.#still.scene !== x.scene || x.sharp > this.#still.sharp) this.#still = x;
  }

  /** The sharpest collected frame; when the document lies still, only frames taken since it came to rest. */
  async #sharpest(watcher) {
    const x = !watcher.movingSince && this.#still?.scene === watcher.scene ? this.#still : this.#best;
    if (!x) return null;
    const at = now();
    this.#encoding.add(x.canvas);
    this.#best = this.#still = null;
    try {
      const jpeg = await new Promise((r) => { x.canvas.toBlob(r, 'image/jpeg', 0.88); });
      return jpeg && { jpeg, scene: x.scene, thumb: x.thumb, at };
    } finally { this.#encoding.delete(x.canvas); }
  }

  async #scan(run) {
    const watcher = new DocumentWatcher();
    let hidden = false, half = false, blurred = 0;       // blurred: blurred answers in a row
    let racing = 0, sentAt = 0, takenAt = 0;             // frames being read; capture time of the newest frame that was used
    let pending = null, failingSince = 0;                // pending: uncertain read { r, frame, since, reads } waiting for a better frame
    let doubtful = null;                                 // emitted with uncertain fields { key, reads }: a later clean frame confirms it
    let recent = [], pausedAt = 0;
    this.#set('ready');

    this.#timer = setInterval(() => {                    // keeps running while frames are being read
      if (document.hidden) { hidden = true; return; }
      if (!this.video.videoWidth) return;
      if (hidden) { hidden = false; watcher.wake(); }
      if ((half = !half)) watcher.tick(this.#thumbnail(), now());
      if (this.#forced || watcher.scene !== watcher.doneScene) this.#collect(watcher, !half);
      else { this.#best = this.#still = null; blurred = 0; }
    }, TICK / 2);

    const emit = (r, update = false) => {
      this.#set('read');
      recent = recent.filter((x) => now() - x.t < REMEMBER);
      recent.push({ r, t: now() });
      const { scene, ...result } = r;
      try { this.onRead(result, { update }); } catch (e) { console.error(e); }
    };
    const emitted = (r) => recent.some((x) => now() - x.t < REMEMBER && !differentPerson(x.r, r));
    const waiting = (r, frame) => ({ r, frame, since: now(), reads: [r] });

    /** Another frame of a document that was emitted with uncertain fields. -> is it certain now? */
    const confirms = (r) => {
      if (!doubtful || documentKey(r) !== doubtful.key || doubtful.key !== watcher.key) return false;
      doubtful.reads.push(r);
      const merged = mergeReads(doubtful.reads);
      if (merged.uncertain.length) return false;
      doubtful = null;
      emit(merged, true);
      return true;
    };

    const take = (r, frame, forced, reads = [r]) => {
      const key = documentKey(r);
      blurred = 0; takenAt = Math.max(takenAt, frame.at);
      if (forced) { this.#forced = 0; watcher.forget(key); }
      if (confirms(r)) { watcher.read(frame.scene, frame.thumb, key, now(), frame.at); return; }
      if (!watcher.read(frame.scene, frame.thumb, key, now(), frame.at)) { this.#show(...this.#steady); return; }
      emit(r);
      doubtful = r.uncertain.length ? { key, reads } : null;
    };

    /** A frame that lost the race may show a document that nobody has emitted yet. */
    const takeLate = (r) => {
      const key = documentKey(r);
      if (emitted(r) || key === watcher.key || watcher.present.has(key)) return;
      watcher.present.set(key, { seen: 0, gone: now() });
      emit(r);
    };

    const arrived = (r, frame, forced) => {
      const key = documentKey(r);
      if (pending && differentPerson(pending.r, r)) {    // two documents in quick succession: the waiting one goes first
        const x = pending; pending = null;
        take(x.r, x.frame, 0, x.reads);
        watcher.saw(key, frame.at);
        if (this.#paused) { pending = waiting(r, frame); return; }
      }
      const same = pending && documentKey(pending.r) === key ? pending : null;
      if (same) same.reads.push(r);
      if (forced || key === watcher.key || !r.uncertain.length) { pending = null; take(r, frame, forced, same?.reads); return; }
      if (same) {
        Object.assign(same, { r: mergeReads(same.reads), frame });
        if (!same.r.uncertain.length) { pending = null; take(same.r, frame, 0, same.reads); }
      } else if (!pending || r.uncertain.length < pending.r.uncertain.length) pending = { ...waiting(r, frame), since: pending?.since ?? now() };
    };

    const race = async (frame, forced) => {
      racing++;
      let r = null, error = null;
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), forced ? TIMEOUT * 2.5 : TIMEOUT);
      const timeout = new Promise((_, reject) => { abort.signal.addEventListener('abort', () => reject(Object.assign(new Error('The reader does not answer.'), { code: 'timeout' }))); });
      try { r = { ...await Promise.race([this.read(frame.jpeg, { live: !forced, signal: abort.signal }), timeout]), scene: frame.scene }; }
      catch (e) { error = abort.signal.aborted ? Object.assign(new Error('The reader does not answer.'), { code: 'timeout' }) : e; }
      finally { racing--; clearTimeout(timer); }
      if (run !== this.#run) return;
      if (r) watcher.saw(documentKey(r), frame.at);
      if (this.#forced !== forced || document.hidden) return;
      if (this.#paused) {
        if (r && !pending && documentKey(r) !== watcher.key && !emitted(r)) pending = waiting(r, frame);
        return;
      }
      if (error && error.code !== 'not_found' && error.code !== 'not_sharp') {
        this.#forced = 0; failingSince ||= now();
        const short = error.code === 'busy' || error.code === 'timeout';
        watcher.notBefore = now() + (short ? 400 : 3000);
        if (error.code !== 'busy' || forced || now() - failingSince > 2500) this.#set('error', error.message);   // a short queue is not worth a message
        return;
      }
      failingSince = 0;
      if (frame.at < takenAt) { if (forced) this.#forced = 0; if (r && !confirms(r)) takeLate(r); return; }
      if (r) { arrived(r, frame, forced); return; }
      const blurry = error.code === 'not_sharp', verdict = watcher.unread(frame.scene, frame.thumb, now(), blurry, frame.at);
      blurred = blurry ? blurred + 1 : 0;
      if (pending) return;
      if (verdict === 'empty' && !forced) this.#set('ready');
      else if (verdict || forced) { this.#forced = 0; watcher.forgetAll(); this.#set('unreadable'); }   // the page may have cleared the form
    };

    while (run === this.#run) {
      await sleep(TICK / 3);
      if (run !== this.#run) return;
      const t = now();
      if (document.hidden || this.#paused || !watcher.thumb) { pausedAt ||= t; continue; }
      if (pausedAt) { watcher.paused(t - pausedAt); pausedAt = 0; }
      if (pending && t - pending.since > REMEMBER) { pending = null; this.#set('unreadable'); }   // shown during a long pause: must not end up in the next form
      if (pending && t - pending.since >= (pending.r.uncertain.length ? DOUBT_WAIT : 0)) {
        const x = pending; pending = null;
        take(x.r, x.frame, 0, x.reads);
        continue;
      }
      const forced = this.#forced, decision = forced ? 'read' : watcher.decide(t);
      if (decision === 'same' && !pending) this.#show(...this.#steady);
      // One frame at a time is enough while a document that was already read stays in front
      const single = forced || (watcher.key && !watcher.missing) || !watcher.movingSince;
      const gap = !single || !racing ? SEND_EVERY : forced ? Infinity : 400;
      if (decision !== 'read' || racing >= RACERS || t - sentAt < gap) continue;
      if (blurred > (watcher.key ? 3 : 1) && !forced) this.#show('not_sharp'); else if (forced || !watcher.key) this.#show('reading');
      const frame = await this.#sharpest(watcher);
      if (run !== this.#run) return;
      if (!frame) continue;
      sentAt = now();
      race(frame, forced);
    }
  }
}
