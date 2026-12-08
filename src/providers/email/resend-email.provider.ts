import { Resend } from 'resend';
import type { EmailProvider, SendEmailInput } from './email.interface.js';
import { renderEmail } from './templates.js';

/** Sends real email with Resend (used when RESEND_API_KEY is set). */
export class ResendEmailProvider implements EmailProvider {
  private readonly resend: Resend;

  constructor(
    apiKey: string,
    private readonly from: string,
  ) {
    this.resend = new Resend(apiKey);
  }

  async send(input: SendEmailInput): Promise<void> {
    const { subject, html, text } = renderEmail(input);
    const { error } = await this.resend.emails.send({
      from: this.from,
      to: input.to,
      subject,
      html,
      text,
    });
    if (error) throw new Error(error.message);
  }
}
