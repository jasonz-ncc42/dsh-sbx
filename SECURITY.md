# Security

`dsh-sbx` runs a DSH Session's commands and file operations inside a Docker Sandbox. This page describes what that boundary covers and what it does not, and how to report a problem.

## What the sandbox covers

With a sandbox Host selected, the tools that have an execution-host route — `bash`, `read`, `write`, `edit`, `apply_patch`, `glob`, `grep` — execute inside the sandbox's microVM: its own kernel and Docker Engine.

The Session's sandbox policy is sent to the daemon and confined with `bwrap`. At `danger-full-access` the daemon adds no confinement and the microVM is the boundary. Egress, secrets and workspace mounts follow the sandbox's own `sbx` policy; this plugin does not change them.

## What it does not cover

- The host still runs DSH: the agent loop, model requests, the session store, the UI, plugins, web tools, and tools that have no execution-host route. Those do not run in the sandbox, and model requests leave the sandbox.
- A file tool only reaches files that the sandbox can see. For the workspace to match the local project it must be mounted at the same absolute path; otherwise the sandbox sees its own filesystem.
- The plugin does not restrict what the agent can do with the tools the sandbox image provides.

## What the plugin writes

- State under `$DSH_HOME`: `state/sbx/ssh_config`, `state/sbx/trusted.json`, `state/sbx/node-shim.json`, and an entry in `state/exec-host-ssh/known_hosts`.
- Two small files inside each sandbox it prepares (`/home/agent/.local/bin/dsh-sbx-node` and `dsh-sbx-filter.mjs`).

It does not read or modify `~/.ssh`. Host keys are recorded trust-on-first-use in the harness known-hosts file the transport reads, keyed to the sandbox's `created_at` so a re-created sandbox replaces its old key.

The frame shim is a workaround for [discussion #15441](https://github.com/deepseek-ai/deepseek-harness/discussions/15441): the Desktop Host's Electron V8 writes a `node:v8` frame version that the stock-Node daemon rejects. The wrapper runs only for the daemon launch and the filter rewrites one byte of host-to-daemon frames; it does not change sandbox mounts, egress or other `sbx` policy. It requires Node in the sandbox. Disable it with `nodeShim: false` (and removing `ssh.node`) once the protocol is fixed upstream.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting on this repository (Security → Report a vulnerability). Please do not open a public issue for an undisclosed vulnerability.

Issues in DSH itself — the execution-host stack, tool routing or the desktop application — belong to the [DeepSeek Harness repository](https://github.com/deepseek-ai/deepseek-harness). Issues in Docker Sandboxes belong to Docker. Both are upstream of this plugin.

## Supported versions

The current `0.3.x` line with DSH `0.3.0-rc.1`. The execution-host stack and the Host option are experimental upstream; this plugin follows their behaviour.
