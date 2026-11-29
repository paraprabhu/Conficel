import { sendAdminNotification } from '../../_shared/admin-email.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  }
});

export async function onRequestPost({ request, env }) {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: 'Notification service is not configured.' }, 503);
  }

  const bearer = request.headers.get('authorization') || '';
  const accessToken = bearer.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) return json({ error: 'Please sign in again.' }, 401);

  const userResponse = await fetch(env.SUPABASE_URL.replace(/\/$/, '') + '/auth/v1/user', {
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      authorization: 'Bearer ' + accessToken
    }
  });
  if (!userResponse.ok) return json({ error: 'Your session could not be verified.' }, 401);

  const user = await userResponse.json();
  if (!user?.id || !user.email || !user.email_confirmed_at) {
    return json({ error: 'A verified account is required.' }, 403);
  }

  const fullName = user.user_metadata?.full_name || user.user_metadata?.name || 'Not provided';
  // Cloudflare's IP-based location is approximate and may be absent for some requests.
  const cf = request.cf || {};
  const city = cf.city || '';
  const state = cf.region || '';
  const countryCode = cf.country || '';
  let countryName = countryCode;
  if (countryCode) {
    try { countryName = new Intl.DisplayNames(['en'], { type: 'region' }).of(countryCode) || countryCode; }
    catch { countryName = countryCode; }
  }
  const regionFallback = user.user_metadata?.region || user.user_metadata?.country || user.app_metadata?.country || '';
  const locationParts = [city, state, countryName].filter(Boolean);
  const visitorLocation = locationParts.length
    ? locationParts.join(', ')
    : (regionFallback || 'Not available');
  const createdAt = user.created_at ? new Date(user.created_at).toISOString() : new Date().toISOString();

  const sent = await sendAdminNotification(env, {
    eventKey: 'customer-verified:' + user.id,
    eventType: 'customer_verified',
    userId: user.id,
    subject: 'ConfiCel — New verified customer',
    text: [
      'A new ConfiCel customer has verified their email address.',
      '',
      'Customer name: ' + fullName,
      'Customer email: ' + user.email,
      'Visitor location (approx. from IP): ' + visitorLocation,
      'Account created (UTC): ' + createdAt,
      'User ID: ' + user.id
    ].join('\n')
  });

  return json({ success: true, notification_sent: sent });
}
