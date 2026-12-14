# AGAPE Environment and Walkthrough 2027

A static web page for the teachers and centre leaders of AGAPE Little Uni, with one Supabase Edge Function behind it.

- **Teachers** complete the 2027 Environment Design Assessment for their own classroom or a colleague's: rate each
  item Not yet, Partly, Consistently or N.A. and note what they saw. The page then asks AI for an analysis: what is
  strong, up to three priority gaps and, for each gap, a few actions with who does it and by when. Teachers edit all
  of it and download a Word report.
- **Leaders** record walkthrough observations a few at a time across a ten-week term, following the term plan of
  focus areas. At any point they ask for leadership strategies from the observations recorded so far (all of them,
  or those between two dates), edit them and download a Word report.

The checklist content (the assessment items, the walkthrough focus areas, the term plan and the tag names) is an
internal document and **is not in this repository**. The page receives it from the function after the password
check. The only content here is a fictional sample of the same shape, `tests/fixtures/content.sample.json`, which
the tests use.

## How it works

No build step and no framework: plain browser JavaScript loaded by `index.html`.

| Part | Files |
|---|---|
| Password gate, routes (`#home`, `#teacher`, `#leader`), calls to the function | `js/app.js` |
| Saved work, progress files, what is sent for analysis | `js/store.js` |
| Teacher view (English and 中文) and its wording | `js/teacher-view.js`, `js/i18n.js` |
| Leader view (English) | `js/leader-view.js` |
| Editor for the next steps and strategies, shared by both views | `js/plan-view.js` |
| Word reports | `js/report-docx.js` (docx library in `vendor/`) |
| Shared page parts and styles | `js/ui-kit.js`, `styles.css` |
| Function: password check, checklist content, input limits, prompt, clean-up of the model's reply | `supabase/functions/unified-assessor/` |
| Turning the private data files into the function's `content.ts` | `tools/make-content.mjs` |

The page sends one request for an analysis. The function builds the prompt from the items that were observed and
the ratings and notes, asks the free Gemini models in turn (the full Flash models first, then the faster Flash-Lite
and Gemma models, then Mistral if a key is set), and returns a summary, strengths and priorities with actions. It
enforces the lengths and counts, removes markdown, drops item ids that were not in the request and keeps "by when"
within 1 to 10 weeks. An analysis usually takes under half a minute, and up to two when the first models are busy. When everything is rated Consistently the AI is not
called.

## Privacy

- The work (details, ratings, notes, observations, the edited plan) is saved in the browser's local storage on
  that device only. A progress file (`.json`) moves it to another device or to a colleague. "Lock" removes the
  password and the checklist from the page; the saved work stays until "Start a new assessment" or "Start a new
  term".
- The checklist content is kept in the page's memory only and is fetched again after each unlock. The password is
  kept in session storage until the tab is closed or the app is locked.
- An analysis request holds the item ids, the ratings, the notes and, where they apply, the level, self or peer,
  and the term week. The centre, class, teacher, partner and leader names and the dates are **not** sent. The end
  to end test checks this on the request and on what the function passes to the AI provider.
- **The notes are free text and are sent to the AI services (Google, then Mistral), which may keep them.** The
  function is set up for free-tier keys. The page says this beside the analyse button and asks users not to name
  children or staff in their notes. To avoid free-tier terms, give the function a paid (billing-enabled) Gemini
  key and check or leave out the Mistral key.
- The function writes the AI providers' error messages to its own log only. It does not log requests.
- The page loads its fonts from Google Fonts.
- Do not put the checklist data, `content.ts`, reports or progress files in this repository. `.gitignore` covers
  the usual names.

## Run it locally

```
cd unified-assessor
python3 -m http.server 8000
```

Open <http://localhost:8000>. Nothing is shown before the password is accepted, so the page needs the deployed
function (the address is `API_URL` in `js/app.js`).

## Tests

Needs Node 24 or later, and a folder with `playwright` (Chromium installed), `jszip` and `@xmldom/xmldom` on
`NODE_PATH`. The function tests import the `.ts` files directly and need `content.ts`; make it from the sample
first. No test calls an AI service or the deployed function.

```
export NODE_PATH=/path/to/testenv/node_modules
node tools/make-content.mjs --sample   # content.ts from the fictional sample
node --test tests/logic.test.mjs       # the function's validation, prompt and clean-up
node --test tests/index.test.mjs       # the function's request handling and provider pool
node --test tests/store.test.cjs       # saved state, progress files, what is sent
node --test tests/report.test.cjs      # the Word reports
node --test tests/ui-teacher.test.cjs  # the teacher view, with the function mocked
node --test tests/ui-leader.test.cjs   # the leader view, with the function mocked
node --test tests/e2e.test.cjs         # both flows against the real function code
```

`tests/e2e.test.cjs` runs the real function handler in Node with a stand-in AI provider that reads the prompt it
is given, and the real page in Chromium talking to that handler. `tests/report.test.cjs` also opens the reports
with python-docx and converts them with LibreOffice (`soffice`); those two steps skip when the tool is not
installed, so check the skipped count.

`make-content.mjs --sample` overwrites `content.ts`. After running the tests, make it again from the real data
before deploying (next section).

## Deploy the function

`supabase/functions/unified-assessor/content.ts` is generated and is not in the repository. Generate it from the
private data folder (the one that holds `eda2027.json`, `walkthrough2027.json` and `labels.json`) before the first
deploy and after every change to the content. The tool checks the shape of the three files and leaves out every
`source` field.

```
node tools/make-content.mjs /path/to/data
npx supabase functions deploy unified-assessor --project-ref hrbhwnscjeokaovoivmn --no-verify-jwt
```

The first line of `content.ts` says what it was made from. Never deploy one made with `--sample`.

Secrets the function reads (set them in the Supabase project; never in code):

| Name | Purpose |
|---|---|
| `MASTER_PASSWORD` | unlocks this tool and the other tools |
| `UNIFIED_ASSESSOR_PASSWORD` | optional; unlocks this tool only |
| `GEMINI_API_KEY` | Google AI key |
| `CLASS_ANALYSER_GEMINI_KEYS` | optional; more Google AI keys, comma-separated |
| `MISTRAL_API_KEY` | optional; last fallback |

The page itself is static: publish the repository with GitHub Pages.
