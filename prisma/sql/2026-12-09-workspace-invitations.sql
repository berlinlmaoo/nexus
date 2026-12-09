-- bluegreen: expand   (additive: one new enum + one new table; safe BEFORE the deploy)
-- Workspace invitations need the invitee's consent (security fix, owner 9 Dec 2026). POST /api/workspaces/members
-- used to make an EXISTING account a WorkspaceMember on the spot. It now writes a PENDING "WorkspaceInvitation";
-- only the invitee's accept creates the membership. One row per (workspace, invitee), refreshed on re-invite.
--
-- Expand-only and idempotent: CREATE TYPE / TABLE / INDEX guarded, foreign keys added only if missing. Safe BEFORE
-- the deploy: the running build never reads this table. Nothing existing is altered or dropped.
--   nexus-sql.sh <env> apply prisma/sql/2026-12-09-workspace-invitations.sql
-- Names follow Prisma's conventions so `prisma migrate diff` sees no drift.

SET lock_timeout = '5s';

BEGIN;

DO $$ BEGIN
  CREATE TYPE "WorkspaceInvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "WorkspaceInvitation" (
    "id" TEXT NOT NULL,
    "role" "WorkspaceRole" NOT NULL DEFAULT 'STAFF',
    "attendanceRole" "AttendanceRole" NOT NULL DEFAULT 'NONE',
    "status" "WorkspaceInvitationStatus" NOT NULL DEFAULT 'PENDING',
    "version" INTEGER NOT NULL DEFAULT 1,
    "absorbPersonalWorkspace" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "respondedAt" TIMESTAMP(3),
    "workspaceId" TEXT NOT NULL,
    "inviteeId" TEXT NOT NULL,
    "inviterId" TEXT NOT NULL,

    CONSTRAINT "WorkspaceInvitation_pkey" PRIMARY KEY ("id")
);

-- For a database that ran an earlier draft of this file (before "version" existed). No-op otherwise.
ALTER TABLE "WorkspaceInvitation" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1;

CREATE UNIQUE INDEX IF NOT EXISTS "WorkspaceInvitation_workspaceId_inviteeId_key" ON "WorkspaceInvitation" ("workspaceId", "inviteeId");
CREATE INDEX IF NOT EXISTS "WorkspaceInvitation_inviteeId_status_idx" ON "WorkspaceInvitation" ("inviteeId", "status");
CREATE INDEX IF NOT EXISTS "WorkspaceInvitation_workspaceId_status_idx" ON "WorkspaceInvitation" ("workspaceId", "status");
CREATE INDEX IF NOT EXISTS "WorkspaceInvitation_inviterId_idx" ON "WorkspaceInvitation" ("inviterId");

DO $$ BEGIN
  ALTER TABLE "WorkspaceInvitation" ADD CONSTRAINT "WorkspaceInvitation_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "WorkspaceInvitation" ADD CONSTRAINT "WorkspaceInvitation_inviteeId_fkey"
    FOREIGN KEY ("inviteeId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "WorkspaceInvitation" ADD CONSTRAINT "WorkspaceInvitation_inviterId_fkey"
    FOREIGN KEY ("inviterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMIT;
