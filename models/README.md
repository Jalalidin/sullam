# Local models (optional)

Search works without anything here (a built-in bilingual embedding). For better meaning search,
image search and built-in speech to text, put Transformers.js (ONNX) model folders here, named
after their Hugging Face repo id, for example `models/Xenova/multilingual-e5-small/` or
`models/onnx-community/whisper-small/` (about 260 MB; reads Arabic and English recordings).

Fetch them once on a machine with internet access:

    npm run models:fetch                      # multilingual-e5-small, SigLIP 2 base, Whisper small
    npm run models:fetch -- Xenova/bge-m3     # a specific model

The three default models are pinned in `models.lock.json`: each to one commit, and each file to its size and
SHA-256. The script fetches that commit, not the newest, and refuses a file that does not match, naming it; it
checks files already in `models/` the same way. So two fetches a month apart, or one through a mirror
(`HF_ENDPOINT`), give the same bytes. A model you name that is not pinned is fetched as it is today, and the
script says nothing checks it. `npm run models:fetch -- --pin <repo>` pins a model at its current commit (and
`--pin` alone moves the pinned ones on); review the change to `models.lock.json` like any other.

Then copy the `models` folder to the installation. Sullam never downloads models at run time.
See docs/KNOWLEDGE.md for the supported list.
