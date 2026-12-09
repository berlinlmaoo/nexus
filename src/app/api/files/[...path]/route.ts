export const dynamic = "force-dynamic"

import { NextRequest, NextResponse } from 'next/server'
import { join, resolve, sep } from 'path'
import { auth } from '@/lib/auth'
import { serveFile } from '@/lib/file-response'
import { avatarThumbnail, avatarThumbWidth } from '@/lib/avatar-thumb'
import prisma from '@/lib/prisma'
import { legacyFileRedirect } from '@/lib/legacy-ids'
import { stat } from 'fs/promises'
import { chatFileCarrierFor, uploadedChatFile } from '@/lib/chat-access'
import {
  CHAT_FILE_PREFIX,
  CHAT_UPLOADER_GRACE_MS,
  chatFileEtag,
  chatNotModified,
  docSpecOfPath,
} from '@/lib/chat-files'
import { ATTENDANCE_FILE_PREFIX, COMPLAINT_FILE_PREFIX, canReadAttendanceFile, canReadComplaintFile } from '@/lib/upload-access'

// This route is now only two things: an authorization gate and a path-traversal guard. Turning a path
// into bytes (MIME types, inline-vs-attachment, Range/206) lives in src/lib/file-response.ts so the
// vault routes serve files through exactly the same code instead of a second copy that drifts.

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  // Require a logged-in session. This is a JWT-only check (cookie decode, NO database hit) so streaming
  // throughput / Range latency is unaffected — but a leaked file URL no longer works for anyone who
  // isn't authenticated. (Per-file project authz was intentionally NOT added here to keep downloads
  // fast; the random on-disk filename remains the in-tenant obscurity layer — except chat, attendance and
  // complaints, below,
  // and legal / vault, which have their own routes.) All file URLs are loaded
  // same-origin by the app, so the session cookie rides along automatically.
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { path: segments } = await params
  const base = join(process.cwd(), 'public', 'uploads')
  const filePath = resolve(base, ...segments)

  // Security: prevent path traversal. Resolve first, then require the result to be the base dir
  // itself or strictly under it (base + separator) — so a sibling like "uploads2" can't sneak past.
  if (filePath !== base && !filePath.startsWith(base + sep)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // Files named after an id (avatars/<userId>.jpg, project-icons/<projectId>.png, folder-<folderId>.png,
  // attendance/checkin-<userId>-…) were renamed by the UUIDv7 conversion. An old URL (a released app's
  // cache, a link in a chat) is sent to the new name (lib/legacy-ids.ts, UUID-MIGRATION.md).
  const moved = await legacyFileRedirect('/api/files', segments, req.nextUrl.search)
  if (moved) return moved

  // Evidence photos from the retired Integrity feature (removed 12 Oct 2026) stay on disk but are no
  // longer served: nothing in NEXUS links to them and they name the person who was reported.
  if (filePath === join(base, 'peer-reports') || filePath.startsWith(join(base, 'peer-reports') + sep)) {
    return NextResponse.json({ error: 'Gone', message: 'This feature was removed.' }, { status: 410 })
  }

  // Legal files (14 Oct 2026) are served only through /api/legal/*, behind its invitation gate.
  const legalDir = join(base, 'attachments', 'legal')
  if (filePath === legalDir || filePath.startsWith(legalDir + sep)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // Files GIDEON made for someone (18 Oct 2026, export_file): only through /api/gideon/files/:id, owner only.
  const gideonExports = join(base, 'attachments', 'gideon', 'exports')
  if (filePath === gideonExports || filePath.startsWith(gideonExports + sep)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // Everything sent in chat — pictures (18 Oct 2026, security fix) as well as documents — loads only
  // for someone who can read the conversation of a message that carries it: the rule for reading the
  // messages themselves (chat-access chatFileCarrierFor, one indexed query). Until now a picture
  // opened for ANY signed-in person who had its URL. A file no message carries (its message or group
  // deleted) is a 404 like any unknown path; a restore from Audit brings the message back and with it
  // the file. Unsent: only the person who uploaded it, for a day — the composer (web, every released
  // iOS build) draws the picture from this URL before Send.
  const chatDir = join(base, 'chat')
  if (filePath.startsWith(chatDir + sep)) {
    const url = CHAT_FILE_PREFIX + filePath.slice(chatDir.length + 1)
    const userId = session.user.id
    const carrier = await chatFileCarrierFor(userId, url)
    const uploaderOnly = !carrier && (await uploadedChatFile(userId, url, CHAT_UPLOADER_GRACE_MS))
    if (!carrier && !uploaderOnly) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    // A document: under the name it was sent as, as a download (`?inline=1` lets a PDF open in the
    // browser's viewer), never from a cache.
    const doc = docSpecOfPath(url)
    if (doc) {
      return serveFile(req, filePath, {
        filename: carrier?.attachmentName || `file.${doc.ext}`,
        forceDownload: req.nextUrl.searchParams.get('inline') !== '1',
        mimeType: doc.mime,
        ...(doc.ext === 'zip' ? { contentType: 'application/zip' } : {}),
        // Access can be taken away (removed from the group): never answer from a cache.
        cacheControl: 'private, no-store',
      })
    }

    // A picture is drawn again and again (thread, list, quotes, the media grid): the browser keeps it
    // for a day (`private`: never a shared or CDN cache, the answer depends on who asks) and after
    // that revalidates with ETag / Last-Modified, which costs the check above and a 304, no bytes.
    // Being removed from a group therefore leaves pictures already seen in that person's own
    // browser cache for at most a day; nothing new loads. An unsent upload is not cached at all.
    let st
    try { st = await stat(filePath) } catch { return NextResponse.json({ error: 'Not found' }, { status: 404 }) }
    if (!st.isFile()) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const etag = chatFileEtag(st.size, st.mtimeMs)
    const cacheControl = uploaderOnly ? 'private, no-cache' : 'private, max-age=86400'
    if (chatNotModified(req.headers.get('if-none-match'), req.headers.get('if-modified-since'), etag, st.mtime)) {
      return new NextResponse(null, {
        status: 304,
        headers: { ETag: etag, 'Last-Modified': st.mtime.toUTCString(), 'Cache-Control': cacheControl },
      })
    }
    return serveFile(req, filePath, { cacheControl, etag, lastModified: st.mtime })
  }

  // Attendance selfies / supporting documents and complaint evidence (security fix): only for someone
  // who may read the record, request or complaint that carries the file, under that row's own read
  // rule (lib/upload-access.ts). A file no row carries, or any other path under these folders, is a
  // 404 like any unknown path. Never cached: access can be taken away (someone leaves the workspace).
  const gated: [string, string, (userId: string, url: string) => Promise<boolean>][] = [
    [join(base, 'attendance'), ATTENDANCE_FILE_PREFIX, canReadAttendanceFile],
    [join(base, 'complaints'), COMPLAINT_FILE_PREFIX, canReadComplaintFile],
  ]
  for (const [dir, prefix, canRead] of gated) {
    if (filePath !== dir && !filePath.startsWith(dir + sep)) continue
    const rel = filePath.slice(dir.length + 1).split(sep).join('/')
    if (!rel || !(await canRead(session.user.id, prefix + rel))) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }
    return serveFile(req, filePath, { cacheControl: 'private, no-store' })
  }

  // Avatar thumbnails (perf pass, 12 Oct 2026): `?w=` on an avatar answers a small WebP instead of the
  // full photo (1-2.5 MB). Without it nothing changes: the released apps use the plain URL.
  // Project icons too (a 2 MB PNG drawn at 36 px in the sidebar, 85 of them for some people).
  const thumbDirs = [join(base, 'avatars'), join(base, 'project-icons')]
  const w = avatarThumbWidth(req.nextUrl.searchParams.get('w'))
  if (w && thumbDirs.some((d) => filePath.startsWith(d + sep))) {
    const thumb = await avatarThumbnail(filePath, w)
    if (thumb) {
      if (req.headers.get('if-none-match') === thumb.etag) {
        return new NextResponse(null, { status: 304, headers: { ETag: thumb.etag } })
      }
      // The file name is `<userId>.<ext>` and is reused on re-upload; the app's URL carries `?t=<upload
      // time>`, which makes that URL unique, so it may be cached for good. Without `t`: revalidate hourly.
      const cacheControl = req.nextUrl.searchParams.get('t') ? 'private, max-age=31536000, immutable' : 'private, max-age=3600'
      return serveFile(req, thumb.path, { contentType: 'image/webp', cacheControl, etag: thumb.etag, lastModified: thumb.mtime })
    }
  }

  return serveFile(req, filePath)
}
