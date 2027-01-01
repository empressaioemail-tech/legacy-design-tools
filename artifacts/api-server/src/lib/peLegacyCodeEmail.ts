/**
 * LEGACY, pre-link BFF callers ONLY: the T1-A "code + link" email.
 *
 * Nick, 2027-01-01: no 6-digit codes, ever. Cortex mints a code only when
 * POST /auth/email/start comes WITHOUT an `asker` hash, which only the
 * hauska-map BFF from before the one-tap link does. The link-era BFF always
 * sends one, so once it is live nothing reaches this file. It exists so the
 * two repos can deploy in either order; DELETE IT (and the `code` branch of
 * `startEmailSignIn` / `verifyEmailCode`) once the link-era hauska-map BFF is
 * live. The code-entry guard test (`pe-signin-no-code-entry.test.ts`) allows
 * this one file and nothing else.
 */

import { buildEmailSignInLinkUrl, sendViaResend, type SendMagicLinkEmailResult } from "./peMagicLinkEmail";

/** T1-A: one email carrying BOTH the 6-digit code and the confirm link. */
export function buildEmailSignInEmail(args: {
  code: string;
  rawToken: string;
  expiresAt: Date;
  campaign?: string;
}): { subject: string; html: string; text: string } {
  const link = buildEmailSignInLinkUrl(args.rawToken, args.campaign);
  const minutes = Math.max(
    1,
    Math.round((args.expiresAt.getTime() - Date.now()) / (60 * 1000)),
  );
  const subject = `${args.code} is your Smart Site sign-in code`;
  const text = `Your Smart Site sign-in code is ${args.code}\n\nOr finish signing in with this link:\n${link}\n\nThe code and link expire in about ${minutes} minutes and work once. If you didn't request this, you can ignore this email.`;
  const html = `<p>Your Smart Site sign-in code is</p><p style="font-size:28px;font-weight:600;letter-spacing:6px;margin:8px 0;">${args.code}</p><p>Or <a href="${link}">finish signing in with this link</a>.</p><p style="color:#64748b;font-size:12px;">The code and link expire in about ${minutes} minutes and work once. If you didn't request this, you can ignore this email.</p>`;
  return { subject, html, text };
}

/**
 * T1-A (legacy, pre-link BFF callers only): send the code + link email. Same Resend call, same never-throws
 * result shape as {@link sendMagicLinkEmail}.
 */
export async function sendLegacyCodeEmail(args: {
  to: string;
  code: string;
  rawToken: string;
  expiresAt: Date;
  campaign?: string;
}): Promise<SendMagicLinkEmailResult> {
  const mail = buildEmailSignInEmail({
    code: args.code,
    rawToken: args.rawToken,
    expiresAt: args.expiresAt,
    ...(args.campaign ? { campaign: args.campaign } : {}),
  });
  return sendViaResend(args.to, mail);
}
