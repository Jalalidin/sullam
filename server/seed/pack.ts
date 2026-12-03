// Reads a client pack folder (see docs/PACK_FORMAT.md) into memory.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { mergeConnectorParts } from '../connectors/types.ts';
import { demoShiftDays, shiftDates } from './demo-dates.ts';

export interface Pack {
  dir: string;
  meta: any;
  modules: any[];
  records: Record<string, any[]>; // key: "<module>.<entity>"
  library: { files: any[] };
  desks: any[];
  tests: Record<string, any[]>;
  history: Record<string, any>;
  signals: Record<string, any[]>;
  routines: any[];
  watch: any[]; // proactive checks, one file per desk (see server/proactive)
  imports: any[]; // imports/*.yaml: reading files into a list and matching lines (see server/imports)
  reviews: any[]; // reviews/*.yaml: checking documents before records are created (see server/reviews)
  connectors: any[]; // connectors/*.yaml: outside systems, simulated or live (see server/connectors)
  skills: any[]; // skills/*.md: YAML front matter plus the instructions (see server/skills)
  skillFolders: string[]; // skills/<name>/SKILL.md folders in the open format (stage 4B), as paths
  ledger: any[]; // optional back-dated audit history, written before anything else
  demoShift: number; // days the sample dates moved to follow today (see demo-dates.ts)
}

const readYaml = (f: string) => YAML.parse(fs.readFileSync(f, 'utf8'));
/** A skill file: front matter between --- lines, then the instructions in Markdown. */
export function readSkill(f: string) {
  const src = fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const front = m ? YAML.parse(m[1]) || {} : {};
  return { slug: path.basename(f, '.md'), ...front, instructions: (m ? m[2] : src).trim(), file: path.basename(f) };
}
/** skills/<name>/ folders that hold a SKILL.md (the open Agent Skills format). */
export const skillFolders = (d: string) =>
  fs.existsSync(d)
    ? fs
        .readdirSync(d, { withFileTypes: true })
        .filter((e) => e.isDirectory() && fs.existsSync(path.join(d, e.name, 'SKILL.md')))
        .map((e) => path.join(d, e.name))
        .sort()
    : [];
const list = (d: string, ext: RegExp) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => ext.test(f)).sort() : []);

/** library/manifest.yaml plus optional parts (library/manifest.<part>.yaml): their files and synonyms are joined. */
export function mergeLibraryManifests(parts: any[]): any {
  const base = { ...(parts[0] || {}), files: [] as any[], synonyms: [] as any[] };
  for (const m of parts) {
    base.files.push(...(Array.isArray(m?.files) ? m.files : []));
    base.synonyms.push(...(Array.isArray(m?.synonyms) ? m.synonyms : []));
  }
  return base;
}

/** The joined library manifest of a pack folder ({files: [], synonyms: []} when there is none). */
export function readLibraryManifest(dir: string): any {
  const lib = path.join(dir, 'library');
  const names = list(lib, /^manifest(\.[\w-]+)?\.ya?ml$/).sort((a, b) => a.length - b.length || a.localeCompare(b));
  return mergeLibraryManifests(names.map((f) => readYaml(path.join(lib, f))));
}

export function loadPack(dir: string): Pack {
  const p = (...s: string[]) => path.join(dir, ...s);
  const pack: Pack = {
    dir,
    meta: fs.existsSync(p('pack.yaml')) ? readYaml(p('pack.yaml')) : { id: 'empty', personas: [] },
    modules: list(p('modules'), /\.ya?ml$/).map((f) => readYaml(p('modules', f))),
    records: {},
    library: readLibraryManifest(dir),
    desks: list(p('desks'), /\.ya?ml$/).map((f) => readYaml(p('desks', f))),
    tests: {},
    history: {},
    signals: {},
    routines: list(p('routines'), /\.ya?ml$/).map((f) => readYaml(p('routines', f))),
    watch: list(p('watch'), /\.ya?ml$/).map((f) => readYaml(p('watch', f))),
    imports: list(p('imports'), /\.ya?ml$/).map((f) => readYaml(p('imports', f))),
    reviews: list(p('reviews'), /\.ya?ml$/).map((f) => readYaml(p('reviews', f))),
    connectors: mergeConnectorParts(list(p('connectors'), /\.ya?ml$/).map((f) => readYaml(p('connectors', f)))).merged,
    skills: list(p('skills'), /\.md$/).map((f) => readSkill(p('skills', f))),
    skillFolders: skillFolders(p('skills')),
    ledger: fs.existsSync(p('ledger.json')) ? JSON.parse(fs.readFileSync(p('ledger.json'), 'utf8')) : [],
    demoShift: 0,
  };
  // records/<module>.<entity>.json, optionally split into <module>.<entity>.<part>.json files that are merged.
  const parts = (f: string) => f.split('.').length;
  for (const f of list(p('records'), /\.json$/).sort((a, b) => parts(a) - parts(b) || a.localeCompare(b))) {
    const key = f.replace(/\.json$/, '').split('.').slice(0, 2).join('.');
    const rows = JSON.parse(fs.readFileSync(p('records', f), 'utf8'));
    pack.records[key] = [...(pack.records[key] || []), ...(Array.isArray(rows) ? rows : [])];
  }
  for (const f of list(p('tests'), /\.jsonl$/))
    pack.tests[f.replace(/\.jsonl$/, '')] = fs
      .readFileSync(p('tests', f), 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l));
  for (const f of list(p('history'), /\.json$/)) pack.history[f.replace(/\.json$/, '')] = JSON.parse(fs.readFileSync(p('history', f), 'utf8'));
  for (const f of list(p('signals'), /\.json$/)) pack.signals[f.replace(/\.json$/, '')] = JSON.parse(fs.readFileSync(p('signals', f), 'utf8'));
  pack.library.files ||= [];
  // Sample data follows today. Settings, documents, holidays and module definitions keep their dates, and
  // so do the test cases: they are judged on the day they were written for (desks/engine.ts testDay), since
  // a case such as "submitted on 15 June, before a circular that starts on 1 July" must stay before it.
  const shift = demoShiftDays(pack.meta);
  if (shift) {
    pack.demoShift = shift;
    const words = new Set(['records', 'ledger', 'history', 'signals', 'connectors']);
    for (const k of ['records', 'ledger', 'history', 'signals', 'routines', 'watch', 'connectors', 'imports', 'reviews'] as const) (pack as any)[k] = shiftDates(pack[k], shift, { words: words.has(k) });
  }
  return pack;
}
