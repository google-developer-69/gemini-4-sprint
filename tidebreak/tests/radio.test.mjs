// The Gemini radio client: sends only game numbers, and every failure ends as null.
import assert from 'node:assert/strict';
import { createRadio } from '../src/radio.js';
import { difficultyById } from '../src/config.js';

const reply = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const hard = difficultyById('hard');
let calls = [];
const ok = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return reply(200, { text: ' Stay low. ', model: 'm' }); };

{
  const radio = createRadio({ fetchImpl: ok });
  const r = await radio.debrief({ outcome: 'extracted', score: 10 });
  assert.deepEqual(r, { text: 'Stay low.', model: 'm' });
  assert.equal(calls[0].url, 'api/radio');
  assert.equal(calls[0].body.kind, 'debrief');
  assert.equal(radio.available, true);
  console.log('PASS  radio: a debrief returns trimmed text');
}
{
  calls = [];
  const radio = createRadio({ fetchImpl: ok });
  assert.equal(radio.briefing(7, hard), null);
  const a = radio.prepareBriefing({ seed: 7, difficulty: hard, crates: 12 });
  const b = radio.prepareBriefing({ seed: 7, difficulty: hard, crates: 12 });
  assert.equal(a, b);
  assert.equal(radio.briefing(7, hard), null, 'not ready until the reply lands');
  await a;
  assert.equal(radio.briefing(7, hard).text, 'Stay low.');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, { kind: 'briefing', seed: 7, difficulty: 'hard', sentries: hard.sentries, clock: hard.runSeconds, crates: 12, ranged: true, respawns: true });
  console.log('PASS  radio: a briefing is fetched once per island and difficulty');
}
for (const status of [404, 501, 503]) {
  let n = 0;
  const radio = createRadio({ fetchImpl: async () => { n += 1; return reply(status, {}); } });
  assert.equal(await radio.debrief({}), null);
  assert.equal(radio.available, false);
  assert.equal(await radio.debrief({}), null);
  assert.equal(n, 1, 'stops asking a server that has no radio');
}
console.log('PASS  radio: a server without Gemini is asked once, then left alone');
{
  const boom = createRadio({ fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(await boom.debrief({}), null);
  const busy = createRadio({ fetchImpl: async () => reply(429, {}) });
  assert.equal(await busy.debrief({}), null);
  assert.notEqual(busy.available, false);
  const empty = createRadio({ fetchImpl: async () => reply(200, { text: '  ' }) });
  assert.equal(await empty.debrief({}), null);
  const none = createRadio({ fetchImpl: null });
  assert.equal(await none.debrief({}), null);
  console.log('PASS  radio: network errors, rate limits and empty replies all end as null');
}
