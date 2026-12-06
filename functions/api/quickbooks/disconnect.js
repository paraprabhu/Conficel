const json=(body,status=200)=>new Response(JSON.stringify(body),{
  status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}
});

export async function onRequestPost({request,env}) {
  if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY||!env.SUPABASE_SERVICE_ROLE_KEY) {
    return json({error:"QuickBooks disconnect is not configured."},503);
  }
  const bearer=(request.headers.get("authorization")||"").match(/^Bearer\\s+(.+)$/i)?.[1];
  if(!bearer) return json({error:"Sign in required."},401);

  const base=env.SUPABASE_URL.replace(/\\/$/,"");
  const auth=await fetch(base+"/auth/v1/user",{
    headers:{apikey:env.SUPABASE_ANON_KEY,authorization:"Bearer "+bearer}
  });
  if(!auth.ok) return json({error:"Your ConfiCel session is invalid or expired."},401);
  const user=await auth.json();
  if(!user?.id) return json({error:"Could not identify the signed-in user."},401);

  let body={};
  try { body=await request.json(); } catch {}
  const realmId=String(body.realm_id||"").trim();
  if(!realmId||realmId.length>128) return json({error:"A valid QuickBooks company ID is required."},400);

  // Remove only this signed-in ConfiCel user's selected company connection.
  // QuickBooks company data and all other users' connections remain untouched.
  const url=base+"/rest/v1/quickbooks_connections?user_id=eq."+
    encodeURIComponent(user.id)+"&realm_id=eq."+encodeURIComponent(realmId);
  const removed=await fetch(url,{
    method:"DELETE",
    headers:{
      apikey:env.SUPABASE_SERVICE_ROLE_KEY,
      authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY,
      Prefer:"return=representation"
    }
  });
  if(!removed.ok) return json({error:"Could not disconnect this QuickBooks company. Please try again."},503);
  const rows=await removed.json().catch(()=>[]);
  if(!Array.isArray(rows)||rows.length===0) {
    return json({error:"No QuickBooks connection was found for this account and company."},404);
  }
  return json({ok:true,disconnected:true,realm_id:realmId,message:"QuickBooks was disconnected from this ConfiCel account. Your QuickBooks company and its records were not deleted."});
}
