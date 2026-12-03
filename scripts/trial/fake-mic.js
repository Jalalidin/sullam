// Replaces the microphone with a sound file played inside the page: no device is opened, so macOS asks nothing.
{
  const bytes = Uint8Array.from(atob(window.__wav), (c) => c.charCodeAt(0));
  window.__actx ||= new AudioContext();
  const buf = await window.__actx.decodeAudioData(bytes.buffer);
  const fake = async () => {
    const dest = window.__actx.createMediaStreamDestination();
    const src = window.__actx.createBufferSource();
    src.buffer = buf;
    src.connect(dest);
    src.start();
    return dest.stream;
  };
  fake.__fake = true;
  navigator.mediaDevices.getUserMedia = fake;
  if (navigator.mediaDevices.getUserMedia.__fake !== true) throw new Error('the microphone was not replaced');
  await window.__actx.resume();
}
