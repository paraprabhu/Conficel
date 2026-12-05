const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
export async function onRequestGet({request,env}) {
  if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY||!env.SUPABASE_SERVICE_ROLE_KEY) return json({error:"QuickBooks status is not configured."},503);
  const token=(request.headers.get("authorization")||"").match(/^Bearer\s+(.+)$/i)?.[1];
  if(!token) return json({error:"Sign in required."},401);
  const base=env.SUPABASE_URL.replace(/\/$/,"");
  const userResponse=await fetch(base+"/auth/v1/user",{headers:{apikey:env.SUPABASE_ANON_KEY,authorization:"Bearer "+token}});
  if(!userResponse.ok) return json({error:"Your session is invalid or expired."},401);
  const user=await userResponse.json();
  const response=await fetch(base+"/rest/v1/quickbooks_connections?select=realm_id,environment,scopes,access_token_expires_at,created_at,updated_at&user_id=eq."+encodeURIComponent(user.id),{
    headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY}
  });
  if(!response.ok) return json({error:"Could not read QuickBooks connection status. Apply the QuickBooks database migration first."},503);
  const rows=await response.json();
  return json({connected:rows.length>0,connections:rows.map(r=>({realm_id:r.realm_id,environment:r.environment,scopes:r.scopes,access_token_expires_at:r.access_token_expires_at,created_at:r.created_at,updated_at:r.updated_at}))});
}
