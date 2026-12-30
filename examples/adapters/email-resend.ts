import type { HelpdeskEmail } from 'better-helpdesk';
import { Resend } from 'resend';

const resend = new Resend(process.env.RESEND_API_KEY);
const from = 'Acme Support <support@example.com>';

function render(m: HelpdeskEmail) {
  switch (m.kind) {
    case 'customer-reply':
      return {
        subject: `Re: ${m.subject ?? m.reference}`,
        text: `${m.body}\n\n${m.agentName}${
          m.ratingLinks
            ? `\n\nSolved? ${m.ratingLinks.good}\nNot solved? ${m.ratingLinks.bad}`
            : ''
        }`,
        replyTo: m.replyTo,
        headers: m.inReplyTo ? { 'In-Reply-To': m.inReplyTo } : undefined,
      };
    case 'customer-code':
      return {
        subject: `${m.code} is your code`,
        text: `Enter ${m.code} in the chat to confirm your address. It works for ten minutes.\n\nIf you did not write to us, ignore this email, and never give the code to anyone.`,
      };
    case 'customer-receipt':
      return {
        subject: `We got your message (${m.reference})`,
        text: [
          `Thanks for writing. ${m.responderName ?? 'We'} will answer here.`,
          m.backOn && `We are back on ${new Date(m.backOn).toDateString()}.`,
          m.bookingUrl && `Or book a call: ${m.bookingUrl}`,
        ]
          .filter(Boolean)
          .join('\n\n'),
        replyTo: m.replyTo,
      };
    case 'customer-added':
      return {
        subject: `You were added to a conversation (${m.reference})`,
        text: [
          `${m.teamName ?? 'Acme Support'} added you to a conversation. Read it and answer here:`,
          m.url,
          m.needsAccount && 'Sign in with this email address to open it.',
          'If this means nothing to you, ignore this email.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        replyTo: m.replyTo,
      };
    case 'agent-new':
    case 'agent-reminder':
      return {
        subject: m.reopened ? `Reopened: ${m.subject}` : m.subject,
        text: `${m.body}\n\n${m.url}`,
      };
    case 'agent-mention':
      return {
        subject: `${m.authorName} mentioned you: ${m.subject}`,
        text: `${m.body}\n\n${m.url}`,
      };
  }
}

export const email = {
  async send(message: HelpdeskEmail) {
    const { error } = await resend.emails.send({
      from,
      to: message.to,
      ...render(message),
    });
    if (error) throw new Error(error.message);
  },
};
