const json = (body, status=200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type":"application/json; charset=utf-8", "cache-control":"no-store" }
});
function fromBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}
function decodeBase64url(value) {
  const normalized=value.replace(/-/g,"+").replace(/_/g,"/");
  return new TextDecoder().decode(fromBase64(normalized+"=".repeat((4-normalized.length%4)%4)));
}
async function importHmac(secret) {
  return crypto.subtle.importKey("raw",fromBase64(secret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
}
async function importAes(secret) {
  const bytes=fromBase64(secret);
  if(bytes.length!==32) throw new Error("INTUIT_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  return crypto.subtle.importKey("raw",bytes,{name:"AES-GCM"},false,["encrypt"]);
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
function redirect(request,path) {
  return new Response(null,{status:303,headers:{
    location:new URL(path,request.url).toString(),
    "cache-control":"no-store",
    "set-cookie":"qb_oauth_state=; Max-Age=0; Path=/api/quickbooks/callback; HttpOnly; Secure; SameSite=Lax"
  }});
}
export async function onRequestGet({request,env}) {
  const url=new URL(request.url);
  const code=url.searchParams.get("code")||"";
  const state=url.searchParams.get("state")||"";
  const realmId=url.searchParams.get("realmId")||"";
  const oauthError=url.searchParams.get("error");
  if(oauthError) return redirect(request,"/in/?quickbooks=cancelled");
  if(!env.INTUIT_CLIENT_ID||!env.INTUIT_CLIENT_SECRET||!env.INTUIT_TOKEN_ENCRYPTION_KEY||
     !env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY) {
    return json({error:"QuickBooks callback is not configured on the server."},503);
  }
  const cookieState=cookieValue(request,"qb_oauth_state");
  if(!code||!realmId||!state||!cookieState||state!==cookieState||!state.includes(".")) {
    return json({error:"QuickBooks authorization could not be verified. Please restart the connection."},400);
  }
  const [payload,signature]=state.split(".");
  let stateData;
  try {
    const hmac=await importHmac(env.INTUIT_TOKEN_ENCRYPTION_KEY);
    const valid=await crypto.subtle.verify("HMAC",hmac,Uint8Array.from(atob(signature.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-signature.length%4)%4)),c=>c.charCodeAt(0)),new TextEncoder().encode(payload));
    if(!valid) throw new Error("Invalid signature");
    stateData=JSON.parse(decodeBase64url(payload));
  } catch {
    return json({error:"QuickBooks authorization state is invalid. Please restart the connection."},400);
  }
  if(!stateData?.userId||!Number.isFinite(stateData.exp)||stateData.exp<Date.now()) {
    return json({error:"QuickBooks authorization expired. Please reconnect."},400);
  }

  const redirectUri=new URL("/api/quickbooks/callback",request.url).toString();
  const basic=btoa(env.INTUIT_CLIENT_ID+":"+env.INTUIT_CLIENT_SECRET);
  const tokenResponse=await fetch("https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer",{
    method:"POST",
    headers:{authorization:"Basic "+basic,accept:"application/json","content-type":"application/x-www-form-urlencoded"},
    body:new URLSearchParams({grant_type:"authorization_code",code,redirect_uri:redirectUri})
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
  return redirect(request,"/in/?quickbooks=connected");
}
