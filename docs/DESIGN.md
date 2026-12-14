# Design

English · [中文](./DESIGN.zh.md)

Status: describes `dsh-sbx` 0.3.x, last updated 2026-12-14.
This document records the design and the reasons behind it. The [README](../README.en.md) is the user guide; the [CHANGELOG](../CHANGELOG.md) lists version history.

## Scope

`dsh-sbx` makes Docker Sandboxes available as **Hosts** in DeepSeek Harness (DSH) Sessions. When a Session's Host is a sandbox, the agent's shell and file tools run inside that sandbox's microVM.

The host keeps running DSH itself: the agent loop, model requests, session storage, the UI, plugin code, and tools that have no execution-host route. The sandbox is a boundary for the agent's commands and file operations, not for everything DSH does.

Non-goals:

- Changing `sbx` policy. Workspace mounts, egress, secrets and sandbox lifecycle stay under the `sbx` CLI.
- A DSH-inside-the-sandbox setup (headless profile, kit, model requests from inside the VM).
- Sidebar panels or model-facing `sbx_*` tools.
- An optional dsh-remote integration. One existed in 0.3.2 through 0.3.8 and was removed in 0.3.9.

The Session's sandbox policy is passed with each remote call and enforced by the daemon with `bwrap`. At `danger-full-access` the daemon adds no confinement and the microVM is the boundary. In either mode the host does not execute the command.

## Background

DSH ships the execution-host stack; this bundle configures it rather than replacing it.

| Component | Responsibility |
|---|---|
| `@deepseek-ai/dsh-exec-host` | Execution-host registry; sends function definitions to a daemon and runs them |
| `@deepseek-ai/dsh-exec-host-ssh` | SSH transport: connection, daemon bootstrap, frame protocol |
| `@deepseek-ai/dsh-exec-host-ssh-config` | Discovers concrete `Host` aliases in an OpenSSH config and registers them; `ssh.node` selects the Node executable on the target |
| `@deepseek-ai/dsh-tool-exec-host` | Sends tool calls that have an execution-host route to the selected Host |
| `@deepseek-ai/dsh-client-ui-exec-host` | The Host option in New Session |
| `@deepseek-ai/dsh-tool-bash`, `tool-fs`, `fs-exec-host`, `fs-search` | The host-routed tools and their file and search implementations |
| `ctx.toolExecHosts` | Per-Session Host selection: `set(session, { host, cwd } | undefined)` |

`sbx` provides the other half:

- A microVM with its own kernel and Docker Engine.
- An SSH endpoint with no sshd inside the sandbox. `sbx setup ssh` writes a `Host *.sbx` wildcard with a `ProxyCommand`.
- The workspace mounted at the same absolute path as on the host.
- `sbx ls --format json`, which reports name, status, `created_at`, workspace and missing mounts.
- Egress policy, owned by `sbx`.

Three gaps sit between the two:

1. Discovery reads an OpenSSH config and only accepts concrete `Host` aliases; `sbx setup ssh` writes `Host *.sbx`.
2. The transport accepts an unknown host key only with a pinned fingerprint or a `confirm` callback, and no shipped tool passes one. The first remote call fails with `EXEC_HOST_SSH_HOST_KEY_UNTRUSTED`.
3. DSH Desktop's Host runs on Electron's V8, which serializes `node:v8` frames as `0xff10`. The execution daemon runs stock Node, which reads only `0xff0f`, and rejects the handshake. This is [discussion #15441](https://github.com/deepseek-ai/deepseek-harness/discussions/15441); a CLI Host runs stock Node and does not hit it.

## Architecture

```mermaid
flowchart TB
  subgraph HOST["Host: DSH Desktop"]
    UI["Session window<br/>New Session → Host row"]
    SEL["ctx.toolExecHosts<br/>per-Session host and cwd"]
    TOOLS["host-routed tools<br/>bash · read · write · edit · apply_patch · glob · grep"]
    TEH["tool-exec-host"]
    REG["exec-host registry"]
    DISC["exec-host-ssh-config"]
    TR["exec-host-ssh transport"]
    PLUGIN["dsh-sbx: sbx-configgen"]
    STATE["$DSH_HOME/state/sbx/<br/>ssh_config · trusted.json · node-shim.json"]
    KNOWN["$DSH_HOME/state/exec-host-ssh/known_hosts"]
  end

  subgraph VM["Docker Sandbox: microVM"]
    SHIM["ssh.node shim<br/>daemon launch only"]
    DAEMON["exec-host daemon<br/>Node 24"]
    DEFS["tool definitions<br/>shell · file I/O · search"]
  end

  SBX["sbx CLI"]

  UI --> SEL
  SEL -.->|"read per call"| TEH
  TOOLS --> TEH --> REG --> TR
  PLUGIN -->|"sbx ls"| SBX
  PLUGIN -->|"writes"| STATE
  PLUGIN -->|"records"| KNOWN
  PLUGIN -->|"install into running sandboxes"| SHIM
  STATE -->|"ssh_config"| DISC
  DISC -->|"registers"| REG
  KNOWN --> TR
  TR -->|"ssh NAME.sbx<br/>ProxyCommand: sbx"| SHIM --> DAEMON --> DEFS
```

The plugin only writes state and installs the shim; it does not route a tool call. The connection, the protocol and the tool routing are the shipped stack.

Model requests, web tools, the session store and the UI stay on the host. A tool without an execution-host route does not run on a remote Host at all: the call is refused with "runs only on the local host".

## Plugin lifecycle

```mermaid
sequenceDiagram
  autonumber
  participant SBX as sbx CLI
  participant CFG as sbx-configgen (plugin)
  participant FS as $DSH_HOME/state
  participant SSH as ssh
  participant DISC as exec-host-ssh-config
  participant REG as exec-host registry
  participant UI as Host row

  loop every refreshMs (default 5 s)
    CFG->>SBX: sbx ls --format json
    SBX-->>CFG: name · status · created_at · workspace
    CFG->>FS: write ssh_config (one concrete Host per usable sandbox)
    alt sandbox is running, or trust is all
      CFG->>SSH: probe NAME.sbx
      SSH->>FS: record the host key in known_hosts (per created_at)
      CFG->>SSH: install dsh-sbx-node and the filter (Node must be on PATH)
    end
  end

  DISC->>FS: read ssh_config and known_hosts
  DISC->>REG: register sbx-NAME.sbx
  REG->>UI: Host entry appears
  Note over CFG,UI: trust: running never starts a sandbox. The first connection starts a stopped one — that call can fail once before the next refresh records its key and installs the shim.
```

The source lives under `src/`: `index.ts` is `sbx-configgen`, `sandbox.ts` is the optional sandbox-mode provider, `sandbox-list.ts` validates the `sbx ls` output, and `tools/` holds the doctor and package checks. The TypeScript sources compile to the committed `lib/`.

Files the plugin writes:

| Path | Purpose |
|---|---|
| `$DSH_HOME/state/sbx/ssh_config` | One concrete `Host <name>.sbx` per usable sandbox, with its `ProxyCommand` |
| `$DSH_HOME/state/sbx/trusted.json` | Which sandbox instance (`created_at`) a recorded host key belongs to |
| `$DSH_HOME/state/sbx/node-shim.json` | Which sandbox instance has the frame shim |
| `$DSH_HOME/state/exec-host-ssh/known_hosts` | The host keys the transport checks |
| `/home/agent/.local/bin/dsh-sbx-node`, `/home/agent/.local/bin/dsh-sbx-filter.mjs` (inside the sandbox) | The frame shim |

### Configuration

The `sbx-configgen` row takes these keys:

| Key | Default | Meaning |
|---|---|---|
| `refreshMs` | `5000` | How often `sbx ls` is re-read |
| `trust` | `running` | Record keys and install the shim for running sandboxes only, and never start one. `all` also starts stopped ones, so the first call works. `none` leaves trust to fingerprints you pin and installs no shim |
| `sandboxes.include` / `sandboxes.exclude` | `[]` | Allowlist and denylist; an empty include list selects every sandbox whose workspace and mount still exist |
| `nodeShim` | `true` | Install the frame shim into running sandboxes |

The shipped `exec-host-ssh-config` row sets `ssh.node` to the shim. A profile patch that overrides that row has to restate `ssh.node`, or the Desktop fix is lost. Removing it switches the transport back to its managed Node install, which works for a CLI Host but not for a Desktop Host.

## A tool call through a sandbox Host

```mermaid
sequenceDiagram
  autonumber
  participant A as Agent
  participant TH as tool-exec-host
  participant REG as exec-host registry
  participant TR as exec-host-ssh transport
  participant SSH as ssh to sbx proxy
  participant SHIM as ssh.node shim (VM)
  participant D as exec-host daemon (VM)
  participant DEF as tool definition (VM)

  A->>TH: tool call (bash, read, write, and the other routed tools)
  Note over TH: Session Host and cwd come from ctx.toolExecHosts
  TH->>REG: run(definition, handle, args)
  REG->>TR: channel for handle
  TR->>SSH: ssh -F ssh_config NAME.sbx
  SSH->>SHIM: launch ssh.node ... serve --stdio
  Note over SHIM: only at daemon launch: host-to-daemon frames<br/>start 0xff10 and byte 1 is rewritten to 0xff0f
  SHIM->>D: real Node with filtered stdin
  TR->>SSH: run request (length-framed node:v8)
  SSH->>SHIM: bytes
  SHIM->>D: bytes with the corrected frame version
  D->>DEF: execute under the Session's sandbox policy
  DEF-->>D: result
  D-->>SHIM: result frames (0xff0f)
  SHIM-->>SSH: passthrough
  SSH-->>TR: result
  TR-->>REG: result
  REG-->>TH: result
  TH-->>A: tool result
  Note over TH,DEF: A tool without an execution-host route is refused on a remote Host.
```

The `cwd` in the Session's selection is the directory commands start in; it is resolved on the sandbox side and must exist there. When the workspace is mounted at the same absolute path, that is the same directory the user sees. File tools use the execution host's filesystem implementation, so they operate on the sandbox's view of the mount.

## The frame shim

The problem is a version byte in `node:v8` serialization. Electron's V8 (the Desktop Host) writes a payload starting `ff 10`; stock Node (the daemon) begins with `ff 0f` and rejects the other version. The rest of the payload is compatible for the messages this protocol sends.

The shim has two parts and only exists to correct that byte on one direction of one connection:

- `dsh-sbx-node` is a shell wrapper used as `ssh.node`. For the daemon launch (`serve --stdio`) it starts the real Node with `dsh-sbx-filter.mjs` in front of stdin. Every other invocation — version probes, bootstrap scripts — execs the real Node unchanged.
- The filter reads the protocol's 4-byte big-endian frame lengths and rewrites byte 1 of each host-to-daemon frame from `0x10` to `0x0f`. Frames from the daemon are already `0xff0f`, which Electron accepts, so the reverse direction is untouched.

The plugin installs the shim into running sandboxes and records the sandbox instance in `node-shim.json`; a re-created sandbox gets the shim again. The wrapper embeds the Node path resolved with `command -v node` at install time, so the sandbox must have Node on its `PATH`. A kit is the native way to preinstall it; a fresh `shell` sandbox has none.

When [discussion #15441](https://github.com/deepseek-ai/deepseek-harness/discussions/15441) is fixed upstream, set `nodeShim: false` and remove `ssh.node`. The transport then provisions and runs its own Node 24.22.3.

## Decisions and alternatives

- **Shipped execution-host stack, not a custom provider or transport.** The registry, SSH transport, daemon, tool routing and Host row all come from DSH. The plugin only fills the discovery, trust and frame gaps. A custom provider was considered early on; it would have duplicated routing for no benefit.
- **Automatic host-key trust in DSH state, not pinned fingerprints.** The plugin uses the same unauthenticated probe `sbx setup ssh` performs and records the key in `$DSH_HOME/state/exec-host-ssh/known_hosts`. It does not read or modify `~/.ssh`. A re-created sandbox gets a new key, so the record is keyed by `created_at`.
- **The frame shim rather than requiring a CLI Host.** The Desktop Host is where the execution-host stack is useful; requiring a separate CLI profile would give up the Desktop window. The trade-off is the Node requirement and a workaround for an upstream protocol bug.
- **dsh-remote removed.** It is a separate tool layer (`rw_*`) with its own SSH stack, not DSH's own tools. It was added in 0.3.2 as an optional interop and removed in 0.3.9.
- **Sandbox mode kept as a narrow fallback.** `dsh-sbx/sandbox` answers `ctx.sandbox.confine` with `sbx exec NAME -- <argv>` for every bash call in a profile. It covers only bash; file tools remain on the host. It is for users who do not want per-Session Host selection. See the README for the configuration.
- **Not implemented:** DSH inside the sandbox (headless + kit + secret injection), sidebar panels, and model-facing `sbx_*` tools. They are outside the current scope; the kit is still useful as the way to give a sandbox Node.

## Limits and compatibility

- Only tools with an execution-host route run remotely. Other tools fail on a remote Host by design.
- SSH does not forward environment variables.
- Remote commands run under the Session's sandbox policy and are confined by the daemon's `bwrap`; a target without `bwrap` refuses confined commands.
- The daemon, the transport and the Host option are experimental upstream. `engines.dsh` is pinned to `>=0.3.0-rc.1 <0.4.0-0`.
- sbx is not officially supported by DSH, and DSH is not officially supported by Docker Sandboxes. This is an integration, not a support contract.
- DSH Desktop needs the frame shim, and the shim needs Node in the sandbox. Both depend on the upstream frame fix.
- Windows is untested.
- Model requests and tools without an execution-host route still run on the host.

## Verification

Tested on DSH Desktop 0.3.0-rc.1, macOS arm64, sbx 0.54.0, with Node 24.22.3 and 24.24.0 in the sandbox:

- `execHosts.capabilities()` returned `platform: linux`, the workspace as `cwd`, `sandbox.runners: ["bwrap"]`, and `enforcement: full`.
- A definition sent with `execHosts.define()` ran on the daemon and returned `Linux ... aarch64`, user `agent`, and the workspace path.
- In a Session whose Host was a sandbox, `bash` ran in the sandbox and `read`, `write` and `grep` worked on its filesystem; a path that exists only on the host was not visible to `read` or `grep`.
- Clearing `node-shim.json` and starting a sandbox made the plugin install the shim again within its next refresh.
- `npm test` passes.

Not covered by those checks: choosing a Host through the Desktop UI (the same `toolExecHosts.set` service was called directly), `edit`, `apply_patch` and `glob` individually, a `danger-full-access` Session, and Windows.

To reproduce the core check: run `npm run doctor`, select the sandbox Host in a Session, and run `uname -a`; it should report the sandbox's Linux kernel, `agent` as the user, and the workspace path. A path that exists only on the host should not be found by `read`.

## References

- DSH frame/codec issue: [discussion #15441](https://github.com/deepseek-ai/deepseek-harness/discussions/15441)
- Repository: https://github.com/jasonz-ncc42/dsh-sbx
