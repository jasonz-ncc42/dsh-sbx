/**
 * Answer the DeepSeek Harness sandbox seam with Docker Sandboxes instead of a
 * host runner. `dsh-bash-sandbox` asks `ctx.sandbox.confine(argv, policy)` for
 * the argv to spawn, so returning `sbx exec <name> -- <argv>` runs the command
 * inside the microVM while the Host process stays where it is.
 *
 * This exists because the shipped execution-host transport cannot reach a
 * daemon from the Desktop application: its frame codec is node:v8, and
 * Electron's V8 writes a format stock Node refuses
 * (https://github.com/deepseek-ai/deepseek-harness/discussions/15441). This
 * seam crosses no process boundary, so it works in both surfaces.
 *
 * Enable it by disabling the `sandbox` row and inserting this module; see the
 * README. File tools stay on the Host, so the sandbox needs the workspace
 * mounted at the same absolute path for both sides to see one project.
 */
import type { Context } from '@deepseek-ai/cordis'

/** Cordis plugin name. */
export const name = 'sandbox-sbx'

/** How often the seam is re-checked while another provider still holds it, in milliseconds. */
const SEAM_RETRY_MS = 250

/** Takes to wait for another provider to release the seam before giving up. */
const SEAM_RETRIES = 240

interface SandboxConfig {
  sandbox: string
  sbx: string
}

interface SandboxPolicy {
  workspaceRoot?: string
}

interface SandboxConfinement {
  argv: string[]
  enforcement: 'full'
  denialSignatures: string[]
  runnerFailureRules: string[]
}

interface SandboxProvider {
  confine(argv: string[], policy?: SandboxPolicy): Promise<SandboxConfinement>
  describe(): Promise<undefined>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readConfig(config: unknown): SandboxConfig {
  if (!isRecord(config) || typeof config.sandbox !== 'string' || config.sandbox === '') {
    throw new Error('sandbox-sbx: config.sandbox must name a Docker Sandbox')
  }
  const sbx = typeof config.sbx === 'string' && config.sbx !== '' ? config.sbx : 'sbx'
  return { sandbox: config.sandbox, sbx }
}

/**
 * @param ctx - owns the seam registration and logging.
 * @param config - `sandbox` names the Docker Sandbox to run in; `sbx` overrides the executable.
 */
export function apply(ctx: Context, config: unknown): void {
  const { sandbox, sbx } = readConfig(config)

  const provider: SandboxProvider = {
    /**
     * @param argv - exact argv about to be spawned, program first.
     * @param policy - the per-call file-effect policy.
     */
    async confine(argv, policy) {
      // Every mode runs in the sandbox, including danger-full-access: the point
      // of this provider is that the VM, not the host, is the boundary. A
      // danger-full-access session means "no host-side restrictions", and the
      // command still stays inside the microVM. Passing argv through would put
      // it back on the host, which is exactly what the user asked to avoid.
      const workdir = policy?.workspaceRoot
      const args: string[] = [sbx, 'exec']
      if (typeof workdir === 'string' && workdir !== '') args.push('-w', workdir)
      args.push(sandbox, '--', ...argv)
      return {
        argv: args,
        enforcement: 'full',
        // sbx itself reports denials through the sandbox filesystem, not a runner.
        denialSignatures: ['permission denied', 'read-only file system'],
        runnerFailureRules: [],
      }
    },
    /** No runner identity is known before the first command; report nothing. */
    async describe() {
      return undefined
    },
  }

  /**
   * Take the seam when it is free, or wait while the row being disabled still
   * holds it. In one profile recomposition the old provider can still answer
   * `ctx.get('sandbox')` while this plugin starts, so a single attempt at apply
   * time is not enough: the old provider is disposed a moment later.
   * @returns whether this provider now owns the seam.
   */
  function takeSeam(): boolean {
    // ctx.get('sandbox') reports only an *active* provider, while ctx.provide
    // rejects any registered one. During a profile recomposition the provider
    // being disabled is still registered for a moment, so a plain check thinks
    // the seam is free and the provide throws, which kills this fibre. Try the
    // provide and treat a rejection as "not yet".
    try {
      ctx.provide('sandbox', provider)
    } catch {
      return false
    }
    ctx.logger.info('sandbox-sbx: confined commands now run in Docker Sandbox %s', sandbox)
    return true
  }

  if (!takeSeam()) {
    let attempts = 0
    const timer = setInterval(() => {
      if (takeSeam()) {
        clearInterval(timer)
        return
      }
      attempts += 1
      if (attempts >= SEAM_RETRIES) {
        clearInterval(timer)
        ctx.logger.warn(
          'sandbox-sbx: the sandbox seam is still held after %d seconds, so commands stay local. Disable the local `sandbox` row and reload this profile.',
          Math.round((attempts * SEAM_RETRY_MS) / 1000),
        )
      }
    }, SEAM_RETRY_MS)
    timer.unref()
    ctx.effect(() => () => clearInterval(timer), 'sandbox-sbx')
  }
}
