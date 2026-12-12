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
async function qbo(url,token,init={}){const r=await fetch(url,{...init,headers:{authorization:"Bearer "+token,accept:"application/json","content-type":"application/json",...(init.headers||{})}});return {r,p:await r.json().catch(()=>null)};}
export async function onRequestPost({request,env}){
 if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY||!env.SUPABASE_SERVICE_ROLE_KEY||!env.INTUIT_TOKEN_ENCRYPTION_KEY)return json({error:"QuickBooks Estimate creation is not configured."},503);
 const bearer=(request.headers.get("authorization")||"").match(/^Bearer\s+(.+)$/i)?.[1];if(!bearer)return json({error:"Sign in required."},401);
 const base=env.SUPABASE_URL.replace(/\/$/,"");
 const auth=await fetch(base+"/auth/v1/user",{headers:{apikey:env.SUPABASE_ANON_KEY,authorization:"Bearer "+bearer}});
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
 const lookup=await fetch(connectionUrl,{headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY}});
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
 const customers=await query("SELECT * FROM Customer WHERE Active = true MAXRESULTS 1000");
 if(!customers.r.ok||customers.p?.Fault)return json({error:"Could not verify the buyer/customer in QuickBooks."},502);
 const customerRows=customers.p?.QueryResponse?.Customer||[];
 const matchedCustomers=customerRows.filter(c=>norm(c.DisplayName)===norm(customerName)||norm(c.CompanyName)===norm(customerName));
 if(matchedCustomers.length!==1)return json({error:matchedCustomers.length?"More than one QuickBooks customer matches this buyer. Select the correct customer before saving.":"Buyer/customer was not found as an exact QuickBooks customer. Create or select the customer first.",customer_candidates:matchedCustomers.slice(0,10).map(c=>({id:String(c.Id),name:c.DisplayName||c.CompanyName||""}))},409);
 const items=await query("SELECT * FROM Item WHERE Active = true MAXRESULTS 1000");
 if(!items.r.ok||items.p?.Fault)return json({error:"Could not verify quotation items in QuickBooks."},502);
 const itemRows=items.p?.QueryResponse?.Item||[];
 const qboLines=[];
 for(const line of lines){
  const description=clean(line.description||line.itemName||line.product);
  const qty=amount(line.quantity),rate=amount(line.unitRate??line.unitPrice??line.rate);
  if(!description||qty===null||qty<=0||rate===null)return json({error:"Each quotation line needs a description, positive quantity and non-negative unit rate."},400);
  const candidates=itemRows.filter(item=>norm(item.Name)===norm(line.itemName||line.product||description));
  if(candidates.length!==1)return json({error:candidates.length?"A quotation item matches multiple QuickBooks products. Select the correct item.":"A quotation line has no exact QuickBooks Item match. Create/select the item before saving.",unmatched_item:description,quickbooks_item_candidates:candidates.slice(0,10).map(i=>({id:String(i.Id),name:i.Name}))},409);
  const item=candidates[0],detail=item.Type==="Service"?"SalesItemLineDetail":"SalesItemLineDetail";
  qboLines.push({Amount:Number((qty*rate).toFixed(2)),Description:description.slice(0,4000),DetailType:detail,SalesItemLineDetail:{ItemRef:{value:String(item.Id)},Qty:qty,UnitPrice:rate}});
 }
 const total=qboLines.reduce((sum,line)=>sum+line.Amount,0);
 const supplied=amount(doc.grandTotal??doc.quotationTotal??doc.total);
 if(supplied!==null&&Math.abs(supplied-total)>0.02)return json({error:"Quotation line total does not equal the extracted grand total. Review the tax, discount or charges before creating the Estimate.",line_total:total,extracted_total:supplied},409);
 const estimate={CustomerRef:{value:String(matchedCustomers[0].Id)},DocNumber:number,Line:qboLines,PrivateNote:"Created from ConfiCel reviewed quotation "+number+" in QuickBooks Sandbox."};
 const txnDate=dateOnly(doc.documentDate||doc.quotationDate||doc.date);if(txnDate)estimate.TxnDate=txnDate;
 const requestId=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(user.id+"|"+realm+"|Estimate|"+number))).slice(0,16)).map(b=>b.toString(16).padStart(2,"0")).join("");
 const created=await qbo(root+"/estimate?requestid="+requestId,token,{method:"POST",body:JSON.stringify(estimate)});
 const result=created.p?.Estimate;if(!created.r.ok||!result){const fault=created.p?.Fault?.Error?.[0];return json({error:"QuickBooks did not confirm Estimate creation.",intuit_code:fault?.code||null,intuit_message:fault?.Message||null,intuit_detail:fault?.Detail||null},502);}
 return json({ok:true,estimate:{id:String(result.Id),document_number:String(result.DocNumber||number),total:Number(result.TotalAmt||0),customer:result.CustomerRef?.name||matchedCustomers[0].DisplayName||customerName},message:"Estimate created successfully in QuickBooks Sandbox. No invoice, payment or other transaction was created."});
}
