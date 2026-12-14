/**
 * The subset of an `sbx ls --format json` row this bundle relies on.
 *
 * `sbx` is an external program, so the JSON is untrusted input: every field is
 * checked before it is used.
 */
export interface SandboxRow {
  name: string
  status?: string
  created_at?: string
  mount_missing?: boolean
  workspace_missing?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** The raw row array, accepting both the plain-array and `{ sandboxes }` shapes. */
function rawRows(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) return parsed
  if (isRecord(parsed) && Array.isArray(parsed.sandboxes)) return parsed.sandboxes
  return []
}

/**
 * Validate the rows `sbx ls` printed. Rows without a usable name are dropped;
 * optional fields keep their value only when it has the expected type.
 * @param parsed - the JSON decoded from `sbx ls --format json`.
 * @returns the validated rows.
 */
export function parseSandboxRows(parsed: unknown): SandboxRow[] {
  const rows: SandboxRow[] = []
  for (const item of rawRows(parsed)) {
    if (!isRecord(item)) continue
    const name = item.name
    if (typeof name !== 'string' || name === '') continue
    const row: SandboxRow = { name }
    if (typeof item.status === 'string') row.status = item.status
    if (typeof item.created_at === 'string') row.created_at = item.created_at
    if (item.mount_missing === true) row.mount_missing = true
    if (item.workspace_missing === true) row.workspace_missing = true
    rows.push(row)
  }
  return rows
}
