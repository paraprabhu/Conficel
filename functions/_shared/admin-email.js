import { connect } from 'cloudflare:sockets';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function encodeBase64(value) {
  const bytes = new TextEncoder().encode(value);\n  let binary = '';\n  for (const byte of bytes) binary += String.fromCharCode(byte);\n  return btoa(binary);
}

function cleanHeader(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

async function sendSmtpMessage(env, {to, subject, text}) {
  const host = env.SMTP_HOST || 'smtpout.secureserver.net';
  const port = Number(env.SMTP_PORT || 465);
  const username = env.SMTP_USERNAME;
  const password = env.SMTP_PASSWORD;
  const from = env.SMTP_FROM || username;
  const fromName = env.SMTP_FROM_NAME || 'ConfiCel';

  if (!host || !Number.isInteger(port) || !username || !password || !from || !to) {
    throw new Error('SMTP_CONFIGURATION_INCOMPLETE');
  }
  if (port !== 465) {
    throw new Error('SMTP_PORT_NOT_SUPPORTED_BY_THIS_SENDER');
  }

  const socket = connect({hostname:host, port}, {secureTransport:'on'});
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  let buffer = '';

  async function readLine() {
    while (true) {
      const index = buffer.indexOf('\r\n');
      if (index >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        return line;
      }
      const {value, done} = await reader.read();
      if (done) throw new Error('SMTP_CONNECTION_CLOSED');
      buffer += decoder.decode(value, {stream:true});
      if (buffer.length > 16384) throw new Error('SMTP_RESPONSE_TOO_LARGE');
    }
  }

  async function readReply() {
    const first = await readLine();
    const match = first.match(/^(\d{3})([ -])/);
    if (!match) throw new Error('SMTP_INVALID_RESPONSE');
    const code = match[1];
    let lines = [first];
    if (match[2] === '-') {
      while (true) {
        const line = await readLine();
        lines.push(line);
        if (line.startsWith(code + ' ')) break;
      }
    }
    return {code, lines};
  }

  async function command(value, accepted) {
    await writer.write(encoder.encode(value + '\r\n'));
    const reply = await readReply();
    if (!accepted.includes(reply.code)) {
      throw new Error('SMTP_REJECTED_' + reply.code);
    }
    return reply;
  }

  try {
    const greeting = await readReply();
    if (greeting.code !== '220') throw new Error('SMTP_GREETING_FAILED');
    await command('EHLO conficel.com', ['250']);
    await command('AUTH LOGIN', ['334']);
    await command(encodeBase64(username), ['334']);
    await command(encodeBase64(password), ['235']);
    await command('MAIL FROM:<' + cleanHeader(from) + '>', ['250']);
    await command('RCPT TO:<' + cleanHeader(to) + '>', ['250', '251']);
    await command('DATA', ['354']);

    const safeSubject = cleanHeader(subject);
    const safeTo = cleanHeader(to);
    const safeFromName = cleanHeader(fromName);
    const body = String(text || '').replace(/\r?\n/g, '\r\n').replace(/(^|\r\n)\./g, '$1..');
    const message = [
      'From: ' + safeFromName + ' <' + cleanHeader(from) + '>',
      'To: <' + safeTo + '>',
      'Subject: ' + safeSubject,
      'Date: ' + new Date().toUTCString(),
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      body,
      '.'
    ].join('\r\n');
    await writer.write(encoder.encode(message + '\r\n'));
    const accepted = await readReply();
    if (accepted.code !== '250') throw new Error('SMTP_MESSAGE_REJECTED_' + accepted.code);
    await writer.write(encoder.encode('QUIT\r\n'));
    await readReply().catch(() => null);
  } finally {
    try { await writer.close(); } catch {}
    try { await reader.cancel(); } catch {}
    try { await socket.close(); } catch {}
  }
}

async function reserveNotification(env, eventKey, eventType, userId) {
  const url = env.SUPABASE_URL.replace(/\/$/, '') +
    '/rest/v1/conficel_admin_notification_log?on_conflict=event_key';
  const response = await fetch(url, {
    method:'POST',
    headers:{
      apikey:env.SUPABASE_SERVICE_ROLE_KEY,
      authorization:'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY,
      'content-type':'application/json',
      Prefer:'resolution=ignore-duplicates,return=representation'
    },
    body:JSON.stringify({event_key:eventKey,event_type:eventType,user_id:userId})
  });
  if (!response.ok) throw new Error('ADMIN_NOTIFICATION_LOG_INSERT_FAILED');
  const rows = await response.json().catch(() => []);
  return Array.isArray(rows) && rows.length > 0;
}

async function markSent(env, eventKey) {
  const url = env.SUPABASE_URL.replace(/\/$/, '') +
    '/rest/v1/conficel_admin_notification_log?event_key=eq.' + encodeURIComponent(eventKey);
  const response = await fetch(url, {
    method:'PATCH',
    headers:{
      apikey:env.SUPABASE_SERVICE_ROLE_KEY,
      authorization:'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY,
      'content-type':'application/json',
      Prefer:'return=minimal'
    },
    body:JSON.stringify({sent_at:new Date().toISOString()})
  });
  if (!response.ok) throw new Error('ADMIN_NOTIFICATION_LOG_UPDATE_FAILED');
}

async function releaseNotification(env, eventKey) {
  const url = env.SUPABASE_URL.replace(/\/$/, '') +
    '/rest/v1/conficel_admin_notification_log?event_key=eq.' + encodeURIComponent(eventKey);
  await fetch(url, {
    method:'DELETE',
    headers:{
      apikey:env.SUPABASE_SERVICE_ROLE_KEY,
      authorization:'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY
    }
  }).catch(() => null);
}

export async function sendAdminNotification(env, {eventKey, eventType, userId, subject, text}) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.ADMIN_NOTIFICATION_EMAIL) {
    console.error('[ConfiCel admin email] Missing notification configuration.');
    return false;
  }
  let reserved = false;
  try {
    reserved = await reserveNotification(env, eventKey, eventType, userId || null);
    if (!reserved) return true;
    await sendSmtpMessage(env, {
      to:env.ADMIN_NOTIFICATION_EMAIL,
      subject,
      text
    });
    await markSent(env, eventKey);
    return true;
  } catch (error) {
    if (reserved && !delivered) await releaseNotification(env, eventKey);
    console.error('[ConfiCel admin email] Delivery failed:', String(error?.message || 'unknown'));
    return false;
  }
}
