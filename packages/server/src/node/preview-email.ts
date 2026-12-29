import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { escapeHtml, type EmailSender } from '../core/email';

/**
 * Used when no email service is set up: each message becomes a file to open
 * in a browser, so the whole flow can be tried without anything being sent.
 */
export function previewSender(dataDir: string, log: (m: string) => void): EmailSender {
  const dir = path.join(dataDir, 'emails');
  let n = 0;
  return async (msg) => {
    const file = path.join(dir, `${Date.now()}-${++n}.html`);
    const head = `<pre style="margin:0;padding:12px 24px;background:#eef1f5;white-space:pre-wrap">Preview only, not sent\nTo: ${escapeHtml(msg.to)}\nSubject: ${escapeHtml(msg.subject)}</pre>`;
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(file, msg.html.replace(/<body[^>]*>/, (body) => body + head), { mode: 0o600 });
      log(`[grabby] email not sent (no email service set up); preview: ${file}`);
      return true;
    } catch (err) {
      log(`[grabby] could not write the email preview: ${(err as Error).message}`);
      return false;
    }
  };
}
