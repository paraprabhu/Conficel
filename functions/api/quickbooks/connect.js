const json = (body, status=200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type":"application/json; charset=utf-8", "cache-control":"no-store" }
});

const REDIRECT_URI = (env) => {
  const value = String(env.INTUIT_REDIRECT_URI || "").trim();
  if (!value) throw new Error("INTUIT_REDIRECT_URI is not configured for this environment.");
  const parsed = new URL(value);
  if (parsed.protocol !== "https:" || parsed.pathname !== "/api/quickbooks/callback" || parsed.search || parsed.hash) {
    throw new Error("INTUIT_REDIRECT_URI must be an HTTPS callback URL ending in /api/quickbooks/callback.");
  }
  return parsed.toString().replace(/\/$/, "");
};
const HKDF_SALT = new TextEncoder().encode("ConfiCel QuickBooks OAuth v1");

function base64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
function fromBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}
async function signingKey(secret) {
  const bytes = fromBase64(secret);
  if (bytes.length !== 32) throw new Error("INTUIT_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  const master = await crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {name:"HKDF", hash:"SHA-256", salt:HKDF_SALT, info:new TextEncoder().encode("oauth-state-hmac")},
    master, {name:"HMAC", hash:"SHA-256", length:256}, false, ["sign"]
  );
}
async function sign(value, key) {
  return base64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
}

const allowedReturnPaths = new Set(["/in/","/uk/","/us/","/eu/","/ae/"]);

export async function onRequestGet({request, env}, requestedReturnPath="/in/") {
  if (!env.INTUIT_CLIENT_ID || !env.INTUIT_CLIENT_SECRET || !env.INTUIT_TOKEN_ENCRYPTION_KEY ||
      !env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return json({error:"QuickBooks connection is not configured. Required server secrets are missing."},503);
  }
  const authorization = request.headers.get("authorization") || "";
  const accessToken = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) return json({error:"Please sign in to ConfiCel before connecting QuickBooks."},401);

  const userResponse = await fetch(env.SUPABASE_URL.replace(/\/$/,"") + "/auth/v1/user", {
    headers:{apikey:env.SUPABASE_ANON_KEY, authorization:"Bearer "+accessToken}
  });
  if (!userResponse.ok) return json({error:"Your ConfiCel session is invalid or expired."},401);
  const user = await userResponse.json();
  if (!user?.id || !user.email_confirmed_at) return json({error:"Please verify your ConfiCel email before connecting QuickBooks."},403);

  let redirectUri;
  try { redirectUri = REDIRECT_URI(env); }
  catch { return json({error:"QuickBooks redirect URI is not configured correctly for this environment."},503); }
  let key;
  try { key = await signingKey(env.INTUIT_TOKEN_ENCRYPTION_KEY); }
  catch { return json({error:"QuickBooks encryption key must be a valid Base64-encoded 32-byte secret."},503); }
  const returnPath = allowedReturnPaths.has(requestedReturnPath) ? requestedReturnPath : "/in/";
  const nonce=crypto.randomUUID();
  const expiresAt=new Date(Date.now()+10*60*1000).toISOString();
  const statePayload = base64url(new TextEncoder().encode(JSON.stringify({
    userId:user.id, nonce, exp:Date.parse(expiresAt), returnPath
  })));
  const stateRecord=await fetch(env.SUPABASE_URL.replace(/\/$/,"")+"/rest/v1/quickbooks_oauth_states",{
    method:"POST",
    headers:{
      apikey:env.SUPABASE_SERVICE_ROLE_KEY,
      authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY,
      "content-type":"application/json",
      Prefer:"return=minimal"
    },
    body:JSON.stringify({nonce,user_id:user.id,expires_at:expiresAt})
  });
  if(!stateRecord.ok) return json({error:"Could not start a secure QuickBooks connection. Apply the latest QuickBooks OAuth database migration and try again."},503);
  const signature = await sign(statePayload,key);
  const state = statePayload+"."+signature;
  const params = new URLSearchParams({
    client_id:env.INTUIT_CLIENT_ID,
    response_type:"code",
    scope:"com.intuit.quickbooks.accounting",
    redirect_uri:redirectUri,
    state
  });
  const headers = new Headers({
    location:"https://appcenter.intuit.com/connect/oauth2?"+params.toString(),
    "cache-control":"no-store",
    "set-cookie":"qb_oauth_state="+state+"; Max-Age=600; Path=/api/quickbooks/callback; HttpOnly; Secure; SameSite=Lax"
  });
  return new Response(null,{status:302,headers});
}

export async function onRequestPost({request, env}) {
  let body = {};
  try { body = await request.json(); } catch {}
  const requestedReturnPath = typeof body.return_path === "string" ? body.return_path : "/in/";
  const redirectResponse = await onRequestGet({request, env}, requestedReturnPath);
  if (redirectResponse.status !== 302) return redirectResponse;
  const headers = new Headers({
    "content-type":"application/json; charset=utf-8",
    "cache-control":"no-store"
  });
  const cookie = redirectResponse.headers.get("set-cookie");
  if (cookie) headers.set("set-cookie", cookie);
  return new Response(JSON.stringify({
    authorization_url:redirectResponse.headers.get("location")
  }), {status:200,headers});
}
