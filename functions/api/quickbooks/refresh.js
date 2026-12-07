const json=(body,status=200)=>new Response(JSON.stringify(body),{
  status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}
});
const HKDF_SALT=new TextEncoder().encode("ConfiCel QuickBooks OAuth v1");

function fromBase64(value){
  const binary=atob(value);
  return Uint8Array.from(binary,c=>c.charCodeAt(0));
}
async function encryptionKey(secret){
  const raw=fromBase64(secret);
  if(raw.length!==32) throw new Error("Invalid token encryption key configuration.");
  const master=await crypto.subtle.importKey("raw",raw,"HKDF",false,["deriveKey"]);
  return crypto.subtle.deriveKey(
    {name:"HKDF",hash:"SHA-256",salt:HKDF_SALT,info:new TextEncoder().encode("oauth-token-encryption")},
    master,{name:"AES-GCM",length:256},false,["decrypt","encrypt"]
  );
}
async function decrypt(value,key){
  const all=fromBase64(value);
  if(all.length<29) throw new Error("Stored token ciphertext is invalid.");
  const clear=await crypto.subtle.decrypt({name:"AES-GCM",iv:all.slice(0,12)},key,all.slice(12));
  return new TextDecoder().decode(clear);
}
async function encrypt(value,key){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,new TextEncoder().encode(value));
  const all=new Uint8Array(iv.length+ciphertext.byteLength);
  all.set(iv);all.set(new Uint8Array(ciphertext),iv.length);
  return btoa(String.fromCharCode(...all));
}

export async function onRequestPost({request,env}){
  if(!env.INTUIT_CLIENT_ID||!env.INTUIT_CLIENT_SECRET||!env.INTUIT_TOKEN_ENCRYPTION_KEY||
     !env.SUPABASE_URL||!env.SUPABASE_ANON_KEY||!env.SUPABASE_SERVICE_ROLE_KEY){
    return json({error:"QuickBooks token refresh is not configured."},503);
  }
  const bearer=(request.headers.get("authorization")||"").match(/^Bearer\s+(.+)$/i)?.[1];
  if(!bearer) return json({error:"Sign in required."},401);
  const base=env.SUPABASE_URL.replace(/\/$/,"");
  const auth=await fetch(base+"/auth/v1/user",{
    headers:{apikey:env.SUPABASE_ANON_KEY,authorization:"Bearer "+bearer}
  });
  if(!auth.ok) return json({error:"Your ConfiCel session is invalid or expired."},401);
  const user=await auth.json();
  if(!user?.id) return json({error:"Could not identify the signed-in user."},401);

  let body;
  try{body=await request.json();}catch{return json({error:"Send a valid JSON body containing realm_id."},400);}
  const realmId=String(body?.realm_id||"").trim();
  if(!realmId||realmId.length>128) return json({error:"A valid QuickBooks realm_id is required."},400);

  const connectionUrl=base+"/rest/v1/quickbooks_connections?select=id,realm_id,environment,access_token_expires_at,refresh_lock_until,refresh_recovery_required&user_id=eq."+
    encodeURIComponent(user.id)+"&realm_id=eq."+encodeURIComponent(realmId)+"&limit=1";
  const readConnectionState=async()=>{
    const response=await fetch(connectionUrl,{
      headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY}
    });
    if(!response.ok) throw new Error("Could not inspect the saved QuickBooks connection.");
    const rows=await response.json();
    return Array.isArray(rows)&&rows.length===1?rows[0]:null;
  };
  let current;
  try{current=await readConnectionState();}
  catch{return json({error:"Could not inspect the saved QuickBooks connection. Please retry."},503);}
  if(!current) return json({error:"This QuickBooks company is not connected to your ConfiCel account."},404);
  if(current.refresh_recovery_required===true){
    return json({error:"This QuickBooks connection needs a fresh authorization. Select Reconnect QuickBooks.",code:"reconnect_required"},409);
  }
  if(current.access_token_expires_at&&Date.parse(current.access_token_expires_at)>Date.now()+60_000){
    return json({success:true,already_fresh:true,realm_id:realmId,access_token_expires_at:current.access_token_expires_at});
  }
  if(current.refresh_lock_until&&Date.parse(current.refresh_lock_until)>Date.now()+5*60_000){
    // Older deployments used a year-9999 lease. Normalize that legacy lock;
    // ambiguous token rotation is detected safely by Intuit's invalid_grant response.
    await fetch(base+"/rest/v1/quickbooks_connections?id=eq."+encodeURIComponent(current.id)+
      "&user_id=eq."+encodeURIComponent(user.id)+"&refresh_recovery_required=eq.false",{
      method:"PATCH",
      headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY,
        "content-type":"application/json",Prefer:"return=minimal"},
      body:JSON.stringify({refresh_lock_id:null,refresh_lock_until:null,updated_at:new Date().toISOString()})
    }).catch(()=>{});
    current=await readConnectionState().catch(()=>current);
  }
  if(current.refresh_lock_until&&Date.parse(current.refresh_lock_until)>Date.now()){
    return json({error:"Another request is refreshing QuickBooks. Please wait briefly while it finishes.",code:"refresh_in_progress",retry_after_ms:1000},409);
  }

  const lockId=crypto.randomUUID();
  // Use a short lease so a worker that dies before contacting Intuit cannot
  // strand the connection forever. Ambiguous failures after contacting Intuit
  // are separately marked recovery-required below.
  const lockUntil=new Date(Date.now()+90_000).toISOString();
  const claim=await fetch(base+"/rest/v1/rpc/claim_quickbooks_refresh",{
    method:"POST",
    headers:{
      apikey:env.SUPABASE_SERVICE_ROLE_KEY,
      authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY,
      "content-type":"application/json"
    },
    body:JSON.stringify({
      p_user_id:user.id,p_realm_id:realmId,p_lock_id:lockId,
      p_lock_until:lockUntil
    })
  });
  if(!claim.ok) return json({error:"Could not acquire the QuickBooks token refresh lock. Apply the latest refresh-recovery migration."},503);
  const rows=await claim.json().catch(()=>[]);
  if(!Array.isArray(rows)||rows.length!==1){
    let latest=null;
    try{latest=await readConnectionState();}catch{}
    if(latest?.refresh_recovery_required===true){
      return json({error:"This QuickBooks connection needs a fresh authorization. Select Reconnect QuickBooks.",code:"reconnect_required"},409);
    }
    if(latest?.access_token_expires_at&&Date.parse(latest.access_token_expires_at)>Date.now()+60_000){
      return json({success:true,already_fresh:true,realm_id:realmId,access_token_expires_at:latest.access_token_expires_at});
    }
    if(latest?.refresh_lock_until&&Date.parse(latest.refresh_lock_until)>Date.now()){
      return json({error:"Another request is refreshing QuickBooks. Please wait briefly while it finishes.",code:"refresh_in_progress",retry_after_ms:1000},409);
    }
    return json({error:"Could not acquire the QuickBooks refresh lock. Please retry.",code:"refresh_busy"},409);
  }
  const row=rows[0];
  const release=async()=>{
    await fetch(base+"/rest/v1/quickbooks_connections?id=eq."+encodeURIComponent(row.id)+
      "&user_id=eq."+encodeURIComponent(user.id)+"&refresh_lock_id=eq."+encodeURIComponent(lockId),{
      method:"PATCH",
      headers:{
        apikey:env.SUPABASE_SERVICE_ROLE_KEY,
        authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY,
        "content-type":"application/json",
        Prefer:"return=minimal"
      },
      body:JSON.stringify({refresh_lock_id:null,refresh_lock_until:null})
    }).catch(()=>{});
  };

  if(row.environment!=="development"){
    await release();
    return json({error:"This connection is not configured for the Intuit Development environment. Refusing to refresh it with Development credentials."},409);
  }
  if(row.refresh_recovery_required===true){
    await release();
    return json({error:"This QuickBooks connection requires a fresh OAuth authorization before it can be used again.",code:"reconnect_required"},409);
  }
  if(row.refresh_token_expires_at&&Date.parse(row.refresh_token_expires_at)<=Date.now()){
    await release();
    return json({error:"The QuickBooks refresh token has expired. Please reconnect the QuickBooks company."},401);
  }

  let tokenResponse,tokens;
  let refreshTokenSubmitted=false;
  try{
    const key=await encryptionKey(env.INTUIT_TOKEN_ENCRYPTION_KEY);
    const refreshToken=await decrypt(row.refresh_token_encrypted,key);
    refreshTokenSubmitted=true;
    tokenResponse=await fetch("https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer",{
      method:"POST",
      headers:{
        authorization:"Basic "+btoa(env.INTUIT_CLIENT_ID+":"+env.INTUIT_CLIENT_SECRET),
        accept:"application/json",
        "content-type":"application/x-www-form-urlencoded"
      },
      body:new URLSearchParams({grant_type:"refresh_token",refresh_token:refreshToken})
    });
    tokens=await tokenResponse.json().catch(()=>null);
  }catch{
    if(refreshTokenSubmitted){
      await fetch(base+"/rest/v1/quickbooks_connections?id=eq."+encodeURIComponent(row.id)+
        "&user_id=eq."+encodeURIComponent(user.id)+"&refresh_lock_id=eq."+encodeURIComponent(lockId),{
        method:"PATCH",
        headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY,
          "content-type":"application/json",Prefer:"return=minimal"},
        body:JSON.stringify({refresh_recovery_required:true,updated_at:new Date().toISOString()})
      }).catch(()=>{});
      return json({error:"The refresh request may have reached Intuit, but its result could not be confirmed. Reconnect QuickBooks to safely restore the connection.",code:"reconnect_required"},503);
    }
    await release();
    return json({error:"QuickBooks credentials could not be prepared for refresh. Please retry."},502);
  }
  if(!tokenResponse.ok||!tokens?.access_token||!tokens?.refresh_token){
    const invalidGrant=String(tokens?.error||"").toLowerCase()==="invalid_grant";
    if(invalidGrant){
      await fetch(base+"/rest/v1/quickbooks_connections?id=eq."+encodeURIComponent(row.id)+
        "&user_id=eq."+encodeURIComponent(user.id)+"&refresh_lock_id=eq."+encodeURIComponent(lockId),{
        method:"PATCH",
        headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY,
          "content-type":"application/json",Prefer:"return=minimal"},
        body:JSON.stringify({refresh_recovery_required:true,updated_at:new Date().toISOString()})
      }).catch(()=>{});
    }else{
      await release();
    }
    return json({error:invalidGrant
      ?"Intuit no longer accepts the saved refresh token. Please reconnect the QuickBooks company."
      :"Intuit could not refresh the QuickBooks session. Please retry.",
      code:invalidGrant?"reconnect_required":"refresh_failed",
      details:tokens?.error||tokens?.error_description||"Incomplete token response."},invalidGrant?409:502);
  }

  const accessTokenExpiresAt=new Date(Date.now()+Number(tokens.expires_in||3600)*1000).toISOString();
  try{
    const key=await encryptionKey(env.INTUIT_TOKEN_ENCRYPTION_KEY);
    const [accessEncrypted,refreshEncrypted]=await Promise.all([
      encrypt(tokens.access_token,key),encrypt(tokens.refresh_token,key)
    ]);
    const update={
      access_token_encrypted:accessEncrypted,
      refresh_token_encrypted:refreshEncrypted,
      access_token_expires_at:accessTokenExpiresAt,
      token_type:tokens.token_type||"bearer",
      refresh_lock_id:null,
      refresh_lock_until:null,
      refresh_recovery_required:false,
      updated_at:new Date().toISOString()
    };
    if(tokens.x_refresh_token_expires_in){
      update.refresh_token_expires_at=new Date(Date.now()+Number(tokens.x_refresh_token_expires_in)*1000).toISOString();
    }
    const saveUrl=base+"/rest/v1/quickbooks_connections?id=eq."+encodeURIComponent(row.id)+
      "&user_id=eq."+encodeURIComponent(user.id)+"&refresh_lock_id=eq."+encodeURIComponent(lockId);
    let saved=false;
    let saveFailure="Supabase did not confirm the updated connection.";
    for(let attempt=0;attempt<3;attempt++){
      try{
        const response=await fetch(saveUrl,{
          method:"PATCH",
          headers:{
            apikey:env.SUPABASE_SERVICE_ROLE_KEY,
            authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY,
            "content-type":"application/json",
            Prefer:"return=representation"
          },
          body:JSON.stringify(update)
        });
        const savedRows=await response.json().catch(()=>[]);
        if(response.ok&&Array.isArray(savedRows)&&savedRows.length===1){
          saved=true;
          break;
        }
        saveFailure="Supabase returned HTTP "+response.status+" or did not update exactly one connection.";
      }catch{
        saveFailure="A network error occurred while saving the rotated credentials.";
      }
      if(attempt<2) await new Promise(resolve=>setTimeout(resolve,250*(2**attempt)));
    }
    if(!saved){
      // Keep the non-expiring lease: never let a later request reuse the old token.
      // An explicit new OAuth authorization is the recovery path.
      await fetch(base+"/rest/v1/quickbooks_connections?id=eq."+encodeURIComponent(row.id)+
        "&user_id=eq."+encodeURIComponent(user.id)+"&refresh_lock_id=eq."+encodeURIComponent(lockId),{
        method:"PATCH",
        headers:{
          apikey:env.SUPABASE_SERVICE_ROLE_KEY,
          authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY,
          "content-type":"application/json",
          Prefer:"return=minimal"
        },
        body:JSON.stringify({refresh_recovery_required:true,updated_at:new Date().toISOString()})
      }).catch(()=>{});
      return json({error:"Intuit may have rotated the refresh token, but ConfiCel could not save the new credentials. Automatic refresh has been blocked. A fresh QuickBooks authorization is required.",code:"reconnect_required",details:saveFailure},503);
    }
  }catch{
    // Intuit may already have rotated the token. Mark the connection explicitly
    // so later requests do not retry an uncertain credential.
    await fetch(base+"/rest/v1/quickbooks_connections?id=eq."+encodeURIComponent(row.id)+
      "&user_id=eq."+encodeURIComponent(user.id)+"&refresh_lock_id=eq."+encodeURIComponent(lockId),{
      method:"PATCH",
      headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY,
        "content-type":"application/json",Prefer:"return=minimal"},
      body:JSON.stringify({refresh_recovery_required:true,updated_at:new Date().toISOString()})
    }).catch(()=>{});
    return json({error:"The refreshed QuickBooks credentials could not be saved safely. Reconnect the QuickBooks company before retrying.",code:"reconnect_required"},503);
  }

  return json({success:true,realm_id:row.realm_id,access_token_expires_at:accessTokenExpiresAt});
}
