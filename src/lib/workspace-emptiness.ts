// "Is this personal workspace empty?", decided from the database's own foreign keys (PR #8 review, 9 Dec 2026).
//
// absorbPersonalWorkspace deletes a workspace, and a Workspace delete cascades into every table that references it.
// A hand-picked list of "content" tables missed some (Goal, DocTemplate, ...: anything added later would be missed
// too), so a workspace holding only those counted as empty and lost them. Instead the list of referencing tables is
// read from pg_constraint at the moment of the delete, inside the same transaction that holds the Workspace row lock:
// every table with a foreign key to "Workspace" is checked, including ones added after this was written.
//
// Pure SQL builders, no imports: lib/workspace-invitations.ts runs them through Prisma, and they can be run as-is
// against any Postgres (the PR verified them on PGlite with the full schema).

/** Every (table, column) with a foreign key to "Workspace". `table` is regclass text (quoted when needed). */
export const WORKSPACE_REFERENCES_SQL = `
SELECT c.conrelid::regclass::text AS "table", quote_ident(a.attname) AS "column"
FROM pg_constraint c
JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
WHERE c.contype = 'f' AND c.confrelid = '"Workspace"'::regclass
ORDER BY 1, 2`

export type WorkspaceReference = { table: string; column: string }

// Identifiers come from the catalog, never from a request; still, refuse anything that is not a plain identifier
// before it is spliced into SQL.
const IDENT = /^(?:"[A-Za-z_][A-Za-z0-9_]*"|[a-z_][a-z0-9_]*)$/

/** The membership row the invitee may have there: theirs, as One Above All. Everything else blocks the delete. */
const OWN_MEMBERSHIP_TABLE = '"WorkspaceMember"'

/**
 * One query listing the tables that still hold something in workspace $1, other than the One Above All membership
 * of user $2. Empty result = nothing would be lost by deleting the workspace. Throws on an unexpected identifier.
 */
export function workspaceBlockersSql(refs: WorkspaceReference[]): string {
  // WorkspaceMember always references Workspace; without it the catalog read went wrong (and $2 would be unused).
  if (!refs.some((r) => r.table === OWN_MEMBERSHIP_TABLE)) throw new Error("WorkspaceMember not among the references to Workspace: refusing to treat a workspace as empty")
  const parts = refs.map(({ table, column }) => {
    if (!IDENT.test(table) || !IDENT.test(column)) throw new Error(`unexpected identifier in Workspace reference: ${table}.${column}`)
    const label = table.replace(/"/g, "")
    const own = table === OWN_MEMBERSHIP_TABLE ? ` AND NOT (t."userId" = $2 AND t."role" = 'ONE_ABOVE_ALL')` : ""
    return `(SELECT '${label}'::text AS "table" FROM ${table} t WHERE t.${column} = $1${own} LIMIT 1)`
  })
  return `SELECT DISTINCT "table" FROM (\n  ${parts.join("\n  UNION ALL\n  ")}\n) blockers`
}
