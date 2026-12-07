const json = (body, status=200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store' }
});

function b64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
async function signPermit(payload, secret) {
  const encoded=b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return encoded+'.'+b64url(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(encoded)));
}
async function verifySigned(value,secret) {
  if(typeof value!=='string') return null;
  const parts=value.split('.');
  if(parts.length!==2) return null;
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  const signature=Uint8Array.from(atob(parts[1].replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-parts[1].length%4)%4)),c=>c.charCodeAt(0));
  const valid=await crypto.subtle.verify('HMAC',key,signature,new TextEncoder().encode(parts[0]));
  if(!valid) return null;
  try {
    const encoded=parts[0].replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-parts[0].length%4)%4);
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))));
  } catch { return null; }
}
async function digest(value, secret) {
  const bytes = new TextEncoder().encode(secret + ':' + value);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('');
}
async function deletePermit(base, env, jti) {
  await fetch(base+'/rest/v1/extraction_permits?jti=eq.'+jti,{
    method:'DELETE',headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:'Bearer '+env.SUPABASE_SERVICE_ROLE_KEY}
  });
}

export async function onRequestPost({request, env}) {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY || !env.TRIAL_HASH_SECRET) {
    return json({error:'Free-trial protection is not configured.'}, 503);
  }
  if (!env.OPENAI_API_KEY || !env.OPENAI_MODEL) {
    return json({error:'OpenAI extraction is not configured. Please contact support.'},503);
  }
  const auth = request.headers.get('authorization') || '';
  const token = auth.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return json({error:'Please sign in to use the free allowance.'}, 401);

  let payload;
  try { payload = await request.json(); } catch { return json({error:'Invalid request.'},400); }
  const deviceId = typeof payload.device_id === 'string' ? payload.device_id : '';
  const documentType = typeof payload.document_type === 'string' ? payload.document_type : 'document';
  const pageCount = Number(payload.page_count);
  const fileSha256 = typeof payload.file_sha256 === 'string' ? payload.file_sha256 : '';
  const mode = typeof payload.mode === 'string' ? payload.mode : '';
  if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 20) return json({error:'Invalid page count. A document must contain between 1 and 20 pages.'},400);
  if (!/^[a-f0-9]{64}$/.test(fileSha256)) return json({error:'Document fingerprint is missing. Please select the file again.'},400);
  if (!['invoice','cheque','quotation','other','goods_receipt','delivery_note','credit_note','remittance'].includes(mode)) return json({error:'Please select a supported document type.'},400);

  const base = env.SUPABASE_URL.replace(/\/$/,'');
  const userResponse = await fetch(base + '/auth/v1/user', {
    headers: { apikey:env.SUPABASE_ANON_KEY, authorization:'Bearer '+token }
  });
  if (!userResponse.ok) return json({error:'Your session has expired. Please sign in again.'},401);
  const user = await userResponse.json();
  if (!user?.id || !user.email_confirmed_at) return json({error:'Verify your email before using the free allowance.'},403);

  const jti=crypto.randomUUID();
  const expiresAt=new Date(Date.now()+10*60*1000).toISOString();
  const permitInsert=await fetch(base+'/rest/v1/extraction_permits',{
    method:'POST',
    headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:'Bearer '+env.SUPABASE_SERVICE_ROLE_KEY,'content-type':'application/json',Prefer:'return=minimal'},
    body:JSON.stringify({jti,user_id:user.id,file_sha256:fileSha256,mode,page_count:pageCount,expires_at:expiresAt})
  });
  if(!permitInsert.ok) return json({error:'Extraction authorization is not configured. Apply migration 004_extraction_permits.sql, then retry.'},503);

  // Paid balances and active subscriptions bypass all free-trial device/IP checks.
  const paidResponse=await fetch(base+'/rest/v1/rpc/consume_conficel_paid_tokens',{
    method:'POST',
    headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:'Bearer '+env.SUPABASE_SERVICE_ROLE_KEY,'content-type':'application/json'},
    body:JSON.stringify({p_user_id:user.id,p_page_count:pageCount})
  });
  const paidResult=await paidResponse.json().catch(()=>null);
  if(!paidResponse.ok){
    await deletePermit(base,env,jti);
    return json({error:'Could not verify your paid token balance. Please try again.'},503);
  }
  if(paidResult?.allowed){
    const permit=await signPermit({jti,userId:user.id,fileSha256,mode,pageCount,exp:Date.now()+10*60*1000},env.TRIAL_HASH_SECRET);
    return json({...paidResult,paid:true,permit});
  }

  // Do not route a paid customer into free-trial device restrictions when their
  // paid balance is insufficient or their subscription is active.
  const profileResponse=await fetch(base+'/rest/v1/profiles?id=eq.'+encodeURIComponent(user.id)+'&select=tokens_balance,subscription_expires_at',{
    headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:'Bearer '+env.SUPABASE_SERVICE_ROLE_KEY}
  });
  const profileRows=profileResponse.ok ? await profileResponse.json().catch(()=>[]) : [];
  const profile=profileRows?.[0]||{};
  const paidBalance=Math.max(0,Number(profile.tokens_balance||0));
  const activeSubscription=!!profile.subscription_expires_at && Date.parse(profile.subscription_expires_at)>Date.now();
  if(paidBalance>0 || activeSubscription){
    await deletePermit(base,env,jti);
    return json({allowed:false,reason:'paid_balance_insufficient',message:'Your paid token balance is not sufficient for this document. Please add tokens or renew your plan.'},402);
  }

  // Bind a device only when this account first claims free-trial tokens on it.
  // The same account may register any number of its own devices.
  const admin=(user.email||'').trim().toLowerCase()==='noreply@conficel.com';
  let deviceHash='';
  if(!admin){
    if(!/^[a-f0-9-]{32,64}$/i.test(deviceId)){
      await deletePermit(base,env,jti);
      return json({error:'Device identifier is missing. Please refresh and retry.'},400);
    }
    // A single owner-designated admin browser may be shared by multiple test accounts.
    // Its device hash is namespaced per account, so each account still consumes its own
    // 20-token allowance and ordinary customer devices retain strict one-account binding.
    const adminDevice = typeof env.CONFICEL_ADMIN_DEVICE_ID === 'string'
      && env.CONFICEL_ADMIN_DEVICE_ID.length >= 32
      && deviceId === env.CONFICEL_ADMIN_DEVICE_ID;
    deviceHash = adminDevice
      ? await digest(deviceId + ':' + user.id, env.TRIAL_HASH_SECRET)
      : await digest(deviceId, env.TRIAL_HASH_SECRET);
    const existingResponse=await fetch(base+'/rest/v1/free_trial_devices?device_hash=eq.'+deviceHash+'&select=user_id&limit=1',{
      headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:'Bearer '+env.SUPABASE_SERVICE_ROLE_KEY}
    });
    if(!existingResponse.ok){
      await deletePermit(base,env,jti);
      return json({error:'Could not verify this device for the free trial.'},503);
    }
    const existingRows=await existingResponse.json();
    if(existingRows?.[0] && existingRows[0].user_id!==user.id){
      await deletePermit(base,env,jti);
      return json({allowed:false,reason:'device_already_used',message:'Free trial is not available. This device has already claimed free tokens using another login. Please use your original account or choose a paid plan.'},403);
    }
    if(!existingRows?.[0]){
      if(!adminDevice && !payload.turnstile_token){
        await deletePermit(base,env,jti);
        return json({allowed:false,requires_turnstile:true,message:'Complete background security verification to claim your free trial.'},428);
      }
      if(!adminDevice && !env.TURNSTILE_SECRET_KEY){
        await deletePermit(base,env,jti);
        return json({error:'Security verification is not configured.'},503);
      }
      const remoteIp=request.headers.get('CF-Connecting-IP')||'';
      if(!adminDevice){
        const form=new FormData();
        form.append('secret',env.TURNSTILE_SECRET_KEY);
        form.append('response',payload.turnstile_token);
        if(remoteIp) form.append('remoteip',remoteIp);
        let verification;
        try{
          const response=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',body:form});
          verification=await response.json();
        }catch{
          await deletePermit(base,env,jti);
          return json({error:'Background security verification failed. Please retry.'},503);
        }
        const hostname=String(verification?.hostname||'').toLowerCase();
        const hostAllowed=hostname==='conficel.com'||hostname==='www.conficel.com'||hostname==='conficel.pages.dev'||hostname.endsWith('.conficel.pages.dev');
        if(!verification?.success||!hostAllowed){
          await deletePermit(base,env,jti);
          return json({error:'Background security verification failed. Please retry.'},403);
        }
      }
      const ipHash=await digest(remoteIp||'unknown',env.TRIAL_HASH_SECRET);
      const registration=await fetch(base+'/rest/v1/rpc/register_conficel_trial_device',{
        method:'POST',
        headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:'Bearer '+env.SUPABASE_SERVICE_ROLE_KEY,'content-type':'application/json'},
        body:JSON.stringify({p_user_id:user.id,p_device_hash:deviceHash,p_ip_hash:ipHash})
      });
      const registered=await registration.json().catch(()=>null);
      if(!registration.ok||!registered?.allowed){
        await deletePermit(base,env,jti);
        return json({allowed:false,reason:registered?.reason||'device_already_used',message:'Free trial is not available on this device with another login.'},403);
      }
    }
  }
  const rpcResponse=admin
    ? null
    : await fetch(base+'/rest/v1/rpc/consume_conficel_free_tokens',{
        method:'POST',
        headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:'Bearer '+env.SUPABASE_SERVICE_ROLE_KEY,'content-type':'application/json'},
        body:JSON.stringify({
          p_user_id:user.id,p_device_hash:deviceHash,p_ip_hash:'0'.repeat(64),
          p_document_type:documentType,p_page_count:pageCount
        })
      });
  let result;
  if(admin){
    result={allowed:true,tokens_remaining:null,tokens_consumed:0,admin:true};
  }else{
    result=await rpcResponse.json().catch(()=>null);
    if(!rpcResponse.ok){
      await deletePermit(base,env,jti);
      return json({error:'Could not verify your free allowance. Apply the latest free-trial eligibility migration, then retry.'},503);
    }
  }
  if(!result?.allowed){
    const message=result?.reason==='device_already_used'
      ? 'Free trial is not available. This device has already been used with another ConfiCel login. Please sign in with your original account or choose a paid plan.'
      : result?.reason==='trial_login_required'
        ? 'Your free-trial device check has expired. Please sign out and sign in again.'
        : 'Your 20 free tokens have been used. Choose a paid plan to continue.';
    await deletePermit(base,env,jti);
    return json({allowed:false,reason:result?.reason,message,tokens_remaining:result?.tokens_remaining??0},403);
  }
  const permit=await signPermit({jti,userId:user.id,fileSha256,mode,pageCount,exp:Date.now()+10*60*1000},env.TRIAL_HASH_SECRET);
  return json({...result,permit});
}
