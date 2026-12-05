const json=(body,status=200)=>new Response(JSON.stringify(body),{
  status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}
});
const HKDF_SALT=new TextEncoder().encode("ConfiCel QuickBooks OAuth v1");
function fromBase64(value){const binary=atob(value);return Uint8Array.from(binary,c=>c.charCodeAt(0));}
async function decryptKey(secret){
  const raw=fromBase64(secret);
  if(raw.length!==32) throw new Error("Invalid token encryption key.");
  const master=await crypto.subtle.importKey("raw",raw,"HKDF",false,["deriveKey"]);
  return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:HKDF_SALT,info:new TextEncoder().encode("oauth-token-encryption")},{name:"AES-GCM",length:256},false,["decrypt"]);
}
async function decrypt(value,key){
  const all=fromBase64(value);
  if(all.length<29) throw new Error("Invalid encrypted token.");
  const clear=await crypto.subtle.decrypt({name:"AES-GCM",iv:all.slice(0,12)},key,all.slice(12));
  return new TextDecoder().decode(clear);
}
const norm=value=>String(value||"").toLowerCase().replace(/&/g," and ").replace(/[^a-z0-9]+/g," ").trim().replace(/\s+/g," ");
const money=value=>{const n=Number(String(value??"").replace(/[^0-9.-]/g,""));return Number.isFinite(n)?n:null;};
function invoiceDate(value){
  const s=String(value||"").trim();
  let m=s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if(m){const month=Number(m[1]),day=Number(m[2]),year=Number(m[3]);if(month<1||month>12||day<1||day>31)return null;return year+"-"+String(month).padStart(2,"0")+"-"+String(day).padStart(2,"0");}
  m=s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if(m)return s;
  return null;
}
async function qboRequest(url,token,init={}){
  const response=await fetch(url,{...init,headers:{authorization:"Bearer "+token,accept:"application/json","content-type":"application/json",...(init.headers||{})}});
  const payload=await response.json().catch(()=>null);
  return {response,payload};
}
export async function onRequestPost({request,env}){
  if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY||!env.SUPABASE_SERVICE_ROLE_KEY||!env.INTUIT_TOKEN_ENCRYPTION_KEY)
    return json({error:"QuickBooks Bill creation is not configured."},503);
  const bearer=(request.headers.get("authorization")||"").match(/^Bearer\s+(.+)$/i)?.[1];
  if(!bearer)return json({error:"Sign in required."},401);
  const base=env.SUPABASE_URL.replace(/\/$/,"");
  const auth=await fetch(base+"/auth/v1/user",{headers:{apikey:env.SUPABASE_ANON_KEY,authorization:"Bearer "+bearer}});
  if(!auth.ok)return json({error:"Your ConfiCel session is invalid or expired."},401);
  const user=await auth.json();
  if(!user?.id)return json({error:"Could not identify the signed-in user."},401);
  let body={};try{body=await request.json();}catch{}
  const realmId=String(body.realm_id||"").trim(),poId=String(body.po_id||"").trim();
  const invoice=body.invoice&&typeof body.invoice==="object"?body.invoice:{};
  const invoiceNumber=String(invoice.invoiceNumber||"").trim();
  const vendorId=String(body.vendor_id||"").trim();
  if(!realmId||!poId||!vendorId||!invoiceNumber||invoiceNumber.length>21)
    return json({error:"A QuickBooks company, selected PO, matched supplier and invoice number are required."},400);
  if(!/^[a-zA-Z0-9._-]+$/.test(invoiceNumber))
    return json({error:"Invoice number contains unsupported characters. Review it before creating the Bill."},400);
  const date=invoiceDate(invoice.invoiceDate);
  if(!date)return json({error:"Invoice date is missing or ambiguous. Enter it in MM/DD/YYYY or YYYY-MM-DD format."},400);
  const connectionUrl=base+"/rest/v1/quickbooks_connections?select=realm_id,environment,access_token_encrypted,access_token_expires_at&user_id=eq."+encodeURIComponent(user.id)+"&realm_id=eq."+encodeURIComponent(realmId)+"&limit=1";
  const lookup=await fetch(connectionUrl,{headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:"Bearer "+env.SUPABASE_SERVICE_ROLE_KEY}});
  if(!lookup.ok)return json({error:"Could not read the saved QuickBooks connection."},503);
  const rows=await lookup.json();
  if(!Array.isArray(rows)||rows.length!==1)return json({error:"This QuickBooks company is not connected to your ConfiCel account."},404);
  const connection=rows[0];
  if(connection.environment!=="development")return json({error:"Bill creation is restricted to the QuickBooks Sandbox during testing. No production accounting entries can be created."},409);
  if(!connection.access_token_expires_at||Date.parse(connection.access_token_expires_at)<=Date.now()+60000)
    return json({error:"QuickBooks access token needs refreshing. Refresh the connection and retry.",code:"refresh_required"},409);
  let token;try{token=await decrypt(connection.access_token_encrypted,await decryptKey(env.INTUIT_TOKEN_ENCRYPTION_KEY));}
  catch{return json({error:"The saved QuickBooks token could not be decrypted. Reconnect the sandbox company."},503);}
  const root="https://sandbox-quickbooks.api.intuit.com/v3/company/"+encodeURIComponent(realmId);
  const query=async statement=>qboRequest(root+"/query?query="+encodeURIComponent(statement),token);
  const escapeSql=s=>String(s).replace(/'/g,"\\'");
  const duplicate=await query("SELECT * FROM Bill WHERE DocNumber = '"+escapeSql(invoiceNumber)+"'");
  if(!duplicate.response.ok||duplicate.payload?.Fault)return json({error:"Could not complete the duplicate-Bill check. No Bill was created."},502);
  const existing=duplicate.payload?.QueryResponse?.Bill||[];
  if(existing.length)return json({error:"A QuickBooks Bill with this invoice number already exists. Transfer blocked to prevent a duplicate.",duplicate_bill_id:String(existing[0].Id||"")},409);
  const poResult=await qboRequest(root+"/purchaseorder/"+encodeURIComponent(poId),token);
  const po=poResult.payload?.PurchaseOrder;
  if(!poResult.response.ok||!po)return json({error:"Could not verify the selected Purchase Order. No Bill was created."},502);
  if(String(po.VendorRef?.value||"")!==vendorId)return json({error:"The selected Purchase Order belongs to a different supplier. No Bill was created."},409);
  if(String(po.POStatus||"").toLowerCase()!=="open")return json({error:"This Purchase Order is not open. Review it in QuickBooks before creating a Bill."},409);
  if(Array.isArray(po.LinkedTxn)&&po.LinkedTxn.some(t=>t.TxnType==="Bill"))
    return json({error:"This Purchase Order already has linked Bills. Previous billed quantities must be reconciled before another Bill can be created."},409);
  // Independently inspect this supplier's Bills because some QBO responses omit
  // an empty PurchaseOrder.LinkedTxn array. Never assume the PO has no prior Bills.
  const priorBills=await query("SELECT * FROM Bill WHERE VendorRef = '"+escapeSql(vendorId)+"' STARTPOSITION 1 MAXRESULTS 1000");
  if(!priorBills.response.ok||priorBills.payload?.Fault)
    return json({error:"Could not verify previously recorded supplier Bills. No Bill was created."},502);
  const priorRows=priorBills.payload?.QueryResponse?.Bill||[];
  if(Number(priorBills.payload?.QueryResponse?.maxResults||0)>=1000)
    return json({error:"This supplier has a large Bill history. Complete a full PO billing reconciliation before transferring."},409);
  const alreadyBilled=priorRows.some(existingBill=>
    Array.isArray(existingBill.LinkedTxn)&&existingBill.LinkedTxn.some(link=>
      link.TxnType==="PurchaseOrder"&&String(link.TxnId)===String(po.Id)
    )
  );
  if(alreadyBilled)
    return json({error:"A previous Bill is already linked to this PO. Remaining PO quantities must be reconciled before another Bill can be created."},409);
  const poLines=(Array.isArray(po.Line)?po.Line:[]).filter(l=>l.DetailType==="ItemBasedExpenseLineDetail"&&l.ItemBasedExpenseLineDetail?.ItemRef?.value);
  const invoiceLines=Array.isArray(invoice.lineItems)?invoice.lineItems:[];
  if(!poLines.length||invoiceLines.length!==poLines.length)
    return json({error:"Invoice and PO line counts do not match, or the PO contains unsupported line types. Manual review is required."},409);
  const used=new Set(),billLines=[];
  for(const line of invoiceLines){
    const desc=norm(line.description||line.itemName||line.product);
    const candidates=poLines.map((p,i)=>({p,i,name:norm(p.ItemBasedExpenseLineDetail?.ItemRef?.name||p.Description||"")}))
      .filter(x=>desc&&x.name&&(desc===x.name||desc.includes(x.name)||x.name.includes(desc))&&!used.has(x.i));
    if(candidates.length!==1)return json({error:"An invoice line does not have one unique matching PO line. Manual review is required."},409);
    const {p,i}=candidates[0];used.add(i);
    const qty=money(line.quantity),rate=money(line.unitRate??line.unitPrice);
    const poQty=Number(p.ItemBasedExpenseLineDetail.Qty),poRate=Number(p.ItemBasedExpenseLineDetail.UnitPrice);
    if(qty===null||rate===null||Math.abs(qty-poQty)>0.0001||Math.abs(rate-poRate)>0.01)
      return json({error:"Only full-quantity, exact-price PO matches are enabled for this first Sandbox test. Partial or changed lines require review."},409);
    const amount=Number((qty*rate).toFixed(2));
    const extractedAmount=money(line.netAmount??line.grossAmount??line.amount);
    if(extractedAmount===null||Math.abs(extractedAmount-amount)>0.02)
      return json({error:"An invoice line amount does not equal quantity multiplied by unit rate. No Bill was created."},409);
    billLines.push({
      Amount:amount,
      Description:String(line.description||p.Description||"").slice(0,4000),
      DetailType:"ItemBasedExpenseLineDetail",
      ItemBasedExpenseLineDetail:{
        ItemRef:{value:String(p.ItemBasedExpenseLineDetail.ItemRef.value)},
        Qty:qty,UnitPrice:rate,BillableStatus:"NotBillable",
        ...(p.ItemBasedExpenseLineDetail.TaxCodeRef?.value?{TaxCodeRef:{value:String(p.ItemBasedExpenseLineDetail.TaxCodeRef.value)}}:{})
      },
      LinkedTxn:[{TxnId:String(po.Id),TxnType:"PurchaseOrder",TxnLineId:String(p.Id)}]
    });
  }
  const total=money(invoice.invoiceTotal);
  const poTotal=Number(po.TotalAmt||0);
  const subtotal=money(invoice.subtotal);
  const tax=money(invoice.taxDue??0);
  if(total===null||subtotal===null||tax===null||Math.abs(total-poTotal)>0.02||Math.abs(subtotal-poTotal)>0.02||Math.abs(tax)>0.01)
    return json({error:"Invoice total, subtotal or tax does not exactly match this PO. Taxed or adjusted invoices require additional mapping before transfer."},409);
  const currency=String(invoice.currency||"").toUpperCase();
  const poCurrency=String(po.CurrencyRef?.value||"").toUpperCase();
  if(currency&&poCurrency&&currency!==poCurrency)return json({error:"Invoice and Purchase Order currencies do not match."},409);
  const requestId=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(user.id+"|"+realmId+"|"+vendorId+"|"+invoiceNumber))).slice(0,16)).map(b=>b.toString(16).padStart(2,"0")).join("");
  const bill={
    VendorRef:{value:vendorId},
    DocNumber:invoiceNumber,
    TxnDate:date,
    PrivateNote:"Created from ConfiCel reviewed invoice "+invoiceNumber+"; PO link requested for QuickBooks PO "+String(po.DocNumber||poId)+".",
    Line:billLines,
    LinkedTxn:[{TxnId:String(po.Id),TxnType:"PurchaseOrder"}]
  };
  const created=await qboRequest(root+"/bill?requestid="+requestId,token,{method:"POST",body:JSON.stringify(bill)});
  const createdBill=created.payload?.Bill;
  if(!created.response.ok||!createdBill){
    const fault=created.payload?.Fault?.Error?.[0];
    return json({error:"QuickBooks did not create the Draft Bill. No successful transfer was confirmed.",intuit_code:fault?.code||null,intuit_message:fault?.Message||null,intuit_detail:fault?.Detail||null},502);
  }
  const links = Array.isArray(createdBill.LinkedTxn) ? createdBill.LinkedTxn : [];
  const lineLinks = (Array.isArray(createdBill.Line) ? createdBill.Line : []).flatMap(line => Array.isArray(line.LinkedTxn) ? line.LinkedTxn : []);
  const linkedToPo = [...links, ...lineLinks].some(link => link.TxnType === "PurchaseOrder" && String(link.TxnId) === String(po.Id));
  return json({
    ok:true,
    bill:{id:String(createdBill.Id),doc_number:String(createdBill.DocNumber||invoiceNumber),txn_date:createdBill.TxnDate||date,total_amount:Number(createdBill.TotalAmt||0),balance:Number(createdBill.Balance||0),vendor_name:createdBill.VendorRef?.name||"",linked_transactions:links,linked_to_po:linkedToPo},
    message:linkedToPo
      ? "Bill created in QuickBooks Sandbox as an open payable and PO link confirmed. No payment was initiated."
      : "Bill was created in QuickBooks Sandbox as an open payable, but the API response did not confirm the PO link. Verify the Bill in QuickBooks before proceeding. No payment was initiated."
  });
}
