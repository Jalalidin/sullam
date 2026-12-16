# Knowledge (the Library)

The Library is the organisation's own documents, indexed on its own machine for keyword and
meaning search in English and Arabic. Search, citations, the agent and ⌘K all apply the same
access rule: nobody sees a passage from a document they may not open.

Code: `server/kb/*` (server) and `web/pages/library/*` (screens at `#/library` and
`#/library/doc/:id`). Tables come from migration `030_kb`.

## What exists

- **Ingest** (`ingest.ts`): Markdown, text, PDF (unpdf, page numbers kept), Word (mammoth), CSV
  (row groups that repeat the header; month cells also get their English and Arabic names), WebVTT
  (cues grouped into passages with timestamps and speakers), images (caption, alt text, tags and
  any text recognised in them), scanned PDF pages (text recognition) and audio or video (speech to
  text, kept as timed passages). Passages carry locators such as `§4.2`, `page 3 · OCR`,
  `00:12:31` or `rows 1–3`, so a citation opens the exact place.
- **Documents**: collection, classification, ACL (`role:`, `group:`, `user:` or `*`), language,
  version, `validFrom`/`validTo`, owner and desk. Versions of one document form a family. A newer
  version supersedes the older one: the older version stays readable but is left out of search,
  unless the "as of" date falls within its validity. English and Arabic editions of the same
  version are linked as a pair.
- **Seeding**: `seed(pack)` reads `packs/<pack>/library/manifest.yaml` (files, collections,
  `synonyms`, `gaps`). Uploads are stored under `<dataDir>/files/library/` and indexed straight
  away, with a Ledger entry that includes the file's SHA-256.
- **Gaps**: questions the agent (`recordGap`) or a person could not answer. The same question
  from the same desk raises a count. Desk owners, section heads and admins close a gap, usually
  by adding the missing document.

## Search

`search()` in `search.ts`, used by the REST API, the agent tools and ⌘K:

1. **Access first.** Only documents the user may see (`canSee` plus the ACL) that are valid on
   the as-of date (default today) are considered. Collection, desk and kind filters apply here
   too.
2. **Keywords.** SQLite FTS5 (BM25, column weights title 0.6, heading 1.8, body 1.0) over text
   normalised by `text.ts`:
   - Arabic: tashkeel and tatweel removed; alef forms, yaa/alef maqsura and taa marbuta unified;
     Arabic-Indic digits converted; a light stemmer plus a small same-root table (ترخيص,
     تراخيص → رخص).
   - English: lower case, accents folded, a light stemmer.
3. **Meaning.** Cosine similarity over passage vectors.
   - Built in: a deterministic 384-dimension feature-hashing embedding (words, word pairs,
     character 3/4-grams; IDF-weighted queries). It always works offline and is the same on every
     machine.
   - A small bilingual lexicon (`lexicon.ts`, extendable from the pack) links related words
     ("elderly" ↔ "senior" ↔ كبار السن) for the built-in embedding only. It also links a few
     contract words (indemnity ↔ تعويض, clause ↔ بند, schedule ↔ ملحق). A lawyer should check
     those Arabic words before treating them as final.
4. **Fusion.** Weighted reciprocal rank fusion with K = 60. With the built-in embedding the
   meaning list counts 0.6; with a real model it counts 1. Scores are scaled so a passage that
   is first in both lists scores 1.
   - At most 3 passages per document on the Library screen (the agent's search differs: see
     Agent tools below).
   - "How many" questions (كم, عدد) give table rows a small lift, shown in the "why" popover.
5. **Why this result.** Each hit reports its BM25 score and rank, vector score and rank, fused
   rank, the words matched and coverage. Coverage is the IDF-weighted share of the question
   found in the passage.
   - Below 0.5 coverage, and without a strong meaning match, a passage does not answer the
     question. The agent then says so and logs a gap; the Library shows "Nothing here answers
     this well".

Image search (`searchImages`) runs the same pipeline over captions and tags. When a SigLIP model
is installed, it also fuses in an image-embedding ranking.

## Reading scans and recordings

Code: `reading.ts` (settings and what is installed), `ocr.ts`, `transcribe.ts`, `modelHost.ts` and
`modelChild.ts` (the helper process), screen `web/pages/admin/Reading.tsx`.

- **When.** Files are read once, when they are added to the Library or attached to a chat, and the
  result is stored with the document (`meta.ocr`, `meta.speech`): engine, how it ran (`builtin` or
  `model`), pages read, confidence, low-confidence pages, pages not read, time taken.
- **Scans.** A PDF page with almost no text of its own is rendered and recognised, and so is a
  page where one image covers most of the page and only a line or two of real text sits on top
  (a footer, a stamped reference number); that line is kept beside what was recognised, and the
  page is listed in `meta.ocr.stamped`. Pages that have text are used as they are, so a mixed PDF
  only pays for its scanned pages. Photos of
  documents and screenshots go through the same engine. Pages below 60% confidence are flagged. At most `maxPages` pages per document
  (default 30) are recognised; the rest are listed as not read.
- **Figures in scans** (`figures.ts`). Tesseract's Arabic model reads Arabic words well and
  Arabic-Indic digits badly, at a page confidence that looks fine. A figure is marked
  `[unsure: …]` in the text when its word scored under 80, when it mixes Latin and Arabic-Indic
  digits, or when it is a short Latin word scored under 70 in an Arabic line. They are listed in
  `meta.ocr.unsure` (with the page and the line, at most 40) and `meta.ocr.unsureCount`, shown on
  the document page, and the model is told to say a figure is unsure when it uses one.
- **Arabic text layers** (`pdftext.ts`). A PDF page with Arabic on it is repaired as it is read:
  words whose lam-alef glyph came back with its letters swapped are put back from the page's
  drawing operations; Arabic presentation forms become letters; and a page that is mostly Arabic
  has its lines rebuilt from the position of each piece of text, right to left, with spaces where
  the PDF only moves the pen. Pages without Arabic are read exactly as pdf.js joins them.
  `npm run test:reading` reads the Arabic fixtures in `scripts/fixtures` and prints the error rates.
- **Spreadsheets** (`formats.ts`, `parseXlsx` in `ingest.ts`). Up to 20,000 rows of a sheet and 50,000
  of a workbook are read (a later sheet still gets its first 1,000), and every sheet is read to its end
  to count its rows: a longer one says "25001 rows; only the first 19999 were read" in its first
  passage, on the attachment chip and on the document page, and the model is told to say an answer
  covers only those. Hidden sheets are named, not read. A formula is shown after its value
  (`20 [=B2*C2]`, once for a filled-down column), and one the file holds no value for (openpyxl,
  pandas and many exports save none) as `[=B3+B4, not worked out in the file]`; formulas are left out
  of the embedded text. A header of two rows, groups over sub-headers, gives joined names ("Q1
  Actual"). A number format with a currency or unit in quotes ("AED" #,##0.00) is a number, not a
  date; times read as times. Imports and the chat's table preview read values only.
  `npm run test:sheets` runs `scripts/sheet-reading-check.mts`.
- **Recordings.** MP3, WAV, M4A, AAC, OGG, Opus, FLAC, WMA, AMR, MP4, MOV, WebM, MKV, AVI, WMV and
  3GP. ffmpeg turns them into 16 kHz mono audio, read ten minutes at a time so memory stays flat
  however long the recording is; one recording is transcribed at a time. The timed passages are
  stored as WebVTT, so playback and citations work by time. At most `maxMinutes` (default 60).
- **Engines.** Built in: Tesseract (`tesseract.js`, LSTM, language files from
  `modelsDir/tesseract/*.traineddata.gz` or the bundled Arabic and English packages, never the
  internet) and Whisper through Transformers.js in a helper process (it picks large-v3 turbo, then
  small, then base, whichever folder exists; `SULLAM_SPEECH_MODEL` pins one). Through the router:
  the `vision` purpose for scans, the `transcribe` purpose for recordings. The router never sends
  a file above the model's data class.
- **Marking.** Recognised text is labelled "machine-read" with the engine and its confidence in the
  document view, in previews and next to every citation.
- **Settings.** `GET/PUT /api/library/reading` and Admin → Reading files: engine per job (built in,
  a model or off), OCR languages in order, the model alias, page and minute limits. `POST
  /api/library/reading/try` reads a sample file without saving it. Changes and tries are ledgered
  (`library.reading.*`). `SULLAM_OCR=off` or `SULLAM_SPEECH=off` (`reading.ocr: off`,
  `reading.speech: off` in the config file) switch an engine off regardless.
- **Limits.** Office files are refused before unpacking if they declare or turn out to hold more
  than 10,000 parts or 300 MB, or more than 64 MB of the text a reader holds whole (an Excel sheet
  does not count: it is read a row at a time, never held whole). A Word file with more than 2 MB of text is read
  paragraph by paragraph rather than by the converter, and a picture in it is kept as its
  description. PDF images above 40 megapixels are skipped. Big PDFs are read one
  page at a time.

## Optional local models (never downloaded)

Put a Transformers.js (ONNX) model folder under `config.modelsDir/<Hugging Face repo id>`.

- On start, the first folder found is loaded with remote loading switched off.
- Every passage is then re-embedded in the background, and search switches over once that is
  done.
- If no folder is found, or loading fails, the built-in embedding is used and nothing else
  happens.
- To pin one model, set `SULLAM_EMBED_MODEL=<repo id>` (`embedModel: <repo id>` in the config file).

| Use | Folder (`modelsDir/…`) | Notes |
| --- | --- | --- |
| Text, best quality | `Xenova/bge-m3` | Multilingual with strong Arabic, 1024-d, long passages |
| Text, small | `Xenova/multilingual-e5-small` / `-base` | 384/768-d, uses `query:` / `passage:` prefixes |
| Text, newest | `onnx-community/embeddinggemma-300m-ONNX` | 768-d (Matryoshka), task prefixes built in |
| Images | `onnx-community/siglip2-base-patch16-224-ONNX` | Text→image search across languages |
| Speech | `onnx-community/whisper-small` (fetched by default), `-base`, `whisper-large-v3-turbo` | Built-in speech to text; large-v3 turbo is best but needs more memory |
| Text recognition | `tesseract/<lang>.traineddata.gz` | Extra Tesseract languages; Arabic and English are bundled |

## API (`/api/library`, signed-in users)

| Method and path | Purpose |
| --- | --- |
| `GET /collections` | Collections with counts, totals, index status, suggestions, permissions |
| `GET /documents?collection=&kind=&lang=&desk=&status=&q=` | Documents the user may see |
| `GET /documents/:id` | Passages, versions, superseded-by and language pair, plus "who can see this" (rules, named people, and who is kept out and why) |
| `POST /search` `{q, mode, collection, asOf, images, k}` | Hybrid, keyword or meaning results with snippets and why-data; `answered` says if anything covers the question |
| `POST /upload` (multipart) | Fields: `file`, `title`, `title_ar`, `collection`, `classification`, `acl`, `lang`, `validFrom`, `validTo`, `version`, `supersedes`, `caption`, `tags`, `desk`. Nobody can file above their own clearance |
| `GET /principals` | Groups, roles and people for the access picker |
| `GET /gaps?status=open\|resolved\|all`, `POST /gaps`, `POST /gaps/:id/resolve` | Unanswered questions |
| `GET /file/:id` | The original file or image (access checked; 404 when hidden) |

## Agent tools and ⌘K

- `search_knowledge {query, k?, collection?, as_of?}`: finds passages and cites each one, with a
  link to `#/library/doc/<id>?chunk=<chunkId>`. It also records the most sensitive classification
  it touched. If nothing covers the question, it returns nothing and logs a gap.
  - The model gets each passage whole, up to 1,600 characters (less each when more are shown, 12,000
    in all). Of a longer passage it gets the part around the matching words, cut at a sentence or row
    end, and a note naming the `read_source` call for the rest. The citation snippet is that part too.
  - Places: `k` passages (default 6, at most 12), at most 2 from one document while other documents
    also match, then more from a document that has them. The Library screen keeps 3 per document,
    because there a person scans a list of documents.
  - The result says how many matching passages were not shown, and how many more passages of a shown
    document match fewer of the question's words.
- `read_source {doc_id, section?}`: reads a whole document, a section (`4.2`, `§4.2`) or a
  moment (`00:12:31`), with citations.
- `search_images {query}`: finds images by caption, tags or picture.
- The ⌘K provider `documents` searches the same index and opens the cited passage.

## Growing it later

- **Vector database.** Vectors live in `kb_vectors (chunk_n, model, vec)`, and one loop in
  `search()` scores them.
  - To move to pgvector, Qdrant or LanceDB, write vectors there at ingest (`ingest()` and
    `embedMissing()`) and replace that loop with a k-NN query filtered by the allowed document
    ids.
  - Keep the access filter **before** ranking.
  - FTS5 can likewise be swapped for Postgres full-text or OpenSearch behind the same fusion.
- **Better Arabic speech.** Point the `transcribe` purpose at an Arabic-tuned model on the
  client's GPU (Jais-ASR or Qwen3-ASR through vLLM). Speaker names are not detected yet; a
  diarisation step could write `<v Speaker>` tags into the same WebVTT.
  - Text-to-speech (reading an answer aloud) belongs in the chat client, not the Library.
- **Better Arabic scans.** For handwriting or poor scans, use the `vision` purpose with a model
  cleared for the document's class (see `RESEARCH_NOTES.md` §9).
- **Background reading.** Long recordings are transcribed while they upload. A queue would let the
  upload return at once and fill the transcript in later.
