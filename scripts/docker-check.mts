// The runtime image (Dockerfile, docker-compose.yml, docs/INSTALL.md), read as files: Docker is not run here.
//   1. The demo's sample local agent (the letter checker) is in the image, where server/config.ts looks for it.
//   2. The health check asks the port Sullam listens on: PORT, then SULLAM_PORT, then 4310, as server/config.ts.
//   3. Sullam runs under an init (init: true in Compose, --init on every docker run line), so the programs it
//      starts are reaped when they end.
//   4. A settings file can be mounted where Sullam reads it, and the install guide says how, says to make the
//      file before the mount, and names every variable the image and Compose set that wins over the file.
// Usage: node --import tsx scripts/docker-check.mts
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// Whether .dockerignore's rules leave a file out of the build context, as Docker reads them: * and ? stay
// within one folder, ** spans folders, a rule that matches a folder leaves out all it holds, and the last
// matching rule wins, so a later !rule brings a path back.
function dockerIgnores(rules: string[], file: string) {
  const toRegex = (glob: string) =>
    new RegExp(
      '^' +
        glob
          .split(/(\*\*\/?|\*|\?)/)
          .map((part) =>
            part === '**/' ? '(?:.*/)?' : part === '**' ? '.*' : part === '*' ? '[^/]*' : part === '?' ? '[^/]' : part.replace(/[.+^${}()|[\]\\]/g, '\\$&'),
          )
          .join('') +
        '$',
    );
  const parts = file.split('/');
  const paths = parts.map((_, i) => parts.slice(0, i + 1).join('/')); // scripts, scripts/agents, scripts/agents/x.mjs
  let out = false;
  for (const line of rules) {
    const keep = line.startsWith('!');
    const glob = (keep ? line.slice(1) : line).trim().replace(/^(\.?\/)+/, '').replace(/\/+$/, '');
    if (!glob) continue;
    const re = toRegex(glob);
    if (paths.some((p) => re.test(p))) out = !keep;
  }
  return out;
}

let failures = 0;
function check(label: string, ok: boolean, extra?: any) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 500) : ''}`);
}

const dockerfile = read('Dockerfile');
const compose = read('docker-compose.yml');
const install = read('docs/INSTALL.md');
const config = read('server/config.ts');

// The runtime stage: everything after the last FROM.
const runtime = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
const workdir = runtime.match(/^WORKDIR (\S+)/m)?.[1];
const copied = [...runtime.matchAll(/^COPY --from=build \/app\/(\S+) \.\/(\S+)$/gm)].map((m) => ({ from: m[1], to: m[2] }));
check('the runtime image works in /app', workdir === '/app', workdir);
check('…with the server at /app/server, so its root is /app', copied.some((c) => c.from === 'server' && c.to === 'server'), copied);

// ---- 1. the sample local agent ------------------------------------------------------------------------------
const sampleRel = config.match(/path\.join\(ROOT, '(scripts\/agents\/[\w.-]+\.mjs)'\)/)?.[1];
check('server/config.ts names the sample agent under scripts/agents/', !!sampleRel, sampleRel);
if (sampleRel) {
  check('the sample agent is in the repository', fs.existsSync(path.join(ROOT, sampleRel)), sampleRel);
  check('the runtime image copies the folder it runs from', copied.some((c) => c.from === c.to && sampleRel.startsWith(c.to.replace(/\/?$/, '/'))), copied);
  const ignored = read('.dockerignore')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  check('…and .dockerignore leaves it in (globs such as scripts/* or **/*.mjs included)', !dockerIgnores(ignored, sampleRel), ignored);
  // The matcher itself, so a glob that would drop the agent is caught.
  const drops = (rules: string[]) => dockerIgnores(rules, sampleRel);
  for (const rule of ['scripts', 'scripts/', '/scripts', 'scripts/*', 'scripts/**', 'scripts/agents', 'scripts/a*', '**/*.mjs', '*/agents', 'scripts/agents/*.mjs', '**'])
    check(`  the .dockerignore rule ${rule} counts as dropping the agent`, drops([rule]), rule);
  for (const rule of ['scripts/*.mts', 'scripts/*-check.mts', 'docs', '*.mjs', 'agents', 'scripts/agent', 'data-*'])
    check(`  the .dockerignore rule ${rule} does not`, !drops([rule]), rule);
  check('  a later ! rule brings it back', !drops(['scripts/*', '!scripts/agents']));
  const imports = [...read(sampleRel).matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
  check('the sample agent needs nothing but Node itself', imports.length > 0 && imports.every((i) => i.startsWith('node:')), imports);
}

// ---- 2. the health check ----------------------------------------------------------------------------------
check('server/config.ts listens on PORT, then SULLAM_PORT', /env\.PORT \|\| env\.SULLAM_PORT\b/.test(config));
const health = runtime.match(/^HEALTHCHECK .* CMD node -e "([^"]*)"$/m)?.[1];
check('the image has a health check run by node -e', !!health, runtime.match(/^HEALTHCHECK.*$/m)?.[0]);
if (health) {
  // CMD in shell form: /bin/sh would change $, ` and \ inside the double quotes.
  check('the health check passes through the shell unchanged', !/[$`\\]/.test(health), health);
  const asked = async (env: Record<string, string>) => {
    let url = '';
    let code: number | undefined;
    const proc = { env, exit: (c: number) => void (code ??= c) };
    const stubFetch = async (u: string) => ((url = u), { ok: true });
    new Function('process', 'fetch', health)(proc, stubFetch);
    await new Promise((r) => setTimeout(r, 10));
    return { url, code };
  };
  const both = await asked({ PORT: '8080', SULLAM_PORT: '4310' });
  check('with PORT=8080 (and the image\'s SULLAM_PORT=4310) it asks port 8080', both.url === 'http://127.0.0.1:8080/api/health' && both.code === 0, both);
  const own = await asked({ SULLAM_PORT: '5000' });
  check('with only SULLAM_PORT it asks that port', own.url === 'http://127.0.0.1:5000/api/health', own);
  const none = await asked({});
  check('with neither it asks 4310', none.url === 'http://127.0.0.1:4310/api/health', none);
}

// ---- 3. an init as the first process ------------------------------------------------------------------------
const services = YAML.parse(compose)?.services || {};
check('Compose runs Sullam with init: true', services.sullam?.init === true, services.sullam);
const runLines = [dockerfile, install].flatMap((t) => t.match(/docker run [^\n]*/g) || []);
check('every docker run line in the Dockerfile and the install guide has --init', runLines.length >= 2 && runLines.every((l) => /\s--init\b/.test(l)), runLines);

// ---- 4. a mounted settings file ----------------------------------------------------------------------------
check('server/config.ts reads SULLAM_CONFIG, else sullam.config.yaml at its root', /const named = process\.env\.SULLAM_CONFIG;\s*const file = named \|\| path\.join\(ROOT, 'sullam\.config\.yaml'\)/.test(config));
const mount = compose.match(/^\s*#\s*-\s*\.\/sullam\.config\.yaml:(\S+):ro\b/m)?.[1];
check('Compose has a commented, read-only mount for sullam.config.yaml', !!mount);
check('…at the path Sullam reads in the image', mount === `${workdir}/sullam.config.yaml`, mount);
check('…and the repository has the example to copy', fs.existsSync(path.join(ROOT, 'sullam.config.example.yaml')));
const dockerDocs = install.split(/^## Install with Docker$/m)[1]?.split(/^## /m)[0] || '';
check('the install guide\'s Docker part says how to give the container a settings file', /\/app\/sullam\.config\.yaml/.test(dockerDocs) && /SULLAM_CONFIG/.test(dockerDocs) && /sullam\.config\.example\.yaml/.test(dockerDocs));
check('…to copy the file before uncommenting the mount, or Docker makes a folder there', /\bfirst\b/.test(dockerDocs) && /makes a folder/.test(dockerDocs));
// Variables the image (ENV) and Compose (environment:) set, that server/config.ts reads before the file's value.
const envBlock = runtime.match(/^ENV ((?:.*\\\n)*.*)$/m)?.[1] || '';
const setByImage = [...envBlock.matchAll(/\b(SULLAM_\w+)=/g)].map((m) => m[1]);
const setByCompose = Object.keys(services.sullam?.environment || {}).filter((k) => k.startsWith('SULLAM_'));
// Either written out (env.X || raw.…) or through choice('X', …, raw.…), which takes the variable first.
const overFile = [...setByImage, ...setByCompose].filter((k) => new RegExp(`env\\.${k} (\\|\\||\\?\\?) raw\\.|choice\\('${k}', '[^']+', raw\\.`).test(config));
check('the image and Compose set variables that win over the file', overFile.includes('SULLAM_EGRESS') && overFile.includes('SULLAM_PORT'), { setByImage, setByCompose, overFile });
const unnamed = overFile.filter((k) => !dockerDocs.includes(`\`${k}\``));
check('…and the install guide names each of them as winning over the file, to be set in .env', unnamed.length === 0 && /win over the file/.test(dockerDocs) && /`\.env`/.test(dockerDocs), unnamed);

console.log(failures ? `\n${failures} check(s) failed` : '\ndocker-check: all passed');
process.exit(failures ? 1 : 0);
