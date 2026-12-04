import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeParam() {
  return {
    calls: [],
    setValueAtTime(value, time) {
      this.calls.push({ method: 'setValueAtTime', value, time });
    },
    exponentialRampToValueAtTime(value, time) {
      this.calls.push({ method: 'exponentialRamp', value, time });
    },
  };
}

class FakeAudioContext {
  static instances = [];

  constructor() {
    FakeAudioContext.instances.push(this);
    this.currentTime = 0;
    this.state = 'running';
    this.resumeCalls = 0;
    this.oscillators = [];
    this.gains = [];
    this.destination = {};
  }

  resume() {
    this.resumeCalls++;
    this.state = 'running';
  }

  createOscillator() {
    const ctx = this;
    const osc = {
      type: '',
      frequency: makeParam(),
      startTime: null,
      stopTime: null,
      connects: [],
      connect(node) { osc.connects.push(node); return node; },
      start(time) { osc.startTime = time; ctx.oscillators.push(osc); },
      stop(time) { osc.stopTime = time; },
    };
    return osc;
  }

  createGain() {
    const g = { gain: makeParam(), connects: [], connect(t) { g.connects.push(t); } };
    this.gains.push(g);
    return g;
  }
}

let gameElements = null;
let pendingTimers = null;
let docListeners = null;

function makeElement() {
  const el = {
    dataset: {},
    style: {},
    src: '',
    textContent: '',
    className: '',
    innerHTML: '',
    disabled: false,
    children: [],
    listeners: {},
    removed: false,
    appendChild(child) { el.children.push(child); },
    addEventListener(type, fn) { (el.listeners[type] ||= []).push(fn); },
    remove() { el.removed = true; },
    classList: {
      added: [],
      add(c) { el.classList.added.push(c); },
      remove(c) { el.classList.added = el.classList.added.filter(x => x !== c); },
      contains(c) { return el.classList.added.includes(c); },
    },
  };
  return el;
}

function loadGame(AudioContext = FakeAudioContext) {
  FakeAudioContext.instances = [];
  gameElements = {};
  pendingTimers = [];
  docListeners = {};
  const document = {
    getElementById(id) {
      if (!gameElements[id]) gameElements[id] = makeElement();
      return gameElements[id];
    },
    querySelector() { return makeElement(); },
    createElement() { return makeElement(); },
    addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
  };
  const sandbox = vm.createContext({
    document,
    window: { AudioContext },
    console,
    setTimeout(fn, ms) { pendingTimers.push({ fn, ms }); return pendingTimers.length; },
    clearTimeout() {},
  });
  const html = readFileSync(path.join(root, 'index.html'), 'utf8');
  const js = html.split('<script>')[1].split('</' + 'script>')[0];
  vm.runInContext(js, sandbox);
  return sandbox;
}

function oscillators() {
  const audio = FakeAudioContext.instances.at(-1);
  return audio ? audio.oscillators : [];
}

function setFrequencies(osc) {
  return osc.frequency.calls
    .filter(c => c.method === 'setValueAtTime')
    .map(c => c.value);
}

test('playCorrect plays an ascending ~1s arpeggio of three triangle notes', () => {
  const sandbox = loadGame();
  const before = oscillators().length;
  vm.runInContext('playCorrect()', sandbox);

  const oscs = oscillators().slice(before);
  assert.equal(oscs.length, 3);

  const freqs = oscs.map(setFrequencies);
  assert.deepEqual(freqs, [[523.25], [659.25], [783.99]]);
  assert.deepEqual(freqs, [...freqs].sort((a, b) => a[0] - b[0]), 'notes should ascend');

  for (const osc of oscs) {
    assert.equal(osc.type, 'triangle');
    assert.equal(osc.frequency.calls.filter(c => c.method === 'exponentialRamp').length, 0, 'only the dud slides in pitch');
  }
  const startTimes = oscs.map(o => o.startTime);
  assert.deepEqual(startTimes, [...startTimes].sort((a, b) => a - b), 'notes should play in sequence');
  assert.equal(startTimes[0], 0);

  const total = Math.max(...oscs.map(o => o.stopTime));
  assert.ok(total > 0.9 && total < 1.2, `expected ~1s of sound, got ${total}s`);
});

test('playWrong plays a single ~1s low sawtooth dud sliding down an octave', () => {
  const sandbox = loadGame();
  const before = oscillators().length;
  vm.runInContext('playWrong()', sandbox);

  const oscs = oscillators().slice(before);
  assert.equal(oscs.length, 1);

  const osc = oscs[0];
  assert.equal(osc.type, 'sawtooth');
  assert.deepEqual(setFrequencies(osc), [160]);

  const ramp = osc.frequency.calls.find(c => c.method === 'exponentialRamp');
  assert.ok(ramp, 'dud should slide down in frequency');
  assert.equal(ramp.value, 80);
  assert.equal(ramp.time, 1);

  assert.equal(osc.stopTime, 1);
  const fade = osc.stopTime;
  assert.ok(fade > 0.9 && fade < 1.1, `expected ~1s dud, got ${fade}s`);
});

test('the audio context is created by the tango on link click and then reused', () => {
  const sandbox = loadGame();
  assert.equal(FakeAudioContext.instances.length, 0, 'no audio before the link is clicked');

  gameElements.splashStart.listeners.click[0]();
  assert.equal(FakeAudioContext.instances.length, 1);

  vm.runInContext('playWrong()', sandbox);
  vm.runInContext('playCorrect()', sandbox);
  assert.equal(FakeAudioContext.instances.length, 1);
});

test('a suspended audio context is woken by the first user gesture', () => {
  class SuspendedAudioContext extends FakeAudioContext {
    constructor() {
      super();
      this.state = 'suspended';
    }
  }
  loadGame(SuspendedAudioContext);
  assert.equal(FakeAudioContext.instances.length, 0);

  gameElements.splashStart.listeners.click[0]();
  const audio = FakeAudioContext.instances[0];
  assert.ok(oscillators().length > 100, 'tango notes should be scheduled on click');
  assert.equal(audio.resumeCalls, 0);
  assert.equal(audio.state, 'suspended');

  docListeners.pointerdown[0]();
  assert.equal(audio.resumeCalls, 1);
  assert.equal(audio.state, 'running');
});

test('the tango piano tune starts on link click and is scheduled for twelve seconds', () => {
  loadGame();
  gameElements.splashStart.listeners.click[0]();

  const oscs = FakeAudioContext.instances[0].oscillators;
  assert.ok(oscs.length > 100, `expected a full arrangement, got ${oscs.length} notes`);

  const total = Math.max(...oscs.map(o => o.stopTime));
  assert.ok(total > 11.5 && total < 12.5, `tune should last ~12s, got ${total}s`);

  const melodyA4 = oscs.find(o => Math.abs(setFrequencies(o)[0] - 440) < 0.5);
  assert.ok(melodyA4, 'melody should include A4 (440 Hz)');
  assert.equal(melodyA4.type, 'triangle', 'melody should use the piano-ish voice');
});

test('a correct guess plays the happy sound', () => {
  const sandbox = loadGame();
  const before = oscillators().length;
  vm.runInContext(
    "word = 'casa'; guessed.clear(); wrongSet.clear(); wrong = 0; finished = false; guess('c');",
    sandbox
  );

  const oscs = oscillators().slice(before);
  assert.equal(oscs.length, 3);
  assert.deepEqual(oscs.map(setFrequencies), [[523.25], [659.25], [783.99]]);
});

test('a wrong guess plays the low dud', () => {
  const sandbox = loadGame();
  const before = oscillators().length;
  vm.runInContext(
    "word = 'casa'; guessed.clear(); wrongSet.clear(); wrong = 0; finished = false; guess('x');",
    sandbox
  );

  const oscs = oscillators().slice(before);
  assert.equal(oscs.length, 1);
  assert.equal(oscs[0].type, 'sawtooth');
  assert.deepEqual(setFrequencies(oscs[0]), [160]);
});

test('tango notes route through the music bus, guess sounds never do', () => {
  const sandbox = loadGame();
  gameElements.splashStart.listeners.click[0]();

  const audio = FakeAudioContext.instances[0];
  const musicBus = audio.gains.find(g => g.gain.calls.length === 0);
  assert.ok(musicBus, 'the tango should route through its own gain bus');

  const tangoOsc = audio.oscillators[0];
  assert.equal(tangoOsc.connects[0].connects[0], musicBus, 'tango notes should use the music bus');

  const before = oscillators().length;
  vm.runInContext('playCorrect()', sandbox);
  const guessOscs = oscillators().slice(before);
  for (const osc of guessOscs) {
    assert.equal(osc.connects[0].connects[0], audio.destination, 'guess sounds must bypass the music bus');
  }
});

test('guess sounds stay audible after the splash fades the tango', () => {
  const sandbox = loadGame();
  gameElements.splashStart.listeners.click[0]();
  pendingTimers.find(t => t.ms === 8000).fn();

  const before = oscillators().length;
  vm.runInContext('playCorrect()', sandbox);
  const oscs = oscillators().slice(before);
  assert.equal(oscs.length, 3);

  const audio = FakeAudioContext.instances[0];
  const fadedBus = audio.gains.find(g => g.gain.calls.some(c => c.value === 0.0001));
  assert.ok(fadedBus, 'the music bus should be faded out');
  for (const osc of oscs) {
    assert.notEqual(osc.connects[0].connects[0], fadedBus, 'guess sounds must not run through the faded bus');
    assert.equal(osc.connects[0].connects[0], audio.destination);
  }

  const beforeWrong = oscillators().length;
  vm.runInContext('playWrong()', sandbox);
  const dud = oscillators().slice(beforeWrong);
  assert.equal(dud.length, 1);
  assert.equal(dud[0].connects[0].connects[0], audio.destination);
});

test('guessing after the round ends plays no sound', () => {
  const sandbox = loadGame();
  const before = oscillators().length;
  vm.runInContext(
    "word = 'casa'; guessed.clear(); wrongSet.clear(); wrong = 0; finished = true; guess('c');",
    sandbox
  );

  assert.equal(oscillators().length, before);
});

test('the splash waits on scene 1 until the play link is clicked', () => {
  loadGame();
  const splash = gameElements.splash;
  const s1 = gameElements.splashScene1;
  const s2 = gameElements.splashScene2;
  const s3 = gameElements.splashScene3;
  const start = gameElements.splashStart;
  assert.ok(splash && s1 && s2 && s3 && start, 'splash, scenes and play link should exist');

  assert.equal(s1.classList.contains('show'), true, 'scene 1 shows first');
  assert.equal(s2.classList.contains('show'), false);
  assert.equal(start.classList.contains('hidden'), false, 'the play link should be visible');
  assert.equal(pendingTimers.length, 0, 'nothing should advance until the link is clicked');

  start.listeners.click[0]();
  assert.equal(s1.classList.contains('show'), false, 'scene 1 ends on click');
  assert.equal(s2.classList.contains('show'), true, 'scene 2 follows immediately');
  assert.equal(start.classList.contains('hidden'), true, 'the play link hides after the click');

  start.listeners.click[0]();
  assert.equal(pendingTimers.filter(t => t.ms === 4000).length, 1, 'double click must not duplicate the sequence');

  pendingTimers.find(t => t.ms === 4000).fn();
  assert.equal(s2.classList.contains('show'), false);
  assert.equal(s3.classList.contains('show'), true, 'scene 3 lasts four seconds');

  pendingTimers.find(t => t.ms === 8000).fn();
  assert.equal(splash.classList.contains('hide'), true, 'the splash ends after scenes 2 and 3');

  const cleanup = pendingTimers.find(t => t.ms === 700);
  assert.ok(cleanup, 'the splash should be removed after the fade-out');
  cleanup.fn();
  assert.equal(splash.removed, true);
});

test('the loading bar fills during the eight seconds after the link is clicked', () => {
  loadGame();
  const fill = gameElements.splashFill;
  assert.ok(fill, 'loading bar fill should exist');
  assert.equal(fill.style.width, undefined, 'bar should start empty');

  gameElements.splashStart.listeners.click[0]();
  const fillTimer = pendingTimers.find(t => t.ms === 30);
  assert.ok(fillTimer, 'bar animation should start after the click');
  fillTimer.fn();
  assert.equal(fill.style.width, '100%');
  assert.ok(fill.style.transition.includes('8000ms'), 'bar should fill over the remaining 8 seconds');
});

test('dismissing the splash fades the tango out and the splash itself is not clickable', () => {
  loadGame();
  const splash = gameElements.splash;
  assert.equal(splash.listeners.click, undefined, 'clicking the splash must not skip it');

  gameElements.splashStart.listeners.click[0]();
  const musicBus = FakeAudioContext.instances[0].gains.find(g => g.gain.calls.length === 0);
  assert.ok(musicBus, 'the tango should route through its own gain bus');

  pendingTimers.find(t => t.ms === 8000).fn();
  assert.equal(musicBus.gain.calls[0].value, 0.0001, 'music should fade out when the splash ends');
});

test('the La Docta team photo appears on the game-over screen after five seconds', () => {
  const sandbox = loadGame();
  vm.runInContext('endGame()', sandbox);

  const team = gameElements.team;
  const photo = gameElements.teamPhoto;
  assert.ok(team && photo, 'the team figure and photo should exist');
  assert.equal(photo.src, '', 'the photo should not load before five seconds');
  assert.equal(team.classList.contains('show'), false);

  const timer = pendingTimers.find(t => t.ms === 5000);
  assert.ok(timer, 'a 5-second timer should be scheduled on game over');

  timer.fn();
  assert.equal(photo.src, 'team.jpg');

  photo.listeners.load[0]();
  assert.equal(team.classList.contains('show'), true, 'a loaded photo should fade in');

  photo.listeners.error[0]();
  assert.equal(team.classList.contains('show'), false, 'a missing photo should stay hidden');
});

test('the splash shows three GTA-style Córdoba poster scenes', () => {
  const html = readFileSync(path.join(root, 'index.html'), 'utf8');
  const splash = html.split('<div id="splash">')[1].split('<div class="card">')[0];

  assert.ok(splash.includes('CÓRDOBA'));
  assert.equal((splash.match(/<figure class="scene/g) || []).length, 3);
  assert.ok(splash.includes('splash-bar'), 'a loading bar should be present');
  assert.ok(splash.includes('Haz clic aquí para jugar'), 'the play link should be shown');
  assert.ok(splash.includes('id="splashStart"'), 'the play link should be wired up');
  assert.equal((splash.match(/<svg /g) || []).length, 3);
  assert.ok(splash.includes('Catedral de Córdoba'));
  assert.ok(splash.includes('Sierras de Córdoba'));
  assert.ok(splash.includes('Mate criollo'));
});
