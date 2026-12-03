#!/bin/sh
# Downloads the open-source voice models the spike measures, into models/voice/ (git-ignored), one
# new folder per model. About 820 MB. Each archive is listed before it is unpacked, and anything
# that would land outside its own folder stops the script.
#   sh scripts/spike/voice/fetch.sh
set -eu
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
DEST="$ROOT/models/voice"
TMP="$DEST/.downloads"
mkdir -p "$TMP"
GH=https://github.com/k2-fsa/sherpa-onnx/releases/download
HF=https://huggingface.co

get() { # url file
  if [ -s "$TMP/$2" ]; then echo "have $2"; return; fi
  echo "downloading $2"
  curl -fL --retry 3 --retry-delay 2 -o "$TMP/$2.part" "$1"
  mv "$TMP/$2.part" "$TMP/$2"
}
unpack() { # archive folder
  if [ -d "$DEST/$2" ]; then echo "have $2/"; return; fi
  if tar -tjf "$TMP/$1" | grep -E '(^/|(^|/)\.\.(/|$))' >/dev/null; then echo "refusing $1: a path leaves its folder" >&2; exit 1; fi
  mkdir "$DEST/$2.part"
  tar -xjf "$TMP/$1" -C "$DEST/$2.part"
  mv "$DEST/$2.part" "$DEST/$2"
  echo "unpacked $2/"
}
one() { # url folder file
  if [ -s "$DEST/$2/$3" ]; then echo "have $2/$3"; return; fi
  mkdir -p "$DEST/$2"
  get "$1" "$3"
  cp "$TMP/$3" "$DEST/$2/$3"
}

# Speech in: streaming recognition, English and Arabic in one model (NVIDIA, OpenMDW-1.1).
get "$GH/asr-models/sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11.tar.bz2" nemotron.tar.bz2
unpack nemotron.tar.bz2 nemotron-3.5-asr-560ms
# When someone is speaking (MIT) and when they have finished (BSD-2).
one "$GH/asr-models/silero_vad.onnx" silero-vad silero_vad.onnx
one "$HF/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfd/smart-turn-v3.2-cpu.onnx" smart-turn-v3.2 smart-turn-v3.2-cpu.onnx
# Speech out: three voices to compare by ear.
get "$GH/tts-models/sherpa-onnx-pocket-tts-int8-2026-01-26.tar.bz2" pocket.tar.bz2
unpack pocket.tar.bz2 pocket-tts
# v1.0, not v1.1: v1.1 is the Chinese-first release with three English voices; v1.0 has the 28 English ones.
get "$GH/tts-models/kokoro-int8-multi-lang-v1_0.tar.bz2" kokoro-v1.0.tar.bz2
unpack kokoro-v1.0.tar.bz2 kokoro-v1.0
get "$GH/tts-models/sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2" supertonic.tar.bz2
unpack supertonic.tar.bz2 supertonic-3
du -sh "$DEST"/* | sed "s#$DEST/##"
echo "done"
