// Whether this installation is a demonstration. Kept on its own so any part of the server can ask
// without pulling in the rest of sign-in.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { config } from './config.ts';

let cache: { dir: string; demo: boolean } | null = null;
/** A demonstration installation: its pack says so (pack.yaml `demo:`). People and data are samples. */
export function isDemo() {
  if (cache?.dir === config.packDir) return cache.demo;
  let demo = false;
  try {
    demo = !!YAML.parse(fs.readFileSync(path.join(config.packDir, 'pack.yaml'), 'utf8'))?.demo;
  } catch {
    demo = false;
  }
  cache = { dir: config.packDir, demo };
  return demo;
}
