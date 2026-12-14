/**
 * The subset of an `sbx ls --format json` row this bundle relies on.
 *
 * `sbx` is an external program, so the JSON is untrusted input: every field is
 * checked before it is used.
 */
export interface SandboxRow {
    name: string;
    status?: string;
    created_at?: string;
    mount_missing?: boolean;
    workspace_missing?: boolean;
}
/**
 * Validate the rows `sbx ls` printed. Rows without a usable name are dropped;
 * optional fields keep their value only when it has the expected type.
 * @param parsed - the JSON decoded from `sbx ls --format json`.
 * @returns the validated rows.
 */
export declare function parseSandboxRows(parsed: unknown): SandboxRow[];
//# sourceMappingURL=sandbox-list.d.ts.map