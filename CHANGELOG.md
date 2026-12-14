# Changelog

Notable changes to `dsh-sbx`. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); before 1.0, breaking changes may appear in a minor release, as SemVer allows for 0.x versions.

## [Unreleased]

### Changed

- The plugin source is TypeScript under `src/`, compiled to a committed `lib/`; `npm run build` writes it and CI fails when `lib/` is stale.
- `npm test` runs the type check, the build, and the package-contents assertion. `npm run doctor` runs the preflight from the built output.

## [0.3.9] - 2026-12-14

### Removed

- The optional dsh-remote integration: machine registration, the `dshRemote` setting, its state file, the preflight check, and the README section. The integration had been added in 0.3.2 and made opt-in in 0.3.3.

## [0.3.8] - 2026-12-14

### Changed

- Both READMEs rewritten around the sandbox Host path, with the frame shim, the Node requirement, and the verified results.
- `nodeShim: true` is now written explicitly in the shipped patch. The plugin's default was already `true`.

## [0.3.7] - 2026-12-14

### Fixed

- The refresh routine now actually calls the shim installer.

## [0.3.6] - 2026-12-14

### Added

- Installation of a small frame shim into running sandboxes. The shipped `exec-host-ssh-config` row points `ssh.node` at it, which lets the DSH Desktop Host complete the execution-host handshake.

## [0.3.5] - 2026-12-14

### Fixed

- The sandbox provider takes the `ctx.sandbox` seam even while the previous provider is still registered, so the swap can complete during a reload.

## [0.3.4] - 2026-12-14

### Fixed

- `danger-full-access` stays inside the sandbox, and the provider honours the Session's `workspaceRoot` as the command's working directory.

## [0.3.3] - 2026-12-14

### Changed

- dsh-remote interop became opt-in (`dshRemote: false` by default) rather than the default path. (Removed in 0.3.9.)

## [0.3.2] - 2026-12-14

### Added

- Optional registration of sandbox hosts as machines in the dsh-remote plugin when that plugin is installed.

## [0.3.1] - 2026-12-14

### Fixed

- The sandbox provider waits for the `ctx.sandbox` seam to be released before taking it.

## [0.3.0] - 2026-12-14

### Added

- Optional sandbox mode: a `ctx.sandbox` provider that runs every bash call in one sandbox through `sbx exec`.
- `npm run doctor`, a preflight for the sbx login, generated config, host key and real SSH connection.

### Changed

- Raised the managed Node download and setup budgets so a roughly 50 MB download can finish.
- The Electron frame-codec incompatibility is reported as a named limitation instead of an opaque handshake failure.
- READMEs rewritten with the positioning, comparison table and host-trust rationale.

## [0.2.0] - 2026-12-14

### Added

- Initial release: Docker Sandboxes as DSH execution hosts. The bundle writes a concrete `Host <name>.sbx` block per sandbox, records each sandbox's SSH host key in DSH state, and inserts the shipped execution-host stack so a Session can select a sandbox as its Host.
