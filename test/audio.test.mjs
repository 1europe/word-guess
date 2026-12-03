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
      connect(node) { return node; },
      start(time) { osc.startTime = time; ctx.oscillators.push(osc); },
      stop(time) { osc.stopTime = time; },
    };
    return osc;
  }

  createGain() {
    return { gain: makeParam(), connect() {} };
  }
}

let gameElements = null;
let pendingTimers = null;

function makeElement() {
  const el = {
    dataset: {},
    style: {},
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
  const document = {
    getElementById(id) {
      if (!gameElements[id]) gameElements[id] = makeElement();
      return gameElements[id];
    },
    querySelector() { return makeElement(); },
    createElement() { return makeElement(); },
    addEventListener() {},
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
  return FakeAudioContext.instances.at(-1).oscillators;
}

function setFrequencies(osc) {
  return osc.frequency.calls
    .filter(c => c.method === 'setValueAtTime')
    .map(c => c.value);
}

test('playCorrect plays an ascending ~1s arpeggio of three triangle notes', () => {
  const sandbox = loadGame();
  vm.runInContext('playCorrect()', sandbox);

  const oscs = oscillators();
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
  vm.runInContext('playWrong()', sandbox);

  const oscs = oscillators();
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

test('audio context is created lazily on the first sound and then reused', () => {
  const sandbox = loadGame();
  assert.equal(FakeAudioContext.instances.length, 0);

  vm.runInContext('playWrong()', sandbox);
  assert.equal(FakeAudioContext.instances.length, 1);

  vm.runInContext('playCorrect()', sandbox);
  assert.equal(FakeAudioContext.instances.length, 1);
});

test('a suspended audio context is resumed before playing', () => {
  class SuspendedAudioContext extends FakeAudioContext {
    constructor() {
      super();
      this.state = 'suspended';
    }
  }
  const sandbox = loadGame(SuspendedAudioContext);

  vm.runInContext('playCorrect()', sandbox);
  const audio = FakeAudioContext.instances[0];
  assert.equal(audio.resumeCalls, 1);
  assert.equal(audio.state, 'running');
  assert.ok(oscillators().length > 0);
});

test('a correct guess plays the happy sound', () => {
  const sandbox = loadGame();
  vm.runInContext(
    "word = 'casa'; guessed.clear(); wrongSet.clear(); wrong = 0; finished = false; guess('c');",
    sandbox
  );

  const oscs = oscillators();
  assert.equal(oscs.length, 3);
  assert.deepEqual(oscs.map(setFrequencies), [[523.25], [659.25], [783.99]]);
});

test('a wrong guess plays the low dud', () => {
  const sandbox = loadGame();
  vm.runInContext(
    "word = 'casa'; guessed.clear(); wrongSet.clear(); wrong = 0; finished = false; guess('x');",
    sandbox
  );

  const oscs = oscillators();
  assert.equal(oscs.length, 1);
  assert.equal(oscs[0].type, 'sawtooth');
  assert.deepEqual(setFrequencies(oscs[0]), [160]);
});

test('guessing after the round ends plays no sound', () => {
  const sandbox = loadGame();
  vm.runInContext(
    "word = 'casa'; guessed.clear(); wrongSet.clear(); wrong = 0; finished = true; guess('c');",
    sandbox
  );

  assert.equal(FakeAudioContext.instances.length, 0);
});

test('the splash cycles three scenes in succession and ends after five seconds', () => {
  loadGame();
  const splash = gameElements.splash;
  const s1 = gameElements.splashScene1;
  const s2 = gameElements.splashScene2;
  const s3 = gameElements.splashScene3;
  assert.ok(splash && s1 && s2 && s3, 'splash and its three scenes should exist');

  assert.equal(s1.classList.contains('show'), true);
  assert.equal(s2.classList.contains('show'), false);
  assert.equal(s3.classList.contains('show'), false);

  const scene2Timer = pendingTimers.find(t => t.ms === 1667);
  const scene3Timer = pendingTimers.find(t => t.ms === 3334);
  const endTimer = pendingTimers.find(t => t.ms === 5000);
  assert.ok(scene2Timer && scene3Timer && endTimer, 'scene and end timers should be scheduled');

  scene2Timer.fn();
  assert.equal(s1.classList.contains('show'), false);
  assert.equal(s2.classList.contains('show'), true);

  scene3Timer.fn();
  assert.equal(s2.classList.contains('show'), false);
  assert.equal(s3.classList.contains('show'), true);

  endTimer.fn();
  assert.equal(splash.classList.contains('hide'), true);

  const cleanup = pendingTimers.find(t => t.ms === 700);
  assert.ok(cleanup, 'the splash should be removed after the fade-out');
  cleanup.fn();
  assert.equal(splash.removed, true);
});

test('the loading bar fills continuously over the five seconds', () => {
  loadGame();
  const fill = gameElements.splashFill;
  assert.ok(fill, 'loading bar fill should exist');
  assert.equal(fill.style.width, undefined, 'bar should start empty');

  const fillTimer = pendingTimers.find(t => t.ms === 30);
  assert.ok(fillTimer, 'bar animation should start shortly after load');
  fillTimer.fn();
  assert.equal(fill.style.width, '100%');
  assert.ok(fill.style.transition.includes('5000ms'), 'bar should fill over the full 5 seconds');
});

test('clicking the splash skips it immediately', () => {
  loadGame();
  const splash = gameElements.splash;

  splash.listeners.click[0]();
  assert.equal(splash.classList.contains('hide'), true);

  splash.listeners.click[0]();
  assert.equal(splash.classList.added.filter(c => c === 'hide').length, 1, 'dismiss is idempotent');
});

test('the splash shows three GTA-style Córdoba poster scenes', () => {
  const html = readFileSync(path.join(root, 'index.html'), 'utf8');
  const splash = html.split('<div id="splash">')[1].split('<div class="card">')[0];

  assert.ok(splash.includes('CÓRDOBA'));
  assert.equal((splash.match(/<figure class="scene/g) || []).length, 3);
  assert.ok(splash.includes('splash-bar'), 'a loading bar should be present');
  assert.equal((splash.match(/<svg /g) || []).length, 3);
  assert.ok(splash.includes('Catedral de Córdoba'));
  assert.ok(splash.includes('Sierras de Córdoba'));
  assert.ok(splash.includes('Mate criollo'));
});
