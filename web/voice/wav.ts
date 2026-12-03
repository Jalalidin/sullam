// Sound as plain 16 kHz mono 16-bit samples: what dictation posts, and what a recording becomes
// when the server has no converter of its own.
import { RATE } from './capture.ts';

export function pcm16(samples: Float32Array): ArrayBuffer {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
  return out.buffer;
}

function wavBlob(samples: Float32Array): Blob {
  const h = new DataView(new ArrayBuffer(44));
  const text = (at: number, s: string) => [...s].forEach((ch, i) => h.setUint8(at + i, ch.charCodeAt(0)));
  text(0, 'RIFF');
  h.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVEfmt ');
  h.setUint32(16, 16, true);
  h.setUint16(20, 1, true);
  h.setUint16(22, 1, true);
  h.setUint32(24, RATE, true);
  h.setUint32(28, RATE * 2, true);
  h.setUint16(32, 2, true);
  h.setUint16(34, 16, true);
  text(36, 'data');
  h.setUint32(40, samples.length * 2, true);
  return new Blob([h.buffer, pcm16(samples)], { type: 'audio/wav' });
}

/**
 * A recording the browser can play, as a .wav file the server reads without a converter. Returns
 * the file unchanged when the browser cannot decode it, or when the result would be over `maxMb`.
 */
export async function toWavFile(file: File, maxMb = Infinity): Promise<File> {
  if (/\.wav$/i.test(file.name)) return file;
  const OAC: typeof OfflineAudioContext | undefined = window.OfflineAudioContext || (window as any).webkitOfflineAudioContext;
  if (!OAC) return file;
  try {
    // Decoding in a 16 kHz context resamples on the way.
    const audio = await new OAC(1, 1, RATE).decodeAudioData(await file.arrayBuffer());
    if (audio.length * 2 + 44 > maxMb * 1024 * 1024) return file;
    const mono = new Float32Array(audio.length);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const ch = audio.getChannelData(c);
      for (let i = 0; i < mono.length; i++) mono[i] += ch[i] / audio.numberOfChannels;
    }
    return new File([wavBlob(mono)], file.name.replace(/\.[^.]+$/, '') + '.wav', { type: 'audio/wav' });
  } catch {
    return file;
  }
}
