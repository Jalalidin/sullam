# Local models (optional)

Search works without anything here (a built-in bilingual embedding). For better meaning search,
image search and built-in speech to text, put Transformers.js (ONNX) model folders here, named
after their Hugging Face repo id, for example `models/Xenova/multilingual-e5-small/` or
`models/onnx-community/whisper-small/` (about 260 MB; reads Arabic and English recordings).

Fetch them once on a machine with internet access:

    npm run models:fetch                      # multilingual-e5-small, SigLIP 2 base, Whisper small
    npm run models:fetch -- Xenova/bge-m3     # a specific model

Then copy the `models` folder to the installation. Sullam never downloads models at run time.
See docs/KNOWLEDGE.md for the supported list.
