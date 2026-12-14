<div align="center">
  <img src="./icon.svg" width="64" alt="dsh-sbx icon" />
  <h1>dsh-sbx</h1>
  <p><b>Use Docker Sandboxes as execution hosts in DeepSeek Harness.</b><br/>
  Commands and file reads run in the sandbox. The window still shows your local project.</p>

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
    <a href="#what-it-does">What it does</a> ·
    <a href="#why-the-stock-stack-cant-see-sbx">Why sbx is invisible</a> ·
    <a href="#how-it-compares">How it compares</a> ·
    <a href="#install">Install</a> ·
    <a href="#configuration">Configuration</a> ·
    <a href="#host-keys">Host keys</a> ·
    <a href="#limits">Limits</a>
  </p>
</div>

```sh
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx
```

```
New Session → Host: sbx-dsh-probe.sbx → /home/agent/workspace
  bash  → in the sandbox (microVM, its own kernel)
  read  → the sandbox filesystem
  diff  → your local changes
```

## What it does

An agent wants to run `npm test`, `make`, or some scaffold script. You have not read that code yet, and by default it runs on your machine: your kernel, your Docker daemon, your home directory.

DSH can confine `bash` on the host with bwrap or landlock, but that is a process sandbox. It shares the host kernel and the host filesystem. A command can touch fewer things. It still does not get a machine of its own.

Docker Sandboxes is a microVM. Own kernel, own Docker Engine, all egress denied by default and allowed per hostname. The workspace is mounted at the same absolute path as on the host, so `read` and `write` see the same files.

The two fit together. They just don't know each other.

## Why the stock stack can't see sbx

DSH 0.3.0-rc.1 already ships the execution-host stack: registry, SSH transport, tool routing, and the **Host** option in New Session. Enable it on a machine full of sandboxes and the Host list stays empty. Two reasons, both in the source.

The discovery reads a config file and only accepts concrete `Host` aliases. A wildcard is skipped. `sbx setup ssh` writes exactly one wildcard:

```
Host *.sbx
```

The second reason is worse. `dsh-exec-host-ssh` checks host keys strictly. An unrecorded key is accepted only if you pinned its fingerprint in `ssh.hostKeys`, or if the run that opens the connection passes a `confirm` callback. Nothing in `tool-bash`, `tool-fs`, `fs-exec-host` or `tool-exec-host` passes one. So the first remote call always ends with:

```
EXEC_HOST_SSH_HOST_KEY_UNTRUSTED
```

The error prints fingerprints for you to pin by hand. That works until the sandbox is re-created, which brings a new key.

This plugin fills those two holes. Sandbox discovery goes through `sbx ls`; the connection and the tool routing are the shipped components. This bundle writes the config file and records the keys.

## How it compares

| | `bash` runs in | file tools run in | kernel | egress | DSH window |
|---|---|---|---|---|---|
| Plain DSH | host | host | yours | open | full |
| DSH built-in sandbox | confined process on the host | host | yours | open | full |
| **dsh-sbx** | microVM | sandbox | the sandbox's | `sbx` allowlist | full, local files still shown |
| DSH inside a sandbox (kit) | microVM | sandbox | the sandbox's | `sbx` allowlist | command line only |

The last row is a different approach: put the whole DSH, model requests included, inside the sandbox. It suits one-shot CI jobs, at the cost of the window. Today model requests still leave from the host process, so no API key enters the sandbox.

## How it works

```
┌─────────────── DSH (host) ───────────────┐
│ dsh-sbx bundle                           │
│  ├─ sbx-configgen   sbx ls → ssh_config  │
│  │                  + host key recording │
│  ├─ exec-host       (shipped)            │
│  ├─ exec-host-ssh-config (shipped)       │
│  ├─ tool-exec-host  (shipped)            │
│  └─ client-ui-exec-host (shipped)        │
└──────▲───────────────────────┬───────────┘
       │ ssh <name>.sbx        │ ssh_config
       │ (ProxyCommand: sbx)   │
┌──────┴───────────────────────▼───────────┐
│ Docker Sandbox (microVM)                 │
│  no sshd; the sbx daemon terminates SSH  │
└──────────────────────────────────────────┘
```

1. `sbx-configgen` reads `sbx ls --format json` every 5 seconds and writes one concrete `Host <name>.sbx` per usable sandbox to `$DSH_HOME/state/sbx/ssh_config`. Sandboxes whose workspace or host mount is gone are skipped; `sbx ls` reports them as `workspace_missing` or `mount_missing`.
2. The same plugin records each sandbox's SSH host key in `$DSH_HOME/state/exec-host-ssh/known_hosts`. Same method as `sbx setup ssh`: one unauthenticated ssh probe, and ssh records the key itself. `~/.ssh` is neither read for trust nor modified.
3. The shipped `exec-host-ssh-config` registers each alias as an execution host, `tool-exec-host` routes the calls, and `client-ui-exec-host` draws the Host row.

Tools that run in the sandbox: `bash`, `read`, `write`, `edit`, `apply_patch`, `glob`, `grep`, plus the file metadata calls behind them. Everything else stays local and fails on a remote Host by design.

## Install

```sh
# straight from this repository, no npm release needed
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx

# pin a release
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx#v0.2.0

# a local checkout, or a tarball you packed yourself
dsh plugin --profile desktop add ./dsh-sbx
dsh plugin --profile desktop add ./dsh-sbx-0.2.0.tgz
```

`dsh plugin add` goes through pnpm. The package declares `dsh.bundle`, so it adds itself to the profile's bundle list. Restart DSH, then pick a Host in New Session.

A git install does not update itself. Rerun `dsh plugin add` to upgrade. An npm release is planned; after that, `add dsh-sbx` will work too.

Do not enable the official `@deepseek-ai/dsh-client-ui-exec-host` bundle alongside this one. This bundle already inserts those four rows, and the same row ids twice is not a supported composition.

### Requirements

- `sbx login` done, and `sbx ls` lists your sandboxes.
- DSH 0.3.0-rc.1 or a newer 0.3.x. Execution hosts are an experimental capability.
- Network inside the sandbox, or Node already installed. The default is a managed install:
  `sbx policy allow network --sandbox <name> nodejs.org:443 registry.npmjs.org:443`
  If the sandbox must stay offline, add `ssh: { node: node }` to the `exec-host-ssh-config` row and make sure Node is already there.

## Configuration

Override the `sbx-configgen` row in your profile's `cordis.patch.yml`. A patch replaces the whole `config` object, so restate every key you need:

| Key | Default | Meaning |
|---|---|---|
| `refreshMs` | `5000` | How often `sbx ls` is re-read |
| `trust` | `running` | Record keys for running sandboxes only, and never boot one. `all` also boots stopped ones, so the first call always works. `none` leaves trust to fingerprints you pin yourself |
| `sandboxes.include` | `[]` | Allowlist. Empty means every sandbox whose workspace still exists |
| `sandboxes.exclude` | `[]` | Denylist |

`trust: running` has one rough edge. Pick a stopped sandbox and the first tool call can fail once. The connection starts the sandbox, the next refresh (about 5 seconds) records the key, and the retry goes through. Set `all` to avoid that one failure, at the cost of DSH booting sandboxes at startup.

## Host keys

The previous section explains how strict `dsh-exec-host-ssh` is about unrecorded keys. Every remote call fails without one, even when `ssh <name>.sbx` works fine in your terminal.

The plugin records them on first sight, scoped to this harness home:

- `$DSH_HOME/state/exec-host-ssh/known_hosts`: accepted keys, mode 0600
- `$DSH_HOME/state/sbx/trusted.json`: which sandbox instance (`created_at`) each key belongs to

A re-created sandbox under the same name gets a new key. The plugin sees the new `created_at` and replaces the old entry, because otherwise the strict check would lock that name out for good.

To debug a connection by hand, use the transport's own options:

```sh
ssh -F ~/.dsh/state/sbx/ssh_config -T -o BatchMode=yes \
    -o StrictHostKeyChecking=yes \
    -o UserKnownHostsFile="$HOME/.dsh/state/exec-host-ssh/known_hosts /dev/null" \
    -- <name>.sbx 'uname -a; id -un; pwd'
```

If this prints `Host key verification failed`, the key is not recorded yet. Check whether the sandbox is running, then check `trust`.
## With dsh-remote (optional, off by default)

This is a fallback, not the main path: dsh-remote is a tool layer (`rw_*`), while this bundle's purpose is to let DSH's own tools reach the sandbox.

If the [dsh-remote](https://www.npmjs.com/package/dsh-remote) plugin is installed, set `dshRemote: true` on the `sbx-configgen` row and this bundle registers each sandbox as one of its machines. dsh-remote then drives the sandbox over SSH with its own system-ssh backend, so `rw_exec`, `rw_edit`, `rw_list_dir` and the rest work in the sandbox without the execution-host daemon, and therefore without the codec problem described under Limits.

For that, `ssh` must resolve `<name>.sbx`. Add one line to `~/.ssh/config`:

```
Include ~/.dsh/state/sbx/ssh_config
```

`sbx setup ssh` does not help here: it writes a `Match originalhost` block, and dsh-remote's config parser treats `Match` as an unknown section. It resolves concrete `Host` blocks, which this bundle already generates.

Once the alias resolves, the next refresh registers a machine named `Docker Sandbox <name>` (id `sbx-<name>`). Removing the sandbox removes its machine; a machine you delete in dsh-remote is not added again. Turn the integration off with `dshRemote: false` on the `sbx-configgen` row.

Note that dsh-remote stays a tool layer: its `rw_*` tools reach the sandbox, but DSH's own `bash`, `read` and `write` still run on the host unless you also enable sandbox mode below.

## Sandbox mode: run every bash command in one sandbox

This is a fallback for when you do not want a per-session Host. The bash half of DSH routes through `ctx.sandbox.confine(argv, policy)`, which never crosses a process boundary. This bundle ships a provider for that seam: it returns `sbx exec <name> -- <argv>`. With the frame shim described under Limits, the Host path works in DSH Desktop too and routes every host-capable tool into the sandbox — prefer it, and use this only when you want bash alone in the sandbox.

Enable it in your profile patch, then **restart** DSH:

```yaml
- id: sandbox
  disabled: true
- insert:
    - id: sandbox-sbx
      name: 'dsh-sbx/sandbox'
      config:
        sandbox: <your-sandbox>
```

What changes:

- Every bash call runs in that sandbox instead of this machine, including `danger-full-access` sessions: full permission inside the VM, nothing on the host. The sandbox's working directory is set to the Session's `workspaceRoot` when it is reported.
- File tools (`read`, `write`, `edit`, `glob`, `grep`) still run on the host. Your workspace must be mounted at the same absolute path in the sandbox, or the two sides edit different files.
- The sandbox needs the toolchain the commands use. A fresh `shell` sandbox has no Node.
- It applies to the whole profile: no per-session Host selection.
- Swap it back to local by removing both entries and restarting.

Hot-reloading the swap is not reliable: when the old provider is disabled while the app runs, the bash tool can be missing until the profile is restored. A restart adopts it cleanly.

Verified in DSH Desktop 0.3.0-rc.1 with a workspace-mounted sandbox (`dsh-ws`, Node preinstalled): after the swap the `bash` tool reported `Linux dsh-ws … aarch64`, user `agent`, and the workspace path; a host-only directory (`/Users/albertzhuyq/MacWorkSpace`) was not visible inside the sandbox, while a file written from the sandbox appeared on the host. A clean host (`ctx.shell.execute()`) returned the same result.

Only bash goes through the sandbox. `read`, `write`, `edit`, `glob`, `grep`, terminals and other subprocess tools stay on the host, so with `danger-full-access` those tools can still change host files outside the mounted workspace. Keep the session at `workspace-write` for those tools until file tools also route into the sandbox.

The swap can be applied by editing the profile patch while DSH runs: the provider waits for the old sandbox provider to release the seam, and the bash tool recovers without a restart. A restart also works.

## Limits

- Only tools with an execution-host route run remotely. Other tools fail on a remote Host by design.
- SSH does not forward environment variables. A token has to live in the sandbox filesystem or in an sbx secret.
- Remote commands run under the Session's sandbox policy and are confined by the daemon's `bwrap`. A target without `bwrap` refuses confined commands with `SANDBOX_UNAVAILABLE`.
- Execution hosts are experimental upstream, so `engines.dsh` is pinned to `>=0.3.0-rc.1 <0.4.0-0`.
- sbx is not officially supported by DSH, and DSH is not officially supported by Docker Sandboxes. This is an integration, not a support contract.
- **Desktop frame compatibility.** The Desktop Host runs under Electron's V8, which writes `node:v8` frame format `0xff10`; the execution daemon runs stock Node, which reads only `0xff0f`. The payloads are otherwise compatible, so this bundle installs a small `ssh.node` shim into each running sandbox (`nodeShim`, default on) that rewrites the version byte of host-to-daemon frames. The sandbox must have Node on its `PATH` — a fresh `shell` sandbox does not, so use a kit that preinstalls it. Verified on DSH Desktop 0.3.0-rc.1: `execHosts.capabilities()` over the shim returned `platform: linux`, the workspace path as `cwd`, and bwrap enforcement; a definition run through `execHosts.define()` on the daemon returned `Linux dsh-ws … aarch64`, user `agent`, and the workspace path, which is the same path the bash and file tools use. This is a workaround for [discussion #15441](https://github.com/deepseek-ai/deepseek-harness/discussions/15441); set `nodeShim: false` and drop `ssh.node` once upstream fixes the protocol.
- Windows is untested.

## Development

```sh
node --check index.js
node tools/assert-package-files.mjs   # asserts the published tarball contents
npm test                              # both
```

To check a machine without opening a Session, run `npm run doctor`. It verifies the `sbx` login, the generated config, the recorded host key and a real ssh connection built from the transport's own options, then reports whether a daemon has reached the sandbox yet. The same script ships in the package: `node "$DSH_HOME/profiles/<profile>/node_modules/dsh-sbx/tools/preflight.mjs"`.

The plugin imports no DSH package. It shells out to `sbx` and `ssh`, and writes files under the harness home.

Releasing: bump `version` in `package.json`, commit, tag, push.

```sh
git tag vX.Y.Z && git push origin main --tags
```

The prepack hook in `npm test` asserts the tarball contents. Run `npm publish` when that route is wanted.

## License

MIT
