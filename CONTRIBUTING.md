# Contributing

Issues and pull requests are welcome. The design and the reasons behind it are in [docs/DESIGN.md](./docs/DESIGN.md).

## Development

Node.js 22 or newer and npm are enough to build and check the plugin; running it needs DSH and `sbx`.

```sh
npm ci
npm run typecheck   # tsc --noEmit
npm run build       # src/ -> lib/
npm test            # typecheck, build, package-contents assertion
```

The source is TypeScript under `src/`. The compiled `lib/` is committed because a `github:` install fetches the repository without running a build. Change `src/`, run `npm run build`, and commit `src/` and `lib/` together; CI rejects a stale `lib/`. Do not edit `lib/` by hand.

`npm run doctor` checks a machine without opening a Session: the `sbx` login, the generated config, the recorded host key, and a real SSH connection built from the transport's options.

## Scope

The project is a DSH plugin: it makes Docker Sandboxes available as execution hosts and lets a Session run its host-routed tools inside them. It does not own `sbx` policy (mounts, egress, secrets), and tools without an execution-host route stay on the host. The design document explains the boundaries.

## Pull requests

- Keep a change focused; say what problem it solves.
- Include verification: the commands you ran and what they showed. `npm test` is the baseline.
- If a change touches the generated SSH config, host-key handling or the frame shim, the design document's mechanisms section is the place to update if the behaviour changes.
- Do not commit state from your own machine (`$DSH_HOME/state`, host names, sandbox names that only exist locally).
