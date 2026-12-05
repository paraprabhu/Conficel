const json = (body, status=200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type":"application/json; charset=utf-8", "cache-control":"no-store" }
});
const redirectUri = (env) => {
  const value = String(env.INTUIT_REDIRECT_URI || "").trim();
  if (!value) throw new Error("INTUIT_REDIRECT_URI is not configured for this environment.");
  const parsed = new URL(value);
  if (parsed.protocol !== "https:" || parsed.pathname !== "/api/quickbooks/callback" || parsed.search || parsed.hash) {
    throw new Error("INTUIT_REDIRECT_URI must be an HTTPS callback URL ending in /api/quickbooks/callback.");
  }
  return parsed.toString().replace(/\/$/, "");
};
const HKDF_SALT = new TextEncoder().encode("ConfiCel QuickBooks OAuth v1");

function fromBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}
function decodeBase64url(value) {
  const normalized=value.replace(/-/g,"+").replace(/_/g,"/");
  return new TextDecoder().decode(fromBase64(normalized+"=".repeat((4-normalized.length%4)%4)));
}
async function deriveKey(secret, info, algorithm, usages) {
  const master=await crypto.subtle.importKey("raw",fromBase64(secret),"HKDF",false,["deriveKey"]);
  return crypto.subtle.deriveKey(
    {name:"HKDF",hash:"SHA-256",salt:HKDF_SALT,info:new TextEncoder().encode(info)},
    master,algorithm,false,usages
  );
}
async function importHmac(secret) {
  return deriveKey(secret,"oauth-state-hmac",{name:"HMAC",hash:"SHA-256",length:256},["verify"]);
}
async function importAes(secret) {
  const bytes=fromBase64(secret);
  if(bytes.length!==32) throw new Error("INTUIT_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  return deriveKey(secret,"oauth-token-encryption",{name:"AES-GCM",length:256},["encrypt"]);
}
async function encrypt(value,key) {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,new TextEncoder().encode(value));
  const all=new Uint8Array(iv.length+ciphertext.byteLength);
  all.set(iv); all.set(new Uint8Array(ciphertext),iv.length);
  return btoa(String.fromCharCode(...all));
}
function cookieValue(request,name) {
  const raw=request.headers.get("cookie")||"";
  const part=raw.split(";").map(x=>x.trim()).find(x=>x.startsWith(name+"="));
  return part ? part.slice(name.length+1) : "";
}
async function safeReturnPath(state,cookieState,secret) {
  const allowed = new Set(["/in/","/uk/","/us/","/eu/","/ae/"]);
  if (!state || state !== cookieState || state.split(".").length !== 2) return "/in/";
  const [payload,signature] = state.split(".");
  try {
    const hmac = await importHmac(secret);
    const signatureBytes = fromBase64(signature.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-signature.length%4)%4));
    const valid = await crypto.subtle.verify("HMAC",hmac,signatureBytes,new TextEncoder().encode(payload));
    if (!valid) return "/in/";
    const data = JSON.parse(decodeBase64url(payload));
    if (!Number.isFinite(data.exp) || data.exp < Date.now() || !allowed.has(data.returnPath)) return "/in/";
    return data.returnPath;
  } catch {
    return "/in/";
  }
}
function redirect(path, callbackUri) {
  return new Response(null,{status:303,headers:{
    location:new URL(path,callbackUri).toString(),
    "cache-control":"no-store",
    "set-cookie":"qb_oauth_state=; Max-Age=0; Path=/api/quickbooks/callback; HttpOnly; Secure; SameSite=Lax"
  }});
}
export async function onRequestGet({request,env}) {
  let callbackUri;
  try { callbackUri = redirectUri(env); }
  catch { return json({error:"QuickBooks redirect URI is not configured correctly for this environment."},503); }
  const url=new URL(request.url);
  const code=url.searchParams.get("code")||"";
  const state=url.searchParams.get("state")||"";
  const realmId=url.searchParams.get("realmId")||"";
  const oauthError=url.searchParams.get("error");
  if(oauthError) {
    const returnPath = await safeReturnPath(state,cookieValue(request,"qb_oauth_state"),env.INTUIT_TOKEN_ENCRYPTION_KEY||"");
    return redirect(returnPath+"?quickbooks=cancelled",callbackUri);
  }
  if(!env.INTUIT_CLIENT_ID||!env.INTUIT_CLIENT_SECRET||!env.INTUIT_TOKEN_ENCRYPTION_KEY||
     !env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY) {
    return json({error:"QuickBooks callback is not configured on the server."},503);
  }
  const cookieState=cookieValue(request,"qb_oauth_state");
  if(!code||!realmId||!state||!cookieState||state!==cookieState||state.split(".").length!==2) {
    return json({error:"QuickBooks authorization could not be verified. Please restart the connection."},400);
  }
  const [payload,signature]=state.split(".");
  let stateData;
  try {
    const hmac=await importHmac(env.INTUIT_TOKEN_ENCRYPTION_KEY);
    const signatureBytes=fromBase64(signature.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-signature.length%4)%4));
    const valid=await crypto.subtle.verify("HMAC",hmac,signatureBytes,new TextEncoder().encode(payload));
    if(!valid) throw new Error("Invalid signature");
    stateData=JSON.parse(decodeBase64url(payload));
  } catch {
    return json({error:"QuickBooks authorization state is invalid. Please restart the connection."},400);
  }
  const allowedReturnPaths = new Set(["/in/","/uk/","/us/","/eu/","/ae/"]);
  if(!stateData?.userId||!stateData?.nonce||!Number.isFinite(stateData.exp)||stateData.exp<Date.now()||
     !allowedReturnPaths.has(stateData.returnPath)) {
    return json({error:"QuickBooks authorization expired. Please reconnect."},400);
  }

  // Atomically consume the nonce before exchanging the authorization code.
  // DELETE ... RETURNING makes concurrent/replayed callbacks fail after the first use.
  const nonceUrl=env.SUPABASE_URL.replace(/\/$/,"")+
    "/rest/v1/quickbooks_oauth_states?nonce=eq."+encodeURIComponent(stateData.nonce)+
    "&user_id=eq."+encodeURIComponent(stateData.userId)+
    "&expires_at=gt."+encodeURIComponent(new Date().toISOString());
  const nonceResponse=await fetch(nonceUrl,{
    method:"DELETE",
    headers:{
      apikey:env.SUPABASE_SERVICE_ROLE_KEY,
      authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY,
      Prefer:"return=representation"
    }
  });
  if(!nonceResponse.ok) return json({error:"Could not verify the one-time QuickBooks authorization state. Please restart the connection."},503);
  const consumed=await nonceResponse.json().catch(()=>[]);
  if(!Array.isArray(consumed)||consumed.length!==1) {
    return json({error:"This QuickBooks authorization has already been used or has expired. Please reconnect."},400);
  }

  const basic=btoa(env.INTUIT_CLIENT_ID+":"+env.INTUIT_CLIENT_SECRET);
  const tokenResponse=await fetch("https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer",{
    method:"POST",
    headers:{authorization:"Basic "+basic,accept:"application/json","content-type":"application/x-www-form-urlencoded"},
    body:new URLSearchParams({grant_type:"authorization_code",code,redirect_uri:callbackUri})
  });
  const tokens=await tokenResponse.json().catch(()=>null);
  if(!tokenResponse.ok||!tokens?.access_token||!tokens?.refresh_token) {
    return json({error:"Intuit token exchange failed. Please verify the Development credentials and registered redirect URI.",details:tokens?.error||tokens?.error_description||"Token response was incomplete."},502);
  }

  const key=await importAes(env.INTUIT_TOKEN_ENCRYPTION_KEY);
  const [accessEncrypted,refreshEncrypted]=await Promise.all([
    encrypt(tokens.access_token,key),encrypt(tokens.refresh_token,key)
  ]);
  const expiresAt=new Date(Date.now()+Number(tokens.expires_in||3600)*1000).toISOString();
  const refreshExpiresAt=tokens.x_refresh_token_expires_in
    ? new Date(Date.now()+Number(tokens.x_refresh_token_expires_in)*1000).toISOString() : null;
  const row={
    user_id:stateData.userId,
    realm_id:String(realmId),
    access_token_encrypted:accessEncrypted,
    refresh_token_encrypted:refreshEncrypted,
    access_token_expires_at:expiresAt,
    refresh_token_expires_at:refreshExpiresAt,
    token_type:tokens.token_type||"bearer",
    scopes:["com.intuit.quickbooks.accounting"],
    environment:"development",
    refresh_recovery_required:false,
    refresh_lock_id:null,
    refresh_lock_until:null,
    updated_at:new Date().toISOString()
  };
  const db=await fetch(env.SUPABASE_URL.replace(/\/$/,"")+"/rest/v1/quickbooks_connections?on_conflict=user_id,realm_id",{
    method:"POST",
    headers:{
      apikey:env.SUPABASE_SERVICE_ROLE_KEY,
      authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY,
      "content-type":"application/json",
      Prefer:"resolution=merge-duplicates,return=minimal"
    },
    body:JSON.stringify(row)
  });
  if(!db.ok) {
    return json({error:"QuickBooks authorized successfully, but ConfiCel could not securely save the connection. Apply the QuickBooks database migration and reconnect.",details:await db.text().then(t=>t.slice(0,500))},503);
  }
  return redirect(stateData.returnPath+"?quickbooks=connected",callbackUri);
}
