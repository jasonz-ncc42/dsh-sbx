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
import type { Context } from '@deepseek-ai/cordis';
/** Cordis plugin name. */
export declare const name = "sandbox-sbx";
/**
 * @param ctx - owns the seam registration and logging.
 * @param config - `sandbox` names the Docker Sandbox to run in; `sbx` overrides the executable.
 */
export declare function apply(ctx: Context, config: unknown): void;
//# sourceMappingURL=sandbox.d.ts.map