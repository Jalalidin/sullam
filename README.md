<p align="center">
  <img src=".github/assets/logo.svg" width="96" height="96" alt="Sullam logo">
</p>

<h1 align="center">Sullam</h1>

<p align="center">
  <strong>Your own AI assistant. It runs on your machine, uses the models you already have, and asks before it acts.</strong>
</p>

<p align="center">
  <a href="https://github.com/Jalalidin/sullam/actions/workflows/check.yml"><img alt="Checks" src="https://img.shields.io/github/actions/workflow/status/Jalalidin/sullam/check.yml?branch=main&style=flat-square&label=checks"></a>
  <a href="CHANGELOG.md"><img alt="Version" src="https://img.shields.io/github/package-json/v/Jalalidin/sullam?style=flat-square&label=version"></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-blue?style=flat-square"></a>
  <img alt="Node.js 22.5 or later" src="https://img.shields.io/badge/node-%E2%89%A522.5-339933?style=flat-square&logo=node.js&logoColor=white">
  <img alt="English and Arabic" src="https://img.shields.io/badge/languages-English%20%7C%20%D8%A7%D9%84%D8%B9%D8%B1%D8%A8%D9%8A%D8%A9-555?style=flat-square">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/GUIDE.md">Guide</a> ·
  <a href="docs/DEMO.md">Demo</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/screenshot-dark.png">
  <img alt="Sullam answering a question from an organisation's own policy documents, with numbered citations" src=".github/assets/screenshot-light.png">
</picture>

> [!NOTE]
> Sullam is pre-release software (0.x). Expect changes between versions, and see the
> [known limits](docs/GUIDE.md#known-limits).

## About

Sullam is a self-hosted AI assistant for one person, a team or a whole organisation. It runs where
you put it: your own computer, your own servers, a private cloud account or an air-gapped network.
There is no central service and no sign-up, and each installation chooses its own models, sign-in,
workflows and branding.

- **For one person.** A private assistant on your own computer: chat, files, skills, schedules and
  memory, with nothing else to set up.
- **For a team.** The same assistant with people, shared documents, connected systems and
  workflows. Anything that leaves the organisation waits for a named person.
- **As a foundation.** Build an AI-native system on Sullam. It provides the models, agent harness,
  tools and MCP, memory, approvals, sign-in and audit; you add your own data, rules and screens as a
  *pack*.

## Features

- **Any model.** Claude, GPT, Grok, Gemini, Azure OpenAI, Amazon Bedrock, Ollama, vLLM, any
  OpenAI- or Anthropic-compatible server, or any HTTP model API. A built-in offline model runs the
  demo with no API key.
- **Asks before it acts.** Sending, paying or deleting always stops for approval. Recurring work
  earns autonomy one step at a time (Watch → Suggest → Draft → Act), and one switch stops every
  agent.
- **Answers with sources.** A document library with keyword and vector search. Every answer cites
  the passage it used, and scans and recordings are read on your own server.
- **Proactive.** Watches, a morning briefing and one-tap answers. Initiative is a setting: Off,
  Suggest or Autonomous.
- **Memory you control.** Short notes about each person, saved when asked, reviewed before they
  change, and removable at any time.
- **Connects to your systems.** Point it at an OpenAPI description and the operations become tools.
  It is also an MCP server and client, an A2A agent, and a one-line embed for existing web apps.
- **Learns from corrections.** A correction becomes a lesson, tested against past cases and approved
  by two people before it goes live.
- **Tamper-evident ledger.** Every step, by a person or an agent, goes into a hash-chained log that
  auditors can verify.
- **Everywhere.** English and Arabic (right to left), light and dark, in the browser, as a Mac app
  and on your phone.

## Quick start

You need Node.js 22.5 or later (24 recommended). There is no database server to install: Sullam
uses the SQLite built into Node.

```bash
git clone https://github.com/Jalalidin/sullam.git
cd sullam
npm install
npm run serve        # builds the web app and starts it on http://127.0.0.1:4310
```

On first start Sullam asks who it is for: just you, your team or organisation, or a look around with
sample data.

**Try the demo.** The sample pack is a fictional municipality with people, records and documents.
The offline model needs no API key:

```bash
SULLAM_PACK_DIR=packs/demo-municipal npm start
```

**Connect a model.** Add one in **Admin → Models**, or set keys before the first start:

```bash
ANTHROPIC_API_KEY=... OPENAI_API_KEY=... npm start
```

**Run with Docker.**

```bash
docker compose up -d                       # Sullam with the offline demo model
docker compose --profile local-llm up -d   # also starts Ollama
```

**Build the Mac app.**

```bash
npm run build && npm run desktop   # run it from source
npm run desktop:pack               # package Sullam.app
```

[INSTALL.md](docs/INSTALL.md) covers the rest: the desktop app, phone access, sign-in, air-gapped
installs and every setting.

## Documentation

| Document | What it covers |
|---|---|
| [Installation and configuration](docs/INSTALL.md) | Running Sullam, models, sign-in, Docker, air-gapped installs, settings |
| [Guide](docs/GUIDE.md) | What each part does: the agent, memory, library, chat, connected systems, security |
| [Ten-minute demo](docs/DEMO.md) | A guided tour of the sample municipality |
| [Pack format](docs/PACK_FORMAT.md) | Describing an organisation: records, rules, desks, workflows |
| [Architecture](docs/ARCHITECTURE.md) | The parts, and how a request travels through them |
| [All documents](docs/README.md) | Design notes, operations, testing and research |

## Project layout

```
server/      API, agent harness, desks, library, apps, workflows, models
web/         React web app
desktop/     Mac desktop app (Electron)
packs/       Sample packs: demo-municipal (fictional) and starter (empty)
practice/    A practice business system for trying "Connect a system"
scripts/     Checks and tooling
docs/        Documentation
```

## Contributing

Contributions are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to set up, which checks
to run and how pull requests are reviewed. Changes reach `main` and `develop` only through pull
requests.

## Security

Please report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md). Do not open a
public issue.

## License

Sullam is licensed under the [GNU Affero General Public License v3.0](LICENSE).
