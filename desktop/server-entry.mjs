// Starts the Sullam server inside the desktop app, as an Electron utility process (stage 14): the same
// code a client runs on its own machines, without the app's binary being usable as plain Node (that mode
// is switched off in the packed app, so no other program can start Sullam in it).
//
// The launch token and the key to Sullam's secrets arrive over the app's private channel (stage 13), not
// in the environment: a program's starting environment can be read by any other program of the same
// user (`ps -E`), and Sullam may now run commands on this Mac. They are set here, read once while the
// server loads (config.ts, phone/door.ts), and taken out again, so nothing Sullam starts inherits them.
import { register } from 'tsx/esm/api';

const parent = process.parentPort;
if (process.env.SULLAM_SECRETS_IPC === '1' && parent) {
  const got = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 15_000);
    const take = (e) => {
      if (e?.data?.t !== 'secrets') return;
      clearTimeout(timer);
      parent.off?.('message', take);
      resolve(e.data);
    };
    parent.on('message', take);
  });
  if (got?.token) process.env.SULLAM_LAUNCH_TOKEN = String(got.token);
  if (got?.secret) process.env.SULLAM_SECRET = String(got.secret);
  delete process.env.SULLAM_SECRETS_IPC;
}

register();
await import('../server/index.ts');
delete process.env.SULLAM_LAUNCH_TOKEN;
delete process.env.SULLAM_SECRET;
