// Verifies the personal-workspace absorb SQL (src/lib/workspace-emptiness.ts and the statements in
// absorbPersonalWorkspaces, src/lib/workspace-invitations.ts) on PGlite, an in-process Postgres, loaded with the
// full schema. Not part of CI: it needs the prisma CLI and @electric-sql/pglite (already in node_modules via prisma).
//   npx prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script > /tmp/nexus-schema.sql
//   npx tsx scripts/verify-workspace-absorb-pglite.ts /tmp/nexus-schema.sql
// Single connection: it checks what is deleted and what is kept, not lock contention between sessions.
import { readFileSync } from "node:fs"
import { PGlite } from "@electric-sql/pglite"
import { WORKSPACE_REFERENCES_SQL, workspaceBlockersSql, type WorkspaceReference } from "../src/lib/workspace-emptiness"

const ddl = readFileSync(process.argv[2], "utf8")
const db = new PGlite()
let fails = 0
const check = (name: string, ok: boolean, detail?: unknown) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail !== undefined ? " " + JSON.stringify(detail) : ""}`); if (!ok) fails++ }

async function absorb(wid: string, uid: string) {
  return db.transaction(async (tx) => {
    await tx.query(`SELECT "id" FROM "Workspace" WHERE "id" = $1 FOR UPDATE`, [wid])
    const owner = await tx.query(`SELECT 1 FROM "WorkspaceMember" WHERE "workspaceId" = $1 AND "userId" = $2 AND "role" = 'ONE_ABOVE_ALL'`, [wid, uid])
    if (owner.rows.length === 0) return { deleted: false, blockers: ["not-sole-owner"] }
    const refs = (await tx.query<WorkspaceReference>(WORKSPACE_REFERENCES_SQL)).rows
    const blockers = (await tx.query<{ table: string }>(workspaceBlockersSql(refs), [wid, uid])).rows.map((r) => r.table)
    if (blockers.length) return { deleted: false, blockers }
    const del = await tx.query(`DELETE FROM "Workspace" WHERE "id" = $1`, [wid])
    return { deleted: del.affectedRows === 1, blockers }
  })
}
const exists = async (wid: string) => (await db.query(`SELECT 1 FROM "Workspace" WHERE id = $1`, [wid])).rows.length === 1

async function main() {
  await db.exec(ddl)
  const refs = (await db.query<WorkspaceReference>(WORKSPACE_REFERENCES_SQL)).rows
  const tables = new Set(refs.map((r) => r.table.replace(/"/g, "")))
  check(`catalog lists every FK to Workspace (${refs.length})`, refs.length === (ddl.match(/REFERENCES "Workspace"\("id"\)/g) ?? []).length, [...tables].sort())
  check("Goal, DocTemplate, WorkspaceInvitation, Project, WorkspaceMember among them", ["Goal", "DocTemplate", "WorkspaceInvitation", "Project", "WorkspaceMember"].every((t) => tables.has(t)))

  await db.exec(`INSERT INTO "User"(id,name,email,"updatedAt") VALUES ('u1','U1','u1@x.test',now()),('u2','U2','u2@x.test',now())`)
  let n = 0
  const ws = async () => {
    const id = `w${++n}`
    await db.query(`INSERT INTO "Workspace"(id,name,slug,"updatedAt") VALUES ($1,$1,$1,now())`, [id])
    await db.query(`INSERT INTO "WorkspaceMember"(id,"userId","workspaceId",role) VALUES ($1,'u1',$2,'ONE_ABOVE_ALL')`, [`m-${id}`, id])
    return id
  }

  let w = await ws()
  let r = await absorb(w, "u1")
  check("empty personal workspace is deleted, with the membership", r.deleted && !(await exists(w)) && (await db.query(`SELECT 1 FROM "WorkspaceMember" WHERE "workspaceId"=$1`, [w])).rows.length === 0, r)

  w = await ws()
  await db.query(`INSERT INTO "Goal"(id,title,"updatedAt","workspaceId","ownerId") VALUES ('g1','G',now(),$1,'u1')`, [w])
  r = await absorb(w, "u1")
  check("only a Goal -> kept", !r.deleted && (await exists(w)) && r.blockers.includes("Goal"), r)

  w = await ws()
  await db.query(`INSERT INTO "DocTemplate"(id,title,"updatedAt","workspaceId") VALUES ('t1','T',now(),$1)`, [w])
  r = await absorb(w, "u1")
  check("only a DocTemplate -> kept", !r.deleted && (await exists(w)) && r.blockers.includes("DocTemplate"), r)

  w = await ws()
  await db.query(`INSERT INTO "Project"(id,name,"updatedAt","workspaceId") VALUES ('p1','P',now(),$1)`, [w])
  r = await absorb(w, "u1")
  check("a Project -> kept", !r.deleted && (await exists(w)) && r.blockers.includes("Project"), r)

  w = await ws()
  await db.query(`INSERT INTO "WorkspaceMember"(id,"userId","workspaceId",role) VALUES ('m-other','u2',$1,'STAFF')`, [w])
  r = await absorb(w, "u1")
  check("another member -> kept", !r.deleted && (await exists(w)) && r.blockers.includes("WorkspaceMember"), r)

  w = await ws()
  await db.query(`UPDATE "WorkspaceMember" SET role='STAFF' WHERE "workspaceId"=$1`, [w])
  r = await absorb(w, "u1")
  check("invitee not One Above All there -> kept", !r.deleted && (await exists(w)), r)

  w = await ws()
  await db.query(`INSERT INTO "WorkspaceInvitation"(id,"updatedAt","expiresAt","workspaceId","inviteeId","inviterId") VALUES ('i1',now(),now(),$1,'u2','u1')`, [w])
  r = await absorb(w, "u1")
  check("a pending invitation sent from it -> kept", !r.deleted && (await exists(w)) && r.blockers.includes("WorkspaceInvitation"), r)

  console.log(fails ? `${fails} FAILED` : "ALL PASSED")
  process.exit(fails ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(2) })
