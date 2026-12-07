const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const SALT=new TextEncoder().encode("ConfiCel QuickBooks OAuth v1");
function b64(v){const x=atob(v);return Uint8Array.from(x,c=>c.charCodeAt(0));}
async function keyFrom(secret){const raw=b64(secret);if(raw.length!==32)throw new Error("Invalid encryption key");const master=await crypto.subtle.importKey("raw",raw,"HKDF",false,["deriveKey"]);return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:SALT,info:new TextEncoder().encode("oauth-token-encryption")},master,{name:"AES-GCM",length:256},false,["decrypt"]);}
async function decrypt(v,key){const all=b64(v);return new TextDecoder().decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:all.slice(0,12)},key,all.slice(12)));}
// Search across QuickBooks business lists and transaction entities for every
// uploaded document. QuickBooks exposes entity-specific query endpoints, not
// one wildcard "all records" endpoint, so unsupported entities are skipped.
const ENTITIES=[
  "Estimate","PurchaseOrder","Invoice","Bill","SalesReceipt","SalesOrder",
  "CreditMemo","VendorCredit","RefundReceipt","Payment","BillPayment",
  "Check","ItemReceipt","Deposit","Transfer","JournalEntry","Purchase",
  "Customer","Vendor","Employee","Item","Account","Class","Department",
  "PaymentMethod","Term","TaxCode","TaxRate","CompanyCurrency"
];
const PARTY_FIELDS=["CustomerRef","VendorRef","EntityRef","Payee","AccountRef","ItemRef"];
function recordName(v){
  for(const key of PARTY_FIELDS){const ref=v?.[key];if(ref?.name)return String(ref.name);}
  return String(v?.DisplayName||v?.Name||v?.FullyQualifiedName||"");
}
function recordLines(v){
  return (Array.isArray(v?.Line)?v.Line:[]).map(l=>({
    description:String(l.Description||l.SalesItemLineDetail?.ItemRef?.name||l.ItemBasedExpenseLineDetail?.ItemRef?.name||l.AccountBasedExpenseLineDetail?.AccountRef?.name||""),
    amount:Number(l.Amount||0),
    quantity:l.SalesItemLineDetail?.Qty??l.ItemBasedExpenseLineDetail?.Qty??null,
    unit_price:l.SalesItemLineDetail?.UnitPrice??l.ItemBasedExpenseLineDetail?.UnitPrice??null
  }));
}
export async function onRequestGet({request,env}){
  if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY||!env.SUPABASE_SERVICE_ROLE_KEY||!env.INTUIT_TOKEN_ENCRYPTION_KEY)return json({error:"QuickBooks lookup is not configured."},503);
  const bearer=(request.headers.get("authorization")||"").match(/^Bearer\s+(.+)$/i)?.[1];if(!bearer)return json({error:"Sign in required."},401);
  const base=env.SUPABASE_URL.replace(/\/$/,"");
  const auth=await fetch(base+"/auth/v1/user",{headers:{apikey:env.SUPABASE_ANON_KEY,authorization:"Bearer "+bearer}});
  if(!auth.ok)return json({error:"Your ConfiCel session is invalid or expired."},401);
  const user=await auth.json();if(!user?.id)return json({error:"Could not identify the signed-in user."},401);
  const p=new URL(request.url).searchParams;const realm=(p.get("realm_id")||"").trim();
  if(!realm||realm.length>128)return json({error:"A valid QuickBooks company ID is required."},400);

  const lookup=await fetch(base+"/rest/v1/quickbooks_connections?select=realm_id,environment,access_token_encrypted,access_token_expires_at&user_id=eq."+encodeURIComponent(user.id)+"&realm_id=eq."+encodeURIComponent(realm)+"&limit=1",{headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY}});
  if(!lookup.ok)return json({error:"Could not read the saved QuickBooks connection."},503);
  const rows=await lookup.json();if(!Array.isArray(rows)||rows.length!==1)return json({error:"This QuickBooks company is not connected to your ConfiCel account."},404);
  const row=rows[0];if(row.environment!=="development")return json({error:"This lookup is currently restricted to the connected QuickBooks Sandbox."},409);
  if(!row.access_token_expires_at||Date.parse(row.access_token_expires_at)<=Date.now()+60000)return json({error:"QuickBooks access token needs refreshing.",code:"refresh_required"},409);
  let token;try{token=await decrypt(row.access_token_encrypted,await keyFrom(env.INTUIT_TOKEN_ENCRYPTION_KEY));}catch{return json({error:"The saved QuickBooks token could not be decrypted."},503);}
  const records=[];const counts={};const skipped={};const pageLimit=10;
  for(const entity of ENTITIES){
    let start=1;let pages=0;let more=true;
    while(more&&pages<pageLimit){
      const q="SELECT * FROM "+entity+" STARTPOSITION "+start+" MAXRESULTS 100";
      const url="https://sandbox-quickbooks.api.intuit.com/v3/company/"+encodeURIComponent(realm)+"/query?query="+encodeURIComponent(q);
      const response=await fetch(url,{headers:{authorization:"Bearer "+token,accept:"application/json"}});
      const payload=await response.json().catch(()=>null);
      if(response.status===401)return json({error:"QuickBooks access token needs refreshing.",code:"refresh_required"},409);
      if(!response.ok||payload?.Fault){
        const fault=payload?.Fault?.Error?.[0];
        // QuickBooks exposes different entities according to edition/permissions.
        // Skip unsupported or inaccessible entity types, but fail on auth/server faults.
        if(response.status===400||response.status===403||fault?.code==="2010"||fault?.code==="500"){
          skipped[entity]=fault?.Message||"Not available to this QuickBooks company.";
          break;
        }
        return json({error:"QuickBooks could not search "+entity+" records.",intuit_code:fault?.code||null,intuit_message:fault?.Message||null},502);
      }
      const batch=payload?.QueryResponse?.[entity]||[];counts[entity]=(counts[entity]||0)+batch.length;
      for(const v of batch){
        records.push({
          entity,id:String(v.Id||""),doc_number:String(v.DocNumber||v.TxnID||""),
          txn_date:String(v.TxnDate||v.StartDate||v.CreateTime||""),
          name:recordName(v),total_amount:Number(v.TotalAmt??v.Amount??v.Balance??0),
          currency:v.CurrencyRef?.name||v.CurrencyRef?.value||"",
          status:String(v.POStatus||v.TxnStatus||v.PrintStatus||(v.Active===false?"Inactive":"")),
          lines:recordLines(v),
          searchable_text:[v.Name,v.DisplayName,v.FullyQualifiedName,v.DocNumber,v.PrivateNote,v.Memo,v.CompanyName,v.AcctNum,v.Description].filter(Boolean).join(" ")
        });
      }
      pages++;more=batch.length===100;start+=batch.length;
    }
  }
  return json({search_scope:"all_available_quickbooks_entities",record_types:ENTITIES,counts,skipped,total_records:records.length,records,partial:Object.values(counts).some(n=>n>=pageLimit*100)});
}