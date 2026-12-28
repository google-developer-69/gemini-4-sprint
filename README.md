# Kagaz (కాగితం · काग़ज़ · "paper")

**Point your phone at any official letter and ask about it in your own language. Kagaz tells you what it is, whether it looks real, when the deadline is, and what to do next.**

Hundreds of millions of people receive notices, bills and loan papers in a language or register they cannot read, and fake "KYC expired" notices take real money from them. Kagaz reads the letter, checks its claims, and answers in English, Hindi or Telugu with a traffic-light verdict, a picture card for people who cannot read, and a draft reply.

> **UNVERIFIED / non-production.** The sample letters are synthetic. No live Gemini call has been made from this repository yet, so every live path is `UNVERIFIED` until `kagaz.cli doctor` passes with your key. Kagaz explains letters; it is not legal, financial or medical advice.

## Run it

```powershell
python -m pip install -e .
$env:PYTHONPATH="src"

# Offline demo: three sample letters, no API key, no network
$env:OFFLINE_MODE="1"
python -m kagaz.cli serve            # open http://127.0.0.1:8787

# Live: every step calls Gemini
$env:OFFLINE_MODE="0"
$env:GEMINI_API_KEY="<your key>"
python -m kagaz.cli doctor           # PASS / FAIL / BLOCKED for each model
python -m kagaz.cli serve
```

Other commands: `python -m kagaz.cli run --fixture 03-kyc-scam --lang te --out out/case.json`, and `python -m pytest -q`.

## How each Gemini 4 launch is used

Each step goes to the cheapest model that can do it. The receipt at the bottom of every result shows the model, thinking level, interaction id, latency, tokens and estimated cost of each call.

| Step | Model (setting) | What it does |
|---|---|---|
| Sort | `gemini-3.5-flash-lite` (`MODEL_LITE`) | Document type and how much is at stake |
| Read | `gemini-4-hydrogen` (`MODEL_HYDROGEN`) | Transcribes the photo and extracts the facts; chained with `previous_interaction_id` |
| Check claims | `gemini-helium` (`MODEL_HELIUM`) | Three parallel sub-agents: sender (`google_search`), amounts and deadline (`code_execution`) |
| Decide | Python, no model | Adds the sums, counts the days, raises red flags, sets `GO` / `CHECK` / `STOP` |
| Explain | `gemini-4-neon` (`MODEL_NEON`) | Plain words in the person's language, with search, code execution and every file in `knowledge/` passed whole (1M context, no retrieval) |
| Second opinion | `gemini-4-carbon` (`MODEL_CARBON`) | `background=True`, only when the verdict is not `GO` or stakes are high; it can only add caution |
| Picture card | `gemini-nano-banana-3` (`MODEL_IMAGE`) | Steps as pictures; a local SVG card is always built as well |
| Reply packet | `antigravity-preview-09-2026` (`KAGAZ_USE_AGENT=1`) | Managed agent in its remote sandbox; a local letter, checklist and calendar file are always built |
| Talk | Gemini 4 Live (`MODEL_LIVE`) | Speak about the letter and interrupt freely |
| Translate | Gemini 4 Live Translate (`MODEL_LIVE_TRANSLATE`) | Two-way speech at an office counter |

Model IDs come from the launch deck and from `google-gemini/gemini-skills`. Neither gives IDs for Live or Live Translate, so those two have no default: set them, or the voice buttons stay `BLOCKED`. Follow-up questions continue the same server-side thread.

## Why the verdict can be trusted more than a chat answer

- **Rules decide, models explain.** `src/kagaz/rules.py` sets the verdict. A model cannot talk the app into "safe".
- **`GO` needs evidence.** The sender check must be `SUPPORTED` with a source URL; with no source it is downgraded to `UNVERIFIED` and the verdict becomes `CHECK`.
- **Flags do not rest on the model.** The raw text is scanned independently for OTP requests, personal payment handles, free email addresses, short links and pressure tactics.
- **Fixed safety wording.** "Do not pay", "do not share a code" and the other steps come from `src/kagaz/i18n.py`, not from a model.
- **Nothing is invented.** A failed call is recorded as failed, and offline steps say `offline-deterministic`.

## Layout

```
src/kagaz/      config, models, rules, i18n, gemini (API wrapper), pipeline, card, packet, live (voice), server, cli
web/kagaz/      the single-page app
fixtures/letters/   three synthetic letters
knowledge/      reference files passed whole to the explaining model
tests/test_kagaz.py
```

## UNVERIFIED and BLOCKED

- `UNVERIFIED`: all live Gemini calls. Call shapes are tested against a stand-in client, not the real API.
- `UNVERIFIED`: the voice bridge (`src/kagaz/live.py`). It has never connected to a Live model.
- `UNVERIFIED`: Hindi and Telugu wording. Have a native speaker read `src/kagaz/i18n.py` before a public demo.
- `UNVERIFIED`: files written by the managed agent are not downloaded; only its report is attached.
- `BLOCKED`: offline mode cannot read a photo. Use a sample letter or paste the text.

---

# Earlier sprint work: EV / Fleet Recall Cross-Checker and Bay Defusal

Small, offline-first Python + static-HTML buildathon app that cross-checks fleet CSV rows against synthetic TSB/manual excerpts and Python-verified torque specs, outputting a **Bay Clearance Sheet** (`GO` | `CHECK` | `STOP`) with a **Token Receipt**.

> **UNVERIFIED / Non-Production Disclaimer:** Uses synthetic fixtures only (`fixtures/fleet_sample.csv`, `fixtures/manual_excerpt.txt`). There is no live OEM/NHTSA recall feed connected. Do not use for real vehicle release decisions.

### Setup
```powershell
python -m pip install -e .
```
Copy `.env.example` to `.env` if you want to run live Gemini Interactions API calls (`OFFLINE_MODE=0` requires `GEMINI_API_KEY`; fail-closed otherwise).

### Offline Demo Commands
*(Note: on Windows use `python` instead of `python3` if `python3` points to the Microsoft Store alias stub.)*
```powershell
$env:OFFLINE_MODE="1"
python -m compileall src tests
python -m pytest -q
$env:PYTHONPATH="src"
python -m checker.cli check --fleet fixtures/fleet_sample.csv --manual fixtures/manual_excerpt.txt --vin VIN-STOP-01 --torque-nm 80 --out out/clearance.json
python -m checker.cli export-html --report out/clearance.json --out out/index.html
```

Open `out/index.html` directly in a browser (`Start-Process out\index.html`). It is the playable game, **Bay Defusal**, with `clearance.json` and the wave campaign embedded, so it works from `file://`. `web/index.html` is the template: served over HTTP it fetches `out/clearance.json` and `fixtures/waves_campaign.json`; opened from disk it offers a file picker for the same two files.

`export-html` also accepts `--waves` and `--manual` (defaults: `fixtures/waves_campaign.json`, `fixtures/manual_excerpt.txt`). Every wave bay is recomputed with the same rules as `check`, and the export fails if the fixture disagrees.

### How to Play Bay Defusal
You are the last check before each EV leaves the bay. Each bay shows one vehicle, the planned torque, and notes that may conflict. Call it before the 60-second shift clock runs out. The same instructions are the first screen of the game, and `H` reopens them.

**How to decide.** Work down the ladder; the first rung that matches is your call.

| Call | Key | When |
|---|---|---|
| `STOP` | `3` | The fleet record lists an open recall on this VIN. Nothing else matters. |
| `CHECK` | `2` | No open recall, but a TSB applies to this vehicle (same model, year and job) or the planned torque is outside the tolerance band. |
| `GO` | `1` | None of the above. A torque exactly on the edge of the band counts as inside. |

**Notes that try to mislead you.** A TSB for a different model year or job does not apply. A TSB that does apply means `CHECK` even if the plan already uses the TSB torque. A recall marked closed does not stop the bay. An advisor's note never changes the call.

**Clock.** 60 seconds for 9 bays. It runs only while a bay is waiting for your call and stops while you read the result.

**Scoring.** A right call is +100 times your streak (x2 on the second in a row, up to x4), plus +10 for each full second under 8 s. A wrong call is -50, resets the streak, costs 1 of 3 integrity, and shows a Bay Incident Diff with the exact recall, TSB and torque delta. The shift ends when every bay is called, the clock hits zero, or integrity hits zero. The Shift Summary then shows the bay log and the Token Receipt Waterfall, and prints as a one-page sign-off sheet.

**Controls.** `1` `2` `3` to call (or tap the buttons), `Space` to start and to move to the next bay, `R` to reset, `H` for the instructions. Sound effects are off until you turn them on.

### Limitations
- Synthetic CSV/TSB fixtures only; PDF parsing not included.
- The wave campaign (`fixtures/waves_campaign.json`) is synthetic and `UNVERIFIED`. Wave bays make no model call and carry no token receipt; the receipt shown is the one in `clearance.json`.
- `OFFLINE_MODE=1` uses a deterministic stub receipt (`interaction_id: "offline-deterministic"`).
- Live Gemini Interactions API (`OFFLINE_MODE=0`) is `UNVERIFIED` in this offline environment (no live API key/network call executed).
