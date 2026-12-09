(() => {
  const button = document.getElementById('quickbooks-connect-button');
  const status = document.getElementById('quickbooks-connection-status');

  document.getElementById('quickbooks-workspace-open')?.addEventListener('click', () => {
    const accountButton = document.getElementById('auth-open-button');
    if (accountButton) {
      accountButton.click();
    }
    if (status) {
      status.textContent = accountButton
        ? 'Open your account menu to connect or manage QuickBooks.'
        : 'Account menu is unavailable. Please refresh the page and try again.';
      status.classList.remove('error');
    }
  });

  if (!button || !status || !window.conficelSupabase) return;
  let companyButton = null;
  let disconnectButton = null;
  let vendorsButton = null;
  let vendorsPanel = null;
  let vendorRecords = [];
  let purchaseOrderRecords = [];
  let billRecords = [];
  let activeRealmId = null;
  let latestInvoice = null;
  let latestExtractedDocument = null;
  let matchPanel = null;
  let purchaseOrdersButton = null;
  let billsButton = null;
  let purchaseOrdersPanel = null;
  let billsPanel = null;
  let quickbooksCreateBillAction = null;
  let quickbooksCreateBillPoNumber = '';
  let autoLoadPromise = null;
  let lastAutoSyncAt = 0;
  const AUTO_SYNC_INTERVAL_MS = 15 * 60 * 1000;

  const setStatus = (message, isError=false) => {
    status.textContent = message;
    status.classList.toggle('error', isError);
  };

  // QuickBooks records are held in memory only. Clear every user-specific value
  // whenever the authenticated ConfiCel user changes or signs out.
  let activeUserId = null;
  function clearUserQuickBooksState() {
    vendorRecords = [];
    purchaseOrderRecords = [];
    billRecords = [];
    activeRealmId = null;
    autoLoadPromise = null;
    lastAutoSyncAt = 0;
    latestInvoice = null;
    latestExtractedDocument = null;
    [companyButton, disconnectButton, vendorsButton, vendorsPanel, purchaseOrdersButton,
      purchaseOrdersPanel, billsButton, billsPanel, matchPanel].forEach(element => {
      if (element) element.remove();
    });
    companyButton = null;
    disconnectButton = null;
    vendorsButton = null;
    vendorsPanel = null;
    purchaseOrdersButton = null;
    purchaseOrdersPanel = null;
    billsButton = null;
    billsPanel = null;
    matchPanel = null;
    quickbooksCreateBillAction = null;
    quickbooksCreateBillPoNumber = '';
    document.dispatchEvent(new CustomEvent('conficel:quickbooks-transfer-not-ready'));
    button.textContent = 'Connect QuickBooks';
    button.disabled = false;
    setStatus('QuickBooks connection not checked for this account.');
  }

  async function getSession() {
    const {data, error} = await window.conficelSupabase.auth.getSession();
    if (error) throw error;
    if (!data.session?.access_token) throw new Error('Please sign in to ConfiCel first.');
    return data.session;
  }

  async function refreshQuickBooksSession(session, realmId) {
    // Multiple workspace requests can notice expiry together. The first request
    // rotates the token; the others wait for it and reuse the newly saved token.
    for (let attempt = 0; attempt < 12; attempt++) {
      const response = await fetch('/api/quickbooks/refresh', {
        method:'POST',
        headers:{authorization:'Bearer '+session.access_token,'content-type':'application/json'},
        body:JSON.stringify({realm_id:realmId}),
        cache:'no-store'
      });
      const result = await response.json().catch(() => ({}));
      if (response.ok) return result;
      if (result.code === 'refresh_in_progress' || result.code === 'refresh_busy') {
        await new Promise(resolve => window.setTimeout(resolve, 750));
        continue;
      }
      throw new Error(result.error || 'Could not refresh the QuickBooks session.');
    }
    throw new Error('QuickBooks is still refreshing in another request. Please retry in a moment.');
  }

  async function refreshStatus() {
    try {
      const session = await getSession();
      const sessionUserId = session.user?.id || null;
      if (!sessionUserId) throw new Error('Your ConfiCel session is missing its user identity. Please sign in again.');
      if (activeUserId !== sessionUserId) {
        clearUserQuickBooksState();
        activeUserId = sessionUserId;
      }
      const response = await fetch('/api/quickbooks/status', {
        headers:{authorization:'Bearer '+session.access_token},
        cache:'no-store'
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Could not check QuickBooks status.');
      if (result.connected) {
        const connection = result.connections?.[0];
        const nextRealmId = connection?.realm_id || null;
        if (activeRealmId && nextRealmId !== activeRealmId) lastAutoSyncAt = 0;
        activeRealmId = nextRealmId;
        setStatus('QuickBooks sandbox connection is active · Company ID ' + (connection?.realm_id || ''));
        button.textContent = 'QuickBooks connected';
        button.disabled = true;
        if (!companyButton) {
          companyButton = document.createElement('button');
          companyButton.type = 'button';
          companyButton.className = 'button button-outline';
          companyButton.textContent = 'Test QuickBooks connection';
          button.insertAdjacentElement('afterend', companyButton);
          companyButton.addEventListener('click', () => loadCompanyInfo(connection?.realm_id));
        }
        if (!disconnectButton) {
          disconnectButton = document.createElement('button');
          disconnectButton.type = 'button';
          disconnectButton.className = 'button button-outline';
          disconnectButton.textContent = 'Disconnect QuickBooks';
          disconnectButton.style.borderColor = '#dc9a9a';
          disconnectButton.style.color = '#9b2c2c';
          button.insertAdjacentElement('afterend', disconnectButton);
          disconnectButton.addEventListener('click', async () => {
            if (!activeRealmId) {
              setStatus('No active QuickBooks company was found to disconnect.', true);
              return;
            }
            const confirmed = window.confirm(
              'Disconnect this QuickBooks company from your ConfiCel account? Your QuickBooks company and its records will not be deleted. You can connect again afterward.'
            );
            if (!confirmed) return;
            disconnectButton.disabled = true;
            disconnectButton.textContent = 'Disconnecting…';
            setStatus('Disconnecting QuickBooks from this ConfiCel account…');
            try {
              const session = await getSession();
              const response = await fetch('/api/quickbooks/disconnect', {
                method:'POST',
                headers:{
                  authorization:'Bearer '+session.access_token,
                  'content-type':'application/json'
                },
                body:JSON.stringify({realm_id:activeRealmId}),
                cache:'no-store'
              });
              const result = await response.json().catch(() => ({}));
              if (!response.ok || !result.disconnected) {
                throw new Error(result.error || 'Could not disconnect QuickBooks.');
              }
              clearUserQuickBooksState();
              activeUserId = session.user?.id || activeUserId;
              setStatus('QuickBooks disconnected from this ConfiCel account. Select Connect QuickBooks to authorize it again.');
            } catch (error) {
              setStatus(error.message || 'Could not disconnect QuickBooks.', true);
              if (disconnectButton) {
                disconnectButton.disabled = false;
                disconnectButton.textContent = 'Disconnect QuickBooks';
              }
            }
          });
        }
        if (!vendorsButton) {
          vendorsButton = document.createElement('button');
          vendorsButton.type = 'button';
          vendorsButton.className = 'button button-outline';
          vendorsButton.textContent = 'Load supplier records';
          companyButton.insertAdjacentElement('afterend', vendorsButton);
          vendorsButton.addEventListener('click', () => loadVendors(connection?.realm_id));
        }
        if (!vendorsPanel) {
          vendorsPanel = document.createElement('section');
          vendorsPanel.className = 'quickbooks-vendors-panel';
          vendorsPanel.hidden = true;
          vendorsPanel.setAttribute('aria-label', 'QuickBooks supplier records');
          vendorsPanel.style.cssText = 'margin-top:10px;padding:12px;border:1px solid rgba(100,116,139,.28);border-radius:12px;background:rgba(255,255,255,.96);color:#172033;max-height:280px;overflow:auto;';
          vendorsButton.insertAdjacentElement('afterend', vendorsPanel);
        }
        if (!purchaseOrdersButton) {
          purchaseOrdersButton = document.createElement('button');
          purchaseOrdersButton.type = 'button';
          purchaseOrdersButton.className = 'button button-outline';
          purchaseOrdersButton.textContent = 'Load purchase orders';
          vendorsPanel.insertAdjacentElement('afterend', purchaseOrdersButton);
          purchaseOrdersButton.addEventListener('click', () => loadAccountingRecords(connection?.realm_id, 'purchase-orders', 'purchase_orders', purchaseOrdersButton, purchaseOrdersPanel));
        }
        if (!purchaseOrdersPanel) {
          purchaseOrdersPanel = createRecordsPanel('QuickBooks purchase orders');
          purchaseOrdersButton.insertAdjacentElement('afterend', purchaseOrdersPanel);
        }
        if (!billsButton) {
          billsButton = document.createElement('button');
          billsButton.type = 'button';
          billsButton.className = 'button button-outline';
          billsButton.textContent = 'Load bills';
          purchaseOrdersPanel.insertAdjacentElement('afterend', billsButton);
          billsButton.addEventListener('click', () => loadAccountingRecords(connection?.realm_id, 'bills', 'bills', billsButton, billsPanel));
        }
        if (!billsPanel) {
          billsPanel = createRecordsPanel('QuickBooks bills');
          billsButton.insertAdjacentElement('afterend', billsPanel);
        }
        if (!matchPanel) {
          matchPanel = createRecordsPanel('Invoice to QuickBooks matching');
          const extractionMatchStatus = document.getElementById('document-match-status');
          if (extractionMatchStatus) extractionMatchStatus.insertAdjacentElement('afterend', matchPanel);
          else billsPanel.insertAdjacentElement('afterend', matchPanel);
        }
        if (latestInvoice) renderInvoiceMatches(latestInvoice);
        if (latestExtractedDocument) searchQuickBooksForExtractedDocument(latestExtractedDocument);
        if (activeRealmId) autoLoadQuickBooksRecords(activeRealmId);
      } else {
        // Do not leave another account's controls or records visible after an account switch.
        clearUserQuickBooksState();
        setStatus('Not connected. Connect your QuickBooks Online sandbox to continue.');
      }
    } catch (error) {
      setStatus(error.message || 'Could not check QuickBooks connection.', true);
      button.textContent = 'Connect QuickBooks';
      button.disabled = false;
    }
  }

  async function loadCompanyInfo(realmId) {
    if (!realmId || !companyButton) return;
    companyButton.disabled = true;
    companyButton.textContent = 'Checking QuickBooks…';
    setStatus('Retrieving sandbox company information…');
    try {
      const session = await getSession();
      const requestCompany = () => fetch('/api/quickbooks/company-info?realm_id=' + encodeURIComponent(realmId), {
        headers:{authorization:'Bearer '+session.access_token},
        cache:'no-store'
      });
      let response = await requestCompany();
      let result = await response.json().catch(() => ({}));
      if (response.status === 409 && result.code === 'refresh_required') {
  setStatus('Refreshing the secure QuickBooks session…');
  await refreshQuickBooksSession(session, realmId);
  response = await requestCompany();
  result = await response.json().catch(() => ({}));
}
      if (!response.ok || !result.company) throw new Error(result.error || 'Could not retrieve QuickBooks company information.');
      const company = result.company;
      const details = [company.name, company.country, company.currency].filter(Boolean).join(' · ');
      setStatus('QuickBooks API test successful: ' + (details || 'Company information retrieved.'));
      companyButton.textContent = 'Refresh company info';
    } catch (error) {
      setStatus(error.message || 'QuickBooks company information test failed.', true);
      companyButton.textContent = 'Retry company info test';
    } finally {
      companyButton.disabled = false;
    }
  }

  function renderVendors(result) {
    if (!vendorsPanel) return;
    vendorsPanel.replaceChildren();
    const heading = document.createElement('div');
    heading.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:9px;';
    const title = document.createElement('strong');
    title.textContent = 'QuickBooks suppliers (' + result.count + ')';
    title.style.cssText = 'font-size:13px;color:#172033;';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'Hide';
    close.className = 'button button-outline';
    close.style.cssText = 'padding:5px 10px;min-height:28px;font-size:12px;';
    close.addEventListener('click', () => { vendorsPanel.hidden = true; });
    heading.append(title, close);
    vendorsPanel.append(heading);

    if (!vendorRecords.length) {
      const empty = document.createElement('p');
      empty.textContent = 'No supplier records were returned by this QuickBooks company.';
      empty.style.cssText = 'font-size:12px;color:#64748b;margin:8px 0;';
      vendorsPanel.append(empty);
    } else {
      vendorRecords.forEach(vendor => {
        const item = document.createElement('article');
        item.style.cssText = 'padding:9px 0;border-top:1px solid #e2e8f0;';
        const name = document.createElement('div');
        name.textContent = vendor.display_name || 'Unnamed supplier';
        name.style.cssText = 'font-size:13px;font-weight:700;color:#172033;overflow-wrap:anywhere;';
        const meta = document.createElement('div');
        meta.textContent = [
          vendor.email,
          vendor.phone,
          vendor.city,
          vendor.active ? 'Active' : 'Inactive'
        ].filter(Boolean).join(' · ');
        meta.style.cssText = 'font-size:11px;color:#64748b;margin-top:3px;overflow-wrap:anywhere;';
        const balance = document.createElement('div');
        balance.textContent = 'Balance: ' + (vendor.currency ? vendor.currency + ' ' : '') +
          Number(vendor.balance || 0).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
        balance.style.cssText = 'font-size:11px;color:#334155;margin-top:3px;';
        item.append(name, meta, balance);
        vendorsPanel.append(item);
      });
    }
    if (result.has_more) {
      const note = document.createElement('p');
      note.textContent = 'Showing the first ' + result.count + ' suppliers. More records are available.';
      note.style.cssText = 'font-size:11px;color:#64748b;margin:8px 0 0;';
      vendorsPanel.append(note);
    }
    vendorsPanel.hidden = false;
  }

  function createRecordsPanel(label) {
    const panel = document.createElement('section');
    panel.hidden = true;
    panel.setAttribute('aria-label', label);
    panel.style.cssText = 'margin-top:10px;padding:12px;border:1px solid rgba(100,116,139,.28);border-radius:12px;background:rgba(255,255,255,.96);color:#172033;max-height:280px;overflow:auto;';
    return panel;
  }

  function renderAccountingRecords(panel, titleText, result, records, kind) {
    if (!panel) return;
    panel.replaceChildren();
    const heading = document.createElement('strong');
    heading.textContent = titleText + ' (' + result.count + ')';
    heading.style.cssText = 'display:block;font-size:13px;margin-bottom:8px;color:#172033;';
    panel.append(heading);
    if (!records.length) {
      const empty = document.createElement('p');
      empty.textContent = 'No records were returned by this QuickBooks company.';
      empty.style.cssText = 'font-size:12px;color:#64748b;margin:8px 0;';
      panel.append(empty);
    }
    records.forEach(record => {
      const item = document.createElement('article');
      item.style.cssText = 'padding:9px 0;border-top:1px solid #e2e8f0;';
      const name = document.createElement('div');
      name.textContent = (record.doc_number ? '#' + record.doc_number + ' · ' : '') + (record.vendor_name || 'Supplier not specified');
      name.style.cssText = 'font-size:13px;font-weight:700;color:#172033;overflow-wrap:anywhere;';
      const meta = document.createElement('div');
      meta.textContent = [record.txn_date, record.due_date, record.status].filter(Boolean).join(' · ');
      meta.style.cssText = 'font-size:11px;color:#64748b;margin-top:3px;';
      const amount = document.createElement('div');
      const value = kind === 'bills' ? record.balance : record.total_amount;
      amount.textContent = (kind === 'bills' ? 'Balance due: ' : 'PO total: ') +
        (record.currency ? record.currency + ' ' : '') +
        Number(value || 0).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
      amount.style.cssText = 'font-size:11px;color:#334155;margin-top:3px;';
      item.append(name, meta, amount);
      panel.append(item);
    });
    if (result.has_more) {
      const note = document.createElement('p');
      note.textContent = 'Showing first ' + result.count + ' records. Additional records are available.';
      note.style.cssText = 'font-size:11px;color:#64748b;margin-top:8px;';
      panel.append(note);
    }
    panel.hidden = false;
  }

  function normalizeMatchText(value) {
    return String(value || '').toLowerCase().replace(/&/g,' and ').replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
  }

  function amountValue(value) {
    const parsed = Number(String(value ?? '').replace(/[^0-9.-]/g,''));
    return Number.isFinite(parsed) ? parsed : null;
  }

  function renderPoLineComparison(invoice, po) {
    if (!matchPanel || !po) return;
    const section = document.createElement('section');
    section.style.cssText = 'margin-top:10px;padding:10px;border:1px solid #dbe4ee;border-radius:10px;background:#f8fafc;';
    const heading = document.createElement('strong');
    heading.textContent = 'Purchase Order line comparison · #' + (po.doc_number || po.id);
    heading.style.cssText = 'display:block;font-size:12px;color:#172033;margin-bottom:7px;';
    section.append(heading);

    const invoiceLines = Array.isArray(invoice.lineItems) ? invoice.lineItems : [];
    const poLines = Array.isArray(po.lines) ? po.lines : [];
    if (!invoiceLines.length || !poLines.length) {
      const note = document.createElement('p');
      note.textContent = 'Line-level comparison is unavailable because invoice or QuickBooks PO line details are missing. Review manually.';
      note.style.cssText = 'font-size:11px;color:#92400e;margin:4px 0;';
      section.append(note);
      matchPanel.append(section);
      return {passed:0, exceptions:1};
    }

    let passed = 0;
    let exceptions = 0;
    invoiceLines.forEach((line, index) => {
      const description = normalizeMatchText(line.description || line.itemName || line.product || '');
      const candidates = poLines.map(poLine => ({
        line:poLine,
        name:normalizeMatchText(poLine.item_name || poLine.description || '')
      })).filter(item => description && item.name && (description === item.name || description.includes(item.name) || item.name.includes(description)));
      const candidate = candidates.length === 1 ? candidates[0].line : null;
      const checks = [];
      if (!candidate) {
        checks.push(candidates.length > 1 ? 'ambiguous PO item' : 'no confident PO item match');
      } else {
        const invoiceQty = amountValue(line.quantity);
        const poQty = candidate.quantity;
        const invoiceRate = amountValue(line.unitRate ?? line.unitPrice);
        const poRate = candidate.unit_price;
        if (invoiceQty !== null && poQty !== null && invoiceQty - poQty > 0.0001) checks.push('invoice quantity exceeds total PO quantity');
        if (invoiceRate !== null && poRate !== null && Math.abs(invoiceRate - poRate) > 0.01) checks.push('unit price differs');
        if (invoiceQty === null || invoiceRate === null || poQty === null || poRate === null) checks.push('quantity/rate needs review');
        if (invoiceQty !== null && poQty !== null && invoiceQty < poQty && invoiceQty > 0) checks.push('partial quantity: remaining PO quantity must be checked against earlier bills');
      }
      const ok = !!candidate && checks.length === 0;
      if (ok) passed++; else exceptions++;
      const row = document.createElement('div');
      row.style.cssText = 'padding:7px 0;border-top:1px solid #e2e8f0;';
      const name = document.createElement('div');
      name.textContent = (line.description || ('Invoice line ' + (index + 1))) + ' → ' + (candidate ? (candidate.item_name || candidate.description || 'PO item') : 'No unique PO line');
      name.style.cssText = 'font-size:11px;font-weight:600;color:#172033;';
      const detail = document.createElement('div');
      detail.textContent = checks.length ? checks.join(' · ') : 'Description, quantity and unit price match';
      detail.style.cssText = 'font-size:10px;margin-top:3px;color:' + (ok ? '#15803d' : '#b45309') + ';';
      row.append(name,detail);
      section.append(row);
    });
    const summary = document.createElement('p');
    summary.textContent = passed + ' line(s) matched · ' + exceptions + ' exception(s). ' +
      (exceptions ? 'Automatic Bill creation is blocked until reviewed.' : 'Line checks passed; remaining invoice-level checks are still required.');
    summary.style.cssText = 'font-size:11px;font-weight:700;color:' + (exceptions ? '#b45309' : '#15803d') + ';margin:8px 0 0;';
    section.append(summary);
    matchPanel.append(section);
    return {passed, exceptions};
  }

  async function createDraftBill(invoice, po, vendor) {
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'button button-primary';
    action.textContent = 'Create Bill in QuickBooks Sandbox';
    action.style.cssText = 'margin-top:10px;width:100%;';
    action.addEventListener('click', async () => {
      if (!window.confirm('Create an OPEN BILL in the connected QuickBooks SANDBOX for invoice ' + (invoice.invoiceNumber || '') + '? No payment will be made.')) return;
      action.disabled = true;
      action.textContent = 'Creating Bill…';
      document.dispatchEvent(new CustomEvent('conficel:quickbooks-transfer-started'));
      try {
        const session = await getSession();
        const send = () => fetch('/api/quickbooks/create-bill', {
          method:'POST',
          headers:{authorization:'Bearer '+session.access_token,'content-type':'application/json'},
          body:JSON.stringify({
            realm_id: activeRealmId,
            po_id: po.id,
            vendor_id: vendor.id,
            invoice: {
              invoiceNumber: invoice.invoiceNumber || invoice.documentNumber,
              invoiceDate: invoice.invoiceDate,
              currency: invoice.currency,
              lineItems: invoice.lineItems,
              subtotal: invoice.subtotal,
              taxDue: invoice.taxDue,
              invoiceTotal: invoice.invoiceTotal
            }
          }),
          cache:'no-store'
        });
        let response = await send();
        let result = await response.json().catch(() => ({}));
        if (response.status === 409 && result.code === 'refresh_required') {
  setStatus('Refreshing the secure QuickBooks session…');
  await refreshQuickBooksSession(session, activeRealmId || '');
  response = await send();
  result = await response.json().catch(() => ({}));
}
        if (!response.ok || !result.ok || !result.bill) {
          const diagnostics = [
            result.error || result.message || 'QuickBooks did not confirm the Bill creation.',
            result.intuit_code ? 'Intuit code: ' + result.intuit_code : '',
            result.intuit_message ? 'Intuit message: ' + result.intuit_message : '',
            result.intuit_detail ? 'Intuit detail: ' + result.intuit_detail : '',
            result.code === 'refresh_required' ? 'The QuickBooks connection needs a token refresh.' : ''
          ].filter(Boolean);
          throw new Error(diagnostics.join(' · '));
        }
        action.textContent = 'Bill created · #' + result.bill.doc_number;
        document.dispatchEvent(new CustomEvent('conficel:quickbooks-transfer-complete'));
        action.disabled = true;
        const confirmation = document.createElement('p');
        confirmation.style.cssText = 'font-size:11px;color:' + (result.bill.linked_to_po ? '#15803d' : '#b45309') + ';margin:7px 0 0;';
        confirmation.textContent = result.message + ' QuickBooks Bill ID: ' + result.bill.id + ' · Balance: ' + Number(result.bill.balance).toFixed(2);
        action.insertAdjacentElement('afterend', confirmation);
        setStatus(result.message, !result.bill.linked_to_po);
      } catch (error) {
        document.dispatchEvent(new CustomEvent('conficel:quickbooks-transfer-failed'));
        action.disabled = false;
        action.textContent = 'Retry Bill creation';
        const diagnostic = document.createElement('p');
        diagnostic.setAttribute('role','alert');
        diagnostic.style.cssText = 'font-size:12px;line-height:1.5;color:#9a3412;background:#fff7ed;border:1px solid #fdba74;border-radius:8px;padding:10px;margin:8px 0 0;overflow-wrap:anywhere;';
        diagnostic.textContent = 'QuickBooks Bill creation failed: ' + (error.message || 'No detailed response was returned. Check QuickBooks Sandbox before retrying to avoid duplicates.');
        const previous = action.parentElement?.querySelector('[data-qbo-transfer-error]');
        if (previous) previous.remove();
        diagnostic.dataset.qboTransferError = 'true';
        action.insertAdjacentElement('afterend', diagnostic);
        setStatus(error.message || 'Bill creation failed. Verify QuickBooks before retrying.', true);
      }
    });
    matchPanel.append(action);
    quickbooksCreateBillAction = action;
    quickbooksCreateBillPoNumber = normalizeMatchText(po.doc_number || po.id);
    document.dispatchEvent(new CustomEvent('conficel:quickbooks-transfer-ready', {detail:{poNumber:po.doc_number || po.id}}));
  }


  // Document-first matching: search the connected Sandbox directly for records
  // of the extracted document's type. This does not depend on dropdown/panel caches.

  function renderDocumentDrivenMatches(doc, result) {
    if (!matchPanel) return;
    matchPanel.replaceChildren();
    const heading = document.createElement('strong');
    heading.textContent = 'QuickBooks full-company search · ' + (doc.documentType || 'Uploaded document');
    heading.style.cssText = 'display:block;font-size:13px;margin-bottom:8px;color:#172033;';
    matchPanel.append(heading);
    const info = document.createElement('p');
    info.style.cssText = 'font-size:11px;color:#475569;margin:0 0 9px;';
    info.textContent = 'Searched all available QuickBooks data categories in the connected Sandbox: ' + result.record_types.join(', ') + '. Retrieved ' + result.total_records + ' record(s).';
    matchPanel.append(info);
    const idValue = doc.quotationNumber || doc.purchaseOrderNumber || doc.invoiceNumber || doc.proformaInvoiceNumber || doc.creditNoteNumber || doc.goodsReceiptNumber || doc.deliveryChallanNumber || doc.paymentAdviceNumber || '';
    const partyNames = [doc.supplier, doc.supplierName, doc.buyerCustomer, doc.customer, doc.consigneeShipTo].filter(Boolean).map(value => normalizeMatchText(value));
    const total = amountValue(doc.documentTotal ?? doc.orderTotal ?? doc.invoiceTotal ?? doc.grandTotal ?? doc.total);
    const normId = normalizeMatchText(idValue);
    const linkedReferences = [
      ...(Array.isArray(doc.relatedDocumentReferences) ? doc.relatedDocumentReferences : []),
      ...(Array.isArray(doc.documentIdentifiers) ? doc.documentIdentifiers : []),
      ...(Array.isArray(doc.documentFields) ? doc.documentFields.filter(field => /reference|quotation|estimate|quote|purchase order|\\bpo\\b|invoice|credit note|delivery note|goods receipt/i.test(String(field.label || ''))) : [])
    ].map(ref => ({
      type: normalizeMatchText(ref.type || ref.label || ''),
      label: String(ref.label || ref.type || 'Related reference'),
      value: String(ref.value || '').trim()
    })).filter(ref => ref.value);
    const referenceNumber = (value, referenceKind = '') => {
      // A linked reference can include a printed date after its identifier,
      // e.g. "Estimate 1001 • 12/07/2026". Compare only the identifier.
      let text = String(value || '').trim();
      text = text.split(/[•|;]/, 1)[0].trim();
      text = text.replace(/\s+(?:dated|date)\s+.*$/i, '').trim();
      text = text.replace(/\b(?:as of|on)\s+\d{1,2}[/-]\d{1,2}[/-]\d{2,4}.*$/i, '').trim();
      const kind = normalizeMatchText(referenceKind);
      const prefixes = kind.includes('estimate') || kind.includes('quotation') || kind.includes('quote')
        ? /^(?:estimate|quotation|quote)\s*(?:no\.?|number|#|:)?\s*/i
        : kind.includes('purchase order') || /\bpo\b/.test(kind)
          ? /^(?:purchase\s*order|po)\s*(?:no\.?|number|#|:)?\s*/i
          : /^(?:invoice|credit\s*note|grn|goods\s*receipt)\s*(?:no\.?|number|#|:)?\s*/i;
      text = text.replace(prefixes, '').trim();
      return normalizeMatchText(text).replace(/\s+/g, '');
    };
    const relatedReferenceMatchFor = record => linkedReferences.some(ref => {
      const kind = ref.type + ' ' + ref.label + ' ' + ref.value;
      const expectsEstimate = /estimate|quotation|quote/.test(kind);
      const expectsPO = /purchase order|\\bpo\\b/.test(kind);
      if (expectsEstimate && record.entity !== 'Estimate') return false;
      if (expectsPO && record.entity !== 'PurchaseOrder') return false;
      const left = referenceNumber(ref.value, kind);
      const right = referenceNumber(record.doc_number, record.entity);
      return !!left && !!right && left === right;
    });
    const candidates = result.records.map(record => {
      const numberMatch = !!normId && normalizeMatchText(record.doc_number) === normId;
      const relatedReferenceMatch = relatedReferenceMatchFor(record);
      const recordParty = normalizeMatchText(record.name);
      const partyMatch = !!recordParty && partyNames.some(name => name === recordParty || name.includes(recordParty) || recordParty.includes(name));
      const amountMatch = total !== null && Math.abs(total - Number(record.total_amount || 0)) <= 0.02;
      // A linked reference alone is not a verified match: Sandbox may contain
      // the same Estimate number under several unrelated customers. Require
      // reference + party + amount agreement before calling it a match.
      const verifiedRelatedReferenceMatch = relatedReferenceMatch && partyMatch && amountMatch;
      const score = (verifiedRelatedReferenceMatch ? 200 : 0) + (numberMatch ? 100 : 0) + (partyMatch ? 30 : 0) + (amountMatch ? 20 : 0);
      return {...record, numberMatch, relatedReferenceMatch, verifiedRelatedReferenceMatch, matchedReference: linkedReferences.find(ref => relatedReferenceMatchFor(record) && referenceNumber(ref.value, ref.type + ' ' + ref.label + ' ' + ref.value) === referenceNumber(record.doc_number, record.entity)) || null, partyMatch, amountMatch, score};
    }).filter(record => record.verifiedRelatedReferenceMatch || (!record.relatedReferenceMatch && record.score > 0)).sort((a,b)=>b.score-a.score);
    const verifiedRelatedMatches = candidates.filter(record => record.verifiedRelatedReferenceMatch);
    if (verifiedRelatedMatches.length === 1) {
      const success = document.createElement('p');
      success.textContent = 'MATCH FOUND · Related QuickBooks Estimate #' + (verifiedRelatedMatches[0].doc_number || verifiedRelatedMatches[0].id) + ' verified by reference, customer and total.';
      success.style.cssText = 'font-size:12px;font-weight:700;color:#15803d;background:#f0fdf4;border:1px solid #86efac;border-radius:8px;padding:9px;margin:8px 0;';
      matchPanel.append(success);
      document.dispatchEvent(new CustomEvent('conficel:document-match-verified', {detail:{
        entity:verifiedRelatedMatches[0].entity,
        recordId:verifiedRelatedMatches[0].id,
        documentNumber:verifiedRelatedMatches[0].doc_number,
        party:verifiedRelatedMatches[0].name,
        total:verifiedRelatedMatches[0].total_amount,
        reference:verifiedRelatedMatches[0].matchedReference?.value || ''
      }}));
    } else if (verifiedRelatedMatches.length > 1) {
      const ambiguous = document.createElement('p');
      ambiguous.textContent = 'REFERENCE FOUND, BUT MATCH IS AMBIGUOUS · More than one QuickBooks record passed reference, customer and amount checks. Please review before proceeding.';
      ambiguous.style.cssText = 'font-size:12px;font-weight:700;color:#a16207;background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;padding:9px;margin:8px 0;';
      matchPanel.append(ambiguous);
    }
    if (!candidates.length) {
      const none = document.createElement('p');
      none.textContent = 'No confident candidate found from the extracted document number, party name or total. The Sandbox search completed; check the extracted fields and source record details.';
      none.style.cssText = 'font-size:12px;color:#a16207;margin:8px 0;';
      matchPanel.append(none);
    }
    candidates.slice(0,10).forEach(record => {
      const card = document.createElement('div');
      card.style.cssText = 'padding:9px 0;border-top:1px solid #e2e8f0;';
      const title = document.createElement('strong');
      title.textContent = (record.verifiedRelatedReferenceMatch ? 'Verified related-document match · ' : record.numberMatch ? 'Exact number match · ' : 'Possible match · ') + record.entity + ' #' + (record.doc_number || record.id);
      title.style.cssText = 'display:block;font-size:12px;color:' + ((record.verifiedRelatedReferenceMatch || record.numberMatch) ? '#15803d' : '#172033') + ';';
      const details = document.createElement('p');
      details.style.cssText = 'font-size:11px;color:#475569;margin:4px 0 0;';
      details.textContent = [record.name,record.txn_date,record.currency ? record.currency+' '+Number(record.total_amount).toFixed(2) : Number(record.total_amount).toFixed(2),record.status].filter(Boolean).join(' · ');
      const checks = document.createElement('p');
      checks.style.cssText = 'font-size:10px;color:#64748b;margin:3px 0 0;';
      checks.textContent = [record.verifiedRelatedReferenceMatch ? ('Related reference verified: ' + (record.matchedReference?.value || '')) : 'Document number '+(record.numberMatch?'matches':'differs'), 'Party '+(record.partyMatch?'matches':'differs'), 'Amount '+(record.amountMatch?'matches':'differs')].join(' · ');
      card.append(title,details,checks);
      matchPanel.append(card);
    });
    if (result.partial) {
      const note = document.createElement('p');
      note.textContent = 'Search reached the safety limit of 1,000 records for at least one record type. Narrow the search by identifier or date for a complete result.';
      note.style.cssText = 'font-size:10px;color:#92400e;';
      matchPanel.append(note);
    }
    matchPanel.hidden = false;
  }

  async function searchQuickBooksForExtractedDocument(doc) {
    if (!doc || !activeRealmId || !matchPanel) return;
    matchPanel.replaceChildren();
    const loading = document.createElement('p');
    loading.textContent = 'Searching all available matching record types in your connected QuickBooks Sandbox…';
    loading.style.cssText = 'font-size:12px;color:#475569;';
    matchPanel.append(loading);
    matchPanel.hidden = false;
    try {
      const session = await getSession();
      const send = () => fetch('/api/quickbooks/search-records?realm_id=' + encodeURIComponent(activeRealmId), {
        headers:{authorization:'Bearer '+session.access_token},cache:'no-store'
      });
      let response = await send();
      let result = await response.json().catch(()=>({}));
      if (response.status === 409 && result.code === 'refresh_required') {
        await refreshQuickBooksSession(session, activeRealmId);
        response = await send();
        result = await response.json().catch(()=>({}));
      }
      if (!response.ok || !Array.isArray(result.records)) throw new Error(result.error || 'QuickBooks document search failed.');
      renderDocumentDrivenMatches(doc,result);
      setStatus('QuickBooks document search complete · ' + result.total_records + ' Sandbox record(s) checked.');
    } catch (error) {
      matchPanel.replaceChildren();
      const failure = document.createElement('p');
      failure.textContent = 'QuickBooks search could not be completed: ' + (error.message || 'Unknown error') + '. Your extracted document remains unchanged.';
      failure.style.cssText = 'font-size:12px;color:#b45309;';
      matchPanel.append(failure);
      matchPanel.hidden = false;
      setStatus(error.message || 'QuickBooks document search failed.',true);
    }
  }

  function updateDocumentMatchStatus(isMatched, message) {
    // This is the dedicated status element in the upload review workspace.
    // The previous generic text search missed it because it starts hidden and
    // is populated independently from the QuickBooks results panel.
    const status = document.getElementById('document-match-status');
    if (!status) return;
    status.hidden = false;
    status.classList.toggle('is-match-verified', !!isMatched);
    status.classList.toggle('is-match-waiting', !isMatched);
    status.style.cssText = [
      'display:block',
      'margin:12px 0',
      'padding:12px 14px',
      'border:1px solid ' + (isMatched ? '#86efac' : '#fca5a5'),
      'border-radius:10px',
      'background:' + (isMatched ? '#f0fdf4' : '#fff7f7'),
      'color:' + (isMatched ? '#166534' : '#991b1b')
    ].join(';');
    status.replaceChildren();
    const heading = document.createElement('strong');
    heading.textContent = isMatched ? 'MATCH VERIFIED' : (message || 'WAITING FOR QUICKBOOKS MATCH');
    heading.style.cssText = 'display:block;font-size:12px;font-weight:800;';
    const detail = document.createElement('p');
    detail.textContent = isMatched
      ? 'QuickBooks reference, customer and total are verified. You may proceed to the accounting transfer review.'
      : 'No verified QuickBooks record yet. Accounting transfer remains unavailable until the match is confirmed.';
    detail.style.cssText = 'margin:5px 0 0;font-size:11px;line-height:1.5;';
    status.append(heading, detail);
    status.dataset.conficelMatchVerified = isMatched ? 'true' : 'false';
    document.dispatchEvent(new CustomEvent(isMatched ? 'conficel:quickbooks-transfer-verified' : 'conficel:quickbooks-transfer-not-ready'));
  }

  document.addEventListener('conficel:document-match-verified', () => {
    updateDocumentMatchStatus(true, 'MATCH VERIFIED');
  });

  document.addEventListener('conficel:document-match-search-started', () => {
    updateDocumentMatchStatus(false, 'WAITING FOR QUICKBOOKS MATCH');
  });

  document.addEventListener('conficel:document-extracted', event => {
    latestExtractedDocument = {...(event.detail?.document || {}), documentType:event.detail?.documentType || event.detail?.document?.documentType || ''};
    if (activeRealmId) searchQuickBooksForExtractedDocument(latestExtractedDocument);
  });

  document.addEventListener('conficel:request-quickbooks-transfer', event => {
    const requested = normalizeMatchText(event.detail?.poNumber);
    if (quickbooksCreateBillAction && requested && requested === quickbooksCreateBillPoNumber && !quickbooksCreateBillAction.disabled) {
      quickbooksCreateBillAction.click();
    } else {
      document.dispatchEvent(new CustomEvent('conficel:quickbooks-transfer-not-ready'));
      setStatus('QuickBooks matching or validation is not ready for this PO. Load records and review all checks.', true);
    }
  });

  function renderInvoiceMatches(invoice) {
    if (!matchPanel || !invoice) return;
    matchPanel.replaceChildren();
    const heading = document.createElement('strong');
    heading.textContent = 'Invoice matching suggestions';
    heading.style.cssText = 'display:block;font-size:13px;margin-bottom:8px;color:#172033;';
    matchPanel.append(heading);

    const supplierName = String(invoice.supplier || invoice.supplierName || '').trim();
    const invoiceTotal = amountValue(invoice.invoiceTotal ?? invoice.grandTotal ?? invoice.total);
    const invoiceNumber = String(invoice.invoiceNumber || invoice.documentNumber || '').trim();
    const summary = document.createElement('p');
    summary.textContent = 'Invoice ' + (invoiceNumber || '(number not detected)') + ' · Supplier: ' + (supplierName || '(not detected)') + ' · Total: ' + (invoiceTotal === null ? 'not detected' : invoiceTotal.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2}));
    summary.style.cssText = 'font-size:11px;color:#475569;margin:0 0 10px;';
    matchPanel.append(summary);

    if (!supplierName) {
      const warning = document.createElement('p');
      warning.textContent = 'Supplier name was not detected. Verify the invoice fields, then extract again.';
      warning.style.cssText = 'font-size:12px;color:#b45309;';
      matchPanel.append(warning);
      matchPanel.hidden = false;
      return;
    }

    const target = normalizeMatchText(supplierName);
    const matches = vendorRecords.map(vendor => ({vendor, name:normalizeMatchText(vendor.display_name)}))
      .filter(item => item.name && (item.name === target || item.name.includes(target) || target.includes(item.name)));
    const exact = matches.filter(item => item.name === target);
    const chosen = exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : null;

    const supplierResult = document.createElement('div');
    supplierResult.style.cssText = 'padding:9px 0;border-top:1px solid #e2e8f0;';
    const supplierTitle = document.createElement('strong');
    supplierTitle.textContent = chosen ? 'Supplier match: ' + chosen.vendor.display_name : matches.length > 1 ? 'Supplier match needs confirmation' : 'No confident supplier match';
    supplierTitle.style.cssText = 'display:block;font-size:12px;color:#172033;';
    supplierResult.append(supplierTitle);
    const supplierDetail = document.createElement('p');
    supplierDetail.textContent = chosen ? 'QuickBooks supplier ID ' + chosen.vendor.id : matches.length ? matches.map(item=>item.vendor.display_name).join(' · ') : 'Check spelling or load supplier records from QuickBooks.';
    supplierDetail.style.cssText = 'font-size:11px;color:#64748b;margin:3px 0 0;';
    supplierResult.append(supplierDetail);
    matchPanel.append(supplierResult);

    const relevant = record => chosen && record.vendor_id ? record.vendor_id === chosen.vendor.id :
      normalizeMatchText(record.vendor_name) === target ||
      (normalizeMatchText(record.vendor_name).length > 0 && (normalizeMatchText(record.vendor_name).includes(target) || target.includes(normalizeMatchText(record.vendor_name))));
    const poMatches = chosen ? purchaseOrderRecords.filter(relevant) : [];
    const billMatches = chosen ? billRecords.filter(relevant) : [];
    document.dispatchEvent(new CustomEvent('conficel:quickbooks-po-suggestions', {detail:{
      supplier:chosen?.vendor?.display_name || supplierName,
      purchaseOrders:poMatches.map(po => ({poNumber:po.doc_number || po.id, total:po.total_amount, status:po.status}))
    }}));

    const addSection = (label, records, kind) => {
      const section = document.createElement('div');
      section.style.cssText = 'padding:9px 0;border-top:1px solid #e2e8f0;';
      const title = document.createElement('strong');
      title.textContent = label + ' (' + records.length + ')';
      title.style.cssText = 'display:block;font-size:12px;color:#172033;';
      section.append(title);
      if (!records.length) {
        const empty = document.createElement('p');
        empty.textContent = chosen ? 'No matching records loaded.' : 'Confirm the supplier first to view related records.';
        empty.style.cssText = 'font-size:11px;color:#64748b;margin:4px 0;';
        section.append(empty);
      }
      records.slice(0,8).forEach(record => {
        const item = document.createElement('p');
        const amount = kind === 'bill' ? record.balance : record.total_amount;
        const delta = invoiceTotal !== null && kind === 'po' ? Math.abs(invoiceTotal - Number(record.total_amount || 0)) : null;
        item.textContent = (record.doc_number ? '#' + record.doc_number + ' · ' : '') +
          (record.txn_date || '') + ' · ' + (record.status || '') + ' · ' +
          (kind === 'bill' ? 'Balance due ' : 'Total ') +
          (record.currency ? record.currency + ' ' : '') +
          Number(amount || 0).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2}) +
          (delta !== null ? ' · Difference ' + delta.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2}) : '');
        item.style.cssText = 'font-size:11px;color:#475569;margin:6px 0 0;line-height:1.5;';
        section.append(item);
      });
      matchPanel.append(section);
    };
    addSection('Possible purchase orders', poMatches, 'po');
    const invoicePoNumber = String(invoice.purchaseOrderNumber || invoice.poNumber || invoice.poReference || invoice.customerPO || '').trim();
    const exactPoMatches = invoicePoNumber ? poMatches.filter(po => normalizeMatchText(po.doc_number) === normalizeMatchText(invoicePoNumber)) : [];
    const useSelectedPo = po => {
      const result = renderPoLineComparison(invoice, po);
      const total = amountValue(invoice.invoiceTotal ?? invoice.grandTotal ?? invoice.total);
      const subtotal = amountValue(invoice.subtotal);
      const tax = amountValue(invoice.taxDue ?? 0);
      const eligible = !!(result && result.exceptions === 0 && total !== null && subtotal !== null && tax !== null &&
          Math.abs(total - Number(po.total_amount || 0)) <= 0.02 &&
          Math.abs(subtotal - Number(po.total_amount || 0)) <= 0.02 && Math.abs(tax) <= 0.01);
      document.dispatchEvent(new CustomEvent('conficel:quickbooks-po-match', {detail:{
        poNumber:po.doc_number || po.id,
        matched:eligible,
        manuallySelected:!invoicePoNumber || normalizeMatchText(invoicePoNumber) !== normalizeMatchText(po.doc_number),
        reason:eligible ? 'QuickBooks supplier, PO lines, quantities, unit prices and invoice totals passed the Sandbox checks.' :
          'QuickBooks PO selected, but one or more line, quantity, price, subtotal, total or tax checks failed.'
      }}));
      if (eligible) {
        createDraftBill(invoice, {...po, realm_id: window.quickbooksRealmId}, chosen.vendor);
      } else {
        const warning = document.createElement('p');
        warning.style.cssText = 'font-size:11px;color:#b45309;margin:8px 0;';
        warning.textContent = 'Bill creation is unavailable: all invoice/PO lines, totals and tax must pass the strict Sandbox checks.';
        matchPanel.append(warning);
      }
    };
    if (exactPoMatches.length === 1) {
      useSelectedPo(exactPoMatches[0]);
    } else if (poMatches.length) {
      const chooser = document.createElement('div');
      chooser.style.cssText = 'margin:8px 0;padding:10px;border:1px solid #fcd34d;border-radius:9px;background:#fffbeb;';
      const label = document.createElement('label');
      label.textContent = invoicePoNumber ? 'Select the matching QuickBooks PO' : 'Invoice PO number was not extracted. Confirm the matching PO manually.';
      label.style.cssText = 'display:block;font-size:11px;font-weight:700;color:#92400e;margin-bottom:6px;';
      const select = document.createElement('select');
      select.style.cssText = 'width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:#172033;font-size:12px;';
      poMatches.forEach(po => {
        const option = document.createElement('option');
        option.value = po.id;
        option.textContent = 'PO #' + (po.doc_number || po.id) + ' · ' + Number(po.total_amount || 0).toFixed(2) + ' · ' + (po.status || '');
        select.append(option);
      });
      label.append(select);
      const confirm = document.createElement('button');
      confirm.type = 'button';
      confirm.className = 'button button-outline';
      confirm.textContent = 'Compare selected PO';
      confirm.style.cssText = 'margin-top:7px;width:100%;';
      confirm.addEventListener('click', () => {
        const po = poMatches.find(item => item.id === select.value);
        if (po) useSelectedPo(po);
      });
      chooser.append(label,confirm);
      matchPanel.append(chooser);
    } else {
      const poNote = document.createElement('p');
      poNote.textContent = invoicePoNumber
        ? (exactPoMatches.length > 1 ? 'More than one exact PO reference was found. Manual selection is required.' : 'No matching supplier PO was loaded.')
        : 'Invoice PO number was not detected and no supplier POs are available to select.';
      poNote.style.cssText = 'font-size:11px;color:#b45309;margin:8px 0;';
      matchPanel.append(poNote);
    }
    addSection('Existing bills / payment status', billMatches, 'bill');
    const disclaimer = document.createElement('p');
    disclaimer.textContent = 'Suggestions only. Verify supplier, currency, line items and PO before making an accounting decision.';
    disclaimer.style.cssText = 'font-size:10px;color:#64748b;margin:8px 0 0;';
    matchPanel.append(disclaimer);
    matchPanel.hidden = false;
  }

  async function loadAccountingRecords(realmId, endpoint, property, control, panel) {
    if (!realmId || !control) return false;
    control.disabled = true;
    control.textContent = endpoint === 'bills' ? 'Loading bills…' : 'Loading purchase orders…';
    setStatus('Reading ' + (endpoint === 'bills' ? 'bills' : 'purchase orders') + ' from QuickBooks sandbox…');
    try {
      const session = await getSession();
      const allRecords = [];
      let start = 1, hasMore = true, pageCount = 0;
      while (hasMore) {
        const makeRequest = () => fetch('/api/quickbooks/' + endpoint + '?realm_id=' + encodeURIComponent(realmId) + '&start=' + start, {
          headers:{authorization:'Bearer '+session.access_token}, cache:'no-store'
        });
        let response = await makeRequest();
        let result = await response.json().catch(() => ({}));
        if (response.status === 409 && result.code === 'refresh_required') {
  setStatus('Refreshing the secure QuickBooks session…');
  await refreshQuickBooksSession(session, realmId);
  response = await makeRequest();
  result = await response.json().catch(() => ({}));
}
        if (!response.ok || !Array.isArray(result[property])) throw new Error(result.error || 'Could not retrieve QuickBooks records.');
        const pageRecords = result[property];
        allRecords.push(...pageRecords);
        pageCount++;
        hasMore = result.has_more === true && pageRecords.length > 0;
        const nextStart = Number(result.start_position || start) + pageRecords.length;
        if (hasMore && (nextStart <= start || pageCount >= 100)) {
          throw new Error('QuickBooks pagination stopped safely after ' + allRecords.length + ' records. Refresh again or contact support.');
        }
        start = nextStart;
      }
      const combined = {count:allRecords.length, has_more:false, start_position:1, max_results:allRecords.length};
      renderAccountingRecords(panel, endpoint === 'bills' ? 'QuickBooks bills' : 'QuickBooks purchase orders', combined, allRecords, endpoint);
      if (endpoint === 'bills') billRecords = allRecords;
      else purchaseOrderRecords = allRecords;
      if (latestInvoice) renderInvoiceMatches(latestInvoice);
      setStatus('QuickBooks ' + (endpoint === 'bills' ? 'bills' : 'purchase orders') + ' refreshed: ' + allRecords.length + ' record(s) across ' + pageCount + ' page(s).');
      control.textContent = endpoint === 'bills' ? 'Refresh bills' : 'Refresh purchase orders';
      return true;
    } catch (error) {
      setStatus(error.message || 'QuickBooks record retrieval failed.', true);
      control.textContent = endpoint === 'bills' ? 'Retry bill retrieval' : 'Retry purchase order retrieval';
      return false;
    } finally {
      control.disabled = false;
    }
  }

  async function loadVendors(realmId) {
    if (!realmId || !vendorsButton) return false;
    vendorsButton.disabled = true;
    vendorsButton.textContent = 'Loading suppliers…';
    setStatus('Reading supplier records from your QuickBooks sandbox…');
    try {
      const session = await getSession();
      const allVendors = [];
      let start = 1, hasMore = true, pageCount = 0;
      while (hasMore) {
        const requestVendors = () => fetch('/api/quickbooks/vendors?realm_id=' + encodeURIComponent(realmId) + '&start=' + start, {
          headers:{authorization:'Bearer '+session.access_token}, cache:'no-store'
        });
        let response = await requestVendors();
        let result = await response.json().catch(() => ({}));
        if (response.status === 409 && result.code === 'refresh_required') {
  setStatus('Refreshing the secure QuickBooks session…');
  await refreshQuickBooksSession(session, realmId);
  response = await requestVendors();
  result = await response.json().catch(() => ({}));
}
        if (!response.ok || !Array.isArray(result.vendors)) throw new Error(result.error || 'Could not retrieve supplier records.');
        const pageVendors = result.vendors;
        allVendors.push(...pageVendors);
        pageCount++;
        hasMore = result.has_more === true && pageVendors.length > 0;
        const nextStart = Number(result.start_position || start) + pageVendors.length;
        if (hasMore && (nextStart <= start || pageCount >= 100)) {
          throw new Error('QuickBooks supplier pagination stopped safely after ' + allVendors.length + ' records. Refresh again or contact support.');
        }
        start = nextStart;
      }
      vendorRecords = allVendors;
      const combined = {count:allVendors.length, has_more:false, start_position:1, max_results:allVendors.length};
      renderVendors(combined);
      if (latestInvoice) renderInvoiceMatches(latestInvoice);
      setStatus('QuickBooks suppliers refreshed: ' + allVendors.length + ' record(s) across ' + pageCount + ' page(s).');
      vendorsButton.textContent = 'Refresh supplier records';
      return true;
    } catch (error) {
      setStatus(error.message || 'Supplier lookup failed.', true);
      vendorsButton.textContent = 'Retry supplier lookup';
      return false;
    } finally {
      vendorsButton.disabled = false;
    }
  }

  // Automatically load the connected company's supplier, PO and bill records.
  // Data remains in memory for the signed-in user and is cleared on account change/sign-out.
  async function autoLoadQuickBooksRecords(realmId, force=false) {
    if (!realmId) return;
    if (autoLoadPromise) return autoLoadPromise;
    if (!force && lastAutoSyncAt && Date.now() - lastAutoSyncAt < AUTO_SYNC_INTERVAL_MS) return;
    // Stamp the attempt before starting so a failed sync does not retry every minute.
    lastAutoSyncAt = Date.now();
    autoLoadPromise = (async () => {
      setStatus('QuickBooks connected. Automatically syncing suppliers, purchase orders and bills…');
      const vendorsOk = await loadVendors(realmId);
      const posOk = await loadAccountingRecords(realmId, 'purchase-orders', 'purchase_orders', purchaseOrdersButton, purchaseOrdersPanel);
      const billsOk = await loadAccountingRecords(realmId, 'bills', 'bills', billsButton, billsPanel);
      if (vendorsOk && posOk && billsOk) {
        setStatus('QuickBooks sync complete · ' + vendorRecords.length + ' suppliers · ' + purchaseOrderRecords.length + ' purchase orders · ' + billRecords.length + ' bills. Automatically refreshed every 15 minutes while this workspace is active.');
        if (latestInvoice) renderInvoiceMatches(latestInvoice);
      } else {
        setStatus('QuickBooks sync was incomplete. Existing records are retained where available; automatic retry will occur in 15 minutes. You can also use the individual refresh buttons.', true);
      }
    })();
    try { await autoLoadPromise; }
    finally { autoLoadPromise = null; }
  }

  // Keep accounting data fresh for long-running signed-in sessions. Avoid API
  // traffic while the tab is hidden; refresh immediately when the user returns
  // if the 15-minute freshness window has expired.
  function refreshQuickBooksRecordsIfStale() {
    if (!activeUserId || !activeRealmId || document.visibilityState !== 'visible') return;
    if (!lastAutoSyncAt || Date.now() - lastAutoSyncAt >= AUTO_SYNC_INTERVAL_MS) {
      autoLoadQuickBooksRecords(activeRealmId, true);
    }
  }
  document.addEventListener('visibilitychange', refreshQuickBooksRecordsIfStale);
  window.setInterval(refreshQuickBooksRecordsIfStale, 60 * 1000);

  button.addEventListener('click', async () => {
    button.disabled = true;
    setStatus('Starting secure QuickBooks connection…');
    try {
      const session = await getSession();
      const response = await fetch('/api/quickbooks/connect', {
        method:'POST',
        headers:{
          authorization:'Bearer '+session.access_token,
          'content-type':'application/json'
        },
        body:JSON.stringify({return_path:window.location.pathname}),
        cache:'no-store'
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.authorization_url) {
        throw new Error(result.error || 'Could not start QuickBooks authorization.');
      }
      window.location.assign(result.authorization_url);
    } catch (error) {
      setStatus(error.message || 'Could not connect QuickBooks.', true);
      button.disabled = false;
    }
  });

  window.conficelSupabase.auth.onAuthStateChange((_event, session) => {
    const nextUserId = session?.user?.id || null;
    if (nextUserId !== activeUserId) {
      clearUserQuickBooksState();
      activeUserId = nextUserId;
    }
    if (session?.access_token) {
      // Defer the fetch until Supabase has finished its auth-state transition.
      Promise.resolve().then(() => refreshStatus());
    } else {
      clearUserQuickBooksState();
      activeUserId = null;
      button.disabled = false;
      button.textContent = 'Connect QuickBooks';
      setStatus('Sign in to ConfiCel before connecting QuickBooks.');
    }
  });

  const params = new URLSearchParams(window.location.search);
  if (params.get('quickbooks') === 'connected') {
    setStatus('QuickBooks sandbox connected successfully.');
    history.replaceState(null, '', window.location.pathname);
  }
  refreshStatus();
})();