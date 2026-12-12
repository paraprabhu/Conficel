const json = (body, status=200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store' }
});

async function digest(value, secret) {
  const bytes = new TextEncoder().encode(secret + ':' + value);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('');
}

export async function onRequestPost({request, env}) {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY || !env.TRIAL_HASH_SECRET) {
    return json({error:'Device security is not configured.'},503);
  }
  const token = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return json({error:'Please sign in to secure this device.'},401);
  let payload;
  try { payload = await request.json(); } catch { return json({error:'Invalid request.'},400); }
  const deviceId = typeof payload.device_id === 'string' ? payload.device_id : '';
  if (!/^[a-f0-9-]{32,64}$/i.test(deviceId)) return json({error:'Device identifier is missing. Refresh and sign in again.'},400);
  const base = env.SUPABASE_URL.replace(/\/$/,'');
  const userResponse = await fetch(base + '/auth/v1/user', {
    headers:{apikey:env.SUPABASE_ANON_KEY,authorization:'Bearer '+token}
  });
  if (!userResponse.ok) return json({error:'Your session has expired. Please sign in again.'},401);
  const user = await userResponse.json();
  if (!user?.id || !user.email_confirmed_at) return json({error:'Verify your email before securing this device.'},403);
  if ((user.email || '').trim().toLowerCase() === 'noreply@conficel.com') return json({allowed:true,admin:true});
  // The owner-designated laptop may be shared across test accounts.
  // Namespace its device hash by account so each account retains its own 20-token allowance.
  const adminDevice = typeof env.CONFICEL_ADMIN_DEVICE_ID === 'string'
    && env.CONFICEL_ADMIN_DEVICE_ID.length >= 32
    && deviceId === env.CONFICEL_ADMIN_DEVICE_ID;
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const [deviceHash,ipHash] = await Promise.all([
    digest(adminDevice ? deviceId + ':' + user.id : deviceId,env.TRIAL_HASH_SECRET),
    digest(ip,env.TRIAL_HASH_SECRET)
  ]);
  const existingResponse = await fetch(base + '/rest/v1/free_trial_devices?device_hash=eq.'+deviceHash+'&select=user_id&limit=1', {
    headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:'Bearer '+env.SUPABASE_SERVICE_ROLE_KEY}
  });
  if (!existingResponse.ok) return json({error:'Could not check this device. Please try again.'},503);
  const existing = await existingResponse.json().catch(()=>[]);
  if (existing?.length) {
    if (existing[0].user_id !== user.id) return json({allowed:false,reason:'device_already_used',message:'The free trial has already been activated on this device with another account.'},403);
    return json({allowed:true,already_registered:true});
  }
  // Only the explicitly configured owner laptop skips Turnstile. All other devices
  // continue through the normal Cloudflare verification flow.
  if (!adminDevice) {
    const turnstileToken = typeof payload.turnstile_token === 'string' ? payload.turnstile_token : '';
    if (!turnstileToken) return json({requires_turnstile:true},428);
    if (!env.TURNSTILE_SECRET_KEY) return json({error:'Cloudflare device verification is not configured.'},503);
    const form = new FormData();
    form.append('secret',env.TURNSTILE_SECRET_KEY);
    form.append('response',turnstileToken);
    if (ip !== 'unknown') form.append('remoteip',ip);
    let verification;
    try {
      const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',body:form});
      verification = await response.json();
    } catch { return json({error:'Could not verify this device. Please try again.'},503); }
    const host = String(verification?.hostname || '').toLowerCase();
    const validHost = host === 'conficel.com' || host === 'www.conficel.com' || host === 'conficel.pages.dev' || host.endsWith('.conficel.pages.dev');
    if (!verification?.success || !validHost) return json({error:'Cloudflare device verification expired or failed. Please sign in again.'},403);
  }
  const registration = await fetch(base + '/rest/v1/rpc/register_conficel_trial_device', {
    method:'POST',
    headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:'Bearer '+env.SUPABASE_SERVICE_ROLE_KEY,'content-type':'application/json'},
    body:JSON.stringify({p_user_id:user.id,p_device_hash:deviceHash,p_ip_hash:ipHash})
  });
  const result = await registration.json().catch(()=>null);
  if (!registration.ok || !result?.allowed) {
    const reason = result?.reason || 'device_registration_failed';
    return json({allowed:false,reason,message:reason === 'device_already_used' ? 'The free trial has already been activated on this device with another account.' : 'Could not register this device. Please try again.'},reason === 'device_already_used' ? 403 : 503);
  }
  return json({allowed:true,registered:true});
}
