import { OtpPurpose, type Prisma } from "@/generated/prisma/client"
import { canonicalOtpEmail } from "@/lib/auth-otp"

/**
 * Revokes every credential a signed-in session can create without the password: MCP tokens
 * (personal nxs_ tokens and OAuth access/refresh tokens), pending OAuth authorization codes, and
 * passkeys with their pending challenges. Same rows offboarding deletes (lib/offboarding.ts).
 * Run it inside the transaction that changes the password, so both land or neither does.
 */
export async function revokeNonPasswordCredentials(tx: Prisma.TransactionClient, userId: string) {
  const apiTokens = await tx.apiToken.deleteMany({ where: { userId } })
  await tx.oAuthAuthCode.deleteMany({ where: { userId } })
  const passkeys = await tx.passkey.deleteMany({ where: { userId } })
  await tx.passkeyChallenge.deleteMany({ where: { userId } })
  return { apiTokens: apiTokens.count, passkeys: passkeys.count }
}

/**
 * Ends every password-reset code still outstanding for this address, so a code sent before the
 * password was changed cannot be used to set it again afterwards.
 */
export async function invalidatePasswordResetOtps(tx: Prisma.TransactionClient, email: string) {
  await tx.emailOtpVerification.updateMany({
    where: { email: canonicalOtpEmail(email), purpose: OtpPurpose.PASSWORD_RESET, consumedAt: null },
    data: { consumedAt: new Date() },
  })
}
