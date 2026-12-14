/**
 * Room-invite email (Resend, same sender and send path as the sign-in email).
 * Every interpolated value is HTML-escaped. The raw token appears only in the
 * button href / text link.
 */
import { magicLinkLoginBaseUrl, sendViaResend } from "./peMagicLinkEmail";

export function escapeInviteHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildRoomInviteLinkUrl(rawToken: string): string {
  return `${magicLinkLoginBaseUrl()}/invite?t=${encodeURIComponent(rawToken)}`;
}

export function buildRoomInviteEmail(args: {
  inviterName: string;
  roomName: string;
  property?: string | null;
  email: string;
  rawToken: string;
}): { subject: string; html: string; text: string } {
  const link = buildRoomInviteLinkUrl(args.rawToken);
  const propertyText = args.property ? ` for ${args.property}` : "";
  const subject = `${args.inviterName} invited you to a room on Smart Site`;
  const fits =
    "Fits is not the same as allowed. Check with the city or county before you build.";
  const footer =
    "You got this email because someone invited you on Smart Site. If you were not expecting it, you can ignore it.";
  const signIn = `This link signs you in as ${args.email}. If you don't have a Smart Site account yet, a free one is made. Nothing is charged. The link works for 14 days, once.`;
  const text = [
    `${args.inviterName} invited you to the room "${args.roomName}"${propertyText}. The room holds the site plan and the files for this property.`,
    `Open the room:\n${link}`,
    signIn,
    fits,
    footer,
  ].join("\n\n");
  const e = escapeInviteHtml;
  const html =
    `<p>${e(args.inviterName)} invited you to the room &quot;${e(args.roomName)}&quot;${args.property ? ` for ${e(args.property)}` : ""}. The room holds the site plan and the files for this property.</p>` +
    `<p><a href="${e(link)}" style="display:inline-block;padding:12px 22px;background:#3b82f6;color:#ffffff;text-decoration:none;border-radius:10px;font-weight:600;">Open the room</a></p>` +
    `<p style="color:#475569;font-size:13px;">${e(signIn)}</p>` +
    `<p style="color:#475569;font-size:13px;">${e(fits)}</p>` +
    `<p style="color:#64748b;font-size:12px;">${e(footer)}</p>`;
  return { subject, html, text };
}

export async function sendRoomInviteEmail(args: {
  to: string;
  inviterName: string;
  roomName: string;
  property?: string | null;
  rawToken: string;
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const mail = buildRoomInviteEmail({
    inviterName: args.inviterName,
    roomName: args.roomName,
    property: args.property ?? null,
    email: args.to,
    rawToken: args.rawToken,
  });
  return sendViaResend(args.to, mail);
}
