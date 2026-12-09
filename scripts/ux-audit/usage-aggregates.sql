-- =====================================================================================================
-- NEXUS UX audit: usage aggregates (read-only)
-- =====================================================================================================
--
-- WHAT THIS IS
--   One plain SQL file, run top to bottom by any Postgres client against a copy of the NEXUS database
--   (psql -f, DBeaver, TablePlus, node-postgres ...). It opens a READ ONLY transaction, emits one result
--   set per query (Q00, Q01, ...), and ends with ROLLBACK. Nothing is written: no temp tables, no
--   functions, no DDL. The only "set" calls are transaction-local settings (SET LOCAL / set_config(...,
--   true)) that hold the time window and the minimum group size; they vanish at ROLLBACK.
--   Q00 must run first in the same session: every later query reads the window it sets.
--
-- PRIVACY RULES THE QUERIES FOLLOW
--   * Output is aggregate only: counts, rates, medians per feature / flow / category / month / role.
--     No result column holds a name, email, phone, IP, user agent, id, coordinate, file URL or free
--     text. Ids appear only inside joins and CTEs; message/subject text is read only by the keyword
--     buckets in Q80-Q82, which return a theme label and a count.
--   * k-anonymity: every group with fewer than ux.k (5) distinct people, or fewer than 5 rows where no
--     person is involved, is dropped (HAVING ... >= ux.k). A missing row means "fewer than 5".
--   * The GIDEON bot account (User.email = 'gideon@znetworks.id', src/lib/gideon-identity.ts:12) is
--     excluded from "people" counts; it is used only to tell GIDEON replies from human ones.
--
-- WINDOW AND PERFORMANCE
--   * Window = the current month to date plus the previous ux.months (6) full months, in WIB (UTC+7).
--     Change the one literal below. Months are labelled 'YYYY-MM' in WIB.
--   * Timestamps in this schema are UTC "timestamp without time zone" (Prisma default).
--   * Each query filters on its table's timestamp first; most of those columns are indexed
--     (AuditLog.createdAt, Post/PrintJob/GideonCreditUsage.createdAt, the (userId, createdAt) indexes).
--     Message, Task, Comment and AttendanceRecord have no timestamp-only index, so Q02, Q30-Q33 and
--     Q40-Q41 scan those tables once each. statement_timeout caps any single query at 5 minutes.
--
-- -----------------------------------------------------------------------------------------------------
-- SIGNALS MAP: where usage is recorded server-side (paths and lines as of origin/dev f29ec4ff)
-- -----------------------------------------------------------------------------------------------------
--   Generic logs
--   * AuditLog (action, entityType, userId = actor, createdAt). Written only through logAudit /
--     logAuditBatch / logViewOncePerDay (src/lib/audit.ts:21, :73, :112) from ~220 call sites. The
--     main pairs: create|update|delete x task, project, doc, comment, attachment, attendance_record
--     (check-in src/app/api/attendance/check-in/route.ts:401, check-out .../check-out/route.ts:384),
--     attendance_request (create|grant, .../attendance/requests/route.ts:909; day-off board
--     .../attendance/dayoffs/route.ts:221), attendance_correction, complaint
--     (src/app/api/complaints/route.ts:160, [id]/route.ts:79), pipeline_deal, legal_*, vault_*,
--     form, post, invite, workspace_member; login x user; view x person_report / member_record;
--     export x pipeline_deal; print; restore; GIDEON_CREDITS_OVERRIDE_SET|CLEARED. -> Q03.
--   * ActivityLog (action, userId, taskId, projectId): task events only.
--     "created task" src/lib/task-create.ts:145 and src/lib/meeting-notes.ts:788,
--     "changed status" src/lib/task-update.ts:336, "deleted task" src/lib/task-delete.ts:88,
--     "added comment" src/app/api/tasks/[taskId]/comments/route.ts:115 and
--       src/app/api/forms/my-submissions/[submissionId]/comments/route.ts:42,
--     "added assignee" / "removed assignee" src/app/api/tasks/[taskId]/assignees/route.ts:70 / :148,
--     "duplicated task" / "copied task" src/app/api/tasks/[taskId]/duplicate/route.ts:274,
--     "created task from form" src/app/api/forms/[formId]/submit/route.ts:731,
--     "automation_executed" / "automation_failed" src/lib/automation-engine.ts:238,
--     "GIDEON_TASK_CREATED" / "GIDEON_TASK_UPDATED" src/app/api/gideon/tools/route.ts:1134 / :1213,
--     "GIDEON_COMMENT_ADDED" src/lib/gideon-triggers.ts:333. -> Q04.
--   * UserSession (createdAt, lastActiveAt throttled, client = X-Nexus-Client "ios/..", "android/..",
--     "web/.." or null for plain browsers) src/lib/user-sessions.ts:79, :126, :132. -> Q01.
--
--   Flow: attendance check-in / check-out
--   * AttendanceRecord, one per user per day: created at check-in (check-in/route.ts:275), closed at
--     check-out (check-out/route.ts:277). Fields used: status (CHECKED_IN | COMPLETED | INCOMPLETE,
--     src/lib/attendance.ts:1095), checkInStatus (LATE), lateMinutes, checkInOffline/checkOutOffline
--     (queued offline, sent later), checkInSuspect/checkInSimulated (integrity), checkInFaceCount /
--     checkOutFaceCount (0 = no face in the selfie, set by cron/attendance-face-check), checkInClient
--     (web | ios-app | android-app | legacy-app), outsideStage (outside | warned | auto_checked_out,
--     src/lib/attendance-location.ts:491), checkOutOffsite + checkOutApproval (PENDING | APPROVED |
--     REJECTED, decided at src/app/api/attendance/offsite-checkouts/[recordId]/route.ts:61, escalated
--     by cron/attendance-escalation/route.ts:101). -> Q10-Q12.
--   * AttendanceOutage (server-side outage that blocked check-in), AttendanceSuspectReview (verdicts),
--     AttendanceWarning (level). -> Q13.
--   * NOT recorded: refused check-in attempts (401/403/409/422/400 in check-in/route.ts:33-205 are
--     returned to the client and only reach the process log, never the DB).
--
--   Flow: leave / permission (izin, sakit, cuti, day off, red date)
--   * AttendanceRequest (type LEAVE | SICK | PERMIT | DAY_OFF | RED_DATE; status PENDING | APPROVED |
--     REJECTED | CANCELED; createdAt, reviewedAt, escalatedAt, approvalSource, evidenceMissing,
--     reportDelayMinutes). Created src/app/api/attendance/requests/route.ts:870 and
--     .../attendance/dayoffs/route.ts:195; approve/reject .../requests/[requestId]/route.ts:162-171;
--     cancel by requester (PENDING only) same file :87; cancelled by offboarding src/lib/offboarding.ts:221.
--     "Auto: ..." reasons are system deductions (src/app/api/attendance/requests/route.ts:122), not
--     user requests. Who filed it comes from the matching AuditLog row (create|grant, actor userId).
--     -> Q20-Q22.
--
--   Flow: tasks
--   * Task (status TODO | IN_PROGRESS | IN_REVIEW | DONE | CANCELLED, createdAt, dueDate, completedAt),
--     Comment, TaskAssignee, ActivityLog above. -> Q30-Q33.
--
--   Flow: chat (Messages tab)
--   * Message (createdAt, kind USER | SYSTEM, attachmentType, replyToId) written at
--     src/app/api/conversations/[conversationId]/messages/route.ts:232 (people) and
--     src/lib/chat-system.ts:50 (system lines); Conversation.type DM | GROUP | PROJECT. -> Q40-Q41.
--
--   Flow: approvals
--   * Leave/permission requests (above), off-site check-outs (above), AttendanceCorrection (PENDING |
--     APPROVED | REJECTED, decidedAt; src/lib/attendance-correction.ts:297), GideonProposal (PENDING |
--     APPLYING | APPLIED | DISCARDED | FAILED, decidedAt; src/app/api/gideon/tools/route.ts:1971,
--     src/app/api/gideon/proposals/[id]/route.ts:59), PeerReport (PENDING | VERIFIED | REJECTED |
--     WITHDRAWN, reviewedAt), LegalRequest (rejectedAt, doneAt). -> Q50.
--
--   GIDEON
--   * GideonRun (trigger CHAT | MENTION | SCHEDULE | TICKET | REFLECTION; status RUNNING | SUCCEEDED |
--     FAILED; durationMs) src/lib/gideon-runs.ts:247. GideonCreditUsage (trigger, tier, credits,
--     fallback) src/lib/gideon-credits.ts:359. -> Q05-Q06.
--
--   Tickets (GIDEON Support complaints)
--   * Complaint (category, status OPEN | AWAITING_DECISION | IN_REVIEW | RESOLVED | CLOSED, createdAt,
--     resolvedAt, resolvedById, gideonReview* = state of a currently failing GIDEON review; cleared on
--     success at src/lib/gideon-ticket.ts:595). Filed src/app/api/complaints/route.ts:156.
--   * ComplaintMessage (fromReviewer; author = GIDEON for its answers, src/lib/gideon-ticket.ts:584).
--   * ComplaintEvent.action: filed (complaints/route.ts:156), status (from/to; GIDEON OPEN ->
--     AWAITING_DECISION gideon-ticket.ts:610; human take-over -> IN_REVIEW
--     complaints/[id]/messages/route.ts:42; manual status complaints/[id]/route.ts:76; GIDEON resolve
--     gideon/tools/route.ts:2062), correction_proposed (attendance-correction.ts:297),
--     correction_approved / correction_rejected (complaints/[id]/correction/route.ts:308, :208).
--     -> Q70-Q82.
--
--   Other areas (feature usage view, Q02): Home (AnnouncementSeen), Messages (Message),
--   Calendar (TeamCalendarEvent, RoomBooking), Inbox (Notification, Q07), Projects (Task, Comment,
--   Attachment, Doc, SheetCellRevision, SheetComment, TimeEntry, ProofAnnotation, StatusUpdate,
--   FormSubmission), More (Attendance, Tickets, Reports=PeerReport, Threads=Post, Z Vault=VaultItem /
--   VaultShare, Pipeline=PipelineDealChange, Meeting notes=MeetingNote, Print=PrintJob,
--   Legal=LegalRequest, Leaderboard=QuestClaim), GIDEON (GideonRun). Area names follow the iOS tab bar
--   (apps/ios/Sources/AppRouter.swift:7, More menu apps/ios/Sources/Views/RootView.swift:199); web
--   reaches the same features from different places, so "area" is a grouping, not a screen.
--
-- -----------------------------------------------------------------------------------------------------
-- GAPS: what cannot be measured from the database
-- -----------------------------------------------------------------------------------------------------
--   * Anything before a request reaches the server: screens and tabs opened, taps, scroll depth,
--     forms started and abandoned (a leave form opened and closed, a chat draft never sent, a ticket
--     started and dropped), time spent on a screen, search queries with no click.
--   * Refused requests: validation errors and 4xx answers (e.g. check-in outside the geofence, missing
--     selfie, "already checked in") are not stored; only the success path writes rows. Server logs
--     (pm2 / docker) hold them for their retention period only.
--   * Reads: viewing a task, a doc, the calendar, the leaderboard, the home feed or a notification
--     leaves no row (except AuditLog "view" for person reports / member records, once per day).
--     Notification has a read flag but no read time.
--   * Client crashes, slow screens, offline retries that never reached the server, push delivery.
--   * Sessions: UserSession keeps only the first and the last activity per session, so "active days"
--     and session length are approximate; plain browsers report no client/platform.
--   Smallest privacy-safe fix (proposal only): a first-party counter endpoint the apps call with
--   {event_name from a fixed allow-list, screen, app version, platform} and no user id, aggregated
--   server-side into daily counts per event (a daily salted hash only to count distinct devices, salt
--   discarded each day); funnel events for the five main flows (opened -> submitted -> success | error
--   code), plus a counter of 4xx reasons on check-in and request creation. No third-party SDK, no raw
--   event retention beyond the daily rollup.
--
-- -----------------------------------------------------------------------------------------------------
-- QUERY INDEX
--   Q00 window + k            Q01 active users (sessions) by platform   Q02 feature usage ranking
--   Q03 AuditLog actions      Q04 ActivityLog actions                  Q05 GIDEON runs
--   Q06 GIDEON credits        Q07 notifications (Inbox)
--   Q10-Q13 attendance        Q20-Q22 leave/permission                 Q30-Q33 tasks
--   Q40-Q41 chat              Q50 approvals                            Q60-Q62 other More items
--   Q70-Q76 tickets           Q80-Q82 ticket themes (keyword buckets)
-- =====================================================================================================

BEGIN TRANSACTION READ ONLY;

SET LOCAL statement_timeout = '300s';
SET LOCAL TIME ZONE 'UTC';
SET LOCAL ux.months = '6';   -- <== THE WINDOW: number of full months before the current one (WIB)
SET LOCAL ux.k = '5';        -- <== minimum group size (people, or rows when no person is involved)

-- Q00 | Window and settings. Also fixes ux.since (UTC start of the window) for every later query.
SELECT
  set_config('ux.since',
    ((date_trunc('month', now() AT TIME ZONE 'Asia/Jakarta')
      - make_interval(months => current_setting('ux.months')::int))
      - interval '7 hours')::timestamp(0)::text,
    true)                                              AS window_start_utc,
  (now() AT TIME ZONE 'UTC')::timestamp(0)::text       AS window_end_utc,
  current_setting('ux.months')::int                    AS full_months_before_current,
  current_setting('ux.k')::int                         AS k_min_group;

-- Q01 | Active users per month from sessions, by platform (all areas). A user counts in a month when a
--       session of theirs started or was last active in it. platform 'ALL' = distinct across platforms.
WITH bot AS (SELECT id FROM "User" WHERE email = 'gideon@znetworks.id'),
s AS (
  SELECT us."userId", us.client,
         to_char(us."createdAt" + interval '7 hours', 'YYYY-MM') AS month
  FROM "UserSession" us
  WHERE us."createdAt" >= current_setting('ux.since')::timestamp
  UNION
  SELECT us."userId", us.client,
         to_char(us."lastActiveAt" + interval '7 hours', 'YYYY-MM')
  FROM "UserSession" us
  WHERE us."lastActiveAt" >= current_setting('ux.since')::timestamp
)
SELECT month,
       CASE WHEN GROUPING(p.platform) = 1 THEN 'ALL' ELSE p.platform END AS platform,
       count(DISTINCT p."userId") AS active_users
FROM (
  SELECT s.month, s."userId",
         CASE WHEN s.client LIKE 'ios/%' THEN 'ios-app'
              WHEN s.client LIKE 'android/%' THEN 'android-app'
              WHEN s.client LIKE 'web/%' THEN 'web (client header)'
              WHEN s.client IS NULL THEN 'browser / unknown'
              ELSE 'other' END AS platform
  FROM s
  WHERE s."userId" NOT IN (SELECT id FROM bot)
) p
GROUP BY GROUPING SETS ((p.month, p.platform), (p.month))
HAVING count(DISTINCT p."userId") >= current_setting('ux.k')::int
ORDER BY month, platform;

-- Q02 | Feature usage ranking (all areas). One row per grain:
--         feature_month  events + distinct users per area/feature/month
--         feature_total  same over the whole window, with share of all active people in the window
--         feature_role   whole window per workspace role (highest role a person holds)
--         all_month      distinct people doing anything below, per month (event-based MAU)
--         all_role_month same per role
--       Ranking = order by grain, users desc. Events are server writes (a "use" that saves something).
WITH bot AS (SELECT id FROM "User" WHERE email = 'gideon@znetworks.id'),
since AS (SELECT current_setting('ux.since')::timestamp AS t),
roles AS (
  SELECT wm."userId", min(wm.role)::text AS role   -- enum order: ONE_ABOVE_ALL < BOD < MANAGER < STAFF
  FROM "WorkspaceMember" wm GROUP BY wm."userId"
),
ev AS (
  -- Home
  SELECT 'Home' AS area, 'Announcement seen' AS feature, x."userId" AS uid, x."seenAt" AS at
    FROM "AnnouncementSeen" x, since WHERE x."seenAt" >= since.t
  -- Messages
  UNION ALL SELECT 'Messages', 'Chat message sent (' || c.type::text || ')', m."userId", m."createdAt"
    FROM "Message" m JOIN "Conversation" c ON c.id = m."conversationId", since
    WHERE m."createdAt" >= since.t AND m.kind = 'USER'
  UNION ALL SELECT 'Messages', 'Chat attachment sent', m."userId", m."createdAt"
    FROM "Message" m, since WHERE m."createdAt" >= since.t AND m.kind = 'USER' AND m."attachmentType" IS NOT NULL
  UNION ALL SELECT 'Messages', 'Chat reply (quoted)', m."userId", m."createdAt"
    FROM "Message" m, since WHERE m."createdAt" >= since.t AND m.kind = 'USER' AND m."replyToId" IS NOT NULL
  -- Calendar
  UNION ALL SELECT 'Calendar', 'Team calendar event created', x."createdById", x."createdAt"
    FROM "TeamCalendarEvent" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'Calendar', 'Room booked', x."createdById", x."createdAt"
    FROM "RoomBooking" x, since WHERE x."createdAt" >= since.t
  -- Projects
  UNION ALL SELECT 'Projects', 'Task created', x."creatorId", x."createdAt"
    FROM "Task" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'Projects', 'Task completed', x."completedById", x."completedAt"
    FROM "Task" x, since WHERE x."completedAt" >= since.t AND x."completedById" IS NOT NULL
  UNION ALL SELECT 'Projects', 'Task comment', x."userId", x."createdAt"
    FROM "Comment" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'Projects', 'Comment reaction', x."userId", x."createdAt"
    FROM "CommentReaction" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'Projects', 'Task like', x."userId", x."createdAt"
    FROM "TaskLike" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'Projects', 'Task assignee change', x."userId", x."createdAt"
    FROM "ActivityLog" x, since WHERE x."createdAt" >= since.t AND x.action IN ('added assignee', 'removed assignee')
  UNION ALL SELECT 'Projects', 'Task status change', x."userId", x."createdAt"
    FROM "ActivityLog" x, since WHERE x."createdAt" >= since.t AND x.action = 'changed status'
  UNION ALL SELECT 'Projects', 'File attached to task', x."uploaderId", x."createdAt"
    FROM "Attachment" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'Projects', 'Proof annotation', x."userId", x."createdAt"
    FROM "ProofAnnotation" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'Projects', 'Doc created', x."authorId", x."createdAt"
    FROM "Doc" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'Projects', 'Sheet cell edited', x."authorId", x."createdAt"
    FROM "SheetCellRevision" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'Projects', 'Sheet comment', x."authorId", x."createdAt"
    FROM "SheetComment" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'Projects', 'Time entry logged', x."userId", x."startTime"
    FROM "TimeEntry" x, since WHERE x."startTime" >= since.t
  UNION ALL SELECT 'Projects', 'Project status update', x."authorId", x."createdAt"
    FROM "StatusUpdate" x, since WHERE x."createdAt" >= since.t
  -- More
  UNION ALL SELECT 'More', 'Attendance check-in', x."userId", x."checkInAt"
    FROM "AttendanceRecord" x, since WHERE x."checkInAt" >= since.t
  UNION ALL SELECT 'More', 'Attendance check-out', x."userId", x."checkOutAt"
    FROM "AttendanceRecord" x, since WHERE x."checkOutAt" >= since.t
  UNION ALL SELECT 'More', CASE WHEN r."userId" = a."userId" THEN 'Leave/permission request filed (self)'
                                ELSE 'Leave/permission set for someone else' END, a."userId", a."createdAt"
    FROM "AuditLog" a JOIN "AttendanceRequest" r ON r.id = a."entityId", since
    WHERE a."createdAt" >= since.t AND a."entityType" = 'attendance_request' AND a.action IN ('create', 'grant')
  UNION ALL SELECT 'More', 'Leave/permission request reviewed', x."reviewedById", x."reviewedAt"
    FROM "AttendanceRequest" x, since WHERE x."reviewedAt" >= since.t AND x."reviewedById" IS NOT NULL
  UNION ALL SELECT 'More', 'Off-site check-out reviewed', x."checkOutApprovedById", x."checkOutApprovedAt"
    FROM "AttendanceRecord" x, since WHERE x."checkOutApprovedAt" >= since.t AND x."checkOutApprovedById" IS NOT NULL
  UNION ALL SELECT 'More', 'Form submitted', x."submitterId", x."createdAt"
    FROM "FormSubmission" x, since WHERE x."createdAt" >= since.t AND x."submitterId" IS NOT NULL
  UNION ALL SELECT 'More', 'Ticket filed', x."reporterId", x."createdAt"
    FROM "Complaint" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'More', 'Ticket message (reporter)', x."authorId", x."createdAt"
    FROM "ComplaintMessage" x, since WHERE x."createdAt" >= since.t AND NOT x."fromReviewer"
  UNION ALL SELECT 'More', 'Ticket message (reviewer)', x."authorId", x."createdAt"
    FROM "ComplaintMessage" x, since WHERE x."createdAt" >= since.t AND x."fromReviewer"
  UNION ALL SELECT 'More', 'Peer report filed', x."reporterId", x."createdAt"
    FROM "PeerReport" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'More', 'Threads post', x."authorId", x."createdAt"
    FROM "Post" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'More', 'Threads comment', x."authorId", x."createdAt"
    FROM "PostComment" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'More', 'Threads like', x."userId", x."createdAt"
    FROM "PostLike" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'More', 'Z Vault upload', x."uploaderId", x."createdAt"
    FROM "VaultItem" x, since WHERE x."createdAt" >= since.t AND x.kind <> 'FOLDER'
  UNION ALL SELECT 'More', 'Z Vault share link', x."createdById", x."createdAt"
    FROM "VaultShare" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'More', 'Pipeline deal edit', x."userId", x."createdAt"
    FROM "PipelineDealChange" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'More', 'Meeting notes recorded', x."createdById", x."createdAt"
    FROM "MeetingNote" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'More', 'Print job', x."userId", x."createdAt"
    FROM "PrintJob" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'More', 'Legal request', x."requesterId", x."createdAt"
    FROM "LegalRequest" x, since WHERE x."createdAt" >= since.t
  UNION ALL SELECT 'More', 'Leaderboard quest claimed', x."userId", x."claimedAt"
    FROM "QuestClaim" x, since WHERE x."claimedAt" >= since.t
  UNION ALL SELECT 'More', 'Settings: profile / security change', a."userId", a."createdAt"
    FROM "AuditLog" a, since WHERE a."createdAt" >= since.t
      AND a."entityType" IN ('user_profile', 'user_avatar', 'user_password', 'passkey', 'notificationPreference', 'user_session', 'user_sessions')
  -- GIDEON
  UNION ALL SELECT 'GIDEON', 'GIDEON ' || lower(x.trigger), x."userId", x."startedAt"
    FROM "GideonRun" x, since WHERE x."startedAt" >= since.t AND x.trigger IN ('CHAT', 'MENTION') AND x."userId" IS NOT NULL
  -- Sign-in
  UNION ALL SELECT 'Auth', 'Sign-in', a."userId", a."createdAt"
    FROM "AuditLog" a, since WHERE a."createdAt" >= since.t AND a.action = 'login' AND a."entityType" = 'user'
),
e AS (
  SELECT ev.area, ev.feature, ev.uid, coalesce(r.role, 'NO_WORKSPACE') AS role,
         to_char(ev.at + interval '7 hours', 'YYYY-MM') AS month
  FROM ev LEFT JOIN roles r ON r."userId" = ev.uid
  WHERE ev.uid IS NOT NULL AND ev.uid NOT IN (SELECT id FROM bot)
),
total AS (SELECT count(DISTINCT uid) AS n FROM e)
SELECT
  CASE WHEN GROUPING(area, feature, month, role) = 1  THEN 'feature_month'
       WHEN GROUPING(area, feature, month, role) = 3  THEN 'feature_total'
       WHEN GROUPING(area, feature, month, role) = 2  THEN 'feature_role'
       WHEN GROUPING(area, feature, month, role) = 13 THEN 'all_month'
       WHEN GROUPING(area, feature, month, role) = 12 THEN 'all_role_month'
  END AS grain,
  CASE WHEN GROUPING(area) = 1 THEN 'ALL' ELSE area END       AS area,
  CASE WHEN GROUPING(feature) = 1 THEN 'ALL' ELSE feature END AS feature,
  CASE WHEN GROUPING(month) = 1 THEN 'ALL' ELSE month END     AS month,
  CASE WHEN GROUPING(role) = 1 THEN 'ALL' ELSE role END       AS role,
  count(*)                                                    AS events,
  count(DISTINCT uid)                                         AS users,
  round(count(*)::numeric / count(DISTINCT uid), 1)           AS events_per_user,
  round(100.0 * count(DISTINCT uid) / nullif(max(total.n), 0), 1) AS pct_of_window_active_users
FROM e CROSS JOIN total
GROUP BY GROUPING SETS ((area, feature, month), (area, feature), (area, feature, role), (month), (month, role))
HAVING count(DISTINCT uid) >= current_setting('ux.k')::int
ORDER BY grain, users DESC, events DESC;

-- Q03 | AuditLog: every action x entityType per month (admin and back-office features, sign-ins,
--       exports, prints, restores). Long tail of features the per-table view in Q02 does not cover.
SELECT to_char(a."createdAt" + interval '7 hours', 'YYYY-MM') AS month,
       a."entityType" AS entity_type, a.action,
       count(*) AS events, count(DISTINCT a."userId") AS users
FROM "AuditLog" a
WHERE a."createdAt" >= current_setting('ux.since')::timestamp
  AND a."userId" NOT IN (SELECT id FROM "User" WHERE email = 'gideon@znetworks.id')
GROUP BY 1, 2, 3
HAVING count(DISTINCT a."userId") >= current_setting('ux.k')::int
ORDER BY month, events DESC;

-- Q04 | ActivityLog: task activity per action per month, incl. automation runs and GIDEON task writes
--       (GIDEON_* rows are attributed to the person GIDEON acted for).
SELECT to_char(x."createdAt" + interval '7 hours', 'YYYY-MM') AS month, x.action,
       count(*) AS events, count(DISTINCT x."userId") AS users
FROM "ActivityLog" x
WHERE x."createdAt" >= current_setting('ux.since')::timestamp
GROUP BY 1, 2
HAVING count(DISTINCT x."userId") >= current_setting('ux.k')::int
ORDER BY month, events DESC;

-- Q05 | GIDEON runs: per trigger x month, success / failure / still-running share and duration.
--       Flow: GIDEON (chat, @mention, schedules, ticket answers, reflections).
SELECT to_char(x."startedAt" + interval '7 hours', 'YYYY-MM') AS month, x.trigger,
       count(*) AS runs, count(DISTINCT x."userId") AS users,
       round(100.0 * count(*) FILTER (WHERE x.status = 'FAILED') / count(*), 1)    AS pct_failed,
       round(100.0 * count(*) FILTER (WHERE x.status = 'RUNNING') / count(*), 1)   AS pct_never_finished,
       round(100.0 * count(*) FILTER (WHERE x."routerRetry") / count(*), 1)        AS pct_router_retry,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY x."durationMs") / 1000.0)::numeric, 1) AS median_sec,
       round((percentile_cont(0.9) WITHIN GROUP (ORDER BY x."durationMs") / 1000.0)::numeric, 1) AS p90_sec,
       round(avg(x."toolCalls")::numeric, 1) AS avg_tool_calls
FROM "GideonRun" x
WHERE x."startedAt" >= current_setting('ux.since')::timestamp
GROUP BY 1, 2
HAVING count(*) >= current_setting('ux.k')::int
   AND (count(DISTINCT x."userId") >= current_setting('ux.k')::int OR x.trigger IN ('TICKET', 'SCHEDULE'))
ORDER BY month, runs DESC;

-- Q06 | GIDEON credit usage per trigger x tier x month: answers, people, credits, fallback share.
SELECT x."periodKey" AS period, x.trigger, x.tier,
       count(*) AS answers, count(DISTINCT x."userId") AS users,
       sum(x.credits) AS credits, round(avg(x.credits)::numeric, 1) AS avg_credits,
       round(100.0 * count(*) FILTER (WHERE x.fallback) / count(*), 1)  AS pct_fallback_model,
       round(100.0 * count(*) FILTER (WHERE x."overCredits" > 0) / count(*), 1) AS pct_over_budget
FROM "GideonCreditUsage" x
WHERE x."createdAt" >= current_setting('ux.since')::timestamp
GROUP BY 1, 2, 3
HAVING count(DISTINCT x."userId") >= current_setting('ux.k')::int
ORDER BY period, answers DESC;

-- Q07 | Inbox: notifications per type per month and the share still unread (no read timestamp exists).
SELECT to_char(n."createdAt" + interval '7 hours', 'YYYY-MM') AS month, n.type,
       count(*) AS sent, count(DISTINCT n."userId") AS recipients,
       round(100.0 * count(*) FILTER (WHERE NOT n.read) / count(*), 1) AS pct_unread
FROM "Notification" n
WHERE n."createdAt" >= current_setting('ux.since')::timestamp
GROUP BY 1, 2
HAVING count(DISTINCT n."userId") >= current_setting('ux.k')::int
ORDER BY month, sent DESC;

-- Q10 | Attendance check-in/out outcome per month x client: how many days end without a check-out,
--       are auto-closed, were sent offline, flagged suspect/simulated, had no face in the selfie, late.
SELECT to_char(r."attendanceDate", 'YYYY-MM') AS month,
       CASE WHEN GROUPING(coalesce(r."checkInClient", 'unknown')) = 1 THEN 'ALL'
            ELSE coalesce(r."checkInClient", 'unknown') END AS client,
       count(*) AS days, count(DISTINCT r."userId") AS users,
       round(100.0 * count(*) FILTER (WHERE r.status = 'COMPLETED') / count(*), 1)        AS pct_completed,
       round(100.0 * count(*) FILTER (WHERE r.status = 'INCOMPLETE') / count(*), 1)       AS pct_incomplete_no_checkout,
       round(100.0 * count(*) FILTER (WHERE r.status = 'CHECKED_IN') / count(*), 1)       AS pct_still_open,
       round(100.0 * count(*) FILTER (WHERE r."outsideStage" = 'auto_checked_out') / count(*), 1) AS pct_auto_checked_out,
       round(100.0 * count(*) FILTER (WHERE r."checkInOffline") / count(*), 1)            AS pct_checkin_offline,
       round(100.0 * count(*) FILTER (WHERE r."checkOutOffline") / count(*), 1)           AS pct_checkout_offline,
       round(100.0 * count(*) FILTER (WHERE r."checkInSuspect" OR r."checkOutSuspect") / count(*), 1) AS pct_suspect,
       round(100.0 * count(*) FILTER (WHERE r."checkInSimulated" OR r."checkOutSimulated") / count(*), 1) AS pct_simulated_location,
       round(100.0 * count(*) FILTER (WHERE r."checkInFaceCount" = 0 OR r."checkOutFaceCount" = 0) / count(*), 1) AS pct_no_face_in_selfie,
       round(100.0 * count(*) FILTER (WHERE r."checkInStatus" = 'LATE') / count(*), 1)    AS pct_late,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY r."lateMinutes") FILTER (WHERE r."checkInStatus" = 'LATE'))::numeric, 0) AS median_late_minutes,
       round(100.0 * count(*) FILTER (WHERE r."checkOutOffsite") / count(*), 1)           AS pct_offsite_checkout,
       round(100.0 * count(*) FILTER (WHERE r."correctedAt" IS NOT NULL) / count(*), 1)   AS pct_corrected_later
FROM "AttendanceRecord" r
WHERE r."attendanceDate" >= current_setting('ux.since')::timestamp
GROUP BY GROUPING SETS ((to_char(r."attendanceDate", 'YYYY-MM'), coalesce(r."checkInClient", 'unknown')),
                        (to_char(r."attendanceDate", 'YYYY-MM')))
HAVING count(DISTINCT r."userId") >= current_setting('ux.k')::int
ORDER BY month, client;

-- Q11 | Attendance: check-in hour (WIB) distribution vs late share, per client. Shows when people
--       check in and which hours carry the late penalties.
SELECT coalesce(r."checkInClient", 'unknown') AS client,
       extract(hour FROM r."checkInAt" + interval '7 hours')::int AS checkin_hour_wib,
       count(*) AS checkins, count(DISTINCT r."userId") AS users,
       round(100.0 * count(*) FILTER (WHERE r."checkInStatus" = 'LATE') / count(*), 1) AS pct_late
FROM "AttendanceRecord" r
WHERE r."attendanceDate" >= current_setting('ux.since')::timestamp AND r."checkInAt" IS NOT NULL
GROUP BY 1, 2
HAVING count(DISTINCT r."userId") >= current_setting('ux.k')::int
ORDER BY client, checkin_hour_wib;

-- Q12 | Attendance: off-site check-out approval flow per month: outcome, escalation, time to decision.
SELECT to_char(r."attendanceDate", 'YYYY-MM') AS month,
       coalesce(r."checkOutApproval", 'none') AS approval,
       count(*) AS checkouts, count(DISTINCT r."userId") AS users,
       round(100.0 * count(*) FILTER (WHERE r."escalatedAt" IS NOT NULL) / count(*), 1) AS pct_escalated,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM r."checkOutApprovedAt" - r."checkOutAt") / 3600))::numeric, 1) AS median_hours_to_decision,
       round((percentile_cont(0.9) WITHIN GROUP (ORDER BY extract(epoch FROM r."checkOutApprovedAt" - r."checkOutAt") / 3600))::numeric, 1) AS p90_hours_to_decision
FROM "AttendanceRecord" r
WHERE r."attendanceDate" >= current_setting('ux.since')::timestamp AND r."checkOutOffsite"
GROUP BY 1, 2
HAVING count(DISTINCT r."userId") >= current_setting('ux.k')::int
ORDER BY month, approval;

-- Q13 | Attendance: system-side failures and reviews per month: outages that blocked check-in (k applies
--       to outages too: a month with fewer than 5 outages shows no outage row),
--       suspect-review verdicts, warnings by level.
SELECT 'outage' AS kind, to_char(o."startedAt" + interval '7 hours', 'YYYY-MM') AS month,
       CASE WHEN o."blocksCheckIn" THEN 'blocked check-in' ELSE 'did not block' END AS detail,
       count(*) AS n, sum(o."minutesDown") AS total_minutes_down, NULL::bigint AS users
FROM "AttendanceOutage" o
WHERE o."startedAt" >= current_setting('ux.since')::timestamp
GROUP BY 1, 2, 3
HAVING count(*) >= current_setting('ux.k')::int
UNION ALL
SELECT 'suspect_review', to_char(v."reviewedAt" + interval '7 hours', 'YYYY-MM'), v.verdict,
       count(*), NULL, count(DISTINCT v."userId")
FROM "AttendanceSuspectReview" v
WHERE v."reviewedAt" >= current_setting('ux.since')::timestamp
GROUP BY 1, 2, 3
HAVING count(DISTINCT v."userId") >= current_setting('ux.k')::int
UNION ALL
SELECT 'warning', to_char(w."createdAt" + interval '7 hours', 'YYYY-MM'), coalesce(w.level, 'none'),
       count(*), NULL, count(DISTINCT w."userId")
FROM "AttendanceWarning" w
WHERE w."createdAt" >= current_setting('ux.since')::timestamp
GROUP BY 1, 2, 3
HAVING count(DISTINCT w."userId") >= current_setting('ux.k')::int
ORDER BY 1, 2, 3;

-- Q20 | Leave / permission requests: funnel per type x origin x month. Outcome shares (approved,
--       rejected, cancelled by the requester or offboarding, still pending), escalation, missing evidence.
--       origin: self = filed by the person; by_other = set by an admin/manager; auto = system deduction.
WITH req AS (
  SELECT r.*,
         CASE WHEN r.reason LIKE 'Auto:%' THEN 'auto'
              WHEN a."userId" IS NULL THEN 'unknown'
              WHEN a."userId" = r."userId" THEN 'self'
              ELSE 'by_other' END AS origin
  FROM "AttendanceRequest" r
  LEFT JOIN LATERAL (
    SELECT al."userId" FROM "AuditLog" al
    WHERE al."entityType" = 'attendance_request' AND al."entityId" = r.id AND al.action IN ('create', 'grant')
      AND al."createdAt" >= r."createdAt" - interval '1 minute'
    ORDER BY al."createdAt" LIMIT 1
  ) a ON true
  WHERE r."createdAt" >= current_setting('ux.since')::timestamp
)
SELECT CASE WHEN GROUPING(to_char(req."createdAt" + interval '7 hours', 'YYYY-MM')) = 1 THEN 'ALL'
            ELSE to_char(req."createdAt" + interval '7 hours', 'YYYY-MM') END AS month,
       req.type::text AS type, req.origin,
       count(*) AS requests, count(DISTINCT req."userId") AS users,
       round(100.0 * count(*) FILTER (WHERE req.status = 'APPROVED') / count(*), 1) AS pct_approved,
       round(100.0 * count(*) FILTER (WHERE req.status = 'REJECTED') / count(*), 1) AS pct_rejected,
       round(100.0 * count(*) FILTER (WHERE req.status = 'CANCELED') / count(*), 1) AS pct_canceled,
       round(100.0 * count(*) FILTER (WHERE req.status = 'PENDING') / count(*), 1)  AS pct_pending,
       round(100.0 * count(*) FILTER (WHERE req."escalatedAt" IS NOT NULL) / count(*), 1) AS pct_escalated,
       round(100.0 * count(*) FILTER (WHERE req."evidenceMissing") / count(*), 1) AS pct_evidence_missing,
       round(100.0 * count(*) FILTER (WHERE req."supportingDocumentUrl" IS NOT NULL) / count(*), 1) AS pct_with_document
FROM req
GROUP BY GROUPING SETS ((to_char(req."createdAt" + interval '7 hours', 'YYYY-MM'), req.type, req.origin),
                        (req.type, req.origin))
HAVING count(DISTINCT req."userId") >= current_setting('ux.k')::int
ORDER BY month, type, origin;

-- Q21 | Leave / permission: time to decision (created -> reviewed) and time to cancel (created ->
--       last update) per type x decided-by, whole window. Self-filed requests only.
WITH req AS (
  SELECT r.*
  FROM "AttendanceRequest" r
  WHERE r."createdAt" >= current_setting('ux.since')::timestamp AND r.reason NOT LIKE 'Auto:%'
    AND EXISTS (SELECT 1 FROM "AuditLog" al
                WHERE al."entityType" = 'attendance_request' AND al."entityId" = r.id
                  AND al.action = 'create' AND al."userId" = r."userId")
)
SELECT req.type::text AS type, req.status::text AS status,
       coalesce(req."approvalSource"::text, 'none') AS decided_by,
       count(*) AS requests, count(DISTINCT req."userId") AS users,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM req."reviewedAt" - req."createdAt") / 3600))::numeric, 1) AS median_hours_to_decision,
       round((percentile_cont(0.9) WITHIN GROUP (ORDER BY extract(epoch FROM req."reviewedAt" - req."createdAt") / 3600))::numeric, 1) AS p90_hours_to_decision,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM req."updatedAt" - req."createdAt") / 3600)
              FILTER (WHERE req.status = 'CANCELED'))::numeric, 1) AS median_hours_to_cancel
FROM req
GROUP BY 1, 2, 3
HAVING count(DISTINCT req."userId") >= current_setting('ux.k')::int
ORDER BY type, status, decided_by;

-- Q22 | Leave / permission: how far ahead people file (start date - created, days; negative = filed
--       after the day) per type, self-filed only, and the reported delay for after-the-fact sick/permit.
WITH req AS (
  SELECT r.*
  FROM "AttendanceRequest" r
  WHERE r."createdAt" >= current_setting('ux.since')::timestamp AND r.reason NOT LIKE 'Auto:%'
    AND EXISTS (SELECT 1 FROM "AuditLog" al
                WHERE al."entityType" = 'attendance_request' AND al."entityId" = r.id
                  AND al.action = 'create' AND al."userId" = r."userId")
)
SELECT req.type::text AS type, count(*) AS requests, count(DISTINCT req."userId") AS users,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM req."startDate" - req."createdAt") / 86400))::numeric, 1) AS median_days_ahead,
       round(100.0 * count(*) FILTER (WHERE req."startDate" < req."createdAt" - interval '1 day') / count(*), 1) AS pct_filed_after_the_day,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY req."reportDelayMinutes"))::numeric, 0) AS median_report_delay_minutes,
       round(avg(extract(epoch FROM req."endDate" - req."startDate") / 86400 + 1)::numeric, 1) AS avg_days_requested
FROM req
GROUP BY 1
HAVING count(DISTINCT req."userId") >= current_setting('ux.k')::int
ORDER BY requests DESC;

-- Q30 | Tasks created in the window, by creation month: where they stand now (done, cancelled, open,
--       overdue open, open with no assignee) and time to complete.
WITH t AS (
  SELECT x.*, EXISTS (SELECT 1 FROM "TaskAssignee" ta WHERE ta."taskId" = x.id) AS has_assignee
  FROM "Task" x
  WHERE x."createdAt" >= current_setting('ux.since')::timestamp
    AND x."creatorId" NOT IN (SELECT id FROM "User" WHERE email = 'gideon@znetworks.id')
)
SELECT to_char(t."createdAt" + interval '7 hours', 'YYYY-MM') AS month,
       CASE WHEN t."parentId" IS NULL THEN 'task' ELSE 'subtask' END AS level,
       count(*) AS tasks, count(DISTINCT t."creatorId") AS creators,
       round(100.0 * count(*) FILTER (WHERE t.status = 'DONE') / count(*), 1) AS pct_done,
       round(100.0 * count(*) FILTER (WHERE t.status = 'CANCELLED') / count(*), 1) AS pct_cancelled,
       round(100.0 * count(*) FILTER (WHERE t.status IN ('TODO', 'IN_PROGRESS', 'IN_REVIEW')) / count(*), 1) AS pct_open,
       round(100.0 * count(*) FILTER (WHERE t.status IN ('TODO', 'IN_PROGRESS', 'IN_REVIEW')
                                       AND t."dueDate" < (now() AT TIME ZONE 'UTC')) / count(*), 1) AS pct_open_overdue,
       round(100.0 * count(*) FILTER (WHERE t.status IN ('TODO', 'IN_PROGRESS', 'IN_REVIEW') AND NOT t.has_assignee) / count(*), 1) AS pct_open_unassigned,
       round(100.0 * count(*) FILTER (WHERE t."dueDate" IS NOT NULL) / count(*), 1) AS pct_with_due_date,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM t."completedAt" - t."createdAt") / 86400)
              FILTER (WHERE t.status = 'DONE'))::numeric, 1) AS median_days_to_done,
       round(100.0 * count(*) FILTER (WHERE t.status = 'DONE' AND t."dueDate" IS NOT NULL AND t."completedAt" > t."dueDate" + interval '1 day')
             / nullif(count(*) FILTER (WHERE t.status = 'DONE' AND t."dueDate" IS NOT NULL), 0), 1) AS pct_done_late
FROM t
GROUP BY 1, 2
HAVING count(DISTINCT t."creatorId") >= current_setting('ux.k')::int
ORDER BY month, level;

-- Q31 | Tasks: deletions vs creations per month (ActivityLog), the share of tasks deleted.
SELECT to_char(x."createdAt" + interval '7 hours', 'YYYY-MM') AS month,
       count(*) FILTER (WHERE x.action IN ('created task', 'created task from form', 'GIDEON_TASK_CREATED')) AS created,
       count(*) FILTER (WHERE x.action IN ('duplicated task', 'copied task')) AS duplicated,
       count(*) FILTER (WHERE x.action = 'deleted task') AS deleted,
       count(*) FILTER (WHERE x.action = 'changed status') AS status_changes,
       count(*) FILTER (WHERE x.action = 'automation_failed') AS automation_failed,
       count(*) FILTER (WHERE x.action = 'automation_executed') AS automation_ok,
       count(DISTINCT x."userId") AS users
FROM "ActivityLog" x
WHERE x."createdAt" >= current_setting('ux.since')::timestamp
GROUP BY 1
HAVING count(DISTINCT x."userId") >= current_setting('ux.k')::int
ORDER BY month;

-- Q32 | Tasks: collaboration depth for tasks created in the window: share with a comment, an
--       attachment, more than one assignee, subtasks; median comments per commented task.
WITH t AS (
  SELECT x.id, x."creatorId",
         (SELECT count(*) FROM "Comment" c WHERE c."taskId" = x.id) AS comments,
         (SELECT count(*) FROM "TaskAssignee" a WHERE a."taskId" = x.id) AS assignees,
         EXISTS (SELECT 1 FROM "Attachment" f WHERE f."taskId" = x.id) AS has_file,
         EXISTS (SELECT 1 FROM "Task" s WHERE s."parentId" = x.id) AS has_subtasks
  FROM "Task" x
  WHERE x."createdAt" >= current_setting('ux.since')::timestamp AND x."parentId" IS NULL
)
SELECT count(*) AS tasks, count(DISTINCT t."creatorId") AS creators,
       round(100.0 * count(*) FILTER (WHERE comments > 0) / count(*), 1) AS pct_with_comment,
       round(100.0 * count(*) FILTER (WHERE has_file) / count(*), 1) AS pct_with_attachment,
       round(100.0 * count(*) FILTER (WHERE assignees = 0) / count(*), 1) AS pct_no_assignee,
       round(100.0 * count(*) FILTER (WHERE assignees > 1) / count(*), 1) AS pct_multi_assignee,
       round(100.0 * count(*) FILTER (WHERE has_subtasks) / count(*), 1) AS pct_with_subtasks,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY comments) FILTER (WHERE comments > 0) AS median_comments_if_any
FROM t
HAVING count(DISTINCT t."creatorId") >= current_setting('ux.k')::int;

-- Q33 | Tasks: status mix right now of all open-or-recent work per status (snapshot), with age.
SELECT x.status::text AS status, count(*) AS tasks,
       count(DISTINCT x."creatorId") AS creators,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (now() AT TIME ZONE 'UTC') - x."updatedAt") / 86400))::numeric, 1) AS median_days_since_update
FROM "Task" x
WHERE x."updatedAt" >= current_setting('ux.since')::timestamp
GROUP BY 1
HAVING count(DISTINCT x."creatorId") >= current_setting('ux.k')::int
ORDER BY tasks DESC;

-- Q40 | Chat: messages per month x conversation type: senders, attachments, quoted replies, system lines.
SELECT to_char(m."createdAt" + interval '7 hours', 'YYYY-MM') AS month, c.type::text AS conversation_type,
       count(*) FILTER (WHERE m.kind = 'USER') AS messages,
       count(*) FILTER (WHERE m.kind <> 'USER') AS system_lines,
       count(DISTINCT m."userId") FILTER (WHERE m.kind = 'USER') AS senders,
       count(DISTINCT m."conversationId") AS active_conversations,
       round(100.0 * count(*) FILTER (WHERE m.kind = 'USER' AND m."attachmentType" IS NOT NULL)
             / nullif(count(*) FILTER (WHERE m.kind = 'USER'), 0), 1) AS pct_with_attachment,
       round(100.0 * count(*) FILTER (WHERE m.kind = 'USER' AND m."replyToId" IS NOT NULL)
             / nullif(count(*) FILTER (WHERE m.kind = 'USER'), 0), 1) AS pct_quoted_reply
FROM "Message" m JOIN "Conversation" c ON c.id = m."conversationId"
WHERE m."createdAt" >= current_setting('ux.since')::timestamp
GROUP BY 1, 2
HAVING count(DISTINCT m."userId") FILTER (WHERE m.kind = 'USER') >= current_setting('ux.k')::int
ORDER BY month, conversation_type;

-- Q41 | Chat: conversations created in the window per type: share never used (no message from a
--       person), share with only one person talking (no answer), and median minutes until a second
--       person first answers.
WITH conv AS (
  SELECT c.id, c.type::text AS type, c."createdAt",
         (SELECT count(*) FROM "Message" m WHERE m."conversationId" = c.id AND m.kind = 'USER') AS msgs,
         (SELECT count(DISTINCT m."userId") FROM "Message" m WHERE m."conversationId" = c.id AND m.kind = 'USER') AS speakers,
         (SELECT min(m2."createdAt") - min(m1."createdAt")
            FROM "Message" m1
            JOIN "Message" m2 ON m2."conversationId" = m1."conversationId" AND m2.kind = 'USER' AND m2."userId" <> m1."userId"
                             AND m2."createdAt" > m1."createdAt"
           WHERE m1."conversationId" = c.id AND m1.kind = 'USER'
             AND m1."createdAt" = (SELECT min(m0."createdAt") FROM "Message" m0 WHERE m0."conversationId" = c.id AND m0.kind = 'USER')
         ) AS to_first_answer,
         (SELECT count(*) FROM "ConversationMember" cm WHERE cm."conversationId" = c.id) AS members
  FROM "Conversation" c
  WHERE c."createdAt" >= current_setting('ux.since')::timestamp
)
SELECT type, count(*) AS conversations,
       round(100.0 * count(*) FILTER (WHERE msgs = 0) / count(*), 1) AS pct_never_used,
       round(100.0 * count(*) FILTER (WHERE speakers = 1) / count(*), 1) AS pct_no_answer,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM to_first_answer) / 60))::numeric, 1) AS median_minutes_to_first_answer,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY members) AS median_members
FROM conv
GROUP BY 1
HAVING count(*) >= current_setting('ux.k')::int
ORDER BY conversations DESC;

-- Q50 | Approvals across flows (whole window): created, outcome shares, median / p90 hours to decision.
--       leave_request = AttendanceRequest (self-filed), offsite_checkout = AttendanceRecord,
--       attendance_correction, gideon_proposal (GIDEON asks before writing), peer_report, legal_request.
WITH a AS (
  SELECT 'leave_request' AS flow, r."userId" AS uid, r.status::text AS status, r."createdAt" AS created, r."reviewedAt" AS decided
  FROM "AttendanceRequest" r
  WHERE r."createdAt" >= current_setting('ux.since')::timestamp AND r.reason NOT LIKE 'Auto:%'
  UNION ALL
  SELECT 'offsite_checkout', r."userId", coalesce(r."checkOutApproval", 'PENDING'), r."checkOutAt", r."checkOutApprovedAt"
  FROM "AttendanceRecord" r
  WHERE r."attendanceDate" >= current_setting('ux.since')::timestamp AND r."checkOutOffsite"
  UNION ALL
  SELECT 'attendance_correction', x."userId", x.status::text, x."createdAt", x."decidedAt"
  FROM "AttendanceCorrection" x WHERE x."createdAt" >= current_setting('ux.since')::timestamp
  UNION ALL
  SELECT 'gideon_proposal', x."userId", x.status, x."createdAt", x."decidedAt"
  FROM "GideonProposal" x WHERE x."createdAt" >= current_setting('ux.since')::timestamp
  UNION ALL
  SELECT 'peer_report', x."reporterId", x.status::text, x."createdAt", x."reviewedAt"
  FROM "PeerReport" x WHERE x."createdAt" >= current_setting('ux.since')::timestamp
  UNION ALL
  SELECT 'legal_request', x."requesterId",
         CASE WHEN x."rejectedAt" IS NOT NULL THEN 'REJECTED' WHEN x."doneAt" IS NOT NULL THEN 'DONE' ELSE 'OPEN:' || x."column" END,
         x."createdAt", coalesce(x."rejectedAt", x."doneAt")
  FROM "LegalRequest" x WHERE x."createdAt" >= current_setting('ux.since')::timestamp
)
SELECT flow, status, count(*) AS items, count(DISTINCT uid) AS users,
       round(100.0 * count(*) / sum(count(*)) OVER (PARTITION BY flow), 1) AS pct_of_shown_in_flow,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM decided - created) / 3600))::numeric, 1) AS median_hours_to_decision,
       round((percentile_cont(0.9) WITHIN GROUP (ORDER BY extract(epoch FROM decided - created) / 3600))::numeric, 1) AS p90_hours_to_decision
FROM a
GROUP BY 1, 2
HAVING count(DISTINCT uid) >= current_setting('ux.k')::int
ORDER BY flow, items DESC;

-- Q60 | Meeting notes: outcome of recordings per month (FAILED share, error codes), applied share.
SELECT to_char(x."createdAt" + interval '7 hours', 'YYYY-MM') AS month, x.status,
       coalesce(x."errorCode", '-') AS error_code,
       count(*) AS notes, count(DISTINCT x."createdById") AS users,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY x."durationSec") / 60)::numeric, 1) AS median_minutes_audio
FROM "MeetingNote" x
WHERE x."createdAt" >= current_setting('ux.since')::timestamp
GROUP BY 1, 2, 3
HAVING count(DISTINCT x."createdById") >= current_setting('ux.k')::int
ORDER BY month, notes DESC;

-- Q61 | Print: jobs per month x kind x status (failed share).
SELECT to_char(x."createdAt" + interval '7 hours', 'YYYY-MM') AS month, x.kind, x.status,
       count(*) AS jobs, count(DISTINCT x."userId") AS users, sum(x.pages * x.copies) AS sheets
FROM "PrintJob" x
WHERE x."createdAt" >= current_setting('ux.since')::timestamp
GROUP BY 1, 2, 3
HAVING count(DISTINCT x."userId") >= current_setting('ux.k')::int
ORDER BY month, jobs DESC;

-- Q62 | Calendar: room bookings and team events created per month and the share later cancelled.
SELECT 'room_booking' AS item, to_char(x."createdAt" + interval '7 hours', 'YYYY-MM') AS month,
       count(*) AS created, count(DISTINCT x."createdById") AS users,
       round(100.0 * count(*) FILTER (WHERE x.status = 'CANCELLED') / count(*), 1) AS pct_cancelled
FROM "RoomBooking" x WHERE x."createdAt" >= current_setting('ux.since')::timestamp
GROUP BY 1, 2 HAVING count(DISTINCT x."createdById") >= current_setting('ux.k')::int
UNION ALL
SELECT 'team_event', to_char(x."createdAt" + interval '7 hours', 'YYYY-MM'),
       count(*), count(DISTINCT x."createdById"),
       round(100.0 * count(*) FILTER (WHERE x.status = 'CANCELLED') / count(*), 1)
FROM "TeamCalendarEvent" x WHERE x."createdAt" >= current_setting('ux.since')::timestamp
GROUP BY 1, 2 HAVING count(DISTINCT x."createdById") >= current_setting('ux.k')::int
ORDER BY 1, 2;

-- =====================================================================================================
-- TICKETS (GIDEON Support complaints). Shared definitions, repeated in each query's CTE "tk":
--   gideon_answered  : a ComplaintMessage authored by GIDEON exists
--   human_answered   : a reviewer-side message by anyone else exists
--   escalated_human  : human_answered, or a status change made by a person other than the reporter
--                      and GIDEON (e.g. "Take it on" -> IN_REVIEW, manual resolve/close)
--   resolved_by      : gideon | human | open (resolvedById null and status not RESOLVED/CLOSED)
--   first response   : first reviewer-side message (GIDEON or human) after filing
--   reopened         : a status event leaving RESOLVED or CLOSED for an open status
-- Groups need >= k tickets AND >= k distinct reporters.
-- =====================================================================================================

-- Q70 | Tickets per category x current status, and per category x month filed.
SELECT 'by_status' AS grain, c.category::text AS category, c.status::text AS status_or_month,
       count(*) AS tickets, count(DISTINCT c."reporterId") AS reporters,
       round(100.0 * count(*) FILTER (WHERE c.anonymous) / count(*), 1) AS pct_anonymous
FROM "Complaint" c
WHERE c."createdAt" >= current_setting('ux.since')::timestamp
GROUP BY 1, 2, 3
HAVING count(*) >= current_setting('ux.k')::int AND count(DISTINCT c."reporterId") >= current_setting('ux.k')::int
UNION ALL
SELECT 'by_month', c.category::text, to_char(c."createdAt" + interval '7 hours', 'YYYY-MM'),
       count(*), count(DISTINCT c."reporterId"),
       round(100.0 * count(*) FILTER (WHERE c.anonymous) / count(*), 1)
FROM "Complaint" c
WHERE c."createdAt" >= current_setting('ux.since')::timestamp
GROUP BY 1, 2, 3
HAVING count(*) >= current_setting('ux.k')::int AND count(DISTINCT c."reporterId") >= current_setting('ux.k')::int
ORDER BY 1, 2, 3;

-- Q71 | Tickets: response and resolution times per category (hours; median and p90), plus 'ALL'.
WITH g AS (SELECT id FROM "User" WHERE email = 'gideon@znetworks.id'),
tk AS (
  SELECT c.category::text AS category, c."reporterId", c."createdAt", c."resolvedAt", c.status,
         (SELECT min(m."createdAt") FROM "ComplaintMessage" m WHERE m."complaintId" = c.id AND m."fromReviewer") AS first_reply,
         (SELECT min(m."createdAt") FROM "ComplaintMessage" m WHERE m."complaintId" = c.id AND m."authorId" IN (SELECT id FROM g)) AS first_gideon,
         (SELECT min(m."createdAt") FROM "ComplaintMessage" m WHERE m."complaintId" = c.id AND m."fromReviewer"
                                                              AND m."authorId" NOT IN (SELECT id FROM g)) AS first_human
  FROM "Complaint" c
  WHERE c."createdAt" >= current_setting('ux.since')::timestamp
)
SELECT coalesce(category, 'ALL') AS category, count(*) AS tickets, count(DISTINCT "reporterId") AS reporters,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_reply - "createdAt") / 3600))::numeric, 2) AS median_h_first_response,
       round((percentile_cont(0.9) WITHIN GROUP (ORDER BY extract(epoch FROM first_reply - "createdAt") / 3600))::numeric, 2) AS p90_h_first_response,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_gideon - "createdAt") / 3600))::numeric, 2) AS median_h_first_gideon,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_human - "createdAt") / 3600))::numeric, 2) AS median_h_first_human,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM "resolvedAt" - "createdAt") / 3600))::numeric, 1) AS median_h_to_resolve,
       round((percentile_cont(0.9) WITHIN GROUP (ORDER BY extract(epoch FROM "resolvedAt" - "createdAt") / 3600))::numeric, 1) AS p90_h_to_resolve,
       round(100.0 * count(*) FILTER (WHERE first_reply IS NULL) / count(*), 1) AS pct_no_reply_yet,
       round(100.0 * count(*) FILTER (WHERE status IN ('RESOLVED', 'CLOSED')) / count(*), 1) AS pct_resolved_or_closed
FROM tk
GROUP BY GROUPING SETS ((category), ())
HAVING count(*) >= current_setting('ux.k')::int AND count(DISTINCT "reporterId") >= current_setting('ux.k')::int
ORDER BY tickets DESC;

-- Q72 | Tickets: GIDEON vs humans per category: answered by GIDEON, escalated to a human, who resolved
--       it, GIDEON reviews currently failing (unreachable vs failed), still waiting on a decision.
WITH g AS (SELECT id FROM "User" WHERE email = 'gideon@znetworks.id'),
tk AS (
  SELECT c.category::text AS category, c."reporterId", c.status::text AS status,
         EXISTS (SELECT 1 FROM "ComplaintMessage" m WHERE m."complaintId" = c.id AND m."authorId" IN (SELECT id FROM g)) AS gideon_answered,
         EXISTS (SELECT 1 FROM "ComplaintMessage" m WHERE m."complaintId" = c.id AND m."fromReviewer"
                   AND m."authorId" NOT IN (SELECT id FROM g)) AS human_answered,
         EXISTS (SELECT 1 FROM "ComplaintEvent" e WHERE e."complaintId" = c.id AND e.action = 'status'
                   AND e."actorId" IS NOT NULL AND e."actorId" <> c."reporterId"
                   AND e."actorId" NOT IN (SELECT id FROM g)) AS human_status_change,
         CASE WHEN c."resolvedById" IN (SELECT id FROM g) THEN 'gideon'
              WHEN c."resolvedById" IS NOT NULL THEN 'human'
              WHEN c.status IN ('RESOLVED', 'CLOSED') THEN 'unknown'
              ELSE 'open' END AS resolved_by,
         CASE WHEN c."gideonReviewError" IS NULL THEN NULL
              WHEN c."gideonReviewError" = 'unreachable' THEN 'unreachable' ELSE 'failed' END AS gideon_failing
  FROM "Complaint" c
  WHERE c."createdAt" >= current_setting('ux.since')::timestamp
)
SELECT coalesce(category, 'ALL') AS category, count(*) AS tickets, count(DISTINCT "reporterId") AS reporters,
       round(100.0 * count(*) FILTER (WHERE gideon_answered) / count(*), 1) AS pct_gideon_answered,
       round(100.0 * count(*) FILTER (WHERE human_answered OR human_status_change) / count(*), 1) AS pct_escalated_to_human,
       round(100.0 * count(*) FILTER (WHERE gideon_answered AND NOT (human_answered OR human_status_change)) / count(*), 1) AS pct_gideon_only,
       round(100.0 * count(*) FILTER (WHERE resolved_by = 'gideon') / count(*), 1) AS pct_resolved_by_gideon,
       round(100.0 * count(*) FILTER (WHERE resolved_by = 'human') / count(*), 1) AS pct_resolved_by_human,
       round(100.0 * count(*) FILTER (WHERE status = 'AWAITING_DECISION') / count(*), 1) AS pct_awaiting_decision,
       round(100.0 * count(*) FILTER (WHERE status IN ('OPEN', 'AWAITING_DECISION', 'IN_REVIEW')) / count(*), 1) AS pct_still_open,
       round(100.0 * count(*) FILTER (WHERE gideon_failing = 'unreachable') / count(*), 1) AS pct_gideon_unreachable_now,
       round(100.0 * count(*) FILTER (WHERE gideon_failing = 'failed') / count(*), 1) AS pct_gideon_failed_now
FROM tk
GROUP BY GROUPING SETS ((category), ())
HAVING count(*) >= current_setting('ux.k')::int AND count(DISTINCT "reporterId") >= current_setting('ux.k')::int
ORDER BY tickets DESC;

-- Q73 | Tickets: reopen rate and back-and-forth per category (messages per ticket by side).
WITH tk AS (
  SELECT c.category::text AS category, c."reporterId",
         EXISTS (SELECT 1 FROM "ComplaintEvent" e WHERE e."complaintId" = c.id AND e.action = 'status'
                   AND e."fromStatus" IN ('RESOLVED', 'CLOSED') AND e."toStatus" IN ('OPEN', 'AWAITING_DECISION', 'IN_REVIEW')) AS reopened,
         (SELECT count(*) FROM "ComplaintMessage" m WHERE m."complaintId" = c.id AND NOT m."fromReviewer") AS reporter_msgs,
         (SELECT count(*) FROM "ComplaintMessage" m WHERE m."complaintId" = c.id AND m."fromReviewer") AS reviewer_msgs
  FROM "Complaint" c
  WHERE c."createdAt" >= current_setting('ux.since')::timestamp
)
SELECT coalesce(category, 'ALL') AS category, count(*) AS tickets, count(DISTINCT "reporterId") AS reporters,
       round(100.0 * count(*) FILTER (WHERE reopened) / count(*), 1) AS pct_reopened,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY reporter_msgs) AS median_reporter_msgs,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY reviewer_msgs) AS median_reviewer_msgs,
       round(100.0 * count(*) FILTER (WHERE reporter_msgs >= 3) / count(*), 1) AS pct_reporter_wrote_3plus
FROM tk
GROUP BY GROUPING SETS ((category), ())
HAVING count(*) >= current_setting('ux.k')::int AND count(DISTINCT "reporterId") >= current_setting('ux.k')::int
ORDER BY tickets DESC;

-- Q74 | Tickets: status transitions (from -> to) by who made them (gideon / reporter / reviewer).
SELECT coalesce(e."fromStatus", '-') AS from_status, coalesce(e."toStatus", '-') AS to_status,
       CASE WHEN e."actorId" IN (SELECT id FROM "User" WHERE email = 'gideon@znetworks.id') THEN 'gideon'
            WHEN e."actorId" = c."reporterId" THEN 'reporter'
            WHEN e."actorId" IS NULL THEN 'system'
            ELSE 'reviewer' END AS actor,
       count(*) AS transitions, count(DISTINCT c."reporterId") AS reporters
FROM "ComplaintEvent" e JOIN "Complaint" c ON c.id = e."complaintId"
WHERE e."createdAt" >= current_setting('ux.since')::timestamp AND e.action = 'status'
GROUP BY 1, 2, 3
HAVING count(*) >= current_setting('ux.k')::int AND count(DISTINCT c."reporterId") >= current_setting('ux.k')::int
ORDER BY transitions DESC;

-- Q75 | Tickets: attendance corrections raised from tickets (proposed / approved / rejected events)
--       and the decision status of the corrections themselves, per kind.
SELECT 'event' AS source, e.action AS detail, count(*) AS n, count(DISTINCT c."reporterId") AS reporters
FROM "ComplaintEvent" e JOIN "Complaint" c ON c.id = e."complaintId"
WHERE e."createdAt" >= current_setting('ux.since')::timestamp AND e.action LIKE 'correction_%'
GROUP BY 1, 2
HAVING count(DISTINCT c."reporterId") >= current_setting('ux.k')::int
UNION ALL
SELECT 'correction', x.kind::text || ' / ' || x.status::text, count(*), count(DISTINCT x."userId")
FROM "AttendanceCorrection" x
WHERE x."createdAt" >= current_setting('ux.since')::timestamp
GROUP BY 1, 2
HAVING count(DISTINCT x."userId") >= current_setting('ux.k')::int
ORDER BY 1, 3 DESC;

-- Q76 | Tickets: outcome by reporter's workspace role (role is the only person attribute used).
WITH roles AS (SELECT wm."userId", min(wm.role)::text AS role FROM "WorkspaceMember" wm GROUP BY wm."userId")
SELECT coalesce(r.role, 'NO_WORKSPACE') AS reporter_role, count(*) AS tickets, count(DISTINCT c."reporterId") AS reporters,
       round(100.0 * count(*) FILTER (WHERE c.status IN ('RESOLVED', 'CLOSED')) / count(*), 1) AS pct_resolved_or_closed
FROM "Complaint" c LEFT JOIN roles r ON r."userId" = c."reporterId"
WHERE c."createdAt" >= current_setting('ux.since')::timestamp AND NOT c.anonymous
GROUP BY 1
HAVING count(*) >= current_setting('ux.k')::int AND count(DISTINCT c."reporterId") >= current_setting('ux.k')::int
ORDER BY tickets DESC;

-- =====================================================================================================
-- TICKET THEMES (Q80-Q82): keyword buckets, no text leaves the database.
--   Method: for each ticket, the subject plus every reporter-side message (fromReviewer = false) is
--   concatenated and lower-cased inside the query, then tested against the case-insensitive regex of
--   each theme below (Indonesian + English, casual spellings). A ticket can carry several themes;
--   'unmatched' = none. Only theme label + counts are returned; groups below k are dropped.
--   Read 'unmatched' share as the quality of the lists: if it is high, add words and re-run.
--   Themes and patterns (POSIX regex, case-insensitive ~*; \m \M = word start / end):
--     checkin_checkout   check.?in|check.?out|clock.?in|clock.?out|absen|presensi|kehadiran
--     location_gps       lokasi|\mgps\M|location|radius|geofence|jarak|titik|\mmaps?\M|di luar kantor|offsite|off-site
--     selfie_face        selfie|\mfoto|wajah|\mmuka\M|\mface|kamera|camera
--     late_penalty_xp    telat|terlambat|\mlate\M|\mxp\M|\mpoin(t|ts)?\M|potong|penalti|denda|\mminus\M|sanksi
--     leave_permission   \mcuti\M|\mizin|\mijin\M|sakit|day.?off|libur|\mleave\M|tanggal merah|red.?date|off day
--     payroll_money      \mgaji|payroll|\mslip\M|salary|lembur|overtime|\mthr\M|reimburs|\muang\M|bayar|transfer
--     schedule_shift     \mshift|jadwal|schedule|jam kerja|jam masuk|jam pulang
--     approval_wait      approv|persetujuan|di.?acc\M|\macc\M|disetujui|belum di.?proses|pending|nunggu
--     app_error_bug      error|\mbugs?\M|crash|gagal|failed|tidak bisa|\mg[a]?k? bisa|nggak bisa|ngga bisa|gabisa|cannot|\mcan.?t\M|force close|keluar sendiri|\mblank\M|stuck|\mhang\M
--     slow_connection    lemot|lambat|lama banget|loading|\mslow|sinyal|signal|internet|koneksi|jaringan|offline|wifi
--     login_account      login|log in|masuk akun|password|sandi|\motp\M|\makun\M|logout|passkey|verifikasi
--     notification       notif|pemberitahuan|\mpush\M
--     task_project       \mtasks?\M|\mtugas|project|proyek|deadline
--     chat_messages      \mchat|\mpesan\M|message|\mgrup\M|\mgroup\M
--     people_conduct     atasan|manager|\mbos\M|leader|\mrekan|teman kerja|senior|bully|kasar|toxic|diskrimin|tidak adil|unfair|marah
--     hr_policy          kontrak|resign|\mphk\M|bpjs|asuransi|cuti tahunan|peraturan|kebijakan|policy|\msop\M
-- =====================================================================================================

-- Q80 | Ticket themes per category (multi-label): tickets and reporters per theme, share of category.
WITH txt AS (
  SELECT c.id, c.category::text AS category, c."reporterId",
         lower(c.subject || ' ' || coalesce((SELECT string_agg(m.body, ' ') FROM "ComplaintMessage" m
                                             WHERE m."complaintId" = c.id AND NOT m."fromReviewer"), '')) AS t
  FROM "Complaint" c
  WHERE c."createdAt" >= current_setting('ux.since')::timestamp
),
themes(theme, pattern) AS (VALUES
  ('checkin_checkout', 'check.?in|check.?out|clock.?in|clock.?out|absen|presensi|kehadiran'),
  ('location_gps',     'lokasi|\mgps\M|location|radius|geofence|jarak|titik|\mmaps?\M|di luar kantor|offsite|off-site'),
  ('selfie_face',      'selfie|\mfoto|wajah|\mmuka\M|\mface|kamera|camera'),
  ('late_penalty_xp',  'telat|terlambat|\mlate\M|\mxp\M|\mpoin(t|ts)?\M|potong|penalti|denda|\mminus\M|sanksi'),
  ('leave_permission', '\mcuti\M|\mizin|\mijin\M|sakit|day.?off|libur|\mleave\M|tanggal merah|red.?date|off day'),
  ('payroll_money',    '\mgaji|payroll|\mslip\M|salary|lembur|overtime|\mthr\M|reimburs|\muang\M|bayar|transfer'),
  ('schedule_shift',   '\mshift|jadwal|schedule|jam kerja|jam masuk|jam pulang'),
  ('approval_wait',    'approv|persetujuan|di.?acc\M|\macc\M|disetujui|belum di.?proses|pending|nunggu'),
  ('app_error_bug',    'error|\mbugs?\M|crash|gagal|failed|tidak bisa|\mg[a]?k? bisa|nggak bisa|ngga bisa|gabisa|cannot|\mcan.?t\M|force close|keluar sendiri|\mblank\M|stuck|\mhang\M'),
  ('slow_connection',  'lemot|lambat|lama banget|loading|\mslow|sinyal|signal|internet|koneksi|jaringan|offline|wifi'),
  ('login_account',    'login|log in|masuk akun|password|sandi|\motp\M|\makun\M|logout|passkey|verifikasi'),
  ('notification',     'notif|pemberitahuan|\mpush\M'),
  ('task_project',     '\mtasks?\M|\mtugas|project|proyek|deadline'),
  ('chat_messages',    '\mchat|\mpesan\M|message|\mgrup\M|\mgroup\M'),
  ('people_conduct',   'atasan|manager|\mbos\M|leader|\mrekan|teman kerja|senior|bully|kasar|toxic|diskrimin|tidak adil|unfair|marah'),
  ('hr_policy',        'kontrak|resign|\mphk\M|bpjs|asuransi|cuti tahunan|peraturan|kebijakan|policy|\msop\M')
),
hits AS (
  SELECT txt.category, txt.id, txt."reporterId", th.theme
  FROM txt JOIN themes th ON txt.t ~* th.pattern
  UNION ALL
  SELECT txt.category, txt.id, txt."reporterId", 'unmatched'
  FROM txt WHERE NOT EXISTS (SELECT 1 FROM themes th WHERE txt.t ~* th.pattern)
),
cat AS (SELECT category, count(*) AS n FROM txt GROUP BY category)
SELECT h.category, h.theme, count(DISTINCT h.id) AS tickets, count(DISTINCT h."reporterId") AS reporters,
       round(100.0 * count(DISTINCT h.id) / max(cat.n), 1) AS pct_of_category
FROM hits h JOIN cat ON cat.category = h.category
GROUP BY 1, 2
HAVING count(DISTINCT h.id) >= current_setting('ux.k')::int AND count(DISTINCT h."reporterId") >= current_setting('ux.k')::int
ORDER BY h.category, tickets DESC;

-- Q81 | Ticket themes per month (all categories): is a theme growing or fading.
WITH txt AS (
  SELECT c.id, c."reporterId", to_char(c."createdAt" + interval '7 hours', 'YYYY-MM') AS month,
         lower(c.subject || ' ' || coalesce((SELECT string_agg(m.body, ' ') FROM "ComplaintMessage" m
                                             WHERE m."complaintId" = c.id AND NOT m."fromReviewer"), '')) AS t
  FROM "Complaint" c
  WHERE c."createdAt" >= current_setting('ux.since')::timestamp
),
themes(theme, pattern) AS (VALUES
  ('checkin_checkout', 'check.?in|check.?out|clock.?in|clock.?out|absen|presensi|kehadiran'),
  ('location_gps',     'lokasi|\mgps\M|location|radius|geofence|jarak|titik|\mmaps?\M|di luar kantor|offsite|off-site'),
  ('selfie_face',      'selfie|\mfoto|wajah|\mmuka\M|\mface|kamera|camera'),
  ('late_penalty_xp',  'telat|terlambat|\mlate\M|\mxp\M|\mpoin(t|ts)?\M|potong|penalti|denda|\mminus\M|sanksi'),
  ('leave_permission', '\mcuti\M|\mizin|\mijin\M|sakit|day.?off|libur|\mleave\M|tanggal merah|red.?date|off day'),
  ('payroll_money',    '\mgaji|payroll|\mslip\M|salary|lembur|overtime|\mthr\M|reimburs|\muang\M|bayar|transfer'),
  ('schedule_shift',   '\mshift|jadwal|schedule|jam kerja|jam masuk|jam pulang'),
  ('approval_wait',    'approv|persetujuan|di.?acc\M|\macc\M|disetujui|belum di.?proses|pending|nunggu'),
  ('app_error_bug',    'error|\mbugs?\M|crash|gagal|failed|tidak bisa|\mg[a]?k? bisa|nggak bisa|ngga bisa|gabisa|cannot|\mcan.?t\M|force close|keluar sendiri|\mblank\M|stuck|\mhang\M'),
  ('slow_connection',  'lemot|lambat|lama banget|loading|\mslow|sinyal|signal|internet|koneksi|jaringan|offline|wifi'),
  ('login_account',    'login|log in|masuk akun|password|sandi|\motp\M|\makun\M|logout|passkey|verifikasi'),
  ('notification',     'notif|pemberitahuan|\mpush\M'),
  ('task_project',     '\mtasks?\M|\mtugas|project|proyek|deadline'),
  ('chat_messages',    '\mchat|\mpesan\M|message|\mgrup\M|\mgroup\M'),
  ('people_conduct',   'atasan|manager|\mbos\M|leader|\mrekan|teman kerja|senior|bully|kasar|toxic|diskrimin|tidak adil|unfair|marah'),
  ('hr_policy',        'kontrak|resign|\mphk\M|bpjs|asuransi|cuti tahunan|peraturan|kebijakan|policy|\msop\M')
)
SELECT txt.month, th.theme, count(*) AS tickets, count(DISTINCT txt."reporterId") AS reporters
FROM txt JOIN themes th ON txt.t ~* th.pattern
GROUP BY 1, 2
HAVING count(*) >= current_setting('ux.k')::int AND count(DISTINCT txt."reporterId") >= current_setting('ux.k')::int
ORDER BY month, tickets DESC;

-- Q82 | Ticket themes x outcome: per theme, share answered by GIDEON only, escalated to a human,
--       resolved, reopened, and median hours to resolve. Shows which themes GIDEON handles alone.
WITH g AS (SELECT id FROM "User" WHERE email = 'gideon@znetworks.id'),
txt AS (
  SELECT c.id, c."reporterId", c.status::text AS status, c."createdAt", c."resolvedAt",
         lower(c.subject || ' ' || coalesce((SELECT string_agg(m.body, ' ') FROM "ComplaintMessage" m
                                             WHERE m."complaintId" = c.id AND NOT m."fromReviewer"), '')) AS t,
         EXISTS (SELECT 1 FROM "ComplaintMessage" m WHERE m."complaintId" = c.id AND m."authorId" IN (SELECT id FROM g)) AS gideon_answered,
         (EXISTS (SELECT 1 FROM "ComplaintMessage" m WHERE m."complaintId" = c.id AND m."fromReviewer" AND m."authorId" NOT IN (SELECT id FROM g))
          OR EXISTS (SELECT 1 FROM "ComplaintEvent" e WHERE e."complaintId" = c.id AND e.action = 'status' AND e."actorId" IS NOT NULL
                       AND e."actorId" <> c."reporterId" AND e."actorId" NOT IN (SELECT id FROM g))) AS escalated_human,
         EXISTS (SELECT 1 FROM "ComplaintEvent" e WHERE e."complaintId" = c.id AND e.action = 'status'
                   AND e."fromStatus" IN ('RESOLVED', 'CLOSED') AND e."toStatus" IN ('OPEN', 'AWAITING_DECISION', 'IN_REVIEW')) AS reopened
  FROM "Complaint" c
  WHERE c."createdAt" >= current_setting('ux.since')::timestamp
),
themes(theme, pattern) AS (VALUES
  ('checkin_checkout', 'check.?in|check.?out|clock.?in|clock.?out|absen|presensi|kehadiran'),
  ('location_gps',     'lokasi|\mgps\M|location|radius|geofence|jarak|titik|\mmaps?\M|di luar kantor|offsite|off-site'),
  ('selfie_face',      'selfie|\mfoto|wajah|\mmuka\M|\mface|kamera|camera'),
  ('late_penalty_xp',  'telat|terlambat|\mlate\M|\mxp\M|\mpoin(t|ts)?\M|potong|penalti|denda|\mminus\M|sanksi'),
  ('leave_permission', '\mcuti\M|\mizin|\mijin\M|sakit|day.?off|libur|\mleave\M|tanggal merah|red.?date|off day'),
  ('payroll_money',    '\mgaji|payroll|\mslip\M|salary|lembur|overtime|\mthr\M|reimburs|\muang\M|bayar|transfer'),
  ('schedule_shift',   '\mshift|jadwal|schedule|jam kerja|jam masuk|jam pulang'),
  ('approval_wait',    'approv|persetujuan|di.?acc\M|\macc\M|disetujui|belum di.?proses|pending|nunggu'),
  ('app_error_bug',    'error|\mbugs?\M|crash|gagal|failed|tidak bisa|\mg[a]?k? bisa|nggak bisa|ngga bisa|gabisa|cannot|\mcan.?t\M|force close|keluar sendiri|\mblank\M|stuck|\mhang\M'),
  ('slow_connection',  'lemot|lambat|lama banget|loading|\mslow|sinyal|signal|internet|koneksi|jaringan|offline|wifi'),
  ('login_account',    'login|log in|masuk akun|password|sandi|\motp\M|\makun\M|logout|passkey|verifikasi'),
  ('notification',     'notif|pemberitahuan|\mpush\M'),
  ('task_project',     '\mtasks?\M|\mtugas|project|proyek|deadline'),
  ('chat_messages',    '\mchat|\mpesan\M|message|\mgrup\M|\mgroup\M'),
  ('people_conduct',   'atasan|manager|\mbos\M|leader|\mrekan|teman kerja|senior|bully|kasar|toxic|diskrimin|tidak adil|unfair|marah'),
  ('hr_policy',        'kontrak|resign|\mphk\M|bpjs|asuransi|cuti tahunan|peraturan|kebijakan|policy|\msop\M')
)
SELECT th.theme, count(*) AS tickets, count(DISTINCT txt."reporterId") AS reporters,
       round(100.0 * count(*) FILTER (WHERE gideon_answered AND NOT escalated_human) / count(*), 1) AS pct_gideon_only,
       round(100.0 * count(*) FILTER (WHERE escalated_human) / count(*), 1) AS pct_escalated_to_human,
       round(100.0 * count(*) FILTER (WHERE status IN ('RESOLVED', 'CLOSED')) / count(*), 1) AS pct_resolved_or_closed,
       round(100.0 * count(*) FILTER (WHERE reopened) / count(*), 1) AS pct_reopened,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM "resolvedAt" - "createdAt") / 3600))::numeric, 1) AS median_h_to_resolve
FROM txt JOIN themes th ON txt.t ~* th.pattern
GROUP BY 1
HAVING count(*) >= current_setting('ux.k')::int AND count(DISTINCT txt."reporterId") >= current_setting('ux.k')::int
ORDER BY tickets DESC;

ROLLBACK;
