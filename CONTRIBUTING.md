# Contributing to Sullam

Thank you for helping. Bug reports, fixes, documentation and new features are all welcome. For
anything large, open an issue first so we can agree on the approach before you write the code.

## Setting up

You need Node.js 22.5 or later (24 recommended; `.nvmrc` names it, for `nvm use` and tools like it).

```bash
git clone https://github.com/Jalalidin/sullam.git
cd sullam
npm install
npm run dev          # API with auto-reload, plus the Vite dev server
```

No dependency runs code when it is installed: each one that has an install script is denied by name in
`allowScripts` in `package.json`, which npm 11 reads. A new dependency with a script fails CI until you approve
or deny it there (`npm install-scripts ls`, then `npm install-scripts approve` or `deny`) and say why in the pull request.

`SULLAM_PACK_DIR=packs/demo-municipal npm run dev` starts with the fictional sample data, and the
built-in offline model answers without an API key. [docs/INSTALL.md](docs/INSTALL.md) lists every
setting.

## Branches and pull requests

- `main` is the latest release. `develop` collects the work for the next one.
- Branch from `develop` and open your pull request against `develop`. Both branches are protected:
  changes reach them only through a pull request, and review conversations must be resolved before
  merging.
- Keep each pull request to one change, and say what it changes and why. Include a screenshot for
  anything visible.

## Checks

Run these before you open a pull request. CI runs the same ones.

```bash
npm run typecheck
npm run test:core    # every check that needs no organisation pack
npm run build
```

`npm test` runs the full suite, including the end-to-end walks of any organisation pack you have
locally. The checks use no AI keys, so they pass on any machine. [docs/TEST_PLAN.md](docs/TEST_PLAN.md)
explains what each one covers.

## Writing code and text

- Follow the style of the code around your change. TypeScript throughout; the server uses Hono, the
  web app uses React.
- Everything a person sees is in both English and Arabic, and works right to left.
  `node scripts/lint-pack.mts packs/<pack>` checks a pack's labels.
- Write interface text in plain words: say what happened and what to do next.
- Never weaken an approval, permission or data-class check to make something work. Anything that
  sends, pays, deletes or leaves the organisation must still stop for a person.

## Keep private data out

- Never commit real organisation data, people's names, API keys or tokens.
- Examples in code and docs use the fictional demo pack (Wadi Al Noor Municipality) or neutral
  placeholders. Every folder in `packs/` except `demo-municipal` and `starter` is git-ignored, so an
  organisation's own pack stays on the computer it was built on.
- `scripts/check-private.mts` fails if any word from a local, git-ignored `.private-terms.txt`
  appears in the repository. Add the names you must never publish to that file.
- `scripts/no-keys-check.mts`, part of `npm run test:core` and of CI, reads every tracked file for
  strings shaped like a provider key, an access token or a private key, and fails on one. A check
  that needs such a value uses a stand-in that is not key-shaped.

## License

By contributing, you agree that your contributions are licensed under the
[GNU Affero General Public License v3.0](LICENSE), the same license as the project.
