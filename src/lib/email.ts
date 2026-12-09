import nodemailer from "nodemailer"
import { publicUrl } from "./public-url"

const smtpConfigured = !!(
  process.env.SMTP_HOST &&
  process.env.SMTP_PORT
)

function createTransporter() {
  if (!smtpConfigured) return null
  const smtpUser = process.env.SMTP_USER
  const smtpPass = process.env.SMTP_PASS
  const smtpHost = process.env.SMTP_HOST!
  const smtpPort = parseInt(process.env.SMTP_PORT!, 10)
  const smtpHeloName =
    process.env.SMTP_HELO_NAME ||
    (() => {
      if (process.env.NEXTAUTH_URL) {
        try {
          return new URL(process.env.NEXTAUTH_URL).hostname
        } catch {
          // Ignore malformed NEXTAUTH_URL and fall back to SMTP host.
        }
      }
      return smtpHost
    })()

  return nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpPort === 465,
    requireTLS: smtpPort === 587,
    name: smtpHeloName,
    auth:
      smtpUser && smtpPass
        ? {
            user: smtpUser,
            pass: smtpPass,
          }
        : undefined,
    tls: {
      servername: smtpHost,
    },
  })
}

const fromAddress = process.env.SMTP_FROM || "NEXUS <noreply@patsgroup.id>"

// ── HTML wrapper ────────────────────────────────────────────────
function wrapHtml(title: string, body: string): string {
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f4f4f5;">
  <div style="max-width:560px;margin:40px auto;background:#fff;border-radius:8px;border:1px solid #e4e4e7;overflow:hidden;">
    <div style="background:#18181b;padding:24px 32px;">
      <h1 style="margin:0;font-size:18px;font-weight:700;color:#fff;letter-spacing:-0.3px;">NEXUS</h1>
    </div>
    <div style="padding:32px;">
      <h2 style="margin:0 0 16px;font-size:16px;font-weight:600;color:#18181b;">${title}</h2>
      ${body}
    </div>
    <div style="padding:16px 32px;border-top:1px solid #e4e4e7;text-align:center;">
      <p style="margin:0;font-size:12px;color:#a1a1aa;">NEXUS &mdash; Project & Task System by Z Networks</p>
    </div>
  </div>
</body>
</html>`
}

function paragraph(text: string): string {
  return `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#27272a;">${text}</p>`
}

function button(label: string, url: string): string {
  // No public URL configured → render nothing. A button that goes to 127.0.0.1 looks like it works
  // and then dead-ends on the recipient's phone, which is how this bug stayed invisible for months.
  if (!url) return ""
  return `<div style="margin:24px 0;"><a href="${url}" style="display:inline-block;padding:10px 24px;background:#18181b;color:#fff;text-decoration:none;border-radius:6px;font-size:14px;font-weight:500;">${label}</a></div>`
}

function metaRow(label: string, value: string): string {
  return `<div style="display:flex;gap:8px;margin-bottom:4px;font-size:13px;">
    <span style="color:#71717a;min-width:80px;">${label}</span>
    <span style="color:#27272a;font-weight:500;">${value}</span>
  </div>`
}

// ── Email templates ─────────────────────────────────────────────

export interface EmailPayload {
  to: string
  subject: string
  html: string
}

// Read per-call, not once at import: a module-level const freezes whatever the env said when the
// bundle first loaded, and made this impossible to reason about when it turned out to be wrong.
const link = (path: string) => publicUrl(path)

export function taskAssignedEmail(data: {
  recipientName: string
  taskTitle: string
  taskId: string
  projectName: string
  assignedBy: string
}): EmailPayload {
  return {
    to: "",
    subject: `You've been assigned: ${data.taskTitle}`,
    html: wrapHtml(
      "Task Assigned to You",
      paragraph(`Hi ${escapeHtml(data.recipientName)},`) +
        paragraph(`<strong>${escapeHtml(data.assignedBy)}</strong> assigned you a task:`) +
        metaRow("Task", escapeHtml(data.taskTitle)) +
        metaRow("Project", escapeHtml(data.projectName)) +
        button("View Task", escapeHtml(link(`tasks/${encodeURIComponent(data.taskId)}`)))
    ),
  }
}

export function taskDueSoonEmail(data: {
  recipientName: string
  taskTitle: string
  taskId: string
  dueDate: string
}): EmailPayload {
  return {
    to: "",
    subject: `Due soon: ${data.taskTitle}`,
    html: wrapHtml(
      "Task Due Soon",
      paragraph(`Hi ${escapeHtml(data.recipientName)},`) +
        paragraph(`Your task <strong>${escapeHtml(data.taskTitle)}</strong> is due on <strong>${escapeHtml(data.dueDate)}</strong>.`) +
        button("View Task", escapeHtml(link(`tasks/${encodeURIComponent(data.taskId)}`)))
    ),
  }
}

export function commentMentionEmail(data: {
  recipientName: string
  mentionedBy: string
  taskTitle: string
  taskId: string
  commentSnippet: string
}): EmailPayload {
  return {
    to: "",
    subject: `${data.mentionedBy} mentioned you in ${data.taskTitle}`,
    html: wrapHtml(
      "You Were Mentioned",
      paragraph(`Hi ${escapeHtml(data.recipientName)},`) +
        paragraph(`<strong>${escapeHtml(data.mentionedBy)}</strong> mentioned you in a comment on <strong>${escapeHtml(data.taskTitle)}</strong>:`) +
        `<div style="margin:16px 0;padding:12px 16px;background:#f4f4f5;border-radius:6px;border-left:3px solid #18181b;">
          <p style="margin:0;font-size:13px;color:#3f3f46;line-height:1.5;">${escapeHtml(data.commentSnippet)}</p>
        </div>` +
        button("View Comment", escapeHtml(link(`tasks/${encodeURIComponent(data.taskId)}`)))
    ),
  }
}

export function projectInviteEmail(data: {
  recipientName: string
  projectName: string
  projectId: string
  invitedBy: string
  role: string
}): EmailPayload {
  return {
    to: "",
    subject: `You're invited to ${data.projectName}`,
    html: wrapHtml(
      "Project Invitation",
      paragraph(`Hi ${escapeHtml(data.recipientName)},`) +
        paragraph(`<strong>${escapeHtml(data.invitedBy)}</strong> invited you to join the project:`) +
        metaRow("Project", escapeHtml(data.projectName)) +
        metaRow("Role", escapeHtml(data.role)) +
        button("Open Project", escapeHtml(link(`projects/${encodeURIComponent(data.projectId)}`)))
    ),
  }
}

export function signupOtpEmail(data: {
  recipientName: string
  otpCode: string
  expiresInMinutes: number
}): EmailPayload {
  return {
    to: "",
    subject: `Your NEXUS verification code: ${data.otpCode}`,
    html: wrapHtml(
      "Verify Your Email",
      paragraph(`Hi ${escapeHtml(data.recipientName)},`) +
        paragraph("Use the verification code below to complete your NEXUS registration.") +
        `<div style="margin:20px 0;padding:18px 20px;background:#f4f4f5;border:1px solid #e4e4e7;border-radius:10px;text-align:center;">
          <p style="margin:0;font-size:28px;line-height:1;font-weight:800;letter-spacing:0.24em;color:#18181b;">${escapeHtml(data.otpCode)}</p>
        </div>` +
        paragraph(`This code expires in ${data.expiresInMinutes} minutes. If you did not request access, you can ignore this email.`)
    ),
  }
}

export function emailChangeOtpEmail(data: {
  recipientName: string
  otpCode: string
  expiresInMinutes: number
}): EmailPayload {
  return {
    to: "",
    subject: `Your NEXUS email-change code: ${data.otpCode}`,
    html: wrapHtml(
      "Confirm Your New Email",
      paragraph(`Hi ${escapeHtml(data.recipientName)},`) +
        paragraph("Someone (hopefully you) asked to change the email on a NEXUS account to this address. Use the code below to confirm it.") +
        `<div style="margin:20px 0;padding:18px 20px;background:#f4f4f5;border:1px solid #e4e4e7;border-radius:10px;text-align:center;">
          <p style="margin:0;font-size:28px;line-height:1;font-weight:800;letter-spacing:0.24em;color:#18181b;">${escapeHtml(data.otpCode)}</p>
        </div>` +
        paragraph(`This code expires in ${data.expiresInMinutes} minutes. If you did not request this, you can ignore this email — the account's email will not change.`)
    ),
  }
}

export function emailChangedNoticeEmail(data: { recipientName: string; newEmail: string }): EmailPayload {
  return {
    to: "",
    subject: "Your NEXUS sign-in email was changed",
    html: wrapHtml(
      "Your Email Was Changed",
      paragraph(`Hi ${escapeHtml(data.recipientName)},`) +
        paragraph(`The email you sign in to NEXUS with was just changed to <b>${escapeHtml(data.newEmail)}</b>. From now on, sign in with that address.`) +
        paragraph("If you did not do this, tell your BoD or the NEXUS admin right away — someone may have your password.")
    ),
  }
}

export function passwordResetOtpEmail(data: {
  recipientName: string
  otpCode: string
  expiresInMinutes: number
}): EmailPayload {
  return {
    to: "",
    subject: `Your NEXUS password reset code: ${data.otpCode}`,
    html: wrapHtml(
      "Reset Your Password",
      paragraph(`Hi ${escapeHtml(data.recipientName)},`) +
        paragraph("Use the verification code below to authorize a password reset for your NEXUS account.") +
        `<div style="margin:20px 0;padding:18px 20px;background:#f4f4f5;border:1px solid #e4e4e7;border-radius:10px;text-align:center;">
          <p style="margin:0;font-size:28px;line-height:1;font-weight:800;letter-spacing:0.24em;color:#18181b;">${escapeHtml(data.otpCode)}</p>
        </div>` +
        paragraph(`This code expires in ${data.expiresInMinutes} minutes. If you did not request a password reset, you can ignore this email.`)
    ),
  }
}

export function statusUpdateEmail(data: {
  recipientName: string
  projectName: string
  projectId: string
  status: string
  updatedBy: string
  summary: string
}): EmailPayload {
  return {
    to: "",
    subject: `Status update: ${data.projectName}`,
    html: wrapHtml(
      "Project Status Update",
      paragraph(`Hi ${escapeHtml(data.recipientName)},`) +
        paragraph(`<strong>${escapeHtml(data.updatedBy)}</strong> posted a status update for <strong>${escapeHtml(data.projectName)}</strong>:`) +
        metaRow("Status", escapeHtml(data.status)) +
        `<div style="margin:16px 0;padding:12px 16px;background:#f4f4f5;border-radius:6px;">
          <p style="margin:0;font-size:13px;color:#3f3f46;line-height:1.5;">${escapeHtml(data.summary)}</p>
        </div>` +
        button("View Project", escapeHtml(link(`projects/${encodeURIComponent(data.projectId)}`)))
    ),
  }
}

// Workspace and display names are typed by users. These two templates go to people who may never
// have opened NEXUS; every template escapes what it interpolates into HTML.
function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

// A header must stay on one line.
const oneLine = (s: string) => String(s).replace(/[\r\n]+/g, " ").trim()

/** Invite to someone who had no NEXUS account: the account exists now, it only needs a password. */
export function workspaceInviteNewUserEmail(data: {
  recipientName: string
  recipientEmail: string
  inviterName: string
  workspaceName: string
}): EmailPayload {
  const setPasswordUrl = link(`forgot-password?email=${encodeURIComponent(data.recipientEmail)}&invited=1`)
  return {
    to: "",
    subject: oneLine(`${data.inviterName} added you to ${data.workspaceName} on NEXUS`),
    html: wrapHtml(
      "You're Invited to NEXUS",
      paragraph(`Hi ${escapeHtml(data.recipientName)},`) +
        paragraph(`<strong>${escapeHtml(data.inviterName)}</strong> added you to <strong>${escapeHtml(data.workspaceName)}</strong> on NEXUS.`) +
        metaRow("Workspace", escapeHtml(data.workspaceName)) +
        metaRow("Email", escapeHtml(data.recipientEmail)) +
        paragraph("Your account is ready &mdash; it just needs a password. We'll email you a 6-digit code to confirm this address is yours, then you choose your password.") +
        (setPasswordUrl
          ? button("Set your password", escapeHtml(setPasswordUrl))
          : paragraph("Open NEXUS, choose <strong>Forgot password</strong> on the sign-in page and enter this email address to set your password.")) +
        paragraph("After that, sign in with this email on the web or in the NEXUS app. If you weren't expecting this, you can ignore this email.")
    ),
  }
}

/** The person already had a NEXUS account and was added to another workspace. */
export function workspaceAddedEmail(data: {
  recipientName: string
  inviterName: string
  workspaceName: string
}): EmailPayload {
  return {
    to: "",
    subject: oneLine(`You've been added to ${data.workspaceName} on NEXUS`),
    html: wrapHtml(
      "Added to a Workspace",
      paragraph(`Hi ${escapeHtml(data.recipientName)},`) +
        paragraph(`<strong>${escapeHtml(data.inviterName)}</strong> added you to <strong>${escapeHtml(data.workspaceName)}</strong> on NEXUS.`) +
        paragraph("Sign in with your existing NEXUS account to get started.") +
        button("Sign in", escapeHtml(link("login"))) +
        paragraph("Forgot your password? Use <strong>Forgot password</strong> on the sign-in page.")
    ),
  }
}

/** An EXISTING account was invited to a workspace; nothing happens until they accept in NEXUS (owner, 9 Dec 2026). */
export function workspaceInvitationEmail(data: {
  recipientName: string
  inviterName: string
  workspaceName: string
}): EmailPayload {
  return {
    to: "",
    subject: oneLine(`${data.inviterName} invited you to ${data.workspaceName} on NEXUS`),
    html: wrapHtml(
      "Workspace invitation",
      paragraph(`Hi ${escapeHtml(data.recipientName)},`) +
        paragraph(`<strong>${escapeHtml(data.inviterName)}</strong> invited you to join <strong>${escapeHtml(data.workspaceName)}</strong> on NEXUS.`) +
        paragraph("You are not a member yet. Sign in to NEXUS and open your invitations to accept or decline. If you do nothing, the invitation expires.") +
        button("Open NEXUS", escapeHtml(link("login"))) +
        paragraph("If you don't know this person or workspace, decline the invitation or simply ignore this email.")
    ),
  }
}

// ── Send function ───────────────────────────────────────────────

export async function sendEmail(payload: EmailPayload): Promise<boolean> {
  const transporter = createTransporter()
  if (!transporter) {
    console.log("[EMAIL] SMTP not configured. Would have sent:", {
      to: payload.to,
      subject: payload.subject,
    })
    return false
  }

  try {
    await transporter.sendMail({
      from: fromAddress,
      to: payload.to,
      subject: payload.subject,
      html: payload.html,
    })
    console.log("[EMAIL] Sent to", payload.to)
    return true
  } catch (error) {
    console.error("[EMAIL] Failed to send:", error)
    return false
  }
}
