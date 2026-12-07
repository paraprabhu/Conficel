const json = (body, status=200) => new Response(JSON.stringify(body), {
  status, headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}
});

function b64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
async function sign(payload, secret) {
  const encoded = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const sig = await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(encoded));
  return encoded+'.'+b64url(sig);
}
async function digest(value, secret) {
  const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(secret+':'+value));
  return [...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('');
}

export async function onRequestPost({request,env}) {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY || !env.TRIAL_HASH_SECRET) {
    return json({error:'Free-trial eligibility is not configured.'},503);
  }
  const accessToken=(request.headers.get('authorization')||'').match(/^Bearer\s+(.+)$/i)?.[1];
  if(!accessToken) return json({error:'Please sign in again.'},401);
  const base=env.SUPABASE_URL.replace(/\/$/,'');
  const userResponse=await fetch(base+'/auth/v1/user',{headers:{apikey:env.SUPABASE_ANON_KEY,authorization:'Bearer '+accessToken}});
  if(!userResponse.ok) return json({error:'Your sign-in session has expired.'},401);
  const user=await userResponse.json();
  if(!user?.id || !user.email_confirmed_at) return json({error:'Verify your email before using the free trial.'},403);

  // Paid customers and active subscriptions are deliberately exempt from trial device checks.
  const profileResponse=await fetch(base+'/rest/v1/profiles?id=eq.'+encodeURIComponent(user.id)+'&select=tokens_balance,subscription_expires_at',{
    headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:'Bearer '+env.SUPABASE_SERVICE_ROLE_KEY}
  });
  if(!profileResponse.ok) return json({error:'Could not verify your account entitlement. Please retry.'},503);
  const profiles=await profileResponse.json();
  const profile=profiles?.[0]||{};
  const paidBalance=Math.max(0,Number(profile.tokens_balance||0));
  const subscriptionActive=!!profile.subscription_expires_at && Date.parse(profile.subscription_expires_at)>Date.now();
  if(paidBalance>0 || subscriptionActive || (user.email||'').trim().toLowerCase()==='noreply@conficel.com') {
    return json({eligible:true,exempt:true,reason:'paid_or_admin'});
  }

  let payload;
  try{payload=await request.json();}catch{return json({error:'Invalid eligibility request.'},400);}
  const deviceId=typeof payload.device_id==='string'?payload.device_id:'';
  const turnstileToken=typeof payload.turnstile_token==='string'?payload.turnstile_token:'';
  if(!/^[a-f0-9-]{32,64}$/i.test(deviceId)) return json({error:'Device identifier is missing. Refresh and sign in again.'},400);
  if(!turnstileToken) return json({error:'Background security verification is required. Please sign in again.'},428);
  if(!env.TURNSTILE_SECRET_KEY) return json({error:'Security verification is not configured.'},503);

  const form=new FormData();
  form.append('secret',env.TURNSTILE_SECRET_KEY);
  form.append('response',turnstileToken);
  const ip=request.headers.get('CF-Connecting-IP')||'';
  if(ip) form.append('remoteip',ip);
  let verification;
  try{
    const response=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',body:form});
    verification=await response.json();
  }catch{return json({error:'Could not complete background security verification. Please retry login.'},503);}
  const hostname=String(verification?.hostname||'').toLowerCase();
  const hostAllowed=hostname==='conficel.com'||hostname==='www.conficel.com'||hostname==='conficel.pages.dev'||hostname.endsWith('.conficel.pages.dev');
  if(!verification?.success||!hostAllowed) return json({error:'Background security verification failed. Please sign in again.'},403);

  const [deviceHash,ipHash]=await Promise.all([
    digest(deviceId,env.TRIAL_HASH_SECRET),
    digest(ip||'unknown',env.TRIAL_HASH_SECRET)
  ]);
  const claim=await fetch(base+'/rest/v1/rpc/register_conficel_trial_device',{
    method:'POST',
    headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:'Bearer '+env.SUPABASE_SERVICE_ROLE_KEY,'content-type':'application/json'},
    body:JSON.stringify({p_user_id:user.id,p_device_hash:deviceHash,p_ip_hash:ipHash})
  });
  const result=await claim.json().catch(()=>null);
  if(!claim.ok) return json({error:'Could not register this device for the free trial. Please retry.'},503);
  if(!result?.allowed) return json({
    eligible:false,reason:'device_already_used',
    error:'Free trial is not available. This device has already been used with another ConfiCel login. Please sign in with your original account or choose a paid plan.'
  },403);

  const eligibility=await sign({userId:user.id,deviceHash,exp:Date.now()+12*60*60*1000},env.TRIAL_HASH_SECRET);
  return json({eligible:true,exempt:false,eligibility,expires_in:43200,ip_shared_signal:!!result.ip_shared_signal});
}
