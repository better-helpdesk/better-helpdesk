import { simpleParser } from 'mailparser';

import type { InboundMessage } from '../config';

const QUOTE_START = [
  /^on .+ wrote:?\s*$/i,
  /^am .+ schrieb\b.*:\s*$/i,
  /^le .+ a [ée]crit\s*:\s*$/i,
  /^il .+ ha scritto\s*:\s*$/i,
  /^-{2,}\s*(original message|ursprüngliche nachricht|message d'origine|messaggio originale)/i,
  /^_{5,}$/,
];
// Outlook quotes with a block of headers. `From:` alone also starts an
// ordinary line, as in a travel request, so it counts only with a line under it
// that a mail program writes, or with an address and a date.
const QUOTED_FROM = /^(from|von|de|da)\s?:\s.+/i;
const QUOTED_NEXT =
  /^((sent|gesendet|envoyé|inviato)\s?:\s|(to|an|à|a)\s?:\s.*@)/i;
const QUOTED_DATE = /^(date|datum|data)\s?:\s/i;
const FORWARD = /^\s*(fwd?|wg|tr|i)\s?:/i;

/** Drops the quoted history under a reply, keeping what the sender wrote. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const at = (index: number) => {
    // A quote header is one short line; the patterns backtrack on long ones.
    const line = lines[index] ?? '';
    return line.length <= 500 ? line.trim() : '';
  };
  const cut = lines.findIndex(
    (_, i) =>
      QUOTE_START.some(re => re.test(at(i))) ||
      (QUOTED_FROM.test(at(i)) &&
        (QUOTED_NEXT.test(at(i + 1)) ||
          (at(i).includes('@') && QUOTED_DATE.test(at(i + 1)))))
  );
  const kept = cut === -1 ? lines : lines.slice(0, cut);
  while (
    kept.length &&
    (kept.at(-1)?.trim() === '' || kept.at(-1)?.startsWith('>'))
  ) {
    kept.pop();
  }
  const result = kept.join('\n').trim();
  return result || text.trim();
}

/** RFC 3834, the `Precedence` and `X-Autoreply` conventions, and delivery reports. */
export function isAutomated(
  headers: Map<string, unknown>,
  fromAddress: string
) {
  const value = (key: string) => String(headers.get(key) ?? '').trim();
  const submitted = value('auto-submitted').toLowerCase();
  if (submitted && !submitted.startsWith('no')) return true;
  if (/^(bulk|junk|auto_reply)$/i.test(value('precedence'))) return true;
  if (headers.has('x-autoreply') || headers.has('x-autorespond')) return true;
  const type = headers.get('content-type') as { value?: string } | undefined;
  if (type?.value?.toLowerCase() === 'multipart/report') return true;
  return /^(mailer-daemon|postmaster)@/i.test(fromAddress);
}

export type SenderCheck = (
  raw: Buffer,
  fromAddress: string
) => Promise<boolean>;

export async function toInbound(
  source: Buffer,
  verify: SenderCheck
): Promise<InboundMessage> {
  // The text comes from the plain part when there is one; a huge HTML part
  // only costs a conversion nobody reads past the 20,000-character cap.
  const parsed = await simpleParser(source, {
    maxHtmlLengthToParse: 1024 * 1024,
  });
  const from = parsed.from?.value[0];
  const address = from?.address ?? '';
  const addresses = (field: typeof parsed.to) =>
    (Array.isArray(field) ? field : field ? [field] : []).flatMap(a =>
      a.value.map(v => v.address ?? '').filter(Boolean)
    );
  const references = parsed.references;
  const text = (parsed.text ?? '').replace(/\r\n/g, '\n');
  // Only a reply repeats what we already have; what a forward carries is the message.
  const answers =
    Boolean(parsed.inReplyTo || references?.length) &&
    !FORWARD.test(parsed.subject ?? '');
  return {
    messageId:
      parsed.messageId ??
      `<${parsed.date?.getTime() ?? Date.now()}.${address}>`,
    from: { address, name: from?.name || undefined },
    to: [...addresses(parsed.to), ...addresses(parsed.cc)],
    subject: parsed.subject ?? '',
    // The same cap the composers enforce.
    text: (answers ? stripQuoted(text) : text.trim()).slice(0, 20_000),
    inReplyTo: parsed.inReplyTo,
    references: Array.isArray(references)
      ? references
      : references
        ? [references]
        : [],
    verified: address ? await verify(source, address) : false,
    automated: isAutomated(parsed.headers, address),
    attachments: parsed.attachments.map(a => ({
      filename: a.filename || 'attachment',
      contentType: a.contentType,
      content: new Uint8Array(a.content),
    })),
  };
}
