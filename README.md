# dsh-sbx

Docker Sandboxes as **execution hosts** for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

Every sandbox from the [`sbx` CLI](https://docs.docker.com/ai/sandboxes/) becomes a **Host** in the New Session row. Pick one, and the Session's `bash`, `read`, `write`, `edit`, `apply_patch`, `glob` and `grep` calls run inside that microVM — while the window keeps showing your local project.

```
New Session → Host: sbx-dsh-probe.sbx → /home/agent/workspace
  bash  → runs inside the sandbox (microVM, separate kernel)
  read  → reads the sandbox filesystem
  diff  → still your local machine
```

## Why it exists

DSH already ships the execution-host stack (`@deepseek-ai/dsh-exec-host`, `-ssh`, `-ssh-config`, `tool-exec-host`, `client-ui-exec-host`). What it cannot do on its own is see Docker Sandboxes: its SSH discovery only accepts **concrete `Host` aliases**, and `sbx setup ssh` writes a wildcard `Host *.sbx` block. No sbx/Docker integration exists in the official plugin catalog or the community markets.

This bundle adds exactly that missing link, plus one thing the shipped stack makes mandatory (below), and reuses everything else.

## Requirements

- Docker Sandboxes (`sbx`) signed in: `sbx login`, and `sbx ls` lists your sandboxes.
- DeepSeek Harness `0.3.0-rc.1` or newer in the `0.3.x` line (execution hosts are an experimental capability).
- The sandbox needs network access for the transport's first-use setup, or Node already installed:
  - default: `sbx policy allow network --sandbox <name> nodejs.org:443 registry.npmjs.org:443`
  - or preinstall Node and set `ssh: { node: node }` on the `exec-host-ssh-config` row.

## Install

`dsh plugin add` forwards to pnpm, so this bundle installs straight from this repository — no npm release needed:

```sh
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx
```

Pin a release tag:

```sh
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx#v0.2.0
```

From a local checkout or a packed tarball:

```sh
dsh plugin --profile desktop add ./dsh-sbx
dsh plugin --profile desktop add ./dsh-sbx-0.2.0.tgz   # npm pack
```

Because the package declares `dsh.bundle`, `dsh plugin add` also appends it to the profile's bundle list. Restart DSH, then pick a Host in New Session.

> An npm release is planned, after which `dsh plugin --profile desktop add dsh-sbx` will work too. Git installs get no automatic updates: rerun `dsh plugin add` to move to a newer commit or tag.

**Do not also enable the official `@deepseek-ai/dsh-client-ui-exec-host` bundle**: this bundle already inserts those four rows, and the same row ids twice is not a supported composition.

## How host trust works (and why it is not optional)

`@deepseek-ai/dsh-exec-host-ssh` checks host keys strictly. An unknown key is accepted only through a pinned `ssh.hostKeys` fingerprint or through a confirmation callback from the opening run — and no shipped tool call supplies that callback. Without a recorded key, **every** remote call fails with `EXEC_HOST_SSH_HOST_KEY_UNTRUSTED`, even when `ssh <name>.sbx` works fine in your shell.

So this bundle records the key the same way `sbx setup ssh` does: an unauthenticated `ssh` probe under `accept-new`, written to `$DSH_HOME/state/exec-host-ssh/known_hosts` — the file the transport reads first. Nothing in `~/.ssh` is read for trust or modified, and a sandbox re-created under the same name gets its recorded key replaced (the plugin tracks `created_at`).

## Configuration

Patch the `sbx-configgen` row in your profile's `cordis.patch.yml` (restate every key you need):

| Key | Default | Meaning |
|---|---|---|
| `refreshMs` | `5000` | How often `sbx ls` is re-read |
| `trust` | `running` | `running` records keys for running sandboxes only (never boots one); `all` also boots stopped ones, so the first call always works; `none` leaves trust to `ssh.hostKeys` |
| `sandboxes.include` | `[]` | Sandbox name allowlist; empty means every sandbox with an existing workspace |
| `sandboxes.exclude` | `[]` | Sandbox name denylist |

With `trust: running`, selecting a **stopped** sandbox can fail its first tool call; the connection starts the sandbox, the next refresh (about five seconds) records the key, and the retried call succeeds. Set `trust: all` if you would rather have DSH boot sandboxes at startup.

The generated file is `$DSH_HOME/state/sbx/ssh_config`; a hand-run debug connection:

```sh
ssh -F ~/.dsh/state/sbx/ssh_config -T -o BatchMode=yes \
    -o StrictHostKeyChecking=yes \
    -o UserKnownHostsFile="$HOME/.dsh/state/exec-host-ssh/known_hosts /dev/null" \
    -- <name>.sbx 'uname -a; id -un; pwd'
```

## Limits

- Only tools with an execution-host route run remotely; other tools fail on a remote Host by design.
- SSH carries no environment variables; a token must come from the sandbox filesystem or a stored secret.
- Remote commands run under the Session's sandbox policy and are confined by the daemon's `bwrap` runner; a target without `bwrap` refuses confined commands (`SANDBOX_UNAVAILABLE`).
- Execution hosts are experimental upstream; a DSH upgrade may change them. `engines.dsh` is pinned accordingly.
- `sbx` is not officially supported by DSH, nor DSH by Docker Sandboxes; this is an integration, not a support contract.
- Windows is untested.

## Development

```sh
node --check index.js
node tools/assert-package-files.mjs   # asserts the published tarball contents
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
