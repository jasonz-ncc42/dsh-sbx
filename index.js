/**
 * Keep an OpenSSH configuration file that exposes the current Docker Sandboxes
 * as `<name>.sbx` hosts, so the shipped SSH execution-host discovery can
 * register them for a Session's tool calls.
 *
 * Two jobs, both needed by the shipped `@deepseek-ai/dsh-exec-host-ssh`
 * transport as it is implemented in DSH 0.3.0-rc.1:
 *
 * 1. Write one concrete `Host <name>.sbx` block per sandbox. The provider only
 *    accepts concrete aliases, so the wildcard block from `sbx setup ssh`
 *    (`Host *.sbx`) never contributes an execution host.
 * 2. Record each sandbox's SSH host key in the harness known-hosts file the
 *    transport reads. The transport refuses an unknown key unless a pinned
 *    fingerprint or a person confirms it, and no shipped tool call supplies a
 *    confirmation callback, so an unrecorded key makes every remote call fail
 *    with EXEC_HOST_SSH_HOST_KEY_UNTRUSTED. Recording it here is the same
 *    trust-on-first-use `sbx setup ssh` performs, scoped to this harness.
 *
 * No DSH package imports: this plugin only shells out to `sbx` and `ssh`, and
 * writes files under the Harness home.
 */
import { execFile, execFileSync, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Cordis plugin name. */
export const name = 'sbx-configgen'

/** Refresh period for the sandbox list, in milliseconds. */
const REFRESH_MS = 5000

/** Time one host-key capture may take, in milliseconds. */
const PROBE_TIMEOUT_MS = 30000

/** Delay before retrying a failed host-key capture, in milliseconds. */
const RETRY_AFTER_MS = 60000

/** Captures to attempt for one sandbox instance before leaving it to `hostKeys`. */
const MAX_CAPTURE_FAILURES = 3

/** Sandbox names are used in an SSH `Host` line, so reject anything that could inject one. */
const SANDBOX_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

const HARNESS_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const STATE_DIR = join(HARNESS_HOME, 'state', 'sbx')
const CONFIG_FILE = join(STATE_DIR, 'ssh_config')
const TRUSTED_FILE = join(STATE_DIR, 'trusted.json')
/** Machines this bundle created in the optional dsh-remote plugin. */
const REMOTE_STATE_FILE = join(STATE_DIR, 'dsh-remote.json')
/** The file `@deepseek-ai/dsh-exec-host-ssh` reads before a destination's own known-hosts files. */
const KNOWN_HOSTS_FILE = join(HARNESS_HOME, 'state', 'exec-host-ssh', 'known_hosts')

/** Where the v8 frame shim lives inside every sandbox (the `agent` user's home). */
const SHIM_DIR = '/home/agent/.local/bin'
const SHIM_PATH = '/home/agent/.local/bin/dsh-sbx-node'
const SHIM_FILTER_PATH = '/home/agent/.local/bin/dsh-sbx-filter.mjs'
const SHIM_STATE_FILE = join(STATE_DIR, 'node-shim.json')

/** Capture bookkeeping shared by every refresh of one plugin instance. */
const captures = { inFlight: new Set(), attempts: new Map(), reported: new Set() }

/** Absolute `sbx` executable, so ProxyCommand does not depend on the PATH of whichever tool runs ssh. */
function resolveSbx() {
  const fromEnv = process.env.SBX_BIN
  if (fromEnv) return fromEnv
  try {
    // `where` on Windows, `which` elsewhere; `where` may print several matches.
    const finder = process.platform === 'win32' ? 'where' : 'which'
    const found = execFileSync(finder, ['sbx'], { encoding: 'utf8' })
      .split(/\r?\n/)
      .map(line => line.trim())
      .find(line => line !== '')
    return found ?? 'sbx'
  } catch {
    return 'sbx'
  }
}

/**
 * Read the plugin settings, falling back to the documented defaults.
 * @param config - the row's `config` from the patch.
 */
function settings(config) {
  const value = config !== null && typeof config === 'object' ? config : {}
  const trusted = value.trust
  const sandboxes = value.sandboxes !== null && typeof value.sandboxes === 'object' ? value.sandboxes : {}
  const names = (list) => Array.isArray(list) ? list.filter(entry => typeof entry === 'string') : []
  return {
    refreshMs: Number.isFinite(value.refreshMs) && value.refreshMs > 0 ? value.refreshMs : REFRESH_MS,
    trust: trusted === 'all' || trusted === 'none' ? trusted : 'running',
    include: names(sandboxes.include),
    exclude: names(sandboxes.exclude),
    dshRemote: value.dshRemote === true,
    nodeShim: value.nodeShim !== false,
  }
}

/** Current sandbox rows, skipped when `sbx` is unavailable or not signed in. */
function listSandboxes(sbx) {
  const out = execFileSync(sbx, ['ls', '--format', 'json'], {
    encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const parsed = JSON.parse(out)
  const rows = Array.isArray(parsed) ? parsed : Array.isArray(parsed.sandboxes) ? parsed.sandboxes : []
  return rows.filter(row => typeof row?.name === 'string' && row.name !== '')
}

/**
 * Whether a sandbox can carry a Session's tool calls at all: a usable name, an
 * allowed name, and a workspace that still exists. `sbx ls` reports a sandbox
 * whose host directory was deleted as `workspace_missing`/`mount_missing`; its
 * SSH alias still resolves, but every file tool call would fail there.
 * @param row - one `sbx ls` entry.
 * @param config - plugin settings.
 * @returns whether to expose the sandbox as an execution host.
 */
function usable(row, config) {
  if (!SANDBOX_NAME.test(row.name)) return false
  if (config.include.length > 0 && !config.include.includes(row.name)) return false
  if (config.exclude.includes(row.name)) return false
  if (row.mount_missing === true || row.workspace_missing === true) return false
  return true
}

/** One concrete Host block per sandbox; `<name>.sbx` is the daemon-provided SSH identity. */
function render(rows, sbx) {
  const head = [
    '# Generated by the dsh-sbx bundle. Do not edit: it is rewritten whenever the sandbox list changes.',
    '# SSH terminates at the Docker Sandboxes daemon; no sshd runs inside a sandbox.',
    '# StrictHostKeyChecking and UserKnownHostsFile make a hand-run `ssh -F <this file>` work; the',
    '# execution-host transport passes its own options on the command line, which take precedence.',
  ]
  const blocks = rows.map(sandbox => [
    `Host ${sandbox.name}.sbx`,
    '  User _default_user_',
    `  ProxyCommand "${sbx}" ssh proxy '%n'`,
    '  IdentityAgent none',
    '  IdentityFile /dev/null',
    '  IdentitiesOnly yes',
    '  ControlMaster no',
    '  ControlPath none',
    '  StrictHostKeyChecking accept-new',
    '  UserKnownHostsFile /dev/null',
  ].join('\n'))
  return `${head.join('\n')}\n\n${blocks.join('\n\n')}\n`
}

/** Trust decisions already recorded, keyed by sandbox name. */
function readTrusted() {
  try {
    const parsed = JSON.parse(readFileSync(TRUSTED_FILE, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/** Remember which sandbox instance a recorded host key belongs to. */
function writeTrusted(next) {
  mkdirSync(STATE_DIR, { recursive: true })
  writeFileSync(TRUSTED_FILE, `${JSON.stringify(next, null, 2)}\n`)
}

/** First field of a known-hosts line, skipping a `@cert-authority`/`@revoked` marker. */
function knownHostsName(line) {
  const fields = line.trim().split(/\s+/)
  return fields[0]?.startsWith('@') === true ? fields[1] : fields[0]
}

/**
 * Replace every recorded key of one alias with the keys ssh just presented,
 * leaving other aliases untouched. A re-created sandbox keeps its name and
 * gets a new host key, and a recorded key that no longer matches fails the
 * transport's strict check instead of being re-trusted, so the old lines go.
 * @param alias - SSH destination, such as `dsh-probe.sbx`.
 * @param lines - known-hosts lines ssh recorded under `accept-new`.
 */
function recordHostKey(alias, lines) {
  let existing = []
  try {
    existing = readFileSync(KNOWN_HOSTS_FILE, 'utf8').split('\n')
  } catch {
    existing = []
  }
  const kept = existing.filter(line => {
    const trimmed = line.trim()
    return trimmed !== '' && !trimmed.startsWith('#') && knownHostsName(trimmed) !== alias
  })
  mkdirSync(dirname(KNOWN_HOSTS_FILE), { recursive: true, mode: 0o700 })
  writeFileSync(KNOWN_HOSTS_FILE, `${[...kept, ...lines].join('\n')}\n`, { mode: 0o600 })
  try {
    chmodSync(KNOWN_HOSTS_FILE, 0o600)
  } catch {
    // The mode is a convenience; the file already exists when this fails.
  }
}

/**
 * Let ssh fetch and fingerprint the key the sandbox presents, exactly as the
 * transport does: an unauthenticated probe that stops before authenticating and
 * writes the key to a scratch known-hosts file under `accept-new`.
 * @param alias - SSH destination to probe.
 * @returns the recorded known-hosts lines.
 */
async function captureHostKey(alias) {
  const scratch = join(STATE_DIR, `hostkey-${process.pid}-${Date.now()}.tmp`)
  const timeoutSeconds = Math.ceil(PROBE_TIMEOUT_MS / 1000)
  let failure
  try {
    await execFileAsync('ssh', [
      '-F', CONFIG_FILE, '-T',
      '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'HashKnownHosts=no',
      '-o', `UserKnownHostsFile=${scratch}`, '-o', 'GlobalKnownHostsFile=/dev/null',
      '-o', 'ControlPath=none', '-o', 'PreferredAuthentications=none',
      '-o', `ConnectTimeout=${timeoutSeconds}`,
      '--', alias, 'true',
    ], { timeout: PROBE_TIMEOUT_MS })
  } catch (error) {
    // Authentication is refused on purpose, so a non-zero exit is expected; only
    // the recorded key decides whether the probe succeeded.
    failure = error
  }
  let recorded = []
  try {
    recorded = readRecorded(scratch)
  } finally {
    try {
      rmSync(scratch, { force: true })
    } catch {
      // A leftover scratch file only wastes a few hundred bytes.
    }
  }
  if (recorded.length === 0) throw failure ?? new Error('ssh recorded no host key')
  return recorded
}

/** Non-comment known-hosts lines a successful or failed probe left behind. */
function readRecorded(scratch) {
  try {
    return readFileSync(scratch, 'utf8').split('\n')
      .map(line => line.trim())
      .filter(line => line !== '' && !line.startsWith('#'))
  } catch {
    return []
  }
}

/**
 * Record the host keys the transport will need, for the sandboxes policy allows.
 * A capture connects, which starts a stopped sandbox, so the default `running`
 * policy never boots one: a sandbox started by a Session is picked up on the
 * next refresh, and the retry then succeeds.
 * @param ctx - owns logging and the plugin lifetime.
 * @param sbx - resolved `sbx` executable.
 * @param rows - usable sandbox rows.
 * @param config - plugin settings.
 */
function recordHostKeys(ctx, sbx, rows, config) {
  if (config.trust === 'none') return
  const trusted = readTrusted()
  for (const row of rows) {
    if (config.trust === 'running' && row.status !== 'running') continue
    if (trusted[row.name] === row.created_at) continue
    if (captures.inFlight.has(row.name)) continue
    const attempt = captures.attempts.get(row.name)
    if (attempt !== undefined && attempt.createdAt === row.created_at) {
      if (attempt.failures >= MAX_CAPTURE_FAILURES) continue
      if (Date.now() - attempt.at < RETRY_AFTER_MS) continue
    }
    captures.inFlight.add(row.name)
    captures.attempts.set(row.name, {
      createdAt: row.created_at,
      at: Date.now(),
      failures: attempt?.createdAt === row.created_at ? attempt.failures : 0,
    })
    const alias = `${row.name}.sbx`
    captureHostKey(alias)
      .then((lines) => {
        recordHostKey(alias, lines)
        captures.attempts.delete(row.name)
        const next = readTrusted()
        next[row.name] = row.created_at
        writeTrusted(next)
        ctx.logger?.info?.('dsh-sbx: recorded the SSH host key of %s for the execution-host transport', alias)
      })
      .catch((error) => {
        const current = captures.attempts.get(row.name)
        const failures = (current?.createdAt === row.created_at ? current.failures : 0) + 1
        captures.attempts.set(row.name, { createdAt: row.created_at, at: Date.now(), failures })
        if (failures >= MAX_CAPTURE_FAILURES) {
          ctx.logger?.warn?.(
            'dsh-sbx: cannot record the SSH host key of %s after %d attempts, leaving it to ssh.hostKeys: %s',
            alias, failures, error?.message ?? error,
          )
        } else {
          ctx.logger?.warn?.('dsh-sbx: cannot record the SSH host key of %s yet: %s', alias, error?.message ?? error)
        }
      })
      .finally(() => captures.inFlight.delete(row.name))
  }
}

/** Machines this bundle created in dsh-remote, keyed by sandbox name. */
function readRemoteState() {
  try {
    const parsed = JSON.parse(readFileSync(REMOTE_STATE_FILE, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/** Remember which sandbox a dsh-remote machine was created for. */
function writeRemoteState(next) {
  mkdirSync(STATE_DIR, { recursive: true })
  writeFileSync(REMOTE_STATE_FILE, `${JSON.stringify(next, null, 2)}\n`)
}

/**
 * Whether the system OpenSSH client resolves this alias to a Docker Sandboxes
 * proxy. dsh-remote's system-ssh backend dials the alias by name, and its
 * config parser reads `Host` blocks but not `Match` blocks, so only a concrete
 * block in ~/.ssh/config (directly or through `Include`) makes it reachable.
 * @param alias - SSH destination, such as `dsh-probe.sbx`.
 */
function aliasVisibleToSsh(alias) {
  try {
    const out = execFileSync('ssh', ['-G', alias], {
      encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'],
    })
    return /^proxycommand\s+.*\bsbx\b/im.test(out)
  } catch {
    return false
  }
}

const remoteSync = { busy: false, warned: new Set() }

/**
 * Register each exposed sandbox as a machine in the optional dsh-remote plugin
 * when its API is present and `ssh` resolves the alias. dsh-remote then drives
 * the sandbox over its own system-ssh backend: no execution-host daemon and no
 * node:v8 frames, so it works in the Desktop application too. Machines are
 * removed with their sandbox; a machine the user deleted is not put back.
 * @param ctx - owns logging and the plugin lifetime.
 * @param rows - usable sandbox rows.
 * @param config - plugin settings.
 */
function syncRemoteMachines(ctx, rows, config) {
  if (config.dshRemote !== true) return
  let api
  try {
    api = ctx.get?.('dshRemote')
  } catch {
    api = undefined
  }
  if (api === undefined || api.apiVersion !== 1 || remoteSync.busy) return
  remoteSync.busy = true
  const run = async () => {
    try {
      const state = readRemoteState()
      let changed = false
      const listed = await api.listMachines()
      const present = new Set((listed?.machines ?? []).map(machine => machine.id))
      for (const [name, entry] of Object.entries(state)) {
        const id = entry?.id
        if (rows.some(row => row.name === name)) {
          if (id !== undefined && !present.has(id) && entry.declined !== true) {
            // The user removed it from dsh-remote; do not add it back.
            state[name] = { ...entry, declined: true }
            changed = true
          }
          continue
        }
        if (id !== undefined && present.has(id)) {
          try {
            await api.removeMachine(id)
          } catch {
            // A machine that is already gone needs no removal.
          }
        }
        delete state[name]
        changed = true
      }
      for (const row of rows) {
        if (state[row.name] !== undefined) continue
        const alias = `${row.name}.sbx`
        if (!aliasVisibleToSsh(alias)) {
          if (!remoteSync.warned.has(row.name)) {
            remoteSync.warned.add(row.name)
            ctx.logger?.warn?.(
              'dsh-sbx: dsh-remote cannot reach %s because ssh does not resolve it. Add "Include %s" to ~/.ssh/config to let dsh-remote use the sandbox too.',
              alias, CONFIG_FILE,
            )
          }
          continue
        }
        const id = `sbx-${row.name}`
        try {
          await api.upsertMachine({
            id,
            name: `Docker Sandbox ${row.name}`,
            host: alias,
            useSshConfig: true,
            backend: 'openssh',
          })
          state[row.name] = { id }
          changed = true
          ctx.logger?.info?.('dsh-sbx: registered %s as dsh-remote machine %s', alias, id)
        } catch (error) {
          if (!remoteSync.warned.has(row.name)) {
            remoteSync.warned.add(row.name)
            ctx.logger?.warn?.('dsh-sbx: cannot register %s in dsh-remote: %s', alias, error?.message ?? error)
          }
        }
      }
      if (changed) writeRemoteState(state)
    } catch (error) {
      ctx.logger?.warn?.('dsh-sbx: dsh-remote sync failed: %s', error?.message ?? error)
    } finally {
      remoteSync.busy = false
    }
  }
  void run()
}

/**
 * The daemon protocol encodes frames with node:v8. The Desktop Host runs under
 * Electron's V8, which writes format 0xff10; the daemon runs stock Node, which
 * reads only 0xff0f. The rest of the payload is compatible, so the shim below
 * rewrites byte 1 of each host-to-daemon frame and reports nothing else.
 */
const SHIM_FILTER = [
  '// Rewrites the Electron host frame version (0xff10) to the stock Node one (0xff0f).',
  "import { spawn } from 'node:child_process'",
  'const [real, ...args] = process.argv.slice(2)',
  "const child = spawn(real, args, { stdio: ['pipe', 'inherit', 'inherit'] })",
  'let pending = Buffer.alloc(0)',
  "process.stdin.on('data', (chunk) => {",
  '  pending = Buffer.concat([pending, chunk])',
  '  while (pending.length >= 4) {',
  '    const size = pending.readUInt32BE(0)',
  '    if (pending.length < 4 + size) break',
  '    const payload = pending.subarray(4, 4 + size)',
  "    if (payload.length > 1 && payload[0] === 0xff && payload[1] === 0x10) payload[1] = 0x0f",
  '    child.stdin.write(pending.subarray(0, 4 + size))',
  '    pending = pending.subarray(4 + size)',
  '  }',
  '})',
  "process.stdin.on('end', () => { if (pending.length > 0) child.stdin.write(pending); child.stdin.end() })",
  "child.on('exit', (code) => process.exit(code ?? 0))",
].join('\n') + '\n'

/** The `ssh.node` shim that filters only a daemon launch and passes everything else through. */
function shimNodeSource(realNode) {
  const quoted = `'${String(realNode).replaceAll("'", "'\\''")}'`
  return [
    '#!/bin/sh',
    '# Node shim for the exec-host daemon. Fixes the host frame version when the',
    '# daemon is launched (serve --stdio); every other invocation is plain node.',
    `REAL=${quoted}`,
    'case " $* " in',
    `  *" serve --stdio "*) exec "$REAL" '${SHIM_FILTER_PATH}' "$REAL" "$@" ;;`,
    `  *" serve --stdio") exec "$REAL" '${SHIM_FILTER_PATH}' "$REAL" "$@" ;;`,
    '  *) exec "$REAL" "$@" ;;',
    'esac',
    '',
  ].join('\n')
}

/** Run one command over the generated SSH configuration and capture its output. */
function sshRun(alias, command, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('ssh', [
      '-F', CONFIG_FILE, '-T',
      '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
      '-o', `UserKnownHostsFile=${KNOWN_HOSTS_FILE} /dev/null`,
      '-o', 'ConnectTimeout=20',
      '--', alias, command,
    ], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    const timer = setTimeout(() => child.kill(), options.timeoutMs ?? 30000)
    child.on('error', (error) => { clearTimeout(timer); reject(error) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
    child.stdin.end(options.input ?? '')
  })
}

/** Remember which sandbox instance carries the shim. */
function readShimState() {
  try {
    const parsed = JSON.parse(readFileSync(SHIM_STATE_FILE, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeShimState(next) {
  mkdirSync(STATE_DIR, { recursive: true })
  writeFileSync(SHIM_STATE_FILE, `${JSON.stringify(next, null, 2)}\n`)
}

/**
 * Install the frame shim into one sandbox: the filter, the `ssh.node` wrapper and
 * the executable bit. The real node is resolved inside the sandbox, so the shim
 * works wherever the image put it. A sandbox without Node cannot host the daemon
 * anyway; say so once rather than writing a shim that cannot run.
 */
async function installNodeShim(alias) {
  const found = await sshRun(alias, 'command -v node 2>/dev/null || true')
  const realNode = found.stdout.split('\n').map(line => line.trim()).find(line => line.startsWith('/'))
  if (realNode === undefined) throw new Error('no node on PATH inside the sandbox')
  const write = async (path, content) => {
    const result = await sshRun(alias, `mkdir -p '${SHIM_DIR}' && cat > '${path}'`, { input: content })
    if (result.code !== 0) throw new Error(result.stderr.trim() || `ssh exited ${result.code}`)
  }
  await write(SHIM_FILTER_PATH, SHIM_FILTER)
  await write(SHIM_PATH, shimNodeSource(realNode))
  const chmod = await sshRun(alias, `chmod +x '${SHIM_PATH}'`)
  if (chmod.code !== 0) throw new Error(chmod.stderr.trim() || `ssh exited ${chmod.code}`)
}

const shimInstalls = { inFlight: new Set(), attempts: new Map() }

/**
 * Put the frame shim into every running sandbox. Connections start a stopped
 * sandbox, so the trust policy gates this exactly like host-key capture: with
 * `running` a sandbox gets the shim on the refresh after it starts.
 */
function installNodeShims(ctx, rows, config) {
  if (!config.nodeShim || config.trust === 'none') return
  const state = readShimState()
  for (const row of rows) {
    if (config.trust === 'running' && row.status !== 'running') continue
    if (state[row.name] === row.created_at) continue
    if (shimInstalls.inFlight.has(row.name)) continue
    const attempt = shimInstalls.attempts.get(row.name)
    if (attempt !== undefined && attempt.createdAt === row.created_at && Date.now() - attempt.at < RETRY_AFTER_MS) continue
    shimInstalls.inFlight.add(row.name)
    shimInstalls.attempts.set(row.name, { createdAt: row.created_at, at: Date.now() })
    const alias = `${row.name}.sbx`
    installNodeShim(alias)
      .then(() => {
        const next = readShimState()
        next[row.name] = row.created_at
        writeShimState(next)
        ctx.logger?.info?.('dsh-sbx: installed the frame shim into %s', alias)
      })
      .catch((error) => {
        ctx.logger?.warn?.('dsh-sbx: cannot install the frame shim into %s: %s', alias, error?.message ?? error)
      })
      .finally(() => shimInstalls.inFlight.delete(row.name))
  }
}

/**
 * Write the configuration when the sandbox list changed, keeping the previous
 * file when `sbx` cannot answer so a transient failure does not drop hosts.
 */
function refresh(ctx, sbx, config) {
  let rows
  try {
    rows = listSandboxes(sbx)
  } catch (error) {
    ctx.logger?.warn?.('dsh-sbx: cannot list Docker Sandboxes: %s', error?.message ?? error)
    return
  }
  for (const row of rows) {
    if (usable(row, config) || captures.reported.has(row.name)) continue
    captures.reported.add(row.name)
    const reason = row.mount_missing === true || row.workspace_missing === true
      ? 'its workspace or host mount is missing'
      : 'the plugin settings exclude it'
    ctx.logger?.info?.('dsh-sbx: not exposing %s: %s', row.name, reason)
  }
  const exposed = rows.filter(row => usable(row, config))
  const next = render(exposed, sbx)
  let previous
  try {
    previous = readFileSync(CONFIG_FILE, 'utf8')
  } catch {
    previous = undefined
  }
  if (previous !== next) {
    mkdirSync(STATE_DIR, { recursive: true })
    writeFileSync(CONFIG_FILE, next)
    ctx.logger?.info?.('dsh-sbx: exposed %d Docker Sandbox host(s) to Sessions', exposed.length)
  }
  recordHostKeys(ctx, sbx, exposed, config)
  syncRemoteMachines(ctx, exposed, config)
  installNodeShims(ctx, exposed, config)
}

/**
 * The shipped exec-host daemon codec is `node:v8`, and the daemon is pinned to stock
 * Node. Electron writes a newer serialization format that stock Node refuses, so a
 * Host running under Electron can register an execution host but never complete the
 * handshake. Say so once instead of leaving the first tool call to explain it.
 * https://github.com/deepseek-ai/deepseek-harness/discussions/15441
 */
function warnAboutFrameCodec(ctx) {
  const { electron, v8 } = process.versions
  if (electron === undefined) return
  ctx.logger?.warn?.(
    'dsh-sbx: this Host runs under Electron (versions.electron %s, V8 %s). The shipped execution daemon runs stock Node, which cannot decode Electron-written frames, so selecting a sandbox Host fails at the handshake. Run DSH from the CLI until https://github.com/deepseek-ai/deepseek-harness/discussions/15441 is fixed.',
    electron, v8,
  )
}

/** Start one refresh now and repeat it until the plugin is disposed. */
export function apply(ctx, config) {
  const settingsValue = settings(config)
  const sbx = resolveSbx()
  warnAboutFrameCodec(ctx)
  refresh(ctx, sbx, settingsValue)
  const timer = setInterval(() => refresh(ctx, sbx, settingsValue), settingsValue.refreshMs)
  timer.unref?.()
  ctx.effect(() => () => clearInterval(timer), 'dsh-sbx.configgen')
}
