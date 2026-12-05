const json=(body,status=200)=>new Response(JSON.stringify(body),{
  status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}
});
const HKDF_SALT=new TextEncoder().encode("ConfiCel QuickBooks OAuth v1");
function fromBase64(value){
  const binary=atob(value);
  return Uint8Array.from(binary,c=>c.charCodeAt(0));
}
async function decryptKey(secret){
  const raw=fromBase64(secret);
  if(raw.length!==32) throw new Error("Invalid token encryption key.");
  const master=await crypto.subtle.importKey("raw",raw,"HKDF",false,["deriveKey"]);
  return crypto.subtle.deriveKey(
    {name:"HKDF",hash:"SHA-256",salt:HKDF_SALT,info:new TextEncoder().encode("oauth-token-encryption")},
    master,{name:"AES-GCM",length:256},false,["decrypt"]
  );
}
async function decrypt(value,key){
  const all=fromBase64(value);
  if(all.length<29) throw new Error("Invalid encrypted token.");
  const clear=await crypto.subtle.decrypt({name:"AES-GCM",iv:all.slice(0,12)},key,all.slice(12));
  return new TextDecoder().decode(clear);
}
export async function onRequestGet({request,env}){
  if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY||!env.SUPABASE_SERVICE_ROLE_KEY||!env.INTUIT_TOKEN_ENCRYPTION_KEY){
    return json({error:"QuickBooks purchase order lookup is not configured."},503);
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
  const params=new URL(request.url).searchParams;
  const realmId=(params.get("realm_id")||"").trim();
  const start=Number(params.get("start")||1);
  if(!realmId||realmId.length>128) return json({error:"A valid QuickBooks company ID is required."},400);
  if(!Number.isSafeInteger(start)||start<1||start>1000000) return json({error:"Invalid purchase order page position."},400);

  const query=base+"/rest/v1/quickbooks_connections?select=realm_id,environment,access_token_encrypted,access_token_expires_at&user_id=eq."+
    encodeURIComponent(user.id)+"&realm_id=eq."+encodeURIComponent(realmId)+"&limit=1";
  const lookup=await fetch(query,{
    headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY}
  });
  if(!lookup.ok) return json({error:"Could not read the saved QuickBooks connection."},503);
  const rows=await lookup.json();
  if(!Array.isArray(rows)||rows.length!==1) return json({error:"This QuickBooks company is not connected to your ConfiCel account."},404);
  const row=rows[0];
  if(row.environment!=="development") return json({error:"This endpoint is restricted to the QuickBooks sandbox during testing."},409);
  if(!row.access_token_expires_at||Date.parse(row.access_token_expires_at)<=Date.now()+60000){
    return json({error:"QuickBooks access token needs refreshing.",code:"refresh_required"},409);
  }
  let accessToken;
  try{
    accessToken=await decrypt(row.access_token_encrypted,await decryptKey(env.INTUIT_TOKEN_ENCRYPTION_KEY));
  }catch{
    return json({error:"The saved QuickBooks token could not be decrypted. Reconnect the sandbox company."},503);
  }
  const statement="SELECT * FROM PurchaseOrder STARTPOSITION "+start+" MAXRESULTS 100";
  const apiUrl="https://sandbox-quickbooks.api.intuit.com/v3/company/"+encodeURIComponent(realmId)+
    "/query?query="+encodeURIComponent(statement);
  const response=await fetch(apiUrl,{headers:{authorization:"Bearer "+accessToken,accept:"application/json"}});
  const payload=await response.json().catch(()=>null);
  if(response.status===401) return json({error:"QuickBooks access token needs refreshing.",code:"refresh_required"},409);
  if(!response.ok||payload?.Fault){
    const fault=payload?.Fault?.Error?.[0]||payload?.QueryResponse?.Fault?.Error?.[0];
    return json({
      error:"QuickBooks could not return purchase order records.",
      intuit_code:fault?.code||null,
      intuit_message:fault?.Message||null,
      intuit_detail:fault?.Detail||null
    },502);
  }
  const result=payload?.QueryResponse||{};
  const records=Array.isArray(result.PurchaseOrder)?result.PurchaseOrder:[];
  return json({
    start_position:Number(result.startPosition||start),
    max_results:Number(result.maxResults||records.length),
    count:records.length,
    has_more:records.length===100,
    purchase_orders:records.map(v=>({
      id:String(v.Id||""),
      doc_number:v.DocNumber||"",
      txn_date:v.TxnDate||"",
      vendor_id:String(v.VendorRef?.value||""),
      vendor_name:v.VendorRef?.name||"",
      total_amount:Number(v.TotalAmt||0),
      currency:v.CurrencyRef?.name||v.CurrencyRef?.value||"",
      status:v.POStatus||"",
      memo:v.PrivateNote||"",
      lines:(Array.isArray(v.Line)?v.Line:[]).map(line=>({
        id:String(line.Id||""),
        line_num:String(line.LineNum||""),
        description:String(line.Description||""),
        amount:Number(line.Amount||0),
        detail_type:String(line.DetailType||""),
        item_id:String(line.ItemBasedExpenseLineDetail?.ItemRef?.value||""),
        item_name:String(line.ItemBasedExpenseLineDetail?.ItemRef?.name||""),
        quantity:line.ItemBasedExpenseLineDetail?.Qty==null?null:Number(line.ItemBasedExpenseLineDetail.Qty),
        unit_price:line.ItemBasedExpenseLineDetail?.UnitPrice==null?null:Number(line.ItemBasedExpenseLineDetail.UnitPrice),
        tax_code:String(line.ItemBasedExpenseLineDetail?.TaxCodeRef?.value||"")
      }))
    }))
  });
}
