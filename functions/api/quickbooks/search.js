const json=(body,status=200)=>new Response(JSON.stringify(body),{
  status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}
});
const HKDF_SALT=new TextEncoder().encode("ConfiCel QuickBooks OAuth v1");
function fromBase64(value){const binary=atob(value);return Uint8Array.from(binary,c=>c.charCodeAt(0));}
async function decryptKey(secret){
  const raw=fromBase64(secret);
  if(raw.length!==32) throw new Error("Invalid token encryption key.");
  const master=await crypto.subtle.importKey("raw",raw,"HKDF",false,["deriveKey"]);
  return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:HKDF_SALT,info:new TextEncoder().encode("oauth-token-encryption")},master,{name:"AES-GCM",length:256},false,["decrypt"]);
}
async function decrypt(value,key){
  const all=fromBase64(value);
  if(all.length<29) throw new Error("Invalid encrypted token.");
  const clear=await crypto.subtle.decrypt({name:"AES-GCM",iv:all.slice(0,12)},key,all.slice(12));
  return new TextDecoder().decode(clear);
}
const ENTITY_MAP=Object.freeze({
  Estimate:"quotation",PurchaseOrder:"purchase_order",Invoice:"invoice",Bill:"bill",
  CreditMemo:"credit_note",VendorCredit:"credit_note",SalesOrder:"sales_order",
  ItemReceipt:"goods_receipt",SalesReceipt:"invoice",Payment:"payment",BillPayment:"bill_payment",
  RefundReceipt:"refund",Check:"payment",Deposit:"payment",Transfer:"payment",JournalEntry:"journal_entry",
  Purchase:"other",Customer:"customer",Vendor:"supplier",Item:"item",Account:"account",
  Class:"other",Department:"other",PaymentMethod:"other",Term:"other",TaxCode:"other",
  TaxRate:"other",CompanyCurrency:"other"
});
const FIELD_MAP=Object.freeze({
  Estimate:"Estimate",PurchaseOrder:"PurchaseOrder",Invoice:"Invoice",Bill:"Bill",
  CreditMemo:"CreditMemo",VendorCredit:"VendorCredit",SalesOrder:"SalesOrder",ItemReceipt:"ItemReceipt",
  SalesReceipt:"SalesReceipt",Payment:"Payment",BillPayment:"BillPayment",RefundReceipt:"RefundReceipt",
  Check:"Check",Deposit:"Deposit",Transfer:"Transfer",JournalEntry:"JournalEntry",Purchase:"Purchase",
  Customer:"Customer",Vendor:"Vendor",Item:"Item",Account:"Account",Class:"Class",Department:"Department",
  PaymentMethod:"PaymentMethod",Term:"Term",TaxCode:"TaxCode",TaxRate:"TaxRate",CompanyCurrency:"CompanyCurrency"
});
const ALLOWED=new Set(Object.keys(ENTITY_MAP));
function normalizeLine(line){
  const detail=line.SalesItemLineDetail||line.ItemBasedExpenseLineDetail||line.AccountBasedExpenseLineDetail||{};
  return {
    id:String(line.Id||""),description:String(line.Description||detail.ItemRef?.name||""),
    item_id:String(detail.ItemRef?.value||""),item_name:String(detail.ItemRef?.name||""),
    quantity:detail.Qty==null?null:Number(detail.Qty),
    unit_price:detail.UnitPrice==null?null:Number(detail.UnitPrice),
    amount:Number(line.Amount||0),detail_type:String(line.DetailType||"")
  };
}
function normalizeRecord(type,value){
  const isParty=type==="Customer"||type==="Vendor";
  const partyRef=value.VendorRef||value.CustomerRef||value.EntityRef||{};
  const total=value.TotalAmt??value.Total??value.Amount??value.Balance??null;
  const balance=value.Balance??null;
  const status=value.POStatus||value.TxnStatus||value.EmailStatus||
    (balance!==null?(Number(balance)<=0?"Paid":Number(balance)<Number(total||0)?"Partially paid":"Unpaid"):"");
  const lineArray=Array.isArray(value.Line)?value.Line:[];
  return {
    provider:"quickbooks",quickbooksType:type,entityType:ENTITY_MAP[type],externalId:String(value.Id||""),
    documentNumber:String(value.DocNumber||value.Name||value.AcctNum||""),
    partyId:String(partyRef.value||value.Id||""),
    partyName:String(partyRef.name||value.DisplayName||value.CompanyName||value.Name||""),
    partyRole:type==="Customer"?"customer":type==="Vendor"?"supplier":partyRef===value.CustomerRef?"customer":partyRef===value.VendorRef?"supplier":"",
    transactionDate:String(value.TxnDate||value.MetaData?.CreateTime||""),
    dueDate:String(value.DueDate||""),currency:String(value.CurrencyRef?.name||value.CurrencyRef?.value||""),
    total:total==null?null:Number(total),balance:balance==null?null:Number(balance),status:String(status),
    lines:lineArray.map(normalizeLine),raw:value
  };
}
export async function onRequestGet({request,env}){
  if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY||!env.SUPABASE_SERVICE_ROLE_KEY||!env.INTUIT_TOKEN_ENCRYPTION_KEY)
    return json({error:"QuickBooks company search is not configured."},503);
  const bearer=(request.headers.get("authorization")||"").match(/^Bearer\s+(.+)$/i)?.[1];
  if(!bearer)return json({error:"Sign in required."},401);
  const base=env.SUPABASE_URL.replace(/\/$/,"");
  const auth=await fetch(base+"/auth/v1/user",{headers:{apikey:env.SUPABASE_ANON_KEY,authorization:"Bearer "+bearer}});
  if(!auth.ok)return json({error:"Your ConfiCel session is invalid or expired."},401);
  const user=await auth.json();if(!user?.id)return json({error:"Could not identify the signed-in user."},401);
  const params=new URL(request.url).searchParams;
  const realmId=(params.get("realm_id")||"").trim();
  const requested=(params.get("types")||"").split(",").map(v=>v.trim()).filter(Boolean);
  const requestedTypes=requested.length?requested:[...ALLOWED];
  if(!realmId||realmId.length>128)return json({error:"A valid QuickBooks company ID is required."},400);
  if(requestedTypes.length>ALLOWED.size||requestedTypes.some(type=>!ALLOWED.has(type)))return json({error:"One or more requested QuickBooks record categories are not supported."},400);
  // These names are not queryable through the QBO Accounting REST v3 query endpoint.
  // Sales Orders use a separate premium GraphQL API without a company-wide list query;
  // Item Receipts are not exposed by the QBO API; Checks are represented by Purchase records.
  const notQueryable=new Set(["SalesOrder","ItemReceipt","Check"]);
  const types=requestedTypes.filter(type=>!notQueryable.has(type));
  const unsupportedTypes=requestedTypes.filter(type=>notQueryable.has(type));
  const query=base+"/rest/v1/quickbooks_connections?select=realm_id,environment,access_token_encrypted,access_token_expires_at&user_id=eq."+
    encodeURIComponent(user.id)+"&realm_id=eq."+encodeURIComponent(realmId)+"&limit=1";
  const lookup=await fetch(query,{headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY}});
  if(!lookup.ok)return json({error:"Could not read the saved QuickBooks connection."},503);
  const rows=await lookup.json();
  if(!Array.isArray(rows)||rows.length!==1)return json({error:"This QuickBooks company is not connected to your ConfiCel account."},404);
  const row=rows[0];
  if(row.environment!=="development")return json({error:"Company-wide search remains sandbox-only until production accounting access is explicitly enabled."},409);
  if(!row.access_token_expires_at||Date.parse(row.access_token_expires_at)<=Date.now()+60000)
    return json({error:"QuickBooks access token needs refreshing.",code:"refresh_required"},409);
  let token;try{token=await decrypt(row.access_token_encrypted,await decryptKey(env.INTUIT_TOKEN_ENCRYPTION_KEY));}
  catch{return json({error:"The saved QuickBooks token could not be decrypted. Reconnect the sandbox company."},503);}
  const records=[],errors=[],categoryStatus={};
  unsupportedTypes.forEach(type=>{
    categoryStatus[type]={count:0,complete:true,unsupported:true,
      note:type==="SalesOrder"?"Separate Sales Order GraphQL API; no company-wide list operation is available.":
        type==="ItemReceipt"?"Not exposed by the QuickBooks Online API.":"QuickBooks checks are represented through Purchase records."};
  });
  const baseUrl="https://sandbox-quickbooks.api.intuit.com/v3/company/"+encodeURIComponent(realmId)+"/query?query=";
  for(const type of types){
    let start=1, pages=0, categoryRecords=0, complete=true;
    while(pages<10){
      const statement="SELECT * FROM "+type+" STARTPOSITION "+start+" MAXRESULTS 100";
      const response=await fetch(baseUrl+encodeURIComponent(statement),{headers:{authorization:"Bearer "+token,accept:"application/json"}});
      const payload=await response.json().catch(()=>null);
      if(response.status===401)return json({error:"QuickBooks access token needs refreshing.",code:"refresh_required"},409);
      if(!response.ok||payload?.Fault){
        const fault=payload?.Fault?.Error?.[0]||payload?.QueryResponse?.Fault?.Error?.[0];
        errors.push({type,code:fault?.code||null,message:fault?.Message||"QuickBooks did not return this category.",detail:fault?.Detail||""});
        complete=false;break;
      }
      const result=payload?.QueryResponse||{};
      const batch=Array.isArray(result[FIELD_MAP[type]])?result[FIELD_MAP[type]]:[];
      batch.forEach(value=>records.push(normalizeRecord(type,value)));
      categoryRecords+=batch.length;
      if(batch.length<100)break;
      start+=batch.length;pages++;
    }
    if(pages>=10)complete=false;
    categoryStatus[type]={count:categoryRecords,complete};
  }
  return json({
    provider:"quickbooks",company_id:realmId,records,record_count:records.length,
    categories:categoryStatus,errors,complete:errors.length===0&&types.every(type=>categoryStatus[type]?.complete===true),
    unsupported_categories:unsupportedTypes,
    note:"Read-only search of all queryable QuickBooks Online Accounting REST categories. Unsupported API categories are reported separately; no accounting records were created or modified."
  });
}
