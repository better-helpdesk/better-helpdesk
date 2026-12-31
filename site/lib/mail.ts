import type { HelpdeskEmail } from 'better-helpdesk';
import nodemailer from 'nodemailer';

/**
 * Plain-text mail through whatever SMTP server SMTP_URL names, for example
 * smtps://user:pass@smtp.example.com:465. Without it, nothing is sent and the
 * log says so: replies to design partners then only exist in the inbox.
 */
const url = process.env.SMTP_URL;
const from =
  process.env.MAIL_FROM ?? 'Better Helpdesk <hello@better-helpdesk.test>';
const transport = url ? nodemailer.createTransport(url) : null;

function render(message: HelpdeskEmail): {
  subject: string;
  text: string;
  replyTo?: string;
  inReplyTo?: string;
} {
  switch (message.kind) {
    case 'customer-reply':
      return {
        subject: `Re: ${message.subject ?? message.reference}`,
        text: `${message.body}\n\n${message.agentName}\n${message.reference}${
          message.ratingLinks
            ? `\n\nSolved? ${message.ratingLinks.good}\nNot solved? ${message.ratingLinks.bad}`
            : ''
        }`,
        replyTo: message.replyTo,
        inReplyTo: message.inReplyTo,
      };
    case 'customer-receipt':
      return {
        subject: `We got your message (${message.reference})`,
        text: `Thanks for writing. We read every message and reply to this address.${
          message.respondBy
            ? `\n\nWe aim to reply by ${new Date(message.respondBy).toUTCString()}.`
            : ''
        }\n\nReference: ${message.reference}`,
        replyTo: message.replyTo,
      };
    case 'customer-code':
      return {
        subject: `${message.code} is your code`,
        text: `Enter ${message.code} in the chat to confirm your address. It works for ten minutes.\n\nIf you did not write to us, ignore this email, and never give the code to anyone.`,
      };
    case 'customer-added':
      return {
        subject: `You were added to a conversation (${message.reference})`,
        text: `${message.teamName ?? 'Better Helpdesk'} added you to a conversation. Read it and answer here:\n\n${message.url}${
          message.needsAccount
            ? '\n\nSign in with this email address to open it.'
            : ''
        }\n\nIf this means nothing to you, ignore this email.`,
        replyTo: message.replyTo,
      };
    case 'agent-new':
    case 'agent-reminder':
    case 'agent-mention':
      return {
        subject: message.subject,
        text: `${message.body}\n\n${message.url}`,
      };
    case 'agent-sla':
      return {
        subject: `${message.stage === 'breach' ? 'Missed' : 'Due soon'}: ${message.target} target for ${message.reference}`,
        text: `The ${message.target} target for ${message.reference} ${
          message.stage === 'breach' ? 'was due' : 'is due'
        } ${new Date(message.due).toUTCString()}.\n\n${message.body}\n\n${message.url}`,
      };
  }
}

export async function sendMail(message: HelpdeskEmail) {
  if (!transport) {
    console.log(`[helpdesk email] ${message.kind} not sent: SMTP_URL is unset`);
    return;
  }
  await transport.sendMail({ from, to: message.to, ...render(message) });
}
