// Compiles the Mac helper (desktop/mac-helper, Swift) into desktop/bin/sullam-mac, for Sullam's access to
// the person's Calendar, Reminders and Contacts (stage 11) and to one app's window at a time (stage 14). The Command Line Tools are enough; no Xcode.
// Run by desktop/pack.mjs before packing, or on its own: npm run mac:helper. Without swiftc it says so and
// the app is built without the helper: Calendar, Reminders and Contacts are then simply not offered.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const HELPER = path.join(here, 'bin', 'sullam-mac');

export function buildHelper({ arch = process.arch } = {}) {
  if (process.platform !== 'darwin') return null;
  const src = fs.readdirSync(path.join(here, 'mac-helper')).filter((f) => f.endsWith('.swift')).map((f) => path.join(here, 'mac-helper', f));
  try {
    execFileSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' });
  } catch {
    console.warn('No Swift compiler (xcode-select --install): the app is built without Calendar, Reminders and Contacts.');
    return null;
  }
  fs.mkdirSync(path.dirname(HELPER), { recursive: true });
  const target = `${arch === 'x64' ? 'x86_64' : 'arm64'}-apple-macos13.0`;
  // Swift 5 mode: EventKit's callbacks are used plainly, without Swift 6's stricter concurrency rules.
  execFileSync('xcrun', ['swiftc', '-O', '-swift-version', '5', '-target', target, '-framework', 'EventKit', '-framework', 'Contacts', '-framework', 'AppKit', '-framework', 'ApplicationServices', '-framework', 'ImageIO', ...src, '-o', HELPER], { stdio: 'inherit' });
  return HELPER;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = buildHelper();
  if (out) console.log(`Built ${path.relative(process.cwd(), out)}`);
}
