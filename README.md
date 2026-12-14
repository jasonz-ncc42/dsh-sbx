<div align="center">
  <img src="./icon.svg" width="64" alt="dsh-sbx icon" />
  <h1>dsh-sbx</h1>
  <p><b>Docker Sandboxes as DeepSeek Harness execution hosts — commands and file reads run inside a microVM, while the window keeps showing your local project.</b></p>

  <p>
    <a href="https://github.com/jasonz-ncc42/dsh-sbx/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/jasonz-ncc42/dsh-sbx/actions/workflows/ci.yml/badge.svg" /></a>
    <a href="https://github.com/jasonz-ncc42/dsh-sbx/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/jasonz-ncc42/dsh-sbx" /></a>
    <a href="https://opensource.org/licenses/MIT"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-yellow.svg" /></a>
    <a href="https://www.npmjs.com/package/@deepseek-ai/dsh"><img alt="Supported DSH versions: 0.3.0-rc.1+" src="https://img.shields.io/badge/DSH-0.3.0--rc.1%2B-4d6bfe" /></a>
    <a href="https://github.com/topics/dsh-plugin"><img alt="topic: dsh-plugin" src="https://img.shields.io/badge/topic-dsh--plugin-7a3ef3" /></a>
  </p>

  <p>
    🌏 <b>English</b> · <a href="./README.zh.md">中文</a>
  </p>

  <p>
    <a href="#why-this-plugin-exists">Why</a> ·
    <a href="#how-it-works">How it works</a> ·
    <a href="#install">Install</a> ·
    <a href="#configuration">Configuration</a> ·
    <a href="#host-trust">Host trust</a> ·
    <a href="#limits">Limits</a>
  </p>
</div>

```sh
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx
```

```
New Session → Host: sbx-dsh-probe.sbx → /home/agent/workspace
  bash  → inside the sandbox (microVM, its own kernel)
  read  → the sandbox filesystem
  diff  → still your local machine
```

---

## Why this plugin exists

### The problem

An agent asks to run `npm test`, `make`, or a scaffold script. That is code you have not read yet, and by default it runs **on your machine** — your kernel, your Docker daemon, your `~/.ssh`, your home directory.

DeepSeek Harness can confine `bash` on the host, but that confinement is a **process sandbox**: bwrap/landlock share the host kernel and the host filesystem. It narrows what a command may touch; it does not give the command a machine of its own.

### The fix that already exists

[Docker Sandboxes](https://docs.docker.com/ai/sandboxes/) gives every agent a **microVM** with its own kernel, its own Docker Engine, a default-deny network policy enforced by a host-side proxy, and workspaces mounted at the same absolute path as on the host. Exactly what untrusted build, test and agent code wants.

### What was missing

DSH `0.3.0-rc.1` already ships the whole execution-host stack — registry, SSH transport, tool routing, and the **Host** picker in New Session. What it cannot do is see Docker Sandboxes:

- Its SSH discovery reads a config file and accepts only **concrete `Host` aliases**. `sbx setup ssh` writes one wildcard block, `Host *.sbx`.
- So enabling the official execution-host bundle on a machine full of sandboxes lists **zero** hosts.
- And even with concrete aliases written by hand, the first remote call fails: the transport refuses an unknown host key unless the opening run supplies a confirmation callback — **no shipped tool call does** — so you get `EXEC_HOST_SSH_HOST_KEY_UNTRUSTED` with fingerprints to pin by hand, which breaks again the moment a sandbox is re-created.

No official or community DSH plugin bridges this gap (checked against the shipped catalog and the community markets). This plugin is that bridge and nothing else: it writes one concrete `Host` block per sandbox, records the host keys the transport insists on, and reuses the official stack for everything else.

### How it compares

| | runs `bash` in | `read` / `write` / `edit` in | kernel | egress policy | DSH window |
|---|---|---|---|---|---|
| Plain DSH | host | host | yours | — | full |
| DSH built-in sandbox (bwrap/landlock) | confined process on host | host | yours | — | full |
| **dsh-sbx (this plugin)** | microVM | microVM | sandbox's own | `sbx` proxy allowlist | full, local files still shown |
| DSH *inside* a sandbox (kit) | microVM | microVM | sandbox's own | `sbx` proxy allowlist | headless, no window |

Because the model request still leaves from the host DSH process, **no API key ever enters the sandbox** — the VM only ever sees tool calls.

## How it works

```
┌─────────────── DSH (host) ───────────────┐
│ dsh-sbx bundle                           │
│  ├─ sbx-configgen   sbx ls → ssh_config  │
│  │                  + host key recording │
│  ├─ exec-host       (official)           │
│  ├─ exec-host-ssh-config (official)      │
│  ├─ tool-exec-host  (official)           │
│  └─ client-ui-exec-host (official)       │
└──────▲───────────────────────┬───────────┘
       │ ssh <name>.sbx        │ ssh_config
       │ (ProxyCommand: sbx)   │
┌──────┴───────────────────────▼───────────┐
│ Docker Sandbox (microVM)                 │
│  no sshd — the sbx daemon terminates SSH │
└──────────────────────────────────────────┘
```

1. **`sbx-configgen`** re-reads `sbx ls --format json` every few seconds and writes `$DSH_HOME/state/sbx/ssh_config`: one concrete `Host <name>.sbx` per usable sandbox. Sandboxes whose workspace or host mount no longer exists are skipped (`sbx ls` reports `workspace_missing` / `mount_missing`).
2. It also **records each sandbox's SSH host key** in `$DSH_HOME/state/exec-host-ssh/known_hosts` — the file the transport reads first — using the same unauthenticated `ssh` probe `sbx setup ssh` performs. Nothing in `~/.ssh` is read for trust or modified.
3. The official `exec-host-ssh-config` provider turns every concrete alias into an execution host; `tool-exec-host` routes the host-capable tools; `client-ui-exec-host` renders the **Host** row.

Tools that run on the selected Host: `bash`, `read`, `write`, `edit`, `apply_patch`, `glob`, `grep`, plus the file-metadata calls behind them. Everything else stays local and fails on a remote Host by design.

## Install

```sh
# from this repository (no npm release needed)
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx

# pin a release
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx#v0.2.0

# from a local checkout or a packed tarball
dsh plugin --profile desktop add ./dsh-sbx
dsh plugin --profile desktop add ./dsh-sbx-0.2.0.tgz
```

`dsh plugin add` forwards to pnpm and, because the package declares `dsh.bundle`, appends it to the profile's bundle list. Restart DSH, then pick a Host in New Session.

> An npm release is planned; then `dsh plugin --profile desktop add dsh-sbx` will work too. Git installs get no automatic update — rerun `dsh plugin add` to move.

**Do not also enable the official `@deepseek-ai/dsh-client-ui-exec-host` bundle**: this bundle already inserts those four rows, and the same row ids twice is not a supported composition.

### Requirements

- Docker Sandboxes signed in: `sbx login`, and `sbx ls` lists your sandboxes.
- DSH `0.3.0-rc.1` or newer in the `0.3.x` line (execution hosts are an experimental capability).
- Network for the transport's first-use setup, or Node already in the sandbox:
  - default: `sbx policy allow network --sandbox <name> nodejs.org:443 registry.npmjs.org:443`
  - or set `ssh: { node: node }` on the `exec-host-ssh-config` row and preinstall Node.

## Configuration

Patch the `sbx-configgen` row in your profile's `cordis.patch.yml` — a patch replaces a row's whole `config`, so restate every key you need:

| Key | Default | Meaning |
|---|---|---|
| `refreshMs` | `5000` | How often `sbx ls` is re-read |
| `trust` | `running` | `running` records keys for running sandboxes only and never boots one; `all` also boots stopped sandboxes, so the first call always works; `none` leaves trust to pinned fingerprints |
| `sandboxes.include` | `[]` | Sandbox name allowlist; empty means every sandbox with an existing workspace |
| `sandboxes.exclude` | `[]` | Sandbox name denylist |

With `trust: running`, selecting a **stopped** sandbox can fail its first tool call: the connection starts the sandbox, the next refresh (about five seconds) records the key, and the retried call succeeds. Set `trust: all` if you would rather have DSH boot sandboxes at startup.

## Host trust

`@deepseek-ai/dsh-exec-host-ssh` checks host keys strictly. An unknown key is accepted only through a pinned `ssh.hostKeys` fingerprint or a confirmation callback from the opening run — and no shipped tool call supplies that callback. Without a recorded key **every** remote call fails, even when `ssh <name>.sbx` works in your shell.

So this bundle records the key itself, on first sight, in the harness state file. That is trust on first use, scoped to your harness home:

- `$DSH_HOME/state/exec-host-ssh/known_hosts` — accepted keys, mode `0600`
- `$DSH_HOME/state/sbx/trusted.json` — which sandbox instance (`created_at`) each key belongs to

A sandbox re-created under the same name gets a new key; the plugin notices the new `created_at` and replaces the recorded key instead of failing the strict check forever.

Debug a connection by hand, exactly as the transport does:

```sh
ssh -F ~/.dsh/state/sbx/ssh_config -T -o BatchMode=yes \
    -o StrictHostKeyChecking=yes \
    -o UserKnownHostsFile="$HOME/.dsh/state/exec-host-ssh/known_hosts /dev/null" \
    -- <name>.sbx 'uname -a; id -un; pwd'
```

A `Host key verification failed` here means the key is not recorded yet (check `trust`, and whether the sandbox is running).

## Limits

- Only tools with an execution-host route run remotely; other tools fail on a remote Host by design.
- SSH carries no environment variables; a token must come from the sandbox filesystem or a stored secret.
- Remote commands run under the Session's sandbox policy and are confined by the daemon's `bwrap` runner; a target without `bwrap` refuses confined commands (`SANDBOX_UNAVAILABLE`).
- Execution hosts are experimental upstream; a DSH upgrade may change them. `engines.dsh` is pinned accordingly (`>=0.3.0-rc.1 <0.4.0-0`).
- `sbx` is not officially supported by DSH, nor DSH by Docker Sandboxes; this is an integration, not a support contract.
- Windows is untested.

## Development

```sh
node --check index.js
node tools/assert-package-files.mjs   # asserts the published tarball contents
npm test                              # both
```

The plugin imports no DSH package: it shells out to `sbx` and `ssh` and writes files under the Harness home.

### Releasing

Bump `version` in `package.json`, commit, then tag and push:

```sh
git tag vX.Y.Z && git push origin main --tags
```

`npm test` (and the prepack hook) asserts the tarball contents. Publish to npm with `npm publish` once that route is wanted.

## License

MIT
