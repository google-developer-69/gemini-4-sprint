// The boat's radio operator, written by Gemini on the server (see server.py).
// Sends only numbers and fixed choices. Every failure resolves to null: the game never waits on it.

const ENDPOINT = 'api/radio';

export function createRadio({ fetchImpl = globalThis.fetch, timeoutMs = 14000 } = {}) {
  const briefings = new Map();
  let available = null; // null = not asked yet

  async function ask(payload) {
    if (typeof fetchImpl !== 'function' || available === false) return null;
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
    try {
      const res = await fetchImpl(ENDPOINT, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload), signal: ctl ? ctl.signal : undefined
      });
      // 404/405/501: a plain file server with no radio. 503: Gemini is not set up. Stop asking.
      if ([404, 405, 501, 503].includes(res.status)) available = false;
      if (!res.ok) return null;
      const data = await res.json();
      const text = data && typeof data.text === 'string' ? data.text.trim() : '';
      if (!text) return null;
      available = true;
      return { text, model: typeof data.model === 'string' ? data.model : '' };
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function briefingKey(seed, difficulty) { return `${seed}:${difficulty.id}`; }

  // Fetched ahead of time on the title screen; read with briefing() when the run starts.
  function prepareBriefing({ seed, difficulty, crates }) {
    const key = briefingKey(seed, difficulty);
    if (briefings.has(key)) return briefings.get(key);
    const pending = ask({
      kind: 'briefing', seed, difficulty: difficulty.id, sentries: difficulty.sentries,
      clock: difficulty.runSeconds, crates, ranged: !!difficulty.ranged, respawns: (difficulty.minAlive || 0) > 0
    }).then((reply) => { briefings.set(key, reply); return reply; });
    briefings.set(key, pending);
    return pending;
  }

  function briefing(seed, difficulty) {
    const hit = briefings.get(briefingKey(seed, difficulty));
    return hit && typeof hit.then !== 'function' ? hit : null;
  }

  function debrief(stats) { return ask({ kind: 'debrief', ...stats }); }

  return { prepareBriefing, briefing, debrief, get available() { return available; } };
}
