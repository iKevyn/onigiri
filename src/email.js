// Plano B do WhatsApp: quando o número não tem WhatsApp, a mesma mensagem vai por e-mail.
// Dois jeitos (configurações da equipe):
//  - email_via = 'mail': manda pelo app Mail do Mac (conta já logada lá, sem senha). Só no robô do Mac.
//  - SMTP (smtp_host, smtp_user, smtp_pass).
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import nodemailer from 'nodemailer';
import { db, getSettings } from './db.js';
import { normalizeEmail } from './utils.js';

const viaMail = (s) => s.email_via === 'mail' && process.platform === 'darwin' && Boolean(s.email_from);

export async function emailReady() {
  const s = await getSettings();
  return viaMail(s) || Boolean(s.smtp_host && s.smtp_user && s.smtp_pass);
}

const MAIL_SCRIPT = `
on run argv
  set {toAddr, subj, bodyText, fromAddr, fromName, attachPath} to argv
  tell application "Mail"
    set msg to make new outgoing message with properties {subject:subj, content:bodyText & return & return, visible:false}
    if attachPath is not "" then
      tell content of msg to make new attachment with properties {file name:(POSIX file attachPath)} at after last paragraph
      delay 2
    end if
    if fromName is "" then
      set sender of msg to fromAddr
    else
      set sender of msg to fromName & " <" & fromAddr & ">"
    end if
    tell msg to make new to recipient at end of to recipients with properties {address:toAddr}
    send msg
  end tell
  return "ok"
end run`;

function sendViaMail(s, { to, subject, text, attachment }) {
  let dir = null;
  let file = '';
  if (attachment) {
    dir = mkdtempSync(join(tmpdir(), 'onigiri-mail-'));
    file = join(dir, String(attachment.filename).replace(/[\/:]/g, '-'));
    writeFileSync(file, attachment.content);
  }
  return new Promise((resolve, reject) => {
    execFile(
      '/usr/bin/osascript',
      ['-e', MAIL_SCRIPT, to, subject, text, s.email_from, s.email_from_name || '', file],
      { timeout: 90_000 },
      (error, stdout, stderr) => {
        // o Mail lê o anexo ao enviar; apaga a cópia um pouco depois
        if (dir) setTimeout(() => rmSync(dir, { recursive: true, force: true }), 120_000).unref?.();
        if (error) return reject(new Error(`Mail do Mac não enviou: ${String(stderr || error.message).trim()}`));
        resolve({ id: `mail-${Date.now()}` });
      }
    );
  });
}

/** attachment opcional: { filename, content: Buffer, contentType } */
export async function sendEmail({ to, subject, text, attachment = null }) {
  const s = await getSettings();
  if (viaMail(s)) return sendViaMail(s, { to, subject, text, attachment });
  if (!s.smtp_host || !s.smtp_user || !s.smtp_pass) throw new Error('E-mail de envio não configurado.');
  const port = Number(s.smtp_port) || 587;
  const transport = nodemailer.createTransport({
    host: s.smtp_host,
    port,
    secure: s.smtp_secure === '1' || port === 465,
    auth: { user: s.smtp_user, pass: s.smtp_pass },
  });
  const fromAddr = s.email_from || s.smtp_user;
  const from = s.email_from_name ? `"${s.email_from_name}" <${fromAddr}>` : fromAddr;
  const info = await transport.sendMail({ from, to, subject, text, attachments: attachment ? [attachment] : [] });
  return { id: info.messageId || null };
}

/**
 * Manda por e-mail junto com o WhatsApp. Pula quando o lead não tem e-mail, quando não há
 * e-mail configurado, ou quando o WhatsApp saiu e o lead já responde por lá (conversa viva).
 * Nunca lança erro: devolve { to, mail, mailError }.
 */
export async function emailAlongside(lead, { text, attachment = null, waSent = false }) {
  const to = normalizeEmail(lead?.email);
  if (!to || !(await emailReady())) return { to, mail: null, mailError: null };
  if (waSent) {
    const replied = await db.get(
      "SELECT 1 AS ok FROM messages WHERE lead_id = ? AND direction = 'in' AND channel = 'whatsapp' LIMIT 1",
      lead.id
    );
    if (replied) return { to, mail: null, mailError: null };
  }
  try {
    const mail = await sendEmail({ to, subject: lead.name, text, attachment });
    return { to, mail, mailError: null };
  } catch (error) {
    return { to, mail: null, mailError: error };
  }
}
