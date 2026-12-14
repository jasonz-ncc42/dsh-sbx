<div align="center">
  <img src="./icon.svg" width="64" alt="dsh-sbx icon" />
  <h1>dsh-sbx</h1>
  <p><b>Run the DeepSeek Harness agent inside Docker Sandboxes.</b><br/>
  Select a sandbox as the Session's Host and the agent's commands and file tools run in its microVM.</p>

  <p>
    <a href="https://github.com/jasonz-ncc42/dsh-sbx/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/jasonz-ncc42/dsh-sbx/actions/workflows/ci.yml/badge.svg" /></a>
    <a href="https://github.com/jasonz-ncc42/dsh-sbx/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/jasonz-ncc42/dsh-sbx" /></a>
    <a href="https://opensource.org/licenses/MIT"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-yellow.svg" /></a>
    <a href="https://www.npmjs.com/package/@deepseek-ai/dsh"><img alt="Supported DSH versions: 0.3.0-rc.1+" src="https://img.shields.io/badge/DSH-0.3.0--rc.1%2B-4d6bfe" /></a>
    <a href="https://github.com/topics/dsh-plugin"><img alt="topic: dsh-plugin" src="https://img.shields.io/badge/topic-dsh--plugin-7a3ef3" /></a>
  </p>

  <p>
    🌏 <b>English</b> · <a href="./README.md">中文</a>
  </p>

  <p>
    <a href="#background">Background</a> ·
    <a href="#what-it-does">What it does</a> ·
    <a href="#requirements">Requirements</a> ·
    <a href="#install">Install</a> ·
    <a href="#quick-start">Quick start</a> ·
    <a href="#how-it-works">How it works</a> ·
    <a href="#how-it-compares">How it compares</a> ·
    <a href="https://github.com/jasonz-ncc42/dsh-sbx/blob/main/docs/DESIGN.en.md">Design</a> ·
    <a href="#configuration">Configuration</a> ·
    <a href="#host-keys-and-the-frame-shim">Host keys and the frame shim</a> ·
    <a href="#sandbox-mode-bash-only">Sandbox mode</a> ·
    <a href="#limits">Limits</a> ·
    <a href="#removing-the-bundle">Removing the bundle</a> ·
    <a href="#development">Development</a>
  </p>
</div>

```sh
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx
```

```
New Session → Host: sbx-<name>.sbx → the mounted workspace path
  bash   → in the sandbox: microVM, its own kernel
  read   → the sandbox filesystem
  write  → the same files your local project sees
```

## Background

An agent wants to run `npm test`, `make`, or a scaffold script. Those are commands you have not read, and without a sandbox Host they run on your machine: your kernel, your Docker daemon, your home directory. DSH can confine `bash` on the host with bwrap or landlock, but that is a process sandbox; it shares the host kernel and filesystem.

DSH already has a way to run tools on another machine. Each Session has a **Host** (chosen in New Session), for the tools that support a remote execution host: `bash`, `read`, `write`, `edit`, `apply_patch`, `glob`, `grep`. With no Host selected, tools run locally on the machine running DSH. With a remote Host, DSH sends the tool definitions over SSH to a daemon on that machine.

### What is sbx

Docker Sandboxes (the `sbx` CLI) is Docker's sandbox tool. Each sandbox is a microVM with its own Linux kernel and Docker Engine. A sandbox can mount a host directory at the same absolute path, and it provides an SSH endpoint into it (no sshd runs inside the sandbox). `sbx` creates, starts and stops sandboxes and holds the egress allowlist, secrets and similar policy. Commands and file operations inside a sandbox run in the microVM, not in your host's kernel, Docker daemon or home directory.

So sbx could be a Host. DSH does not show it as one out of the box:

1. Host discovery reads an OpenSSH config and only accepts concrete `Host` aliases; `sbx setup ssh` writes the wildcard `Host *.sbx`.
2. The transport requires each host key to be recorded and provides no confirmation prompt, so an unknown key fails the first remote call.
3. On DSH Desktop the Host runs on Electron's V8, which writes a `node:v8` frame version that the daemon (stock Node) rejects; the handshake fails. A CLI Host runs stock Node and is not affected.

This plugin fills those three gaps (details in the [design document](https://github.com/jasonz-ncc42/dsh-sbx/blob/main/docs/DESIGN.en.md)). The split:

| Piece | Responsibility |
|---|---|
| DSH Desktop | agent loop, model requests, session store, UI; the Host option and the execution-host stack (connection, tool routing) |
| Docker Sandboxes (`sbx`) | microVM, workspace mount, SSH endpoint, egress/secrets/sandbox lifecycle |
| dsh-sbx | makes sandboxes appear as Hosts: concrete ssh config, host-key records, the frame shim for DSH Desktop |

## What it does

With a sandbox Host selected:

| | Default (local Host) | Sandbox Host |
|---|---|---|
| `bash` | host | sandbox |
| `read`, `write`, `edit`, `apply_patch`, `glob`, `grep` | host | sandbox |
| agent loop, model requests, session store, UI, plugin code, web tools and other tools without an execution-host route | host | host |

The host runs DSH itself. It does not run the agent's commands or file operations. A tool without an execution-host route does not run on a remote Host at all: the call fails with "runs only on the local host", and that part of the work needs a Session on the local Host.

The Session's sandbox policy still applies inside the sandbox: the daemon confines commands with `bwrap` according to the Session's permission preset. Pick `danger-full-access` and the agent has full permission inside the VM; the microVM remains the boundary.

## Requirements

- `sbx login` done, and `sbx ls` lists your sandboxes.
- A sandbox with **Node on its `PATH`**. The execution daemon runs under Node, and the frame shim resolves `command -v node` when it is installed. A fresh `shell` sandbox has no Node; a kit (sbx's native environment definition) is the repeatable way to preinstall it, or install Node into the sandbox by hand. Node 24 was tested (24.22.3 and 24.24.0).
- The workspace mounted at the same absolute path as the Session's cwd, so the file tools and your local project see the same files. `sbx create --name <name> shell /absolute/path` does this.
- DSH 0.3.0-rc.1 or a newer 0.3.x. Execution hosts are an experimental capability.
- Egress is sbx's own policy. The transport's bootstrap still fetches its `ripgrep` helper from `registry.npmjs.org` on first connect. If that, or the agent's commands, need the network, allow the hostnames on the sandbox:

  ```sh
  sbx policy allow network --sandbox <name> registry.npmjs.org:443 pypi.org:443 deb.debian.org:443
  ```

  The plugin itself downloads nothing into the sandbox. If you turn the shim off, the transport falls back to its managed Node install, which also needs `nodejs.org:443`.

## Install

```sh
# straight from this repository, no npm release needed
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx

# a pinned revision
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx#<tag>

# a local checkout, or a tarball you packed yourself
dsh plugin --profile desktop add ./dsh-sbx
dsh plugin --profile desktop add ./dsh-sbx-<version>.tgz
```

The package declares `dsh.bundle`, so it adds itself to the profile's bundle list. On DSH Desktop the same package can be installed from the Plugins page. If the Host row does not appear after installation, reload or restart DSH.

A git install uses the committed `lib/` build, so pnpm does not need an install-time build approval.

A git install does not update itself. Rerun `dsh plugin add` to upgrade. An npm release is planned; after that, `add dsh-sbx` will work too.

Do not enable the official `@deepseek-ai/dsh-client-ui-exec-host` bundle alongside this one. This bundle already inserts those rows, and the same row ids twice is not a supported composition.

## Quick start

1. Start the sandbox and give the plugin one refresh before the first Host call. `sbx exec <name> -- true` starts it; the plugin then records the host key and installs the shim (about 5 seconds). If you pick a stopped sandbox instead, the first call can fail once; the retry goes through. `trust: all` preinstalls both at DSH start.
2. In your Session, open the **Host** row and pick `sbx-<name>.sbx`. Set the directory to the mounted workspace path (for example `/Users/you/project`, not `/home/agent`).
3. Send a message. `uname -a` shows the sandbox (Linux, user `agent`, the workspace path).

The Host is per Session. A new Session starts on the local Host until you pick one again.

## How it works

```
┌─────────────── DSH (host) ─────────────────────┐
│ dsh-sbx bundle                                  │
│  ├─ sbx-configgen   sbx ls → ssh_config         │
│  │                  + host key + frame shim     │
│  ├─ exec-host           (shipped)               │
│  ├─ exec-host-ssh-config (shipped)              │
│  ├─ tool-exec-host      (shipped)               │
│  └─ client-ui-exec-host (shipped)               │
└──────▲───────────────────────────┬──────────────┘
       │ ssh <name>.sbx            │ ssh_config
       │ (ProxyCommand: sbx)       │
┌──────┴───────────────────────────▼──────────────┐
│ Docker Sandbox (microVM)                        │
│  node daemon (launched through the frame shim)  │
│  no sshd; the sbx daemon terminates SSH         │
│  bash and file-tool definitions run here        │
└─────────────────────────────────────────────────┘
```

1. `sbx-configgen` reads `sbx ls --format json` every 5 seconds and writes one concrete `Host <name>.sbx` per usable sandbox to `$DSH_HOME/state/sbx/ssh_config`. Sandboxes whose workspace or host mount is gone are skipped; `sbx ls` reports them as `workspace_missing` or `mount_missing`.
2. The same plugin records each sandbox's SSH host key in `$DSH_HOME/state/exec-host-ssh/known_hosts` (one unauthenticated ssh probe; `~/.ssh` is neither read for trust nor modified).
3. The same plugin installs the frame shim into each running sandbox (`nodeShim`, on by default): `/home/agent/.local/bin/dsh-sbx-node` and `dsh-sbx-filter.mjs`. The bundle's `exec-host-ssh-config` row sets `ssh.node` to that shim, so the transport launches the daemon through it. The shim rewrites only the version byte of host-to-daemon frames; every other invocation is plain Node.
4. The shipped `exec-host-ssh-config` registers each alias as an execution host, `tool-exec-host` routes the calls, and `client-ui-exec-host` draws the Host row.

The [design document](https://github.com/jasonz-ncc42/dsh-sbx/blob/main/docs/DESIGN.en.md) has diagrams for the plugin lifecycle and a tool call, the frame-shim details, and the alternatives considered.

## How it compares

| | `bash` runs in | file tools run in | kernel | egress | DSH window |
|---|---|---|---|---|---|
| Plain DSH | host | host | yours | open | full |
| DSH built-in sandbox | confined process on the host | host | yours | open | full |
| DSH installed inside an sbx kit | sandbox | sandbox | the sandbox's | `sbx` allowlist | a separate DSH instance |
| **dsh-sbx**, sandbox Host | microVM | sandbox | the sandbox's | `sbx` allowlist | full, local project files through the mount |

The third row is a different approach: put the whole DSH, model requests included, inside the sandbox. It suits one-shot CI jobs and costs the Desktop window. In this bundle model requests leave from the host process, so no API key enters the sandbox.

## Configuration

Override the `sbx-configgen` row in your profile's `cordis.patch.yml`. A patch replaces the whole `config` object, so restate every key you need:

| Key | Default | Meaning |
|---|---|---|
| `refreshMs` | `5000` | How often `sbx ls` is re-read |
| `trust` | `running` | For running sandboxes only: record host keys and install the shim, and never boot one. `all` also boots stopped ones, so the first call always works. `none` records no key and installs no shim; trust then comes from fingerprints you pin yourself |
| `sandboxes.include` | `[]` | Allowlist. Empty means every sandbox whose workspace still exists |
| `sandboxes.exclude` | `[]` | Denylist |
| `nodeShim` | `true` | Install the frame shim into running sandboxes |

`trust: running` has one rough edge. Pick a stopped sandbox and the first tool call fails while the connection starts the sandbox. The next refresh (about 5 seconds) records the key and installs the shim, and the retry goes through. Set `all` to avoid that failure, at the cost of DSH booting sandboxes at startup.

The bundle's `exec-host-ssh-config` row sets `ssh.node` to the shim. If you override that row in your own patch, restate `ssh.node` or you lose the Desktop fix. Removing it is the way back to the transport's managed Node install (a CLI Host can use that; a Desktop Host cannot, because of the frame mismatch).

## Host keys and the frame shim

### Host keys

`dsh-exec-host-ssh` is strict about unrecorded keys: every remote call fails without one (`EXEC_HOST_SSH_HOST_KEY_UNTRUSTED`), even when `ssh <name>.sbx` works fine in your terminal. The plugin records them on first sight, scoped to this harness home:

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

### Frame shim

The Desktop Host runs under Electron's V8, which writes `node:v8` frame format `0xff10`; the daemon runs stock Node, which reads only `0xff0f`. The payloads are otherwise compatible. The shim is a shell wrapper at `/home/agent/.local/bin/dsh-sbx-node` plus a filter script next to it. The transport starts the daemon as `ssh.node … serve --stdio`; the wrapper then runs the real Node with the filter in front of its stdin, rewriting byte 1 of each host-to-daemon frame from `0x10` to `0x0f`. Frames from the daemon are `0xff0f`, which Electron already accepts, and every non-daemon invocation passes straight through. A CLI Host runs stock Node and is not affected by this frame issue.

The plugin installs both files into running sandboxes (`nodeShim`, default on) and records the sandbox instance in `$DSH_HOME/state/sbx/node-shim.json`, so a re-created sandbox gets the shim again. The wrapper embeds the Node path resolved through `command -v node` at install time.

Verified on DSH Desktop 0.3.0-rc.1 with sbx 0.54.0: `execHosts.capabilities()` over the shim returned `platform: linux`, the workspace path as `cwd`, and bwrap enforcement; a definition run through `execHosts.define()` on the daemon returned `Linux ... aarch64`, user `agent`, and the workspace path. A Session whose Host is a sandbox ran `bash`, `read`, `write` and `grep` in the sandbox; a path that exists only on the host was not visible to `read` and `grep`.

This is a workaround for [discussion #15441](https://github.com/deepseek-ai/deepseek-harness/discussions/15441). When upstream fixes the protocol, set `nodeShim: false` and drop `ssh.node`; the transport then provisions its own Node.

## Sandbox mode (bash only)

A fallback, not the main path: this puts every `bash` call of the whole profile into one sandbox and leaves the file tools on the host. The main path above is per Session and covers both. Use this only if you want no Host selection and only bash inside.

The bash half of DSH routes through `ctx.sandbox.confine(argv, policy)`, which never crosses a process boundary. This bundle ships a provider for that seam: it returns `sbx exec <name> -- <argv>`.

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

Verified in DSH Desktop 0.3.0-rc.1 with a workspace-mounted sandbox (Node preinstalled): after the swap the `bash` tool reported the sandbox's Linux kernel, user `agent` and the workspace path; a directory that exists only on the host was not visible inside the sandbox, while a file written from the sandbox appeared on the host.

Only bash goes through the sandbox in this mode. `read`, `write`, `edit`, `glob`, `grep`, terminals and other subprocess tools stay on the host, so with `danger-full-access` those tools can still change host files outside the mounted workspace. Keep the session at `workspace-write` for those tools until file tools also route into the sandbox.

The swap can be applied by editing the profile patch while DSH runs: the provider waits for the old sandbox provider to release the seam, and the bash tool recovers without a restart. A restart also works.

## Limits

- Only tools with an execution-host route run remotely. Other tools fail on a remote Host by design.
- SSH does not forward environment variables. A token has to live in the sandbox filesystem or in an sbx secret.
- Remote commands run under the Session's sandbox policy and are confined by the daemon's `bwrap`. A target without `bwrap` refuses confined commands with `SANDBOX_UNAVAILABLE`.
- The execution daemon, the transport and the Host option are experimental upstream, so `engines.dsh` is pinned to `>=0.3.0-rc.1 <0.4.0-0`.
- sbx is not officially supported by DSH, and DSH is not officially supported by Docker Sandboxes. This is an integration, not a support contract.
- Desktop needs the frame shim (above), and the shim needs Node in the sandbox. Both are workarounds for [discussion #15441](https://github.com/deepseek-ai/deepseek-harness/discussions/15441).
- Windows is untested.
- Model requests and tools without an execution-host route still run on the host. The sandbox is a boundary for the agent's commands and file operations, not for everything DSH does.

## Removing the bundle

Uninstall the bundle from the Desktop Plugins page, or with `dsh plugin --profile desktop remove dsh-sbx`. Then remove the state it wrote (`$DSH_HOME` defaults to `~/.dsh`):

```sh
rm -rf "$DSH_HOME/state/sbx"                          # ssh_config, trusted.json, node-shim.json
rm -f  "$DSH_HOME/state/exec-host-ssh/known_hosts"    # host keys recorded for the sandboxes
```

If the profile uses other SSH execution hosts, delete only the `*.sbx` entries from the known-hosts file instead of the file itself. If your profile patch overrides `exec-host-ssh-config`, remove that override too. The shim files left in a sandbox do nothing once nothing launches the daemon through them; `sbx rm` removes them with the sandbox.

## Development

```sh
npm install
npm run typecheck                     # tsc --noEmit
npm run build                         # src/ -> lib/
npm test                              # typecheck, build, assert the tarball contents
```

The plugin source is TypeScript under `src/`; `tsc` compiles it to `lib/`. The compiled `lib/` is committed because a `github:` install fetches the repository without running a build. Edit `src/`, run `npm run build`, and commit both `src/` and `lib/`. CI rejects a stale `lib/`.

To check a machine without opening a Session, run `npm run doctor`. It verifies the `sbx` login, the generated config, the recorded host key and a real ssh connection built from the transport's own options, then reports whether a daemon has reached the sandbox yet. The same script ships in the package: `node "$DSH_HOME/profiles/<profile>/node_modules/dsh-sbx/lib/tools/preflight.js"`.

The runtime imports no DSH package. `@deepseek-ai/cordis` is used for types only (a devDependency, and a peer for the published declarations) and is erased from the compiled JavaScript. The plugin shells out to `sbx` and `ssh`, and writes files under the harness home.

Releasing: bump `version` in `package.json`, run `npm run build`, commit `src/` and `lib/`, tag, push.

```sh
git tag vX.Y.Z && git push origin main --tags
```

The `prepack` hook builds `lib/`, and `npm test` asserts the tarball contents. Run `npm publish` when that route is wanted.

## License

MIT
