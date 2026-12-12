const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const SALT=new TextEncoder().encode("ConfiCel QuickBooks OAuth v1");
function b64(value){const raw=atob(value);return Uint8Array.from(raw,c=>c.charCodeAt(0));}
async function keyFrom(secret){
 const raw=b64(secret);if(raw.length!==32)throw new Error("Invalid token encryption key.");
 const master=await crypto.subtle.importKey("raw",raw,"HKDF",false,["deriveKey"]);
 return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:SALT,info:new TextEncoder().encode("oauth-token-encryption")},master,{name:"AES-GCM",length:256},false,["decrypt"]);
}
async function decrypt(value,key){const all=b64(value);if(all.length<29)throw new Error("Invalid encrypted token.");return new TextDecoder().decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:all.slice(0,12)},key,all.slice(12)));}
const clean=v=>String(v??"").trim();
const norm=v=>clean(v).toLowerCase().replace(/&/g," and ").replace(/[^a-z0-9]+/g," ").trim().replace(/\s+/g," ");
const amount=v=>{const n=Number(String(v??"").replace(/[^0-9.-]/g,""));return Number.isFinite(n)&&n>=0?n:null;};
function dateOnly(v){const s=clean(v);if(!s)return null;let m=s.match(/^(\d{4})-(\d{2})-(\d{2})/);if(m)return s.slice(0,10);m=s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$/);if(m){const months={jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12};const mo=months[m[2].slice(0,3).toLowerCase()];if(mo)return m[3]+"-"+String(mo).padStart(2,"0")+"-"+String(Number(m[1])).padStart(2,"0");}return null;}
async function qbo(url,token,init={}){const r=await fetch(url,{...init,headers:{authorization:"Bearer "+token,accept:"application/json","content-type":"application/json",...(init.headers||{})}});console.log("[QB_ESTIMATE] Intuit request",new URL(url).pathname,r.status);const raw=await r.text();let p=null;try{p=raw?JSON.parse(raw):null;}catch{}return {r,p,raw};}
async function requestId(value){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value))).slice(0,16)).map(b=>b.toString(16).padStart(2,"0")).join("");}
export async function onRequestPost({request,env}){
 try {
 if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY||!env.SUPABASE_SERVICE_ROLE_KEY||!env.INTUIT_TOKEN_ENCRYPTION_KEY)return json({error:"QuickBooks Estimate creation is not configured."},503);
 const bearer=(request.headers.get("authorization")||"").match(/^Bearer\s+(.+)$/i)?.[1];if(!bearer)return json({error:"Sign in required."},401);
 const base=env.SUPABASE_URL.replace(/\/$/,"");
 const auth=await fetch(base+"/auth/v1/user",{headers:{apikey:env.SUPABASE_ANON_KEY,authorization:"Bearer "+bearer}});console.log("[QB_ESTIMATE] Supabase user validation",auth.status);
 if(!auth.ok)return json({error:"Your ConfiCel session is invalid or expired."},401);
 const user=await auth.json();if(!user?.id)return json({error:"Could not identify the signed-in user."},401);
 let body={};try{body=await request.json();}catch{}
 const realm=clean(body.realm_id),doc=body.document&&typeof body.document==="object"?body.document:{};
 const number=clean(doc.documentNumber||doc.quotationNumber||doc.quoteNumber||doc.estimateNumber);
 const customerName=clean(doc.buyerCustomer||doc.customer||doc.customerName||doc.billTo);
 const lines=Array.isArray(doc.lineItems)?doc.lineItems:[];
 if(!realm||!number||number.length>21||!customerName||!lines.length||lines.length>100)return json({error:"Company, quotation number, buyer/customer and line items are required."},400);
 if(!/^[a-zA-Z0-9._-]+$/.test(number))return json({error:"Quotation number contains unsupported characters."},400);
 const connectionUrl=base+"/rest/v1/quickbooks_connections?select=realm_id,environment,access_token_encrypted,access_token_expires_at&user_id=eq."+encodeURIComponent(user.id)+"&realm_id=eq."+encodeURIComponent(realm)+"&limit=1";
 const lookup=await fetch(connectionUrl,{headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY}});console.log("[QB_ESTIMATE] Supabase QuickBooks connection lookup",lookup.status);
 if(!lookup.ok)return json({error:"Could not read the saved QuickBooks connection."},503);
 const rows=await lookup.json();if(!Array.isArray(rows)||rows.length!==1)return json({error:"This QuickBooks company is not connected to your ConfiCel account."},404);
 const connection=rows[0];if(connection.environment!=="development")return json({error:"Estimate creation is restricted to QuickBooks Sandbox during testing."},409);
 if(!connection.access_token_expires_at||Date.parse(connection.access_token_expires_at)<=Date.now()+60000)return json({error:"QuickBooks access token needs refreshing.",code:"refresh_required"},409);
 let token;try{token=await decrypt(connection.access_token_encrypted,await keyFrom(env.INTUIT_TOKEN_ENCRYPTION_KEY));}catch{return json({error:"Saved QuickBooks token could not be decrypted. Reconnect the Sandbox company."},503);}
 const root="https://sandbox-quickbooks.api.intuit.com/v3/company/"+encodeURIComponent(realm);
 const query=async statement=>qbo(root+"/query?query="+encodeURIComponent(statement),token);
 const esc=v=>String(v).replace(/'/g,"\\'");
 const duplicate=await query("SELECT * FROM Estimate WHERE DocNumber = '"+esc(number)+"'");
 if(!duplicate.r.ok||duplicate.p?.Fault)return json({error:"Could not complete duplicate Estimate check. Nothing was created."},502);
 const existing=duplicate.p?.QueryResponse?.Estimate||[];if(existing.length)return json({error:"An Estimate with this quotation number already exists in QuickBooks. Creation blocked.",duplicate_id:String(existing[0].Id||"")},409);

 // Resolve the customer across active and inactive QuickBooks customer records.
 // QuickBooks DisplayName uniqueness also means we must not blindly create a new name.
 const customers=await query("SELECT * FROM Customer WHERE Active IN (true, false) MAXRESULTS 1000");
 if(!customers.r.ok||customers.p?.Fault)return json({error:"Could not verify the buyer/customer in QuickBooks."},502);
 const customerRows=customers.p?.QueryResponse?.Customer||[];
 const matchedCustomers=customerRows.filter(c=>norm(c.DisplayName)===norm(customerName)||norm(c.CompanyName)===norm(customerName));
 if(matchedCustomers.length>1)return json({error:"More than one QuickBooks customer matches this buyer. Resolve the duplicate customer records in QuickBooks before saving.",customer_candidates:matchedCustomers.slice(0,10).map(c=>({id:String(c.Id),name:c.DisplayName||c.CompanyName||"",active:c.Active===true}))},409);
 let customer=matchedCustomers[0]||null,customerCreated=false;
 if(customer&&!customer.Active){
  const reactivated=await qbo(root+"/customer?operation=update",token,{method:"POST",body:JSON.stringify({Id:String(customer.Id),SyncToken:String(customer.SyncToken),sparse:true,Active:true})});
  customer=reactivated.p?.Customer||customer;
  if(!reactivated.r.ok||customer.Active!==true)return json({error:"The matching QuickBooks customer exists but is inactive, and QuickBooks could not reactivate it. Activate that customer in QuickBooks, then retry.",intuit_http_status:reactivated.r.status,intuit_code:reactivated.p?.Fault?.Error?.[0]?.code||null,intuit_message:reactivated.p?.Fault?.Error?.[0]?.Message||null,intuit_detail:reactivated.p?.Fault?.Error?.[0]?.Detail||null,customer_id:String(customer.Id)},422);
 }
 if(!customer){
  const [vendors,employees]=await Promise.all([
   query("SELECT * FROM Vendor MAXRESULTS 1000"),
   query("SELECT * FROM Employee MAXRESULTS 1000")
  ]);
  if(!vendors.r.ok||vendors.p?.Fault||!employees.r.ok||employees.p?.Fault)return json({error:"Could not safely check QuickBooks name conflicts before creating the customer. Nothing was created."},502);
  const vendorMatches=(vendors.p?.QueryResponse?.Vendor||[]).filter(v=>norm(v.DisplayName)===norm(customerName)||norm(v.CompanyName)===norm(customerName));
  const employeeMatches=(employees.p?.QueryResponse?.Employee||[]).filter(e=>norm(e.DisplayName)===norm(customerName)||norm(e.GivenName+" "+e.FamilyName)===norm(customerName));
  if(vendorMatches.length||employeeMatches.length)return json({error:"QuickBooks already uses this name for a "+(vendorMatches.length?"Vendor":"Employee")+". QuickBooks does not allow ConfiCel to create a duplicate customer name. Select/rename the existing record in QuickBooks before retrying.",name_conflict_type:vendorMatches.length?"Vendor":"Employee",name_conflict_id:String((vendorMatches[0]||employeeMatches[0]).Id)},409);
  const createdCustomer=await qbo(root+"/customer?requestid="+await requestId(user.id+"|"+realm+"|Customer|"+norm(customerName)),token,{method:"POST",body:JSON.stringify({DisplayName:customerName.slice(0,100),CompanyName:customerName.slice(0,100),Notes:"Created by ConfiCel while preparing quotation "+number+"."})});
  customer=createdCustomer.p?.Customer;
  if(!createdCustomer.r.ok||!customer){const fault=createdCustomer.p?.Fault?.Error?.[0];console.error("[QB_ESTIMATE] Customer creation rejected by Intuit",{http_status:createdCustomer.r.status,intuit_code:fault?.code||null,intuit_message:fault?.Message||null,intuit_detail:fault?.Detail||null});return json({error:"QuickBooks rejected customer creation. No Estimate was created.",intuit_http_status:createdCustomer.r.status,intuit_code:fault?.code||null,intuit_message:fault?.Message||null,intuit_detail:fault?.Detail||null},422);}
  customerCreated=true;
 }

 // Resolve existing products/services. Missing quotation lines become Service items,
 // but only when a suitable income account can be identified without guessing.
 const items=await query("SELECT * FROM Item WHERE Active = true MAXRESULTS 1000");
 if(!items.r.ok||items.p?.Fault)return json({error:"Could not verify quotation items in QuickBooks.",customer_created:customerCreated},502);
 const itemRows=items.p?.QueryResponse?.Item||[];
 const accounts=await query("SELECT * FROM Account WHERE AccountType = 'Income' AND Active = true MAXRESULTS 1000");
 if(!accounts.r.ok||accounts.p?.Fault)return json({error:"Could not identify an income account for new QuickBooks service items.",customer_created:customerCreated},502);
 const incomeAccounts=accounts.p?.QueryResponse?.Account||[];
 const preferred=incomeAccounts.filter(a=>["SalesOfProductIncome","ServiceFeeIncome"].includes(a.AccountSubType));
 let incomeAccount=null;
 if(preferred.length===1)incomeAccount=preferred[0];
 else if(preferred.length>1){
  const named=preferred.filter(a=>/sales of product income|service income|services income/i.test(a.Name||""));
  if(named.length===1)incomeAccount=named[0];
 } else if(incomeAccounts.length===1)incomeAccount=incomeAccounts[0];
 if(!incomeAccount&&lines.some(line=>!itemRows.some(item=>norm(item.Name)===norm(line.itemName||line.product||line.description)))){
  return json({error:"QuickBooks has no unambiguous income account for new service items. Choose the income account in QuickBooks, then retry.",available_income_accounts:incomeAccounts.map(a=>({id:String(a.Id),name:a.Name,sub_type:a.AccountSubType})),customer_created:customerCreated,customer_id:String(customer.Id)},409);
 }
 const qboLines=[],createdItems=[];
 for(const line of lines){
  const description=clean(line.description||line.itemName||line.product);
  const itemName=clean(line.itemName||line.product||description);
  const qty=amount(line.quantity),rate=amount(line.unitRate??line.unitPrice??line.rate);
  if(!description||!itemName||qty===null||qty<=0||rate===null)return json({error:"Each quotation line needs a description, positive quantity and non-negative unit rate.",customer_created:customerCreated,customer_id:String(customer.Id),items_created:createdItems},400);
  let candidates=itemRows.filter(item=>norm(item.Name)===norm(itemName));
  if(candidates.length>1)return json({error:"A quotation item matches multiple QuickBooks products. Resolve the duplicate item names before saving.",item_candidates:candidates.slice(0,10).map(i=>({id:String(i.Id),name:i.Name})),customer_created:customerCreated,customer_id:String(customer.Id),items_created:createdItems},409);
  let item=candidates[0]||null;
  if(!item){
   const createdItem=await qbo(root+"/item?requestid="+await requestId(user.id+"|"+realm+"|Item|"+norm(itemName)),token,{method:"POST",body:JSON.stringify({Name:itemName.slice(0,100),Type:"Service",IncomeAccountRef:{value:String(incomeAccount.Id)},Description:description.slice(0,4000),Active:true})});
   item=createdItem.p?.Item;
   if(!createdItem.r.ok||!item)return json({error:"QuickBooks could not create the missing service item. No Estimate was created.",unmatched_item:itemName,intuit_message:createdItem.p?.Fault?.Error?.[0]?.Message||null,intuit_detail:createdItem.p?.Fault?.Error?.[0]?.Detail||null,customer_created:customerCreated,customer_id:String(customer.Id),items_created:createdItems},502);
   createdItems.push({id:String(item.Id),name:item.Name});
   itemRows.push(item);
  }
  qboLines.push({Amount:Number((qty*rate).toFixed(2)),Description:description.slice(0,4000),DetailType:"SalesItemLineDetail",SalesItemLineDetail:{ItemRef:{value:String(item.Id)},Qty:qty,UnitPrice:rate}});
 }
 const total=qboLines.reduce((sum,line)=>sum+line.Amount,0);
 const supplied=amount(doc.grandTotal??doc.quotationTotal??doc.total);
 if(supplied!==null&&Math.abs(supplied-total)>0.02)return json({error:"Quotation line total does not equal the extracted grand total. Review the tax, discount or charges before creating the Estimate.",line_total:total,extracted_total:supplied,customer_created:customerCreated,customer_id:String(customer.Id),items_created:createdItems},409);
 const estimate={CustomerRef:{value:String(customer.Id)},DocNumber:number,Line:qboLines,PrivateNote:"Created from ConfiCel reviewed quotation "+number+" in QuickBooks Sandbox."};
 const txnDate=dateOnly(doc.documentDate||doc.quotationDate||doc.date);if(txnDate)estimate.TxnDate=txnDate;
 const created=await qbo(root+"/estimate?requestid="+await requestId(user.id+"|"+realm+"|Estimate|"+number),token,{method:"POST",body:JSON.stringify(estimate)});
 const result=created.p?.Estimate;if(!created.r.ok||!result){const fault=created.p?.Fault?.Error?.[0];const rawFault=created.p?.Fault||created.p?.fault||created.p?.error||created.p?.Error||null;const diagnosticParts=["QuickBooks did not confirm Estimate creation.","HTTP "+created.r.status,fault?.code?"Code "+fault.code:"",fault?.Message||fault?.message||"",fault?.Detail||fault?.detail||"",rawFault&& !fault?JSON.stringify(rawFault).slice(0,1200):"",!created.p?(created.raw||"").slice(0,1200):""].filter(Boolean);return json({error:diagnosticParts.join(" | "),intuit_http_status:created.r.status,intuit_content_type:created.r.headers.get("content-type")||null,intuit_code:fault?.code||null,intuit_message:fault?.Message||fault?.message||null,intuit_detail:fault?.Detail||fault?.detail||null,intuit_response:created.p?JSON.stringify(rawFault||created.p).slice(0,1800):(created.raw||"").slice(0,1800),customer_created:customerCreated,customer_id:String(customer.Id),items_created:createdItems},502);}
 return json({ok:true,estimate:{id:String(result.Id),document_number:String(result.DocNumber||number),total:Number(result.TotalAmt||0),customer:result.CustomerRef?.name||customer.DisplayName||customerName},created_records:{customer:customerCreated?{id:String(customer.Id),name:customer.DisplayName||customerName}:null,items:createdItems},message:"Estimate created successfully in QuickBooks Sandbox. Existing customer/items were reused; missing customer/service items were created only when unambiguous. No invoice, payment or other transaction was created."});
 } catch(error) {
  console.error("QuickBooks Estimate creation failed unexpectedly", error);
  return json({error:"Estimate creation failed unexpectedly inside ConfiCel. No success was confirmed. Check Cloudflare Worker logs before retrying.",diagnostic:error instanceof Error?error.message:String(error)},500);
 }
}
