import { it } from 'node:test';
import assert from 'node:assert/strict';
import { ShortcutMap, interpret, normalize } from './directCommand.ts';

it('starts empty and learns only after three successful, consistent effects', () => {
  const map = new ShortcutMap();
  const key = normalize('A little closer!');
  assert.equal(map.hit('zoom in'), undefined);
  for (let i = 0; i < 3; i++) {
    assert.equal(map.hit(key), undefined);
    map.observe(key, 'zoom_in');
  }
  assert.equal(map.hit(key), 'zoom_in');
  assert.equal(new ShortcutMap(map.saved()).hit(key), 'zoom_in');
  map.forget(key);
  assert.deepEqual(map.saved(), []);
});

it('never learns clicks, search, reload, delegation or arbitrary output', () => {
  for (const action of ['open', 'search', 'reload', 'delegate', '__proto__']) {
    const map = new ShortcutMap();
    for (let i = 0; i < 4; i++) map.observe('something', action);
    assert.deepEqual(map.saved(), []);
  }
});

it('requires a new streak after disagreement and ignores stale reviews', () => {
  const map = new ShortcutMap();
  for (const a of ['zoom_in', 'zoom_in', 'zoom_out', 'zoom_in']) map.observe('closer', a);
  assert.equal(map.hit('closer'), undefined);
  map.observe('closer', 'zoom_in');
  map.observe('closer', 'zoom_in');
  const old = map.entry('closer');
  assert.equal(map.review('closer', old, 'zoom_out'), true);
  assert.equal(map.hit('closer'), undefined);
  for (let i = 0; i < 3; i++) map.observe('closer', 'zoom_in');
  assert.equal(map.review('closer', old, 'zoom_out'), false);
  assert.equal(map.hit('closer'), 'zoom_in');
});

it('rejects fabricated targets, unsafe URLs, unknown actions and unspoken queries', () => {
  assert.equal(interpret('open maps', { action: 'open', text: 'account' }).kind, 'ignore');
  assert.equal(interpret('search for cats', { action: 'search', text: 'dogs' }).kind, 'ignore');
  assert.equal(
    interpret('search for cats', { action: 'search', text: 'cats', site: 'https://evil.test' }).kind,
    'ignore',
  );
  assert.equal(interpret('go', { action: 'eval' }).kind, 'ignore');
  assert.equal(interpret('buy it', { action: 'zoom_in' }).kind, 'sensitive');
});

it('persists explicit corrections across reloads and preserves them on disagreement', () => {
  const first = new ShortcutMap();
  assert.equal(first.correct('bring it closer', 'zoom_in'), true);
  const next = new ShortcutMap(first.saved());
  assert.equal(next.review('bring it closer', next.entry('bring it closer'), 'ignore'), false);
  assert.equal(next.hit('bring it closer'), 'zoom_in');
  assert.equal(next.correct('pay now', 'zoom_in'), false);
  assert.equal(
    new ShortcutMap([
      ['anything', 'open'],
      ['delete', 'zoom_in'],
    ]).saved().length,
    0,
  );
});

it('evicts incomplete observations before refusing a correction', () => {
  const map = new ShortcutMap();
  for (let i = 0; i < 100; i++) map.observe('phrase ' + i, 'zoom_in');
  assert.equal(map.correct('closer', 'zoom_in'), true);
  assert.equal(map.entries.size, 100);
  assert.equal(map.hit('closer'), 'zoom_in');
});

it('requires spoken evidence for model-selected indices and follow-up clicks', () => {
  assert.equal(interpret('never mind', { action: 'pick', number: 1 }).kind, 'ignore');
  assert.equal(interpret('number two', { action: 'pick', number: 1 }).kind, 'ignore');
  assert.equal(interpret('open maps', { action: 'link', text: 'maps', number: 1 }).kind, 'ignore');
  for (const text of ['cats', 'first aid']) {
    assert.equal(
      interpret('search Google for ' + text, { action: 'search_first', site: 'google', text }).kind,
      'ignore',
    );
  }
});

it('learns both history directions after three successful observations', () => {
  const map = new ShortcutMap();
  for (const action of ['back', 'forward']) {
    const key = 'go ' + action;
    for (let i = 0; i < 3; i++) {
      assert.equal(map.hit(key), undefined);
      map.observe(key, action);
    }
    assert.equal(new ShortcutMap(map.saved()).hit(key), action);
  }
});
