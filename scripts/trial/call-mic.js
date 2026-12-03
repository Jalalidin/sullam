// A stand-in microphone for call tests: silent until window.__speak() plays a loaded sound file into it.
// No device is opened, so macOS asks nothing. Load a sound first: cdp.mjs <port> some.wav scripts/trial/call-mic.js
{
  window.__actx ||= new AudioContext();
  window.__sounds ||= {};
  if (window.__wav) {
    const bytes = Uint8Array.from(atob(window.__wav), (c) => c.charCodeAt(0));
    window.__sounds[window.__wavName || 'en'] = await window.__actx.decodeAudioData(bytes.buffer);
    window.__wav = null;
  }
  window.__mics ||= [];
  const fake = async () => {
    const dest = window.__actx.createMediaStreamDestination();
    const zero = window.__actx.createConstantSource();
    zero.offset.value = 0;
    zero.connect(dest);
    zero.start();
    window.__mics.push(dest);
    return dest.stream;
  };
  fake.__fake = true;
  navigator.mediaDevices.getUserMedia = fake;
  if (navigator.mediaDevices.getUserMedia.__fake !== true) throw new Error('the microphone was not replaced');
  /** Plays a loaded sound into the open microphone; returns its length in seconds. */
  window.__speak = (name = 'en') => {
    const buf = window.__sounds[name];
    const dest = window.__mics[window.__mics.length - 1];
    if (!buf || !dest) throw new Error('no sound loaded, or no microphone open');
    const src = window.__actx.createBufferSource();
    src.buffer = buf;
    src.connect(dest);
    src.start();
    return buf.duration;
  };
  await window.__actx.resume();
  window.__micOk = { fake: navigator.mediaDevices.getUserMedia.__fake === true, sounds: Object.keys(window.__sounds) };
}
