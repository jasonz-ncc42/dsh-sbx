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

/** Cordis plugin name. */
export const name = 'sandbox-sbx'

/**
 * @param ctx - owns the seam registration and logging.
 * @param config - `sandbox` names the Docker Sandbox to run in; `sbx` overrides the executable.
 */
export function apply(ctx, config) {
  const sandbox = config?.sandbox
  if (typeof sandbox !== 'string' || sandbox === '') {
    throw new Error('sandbox-sbx: config.sandbox must name a Docker Sandbox')
  }
  const sbx = typeof config.sbx === 'string' && config.sbx !== '' ? config.sbx : 'sbx'

  const provider = {
    /**
     * @param argv - exact argv about to be spawned, program first.
     * @param policy - the per-call file-effect policy.
     */
    async confine(argv, policy) {
      // The caller asked for no confinement; wrapping would change its meaning.
      if (policy?.mode === 'danger-full-access') {
        return { argv: [...argv], enforcement: 'none', denialSignatures: [], runnerFailureRules: [] }
      }
      return {
        argv: [sbx, 'exec', sandbox, '--', ...argv],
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

  if (ctx.get('sandbox') !== undefined) {
    // Another provider owns the seam. Publish a marker so an operator can confirm
    // this module loaded, and leave the working sandbox untouched.
    ctx.provide('sandboxSbx', { sandbox, confine: provider.confine })
    ctx.logger?.warn?.(
      'sandbox-sbx: the sandbox seam is already provided, so commands stay local. Disable the local `sandbox` row to run them in Docker Sandbox %s.',
      sandbox,
    )
    return
  }

  ctx.provide('sandbox', provider)
  ctx.logger?.info?.('sandbox-sbx: confined commands now run in Docker Sandbox %s', sandbox)
}
