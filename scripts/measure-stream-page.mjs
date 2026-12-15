// Drives the page for scripts/measure-stream.mts in a window that is not on screen but draws at a fixed
// 60 frames a second, signed in as Noura, and prints the numbers as JSON. Run it with the repo's Electron:
//   node_modules/.bin/electron scripts/measure-stream-page.mjs http://127.0.0.1:4392 [runs]
import { app, BrowserWindow } from 'electron';

const base = process.argv.find((a) => /^https?:\/\//.test(a)) || 'http://127.0.0.1:4392';
const runs = Number(process.argv[process.argv.indexOf(base) + 1]) || 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.dock?.hide();
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ width: 1280, height: 800, show: false, webPreferences: { offscreen: true, backgroundThrottling: false } });
    win.webContents.setFrameRate(60);
    await win.loadURL(base);
    await win.webContents.executeJavaScript(`fetch('/api/auth/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: 'u_noura' }) }).then((r) => r.status)`);
    const snippet = await (await fetch(`${base}/__measure/snippet`)).text();
    for (let i = 0; i < runs; i++) {
      await win.loadURL(`${base}/?run=${i}#/`);
      await sleep(2500);
      const out = await win.webContents.executeJavaScript(snippet);
      console.log(JSON.stringify(out));
    }
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  }
  app.quit();
});
