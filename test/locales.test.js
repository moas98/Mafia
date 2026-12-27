const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const unquote = (literal) => vm.runInNewContext(literal);
const STRING = String.raw`(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")`;

function load(language) {
  const context = vm.createContext({
    document: { documentElement: {} }, navigator: { language }, localStorage: { getItem: () => null }, Intl
  });
  vm.runInContext(`${read('public/locales/ar.js')}\n${read('public/js/i18n.js')}\nglobalThis.i18n = i18n;`, context);
  return context;
}

const { i18n: ar, LOCALES } = load('ar-SA');
const { i18n: en } = load('en-US');
const missing = (section, keys) => [...new Set(keys)].filter((key) => !(key in LOCALES.ar[section]));

test('every text in index.html has an Arabic translation', () => {
  const body = read('public/index.html').split('<body')[1]
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<span class="material-icons[^>]*>[\s\S]*?<\/span>/g, '');
  const texts = [...body.matchAll(/>([^<]+)</g)].map((m) => m[1]);
  const attributes = [...body.matchAll(/\s(?:aria-label|title|placeholder|data-empty)="([^"]+)"/g)].map((m) => m[1]);
  // Names, addresses, codes and numbers stay as they are
  const same = /^(?:[^A-Za-z]*|EN|English|ABC123|Mohammed Al-Saigh|www\.\S+|@\S+|incompetech\.com)$/;
  const keys = [...texts, ...attributes].map((s) => s.trim().replace(/\s+/g, ' ')).filter((s) => !same.test(s));
  assert.ok(keys.length > 100);
  assert.deepEqual(missing('text', keys), []);
});

test('every text used by the scripts has an Arabic translation', () => {
  const keys = [];
  for (const file of fs.readdirSync(path.join(__dirname, '../public/js')).filter((f) => f !== 'i18n.js')) {
    const code = read(`public/js/${file}`);
    for (const m of code.matchAll(new RegExp(String.raw`\bt\((${STRING})`, 'g'))) keys.push(unquote(m[1]));
    for (const m of code.matchAll(new RegExp(String.raw`\btn\((?:${STRING}),\s*(${STRING})`, 'g'))) keys.push(unquote(m[1]));
  }
  const fields = read('public/js/settings.js').split('const FIELDS')[1].split('\n];')[0];
  for (const m of fields.matchAll(new RegExp(String.raw`(?:label|info|group): (${STRING})|\[${STRING}, (${STRING})\]`, 'g'))) {
    keys.push(unquote(m[1] || m[2]));
  }
  assert.ok(keys.length > 150);
  assert.deepEqual(missing('text', keys), []);
});

test('every message from the servers and the rules is understood', () => {
  const samples = [];
  const fill = (text) => text.replace(/\$\{ROLE_NAMES[^}]*\}/g, 'Doctor').replace(/\$\{[^}]*name[^}]*\}/g, 'Omar').replace(/\$\{[^}]*\}/g, '3');
  const worker = read('src/index.js');
  const node = read('server/socket/socketHandlers.js') + read('server/socket/callHandlers.js') + read('server/game/WinCondition.js');
  for (const m of (worker + node).matchAll(new RegExp(String.raw`(?:message|reason): (${STRING})`, 'g'))) samples.push(unquote(m[1]));
  for (const m of read('public/js/rules.js').matchAll(/(?:errors|warnings|notes)\.push\((['`])(.+?)\1\)/g)) samples.push(fill(m[2]));
  const internal = /^(?:Connected to Mafia server|Failed to (?:create|join) room: |Error checking room: )$/;
  assert.ok(samples.length > 60);
  const untranslated = samples.filter((s) => !internal.test(s) && /[A-Za-z]/.test(ar.server(s).replace(/Omar/g, '')));
  assert.deepEqual(untranslated, []);
});

test('several sentences in one message are translated with names and roles intact', () => {
  const text = ar.server('Day 2. Bob was killed last night. Their role: Doctor.');
  assert.equal(text, 'اليوم 2. قُتل \u2068Bob\u2069 الليلة الماضية. دوره: \u2068الطبيب\u2069.');
  assert.doesNotMatch(ar.server('Tie broken randomly: Sara was voted out. Night falls.').replace('Sara', ''), /[A-Za-z]/);
  assert.equal(ar.server('Something new'), 'Something new');
});

test('counts use the right plural in both languages', () => {
  assert.equal(ar.tn('{n} player', '{n} players', 1), 'لاعب واحد');
  assert.equal(ar.tn('{n} player', '{n} players', 2), 'لاعبان');
  assert.equal(ar.tn('{n} player', '{n} players', 5), '5 لاعبين');
  assert.equal(ar.tn('{n} player', '{n} players', 12), '12 لاعبًا');
  assert.equal(en.tn('{n} player', '{n} players', 1), '1 player');
  assert.equal(en.tn('{n} player', '{n} players', 5), '5 players');
  assert.equal(en.server('Night falls.'), 'Night falls.');
});
