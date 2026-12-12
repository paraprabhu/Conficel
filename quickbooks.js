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

  if (!button || !status) return;
  const initializeQuickBooks = () => {
    if (!window.conficelSupabase) return false;
  let companyButton = null;
  let disconnectButton = null;
  let vendorsButton = null;
  let vendorsPanel = null;
  let vendorRecords = [];
  let purchaseOrderRecords = [];
  let billRecords = [];
  let activeRealmId = null;
  let latestInvoice = null;
  let matchPanel = null;
  let purchaseOrdersButton = null;
  let billsButton = null;
  let purchaseOrdersPanel = null;
  let billsPanel = null;
  let quickbooksCreateBillAction = null;
  let quickbooksCreateBillPoNumber = '';
  let universalSearchComplete = false;
  let queuedUniversalDocument = null;
  let autoLoadPromise = null;
  let lastAutoSyncAt = 0;
  const AUTO_SYNC_INTERVAL_MS = 15 * 60 * 1000;

  const setStatus = (message, isError=false) => {
    status.textContent = message;
    status.classList.toggle('error', isError);
  };

  // A document reset clears only document-specific matching and transfer state.
  // Keep the connected company snapshot available for the next uploaded document.
  document.addEventListener('conficel:document-cleared', () => {
    latestInvoice = null;
    queuedUniversalDocument = null;
    universalSearchComplete = false;
    quickbooksCreateBillPoNumber = '';
    if (quickbooksCreateBillAction) {
      quickbooksCreateBillAction.hidden = true;
      quickbooksCreateBillAction.disabled = true;
    }
    document.dispatchEvent(new CustomEvent('conficel:quickbooks-transfer-not-ready'));
  });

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
    universalSearchComplete = false;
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
        const refresh = await fetch('/api/quickbooks/refresh', {
          method:'POST',
          headers:{
            authorization:'Bearer '+session.access_token,
            'content-type':'application/json'
          },
          body:JSON.stringify({realm_id:realmId}),
          cache:'no-store'
        });
        const refreshResult = await refresh.json().catch(() => ({}));
        if (!refresh.ok) throw new Error(refreshResult.error || 'Could not refresh the QuickBooks session.');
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

  // Universal QuickBooks destination registry. A detected document is mapped to
  // the appropriate QBO transaction family; supporting documents are attached
  // to an existing transaction rather than incorrectly posted as new entries.
  const QUICKBOOKS_DOCUMENT_DESTINATIONS = [
    {match:/quotation|quote|sales estimate/, entity:'Estimate', label:'Estimate', action:'create'},
    {match:/purchase order|\bpo\b/, entity:'PurchaseOrder', label:'Purchase Order', action:'create'},
    {match:/sales order|customer order/, entity:'SalesOrder', label:'Sales Order', action:'create'},
    {match:/supplier invoice|vendor invoice|\bbill\b/, entity:'Bill', label:'Bill', action:'create'},
    {match:/tax invoice|sales invoice|customer invoice|\binvoice\b/, entity:'Invoice', label:'Invoice', action:'create'},
    {match:/sales receipt|cash sale/, entity:'SalesReceipt', label:'Sales Receipt', action:'create'},
    {match:/customer credit note|credit memo/, entity:'CreditMemo', label:'Credit Memo', action:'create'},
    {match:/supplier credit note|vendor credit/, entity:'VendorCredit', label:'Vendor Credit', action:'create'},
    {match:/customer payment|payment receipt|remittance advice/, entity:'Payment', label:'Payment', action:'create'},
    {match:/supplier payment|bill payment/, entity:'BillPayment', label:'Bill Payment', action:'create'},
    {match:/customer refund|refund receipt/, entity:'RefundReceipt', label:'Refund Receipt', action:'create'},
    {match:/cash purchase|expense voucher|purchase receipt/, entity:'Purchase', label:'Purchase / Expense', action:'create'},
    {match:/bank deposit|deposit slip/, entity:'Deposit', label:'Deposit', action:'create'},
    {match:/bank transfer|fund transfer/, entity:'Transfer', label:'Transfer', action:'create'},
    {match:/journal voucher|journal entry|accounting adjustment/, entity:'JournalEntry', label:'Journal Entry', action:'create'},
    {match:/goods receipt|delivery note|\bgrn\b|packing slip|supporting document/, entity:'Attachment', label:'Attach to existing QuickBooks record', action:'attach'}
  ];
  function recommendQuickBooksDestination(documentType) {
    const normalized = String(documentType || '').toLowerCase().replace(/[_-]+/g,' ').trim();
    return QUICKBOOKS_DOCUMENT_DESTINATIONS.find(item => item.match.test(normalized)) || null;
  }

  function normalizeMatchText(value) {
    return String(value || '').toLowerCase().replace(/&/g,' and ').replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
  }

  // Compare the numeric document-number core. Prefixes/suffixes such as NL-SBX-
  // and -001 are not significant; exact numeric tokens prevent 1004 matching 10040.
  function referenceNumberMatches(left, right) {
    const a = String(left ?? '').match(/\d+/g) || [];
    const b = String(right ?? '').match(/\d+/g) || [];
    if (a.length && b.length) return a.some(token => b.includes(token));
    return !!normalizeMatchText(left) && normalizeMatchText(left) === normalizeMatchText(right);
  }

  function amountValue(value) {
    const parsed = Number(String(value ?? '').replace(/[^0-9.-]/g,''));
    return Number.isFinite(parsed) ? parsed : null;
  }

  function normalizeMatchDate(value) {
    if (!value) return '';
    const text = String(value).trim();
    const iso = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (iso) return iso[1] + '-' + iso[2].padStart(2,'0') + '-' + iso[3].padStart(2,'0');
    const d = new Date(text);
    return Number.isNaN(d.getTime()) ? '' : d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  }


  async function createDraftBill(invoice, po, vendor) {
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'button button-primary';
    action.textContent = 'Create Bill in QuickBooks Sandbox';
    action.hidden = true;
    action.setAttribute('aria-hidden','true');
    action.tabIndex = -1;
    action.style.display = 'none';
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
          const refresh = await fetch('/api/quickbooks/refresh', {
            method:'POST',
            headers:{authorization:'Bearer '+session.access_token,'content-type':'application/json'},
            body:JSON.stringify({realm_id: activeRealmId || ''}),
            cache:'no-store'
          });
          const refreshed = await refresh.json().catch(() => ({}));
          if (!refresh.ok) throw new Error(refreshed.error || 'Could not refresh QuickBooks connection.');
          response = await send();
          result = await readResult(response);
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
    const nameTokens = value => normalizeMatchText(value).split(' ').filter(token => token.length > 1);
    const supplierNameMatches = value => {
      const candidate = normalizeMatchText(value);
      if (!candidate) return false;
      if (candidate === target || candidate.includes(target) || target.includes(candidate)) return true;
      const a = new Set(nameTokens(target)), b = new Set(nameTokens(candidate));
      const overlap = [...a].filter(token => b.has(token)).length;
      return overlap > 0 && overlap / Math.max(1, Math.min(a.size,b.size)) >= 0.75;
    };
    const matches = vendorRecords.map(vendor => ({vendor, name:normalizeMatchText(vendor.display_name)}))
      .filter(item => supplierNameMatches(item.vendor.display_name));
    const exact = matches.filter(item => item.name === target);
    const chosen = exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : null;

    const supplierResult = document.createElement('div');
    supplierResult.style.cssText = 'padding:9px 0;border-top:1px solid #e2e8f0;';
    const supplierTitle = document.createElement('strong');
    supplierTitle.textContent = chosen ? 'Supplier match: ' + chosen.vendor.display_name : matches.length > 1 ? 'Supplier match needs confirmation' : 'Supplier match needs review';
    supplierTitle.style.cssText = 'display:block;font-size:12px;color:#172033;';
    supplierResult.append(supplierTitle);
    const supplierDetail = document.createElement('p');
    supplierDetail.textContent = chosen ? 'QuickBooks supplier ID ' + chosen.vendor.id : matches.length ? matches.map(item=>item.vendor.display_name).join(' · ') : 'Supplier name did not resolve to one QuickBooks supplier. PO number candidates will still be checked independently.';
    supplierDetail.style.cssText = 'font-size:11px;color:#64748b;margin:3px 0 0;';
    supplierResult.append(supplierDetail);
    matchPanel.append(supplierResult);

    // Search exact PO reference across the full loaded PO set before applying supplier filtering.
    // A vendor-ID mismatch must not hide a PO with the exact extracted reference.
    const relatedInvoiceReference = Array.isArray(invoice.relatedDocumentReferences)
      ? invoice.relatedDocumentReferences.find(ref => /purchase order|\bpo\b/i.test(String(ref.documentType || ref.label || '')))
      : null;
    const invoicePoNumber = String(relatedInvoiceReference?.value || invoice.purchaseOrderNumber ||
      invoice.poNumber || invoice.poReference || invoice.customerPO || invoice.relatedPurchaseOrderNumber ||
      invoice.relatedPoNumber || invoice.purchaseOrderRef || invoice.invoiceNumber ||
      invoice.documentNumber || invoice.docNumber || '').trim();
    const exactReferencePos = invoicePoNumber ? purchaseOrderRecords.filter(po =>
      referenceNumberMatches(invoicePoNumber, po.doc_number || po.id)) : [];
    const relevant = record => {
      const idMatches = !!(chosen && record.vendor_id && record.vendor_id === chosen.vendor.id);
      const nameMatches = supplierNameMatches(record.vendor_name);
      return idMatches || nameMatches;
    };
    const supplierPos = purchaseOrderRecords.filter(relevant);
    const poMatches = [...new Map([...exactReferencePos, ...supplierPos].map(po => [String(po.id || po.doc_number),po])).values()];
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
    const exactPoMatches = invoicePoNumber ? poMatches.filter(po => normalizeMatchText(po.doc_number) === normalizeMatchText(invoicePoNumber)) : [];
    const invoiceGrandTotal = amountValue(invoice.invoiceTotal ?? invoice.grandTotal ?? invoice.total);
    const vendorAndAmountCandidates = poMatches.filter(po => {
      const amountMatches = invoiceGrandTotal !== null && Math.abs(invoiceGrandTotal - Number(po.total_amount)) <= 0.02;
      const vendorMatches = (!!chosen && ((!!po.vendor_id && po.vendor_id === chosen.vendor.id) || normalizeMatchText(po.vendor_name) === normalizeMatchText(chosen.vendor.display_name))) || supplierNameMatches(po.vendor_name);
      return amountMatches && vendorMatches;
    });
    const useSelectedPo = po => {
      // Line items are intentionally excluded from the matching decision.\n      const result = {passed:1, exceptions:0};
      const total = amountValue(invoice.invoiceTotal ?? invoice.grandTotal ?? invoice.total);
      const subtotal = amountValue(invoice.subtotal);
      const tax = amountValue(invoice.taxDue ?? 0);
      const poSupplierMatch = supplierNameMatches(po.vendor_name) ||
        !!(chosen && po.vendor_id && po.vendor_id === chosen.vendor.id);
      const referenceMatches = !!invoicePoNumber &&
        referenceNumberMatches(invoicePoNumber, po.doc_number || po.id);
      const amountMatches = total !== null && Math.abs(total - Number(po.total_amount)) <= 0.01;
      const invoiceDate = normalizeMatchDate(invoice.invoiceDate || invoice.documentDate || invoice.date);
      const poDate = normalizeMatchDate(po.txn_date || po.transactionDate);
      const dateMatches = !!invoiceDate && !!poDate && invoiceDate === poDate;
      const vendorMatches = poSupplierMatch || (!!chosen && ((!!po.vendor_id && po.vendor_id === chosen.vendor.id) || normalizeMatchText(po.vendor_name) === normalizeMatchText(chosen.vendor.display_name)));
      const lineItemsMatch = true;
      const eligible = universalSearchComplete && referenceMatches && amountMatches && vendorMatches;
      const checks = [
        invoicePoNumber ? (referenceMatches ? 'document reference matches' : 'document reference differs') : 'document reference missing',
        dateMatches ? 'document date matches (informational)' : 'document date differs or is missing (review flag)',
        amountMatches ? 'total amount matches' : 'total amount differs or is unavailable',
        vendorMatches ? 'party identity matches' : 'party identity needs confirmation'
      ];
      document.dispatchEvent(new CustomEvent('conficel:quickbooks-po-match', {detail:{
        poNumber:po.doc_number || po.id,
        matched:eligible,
        referenceConfirmed:referenceMatches,
        amountMatches,
        dateMatches,
        vendorMatches,
        lineItemsMatch:true,
        searchComplete:universalSearchComplete,
        manuallySelected:false,
        reason:checks.join(' · ')
      }}));
      if (eligible) {
        const matchedVendor = chosen?.vendor || vendorRecords.find(vendor => String(vendor.id) === String(po.vendor_id)) || {id:po.vendor_id, display_name:po.vendor_name};
        if (matchedVendor?.id) createDraftBill(invoice, {...po, realm_id: window.quickbooksRealmId}, matchedVendor);
        else {
          const warning = document.createElement('p');
          warning.style.cssText = 'font-size:11px;color:#b45309;margin:8px 0;';
          warning.textContent = 'Party, document reference and total amount match, but QuickBooks did not provide a vendor ID for the draft Bill. Refresh suppliers before transfer. Date is informational.';
          matchPanel.append(warning);
        }
      } else {
        const warning = document.createElement('p');
        warning.style.cssText = 'font-size:11px;color:#b45309;margin:8px 0;';
        warning.textContent = 'Match requires party identity, document reference and total amount to match uniquely, and the company-wide QuickBooks search to complete. Date is informational. ' + checks.join('; ') + '.';
        matchPanel.append(warning);
      }
    };
    if (exactPoMatches.length === 1) {
      // Exact extracted PO reference: compare immediately.
      useSelectedPo(exactPoMatches[0]);
    } else if (vendorAndAmountCandidates.length === 1) {
      // No exact PO reference (or several broad supplier suggestions): if exactly
      // one PO matches both the resolved vendor and invoice total, compare its
      // line items automatically rather than asking for a manual click.
      useSelectedPo(vendorAndAmountCandidates[0]);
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
    disclaimer.textContent = 'Suggestions only. Confirm party, date, reference and total amount before transfer.';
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
          const refresh = await fetch('/api/quickbooks/refresh', {
            method:'POST',
            headers:{authorization:'Bearer '+session.access_token,'content-type':'application/json'},
            body:JSON.stringify({realm_id:realmId}), cache:'no-store'
          });
          const refreshed = await refresh.json().catch(() => ({}));
          if (!refresh.ok) throw new Error(refreshed.error || 'Could not refresh the QuickBooks session.');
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
          const refresh = await fetch('/api/quickbooks/refresh', {
            method:'POST',
            headers:{authorization:'Bearer '+session.access_token,'content-type':'application/json'},
            body:JSON.stringify({realm_id:realmId}), cache:'no-store'
          });
          const refreshResult = await refresh.json().catch(() => ({}));
          if (!refresh.ok) throw new Error(refreshResult.error || 'Could not refresh the QuickBooks session.');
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
  let latestExtractedDocument = null;
  let universalSearchInFlight = false;
  let universalSearchPanel = null;

  function ensureUniversalSearchPanel() {
    if (universalSearchPanel) return universalSearchPanel;
    universalSearchPanel = createRecordsPanel('Universal accounting search');
    universalSearchPanel.hidden = false;
    const anchor = document.getElementById('document-match-status');
    if (anchor) anchor.insertAdjacentElement('afterend', universalSearchPanel);
    else if (matchPanel) matchPanel.insertAdjacentElement('afterend', universalSearchPanel);
    return universalSearchPanel;
  }

  function mergeCompanySearchPurchaseOrders(records) {
    const fromCompanySearch = (Array.isArray(records) ? records : [])
      .filter(record => record.entityType === 'purchase_order')
      .map(record => ({
        id:String(record.externalId || ''),
        doc_number:String(record.documentNumber || ''),
        vendor_id:String(record.partyId || ''),
        vendor_name:String(record.partyName || ''),
        total_amount:record.total == null ? null : Number(record.total),
        currency:String(record.currency || ''),
        status:String(record.status || ''),
        txn_date:String(record.transactionDate || ''),
        lines:(Array.isArray(record.lines) ? record.lines : []).map(line => ({
          id:String(line.id || ''),
          item_name:String(line.item_name || line.description || ''),
          description:String(line.description || line.item_name || ''),
          quantity:line.quantity == null ? null : Number(line.quantity),
          unit_price:line.unit_price == null ? null : Number(line.unit_price),
          amount:line.amount == null ? 0 : Number(line.amount)
        }))
      }))
      .filter(po => po.id && po.doc_number);
    if (!fromCompanySearch.length) return 0;
    const merged = new Map();
    purchaseOrderRecords.forEach(po => merged.set(String(po.id || po.doc_number), po));
    fromCompanySearch.forEach(po => {
      const key = String(po.id || po.doc_number);
      const existing = merged.get(key);
      // Prefer the full-company record when it includes line details; retain
      // already-loaded richer PO lines if the company-search response is sparse.
      if (existing && (!po.lines.length || po.lines.length < (existing.lines || []).length)) {
        po.lines = existing.lines || [];
      }
      merged.set(key, {...existing, ...po});
    });
    purchaseOrderRecords = [...merged.values()];
    return fromCompanySearch.length;
  }

  async function searchQuickBooksCompany(documentData) {
    if (!activeRealmId || !documentData) return;
    if (universalSearchInFlight) {
      // Retain the newest extracted document and match it after the active search.
      queuedUniversalDocument = documentData;
      return;
    }
    universalSearchInFlight = true;
    universalSearchComplete = false;
    const panel = ensureUniversalSearchPanel();
    panel.replaceChildren();
    const progress = document.createElement('p');
    progress.textContent = 'Searching your connected QuickBooks company across accounting record categories…';
    progress.style.cssText = 'font-size:12px;color:#475569;margin:0;';
    panel.append(progress);
    try {
      const session = await getSession();
      const requestSearch = () => fetch('/api/quickbooks/search?realm_id=' + encodeURIComponent(activeRealmId), {
        headers:{authorization:'Bearer '+session.access_token}, cache:'no-store'
      });
      let response = await requestSearch();
      let result = await response.json().catch(() => ({}));
      if (response.status === 409 && result.code === 'refresh_required') {
        const refresh = await fetch('/api/quickbooks/refresh', {
          method:'POST',
          headers:{authorization:'Bearer '+session.access_token,'content-type':'application/json'},
          body:JSON.stringify({realm_id:activeRealmId}), cache:'no-store'
        });
        const refreshed = await refresh.json().catch(() => ({}));
        if (!refresh.ok) throw new Error(refreshed.error || 'Could not refresh the QuickBooks session.');
        response = await requestSearch();
        result = await response.json().catch(() => ({}));
      }
      if (!response.ok || !Array.isArray(result.records)) throw new Error(result.error || 'Could not search QuickBooks company records.');
      universalSearchComplete = result.complete === true && !(result.errors || []).length;

      // Shared four-field matcher: searches every returned QuickBooks category.
      // It never reads or compares line items.
      const normFour = value => String(value ?? '').toLowerCase()
        .replace(/&/g,' and ').replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
      const pickFour = (obj, keys) => {
        for (const key of keys) {
          const value = obj?.[key];
          if (value !== undefined && value !== null && String(value).trim() !== '') return value;
        }
        return '';
      };
      const docTypeFour = String(documentData._conficelDocumentType || documentData.documentType ||
        documentData.documentSubtype || documentData.subtype || '').toLowerCase().replace(/[-_]+/g,' ');
      const relatedRefs = Array.isArray(documentData.relatedDocumentReferences) ? documentData.relatedDocumentReferences : [];
      const referenceKeys = docTypeFour.includes('purchase order') || docTypeFour === 'po'
        ? ['quoteReference','quotationReference','referenceQuotation','customerQuotationReference','relatedQuotationNumber','quotationNumber','quoteNumber','quotationNo','quoteNo']
        : docTypeFour.includes('invoice')
          ? ['purchaseOrderNumber','poNumber','poReference','customerPO','orderNumber','relatedDocumentNumber','relatedPurchaseOrderNumber','relatedPoNumber','purchaseOrderRef','po']
          : ['relatedDocumentNumber','referenceNumber','reference','documentReference','relatedQuotationNumber','quoteReference','quotationReference','purchaseOrderNumber','poNumber','poReference','customerPO','invoiceReference','relatedPurchaseOrderNumber','relatedPoNumber','purchaseOrderRef'];
      const labelledRef = relatedRefs.find(ref => {
        const label = String(ref.documentType || ref.label || '').toLowerCase();
        return String(ref.value || '').trim() && (
          (docTypeFour.includes('purchase order') && /quotation|quote|estimate/.test(label)) ||
          (docTypeFour.includes('invoice') && /purchase order|\bpo\b/.test(label)) ||
          (!docTypeFour.includes('purchase order') && !docTypeFour.includes('invoice'))
        );
      });
      const docReference = String(labelledRef?.value || pickFour(documentData, referenceKeys) || '').trim();
      const partyRole = docTypeFour.includes('purchase order') || docTypeFour === 'po'
        ? 'customer'
        : docTypeFour.includes('invoice') || docTypeFour.includes('goods receipt') || docTypeFour.includes('grn')
          ? 'supplier'
          : docTypeFour.includes('quotation') || docTypeFour.includes('estimate')
            ? 'customer'
            : String(pickFour(documentData,['partyRole','supplierOrCustomerRole','entityRole']) ||
              (pickFour(documentData,['supplier','supplierName','vendor','vendorName']) ? 'supplier' :
                pickFour(documentData,['buyerCustomer','buyerCustomerName','customerName','buyerName','customer']) ? 'customer' : '')).toLowerCase();
      const partyName = String(pickFour(documentData, partyRole === 'customer'
        ? ['buyerCustomer','buyerCustomerName','customerName','buyerName','buyer','customer','billToName','customerDisplayName']
        : partyRole === 'supplier'
          ? ['supplier','supplierName','vendor','vendorName','sellerName','partyName']
          : ['partyName','supplier','supplierName','vendor','vendorName','buyerCustomer','buyerCustomerName','customerName','buyerName','customer']) || '').trim();
      const totalSource = pickFour(documentData,['grandTotal','documentTotal','orderTotal','invoiceTotal','quotationTotal','quotedTotal','totalAmount','totalDue','amountDue','taxInclusiveTotal','total']);
      let docTotal = totalSource === '' ? null : amountValue(totalSource);
      if (docTotal === null) {
        const subtotalSource = pickFour(documentData,['subtotal','subTotal','netAmount']);
        const taxSource = pickFour(documentData,['taxDue','totalTax','taxAmount','salesTax']);
        const subtotal = subtotalSource === '' ? null : amountValue(subtotalSource);
        const tax = taxSource === '' ? null : amountValue(taxSource);
        if (subtotal !== null && tax !== null) docTotal = subtotal + tax;
      }
      const docDate = normalizeMatchDate(pickFour(documentData,['invoiceDate','orderDate','purchaseOrderDate','quotationDate','documentDate','date','transactionDate']));
      const fieldsPresent = !!partyName && !!docReference && docTotal !== null;
      const allCandidates = (result.records || []).map(record => {
        const partyMatches = !!partyName && normFour(record.partyName) === normFour(partyName) &&
          (!partyRole || !record.partyRole || record.partyRole === partyRole);
        const dateMatches = !!docDate && !!normalizeMatchDate(record.transactionDate) &&
          docDate === normalizeMatchDate(record.transactionDate);
        const referenceMatches = !!docReference && referenceNumberMatches(docReference, record.documentNumber);
        const amountMatches = docTotal !== null && record.total !== null &&
          Math.abs(docTotal - Number(record.total)) <= 0.01;
        return {record,partyMatches,dateMatches,referenceMatches,amountMatches};
      }).filter(item => item.partyMatches && item.referenceMatches && item.amountMatches);
      const uniqueMatch = fieldsPresent && universalSearchComplete && allCandidates.length === 1 ? allCandidates[0] : null;
      const matchReason = !universalSearchComplete
        ? 'QuickBooks company search is incomplete; confirmation is withheld.'
        : !fieldsPresent
          ? 'One or more required extracted fields are missing: party, document reference or total amount.'
          : allCandidates.length > 1
            ? 'Multiple QuickBooks records match party, reference and amount; manual review is required.'
            : uniqueMatch
              ? (uniqueMatch.dateMatches ? 'Party, reference and amount match one unique QuickBooks record; date also matches.' : 'Party, reference and amount match one unique QuickBooks record; date differs or is unavailable and is flagged for review.')
              : 'No unique QuickBooks record matches party, reference and amount.';
      document.dispatchEvent(new CustomEvent('conficel:quickbooks-four-field-match', {detail:{
        matched:!!uniqueMatch, unique:allCandidates.length === 1,
        recordType:uniqueMatch?.record.quickbooksType || '',
        recordNumber:uniqueMatch?.record.documentNumber || '',
        recordId:uniqueMatch?.record.externalId || '',
        partyMatches:!!uniqueMatch, dateMatches:!!uniqueMatch?.dateMatches,
        referenceMatches:!!uniqueMatch, amountMatches:!!uniqueMatch,
        searchComplete:universalSearchComplete, candidateCount:allCandidates.length,
        documentType:docTypeFour, reason:matchReason
      }}));
      const companyPoCount = mergeCompanySearchPurchaseOrders(result.records);
      if (companyPoCount && latestInvoice) renderInvoiceMatches(latestInvoice);

      // Match uploaded Purchase Orders against QuickBooks Estimates (quotations).
      // This uses the company-wide search results rather than the smaller PO cache.
      const extractedType = String(documentData._conficelDocumentType || documentData.documentType || documentData.documentSubtype || documentData.subtype || '').toLowerCase();
      const isUploadedPo = extractedType.includes('purchase order') || extractedType.includes('purchase-order') || extractedType === 'po';
      if (isUploadedPo) {
        const norm = value => String(value ?? '').toLowerCase().replace(/&/g,' and ').replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
        const pick = (obj, keys) => {
          for (const key of keys) {
            const value = obj?.[key];
            if (value !== undefined && value !== null && String(value).trim() !== '') return value;
          }
          return null;
        };
        const num = value => {
          if (value === undefined || value === null || String(value).trim() === '') return null;
          const parsed = Number(String(value).replace(/[^0-9.-]/g,''));
          return Number.isFinite(parsed) ? parsed : null;
        };
        // Do not mistake the uploaded PO number for its source quotation number.
        const quoteRef = String(pick(documentData, [
          'quoteReference','quotationReference','referenceQuotation','customerQuotationReference',
          'relatedQuotationNumber','quotationNumber','quoteNumber','quotationNo','quoteNo'
        ]) || '').trim();
        const buyer = String(pick(documentData, [
          'buyerCustomer','buyerCustomerName','customerName','buyerName','buyer','customer',
          'billToName','customerDisplayName'
        ]) || '').trim();
        let poTotal = num(pick(documentData, [
          'orderTotal','totalAmount','grandTotal','totalDue','amountDue','documentTotal',
          'total','invoiceTotal','taxInclusiveTotal'
        ]));
        if (poTotal === null) {
          const subtotal = num(pick(documentData,['subtotal','subTotal','netAmount']));
          const tax = num(pick(documentData,['taxDue','totalTax','taxAmount','salesTax']));
          if (subtotal !== null && tax !== null) poTotal = subtotal + tax;
        }
        const poDate = normalizeMatchDate(documentData.orderDate || documentData.purchaseOrderDate || documentData.documentDate || documentData.date);
        const estimates = (result.records || []).filter(record => record.entityType === 'quotation');
        const candidates = estimates.filter(record => {
          const partyOk = !!buyer && norm(record.partyName) === norm(buyer) &&
            (!record.partyRole || record.partyRole === 'customer');
          const totalOk = poTotal !== null && record.total !== null &&
            Math.abs(poTotal - Number(record.total)) <= 0.01;
          const recordDate = normalizeMatchDate(record.transactionDate || record.date);
          const dateOk = !!poDate && !!recordDate && poDate === recordDate;
          const refOk = !!quoteRef && norm(record.documentNumber) === norm(quoteRef);
          return partyOk && totalOk && dateOk && refOk;
        });
        const selectedEstimate = candidates.length === 1 ? candidates[0] : null;
        const lineCheck = selectedEstimate
          ? {ok:true,reason:'Four fields matched; line items are ignored'}
          : {ok:false,reason:candidates.length > 1
            ? 'More than one Estimate matches all four fields; manual review is required'
            : 'No Estimate matches party, date, reference and total amount'};
        document.dispatchEvent(new CustomEvent('conficel:quickbooks-quotation-match', {detail:{
          matched:!!(selectedEstimate && lineCheck.ok && result.complete !== false && !(result.errors || []).length),
          quotationNumber:selectedEstimate?.documentNumber || '',
          estimateId:selectedEstimate?.externalId || '',
          referenceMatches:!!(selectedEstimate && !!quoteRef && norm(selectedEstimate.documentNumber) === norm(quoteRef)),
          buyerMatches:!!selectedEstimate,
          amountMatches:!!selectedEstimate,
          dateMatches:!!selectedEstimate,
          lineItemsMatch:true,
          searchComplete:result.complete !== false && !(result.errors || []).length,
          reason:lineCheck.reason
        }}));
      }
      const accounting = window.ConfiCelAccounting;
      if (accounting) {
        // Register the live QuickBooks adapter against the shared provider-neutral contract.
        accounting.registerProvider('quickbooks', {
          searchRecords: async () => ({
            records: result.records.map(record => ({
              ...record, companyId: result.company_id
            })),
            errors: result.errors || []
          })
        });
        const normalized = await accounting.searchAll({
          providers:['quickbooks'], companyId:result.company_id,
          document:documentData
        });
        result.records = normalized.records;
        result.errors = normalized.errors;
      }
      panel.replaceChildren();
      const title = document.createElement('strong');
      title.textContent = 'Live accounting search · QuickBooks (' + result.record_count + ' records)';
      title.style.cssText = 'display:block;font-size:13px;color:#172033;margin-bottom:6px;';
      panel.append(title);
      const categories = document.createElement('p');
      categories.textContent = Object.entries(result.categories || {}).map(([name,value]) =>
        name + ': ' + value.count + (value.unsupported ? ' (not available via QBO API)' : (value.complete ? '' : ' (incomplete)'))
      ).join(' · ');
      categories.style.cssText = 'font-size:11px;line-height:1.6;color:#475569;margin:0 0 8px;';
      panel.append(categories);
      const poBuyer = isUploadedPo ? String(
        documentData.buyerCustomer || documentData.buyerCustomerName || documentData.customerName ||
        documentData.buyerName || documentData.buyer || documentData.customer ||
        documentData.billToName || documentData.customerDisplayName || ''
      ).trim() : '';
      const poQuoteReference = isUploadedPo ? String(
        documentData.quoteReference || documentData.quotationReference ||
        documentData.referenceQuotation || documentData.customerQuotationReference ||
        documentData.relatedQuotationNumber || documentData.quotationNumber ||
        documentData.quoteNumber || documentData.quotationNo || documentData.quoteNo || ''
      ).trim().toLowerCase().replace(/[^a-z0-9]+/g,'') : '';
      const reference = String(isUploadedPo
        ? poQuoteReference
        : (documentData.quoteReference || documentData.quotationNumber ||
          documentData.purchaseOrderNumber || documentData.poNumber || documentData.invoiceNumber ||
          documentData.documentNumber || '')).trim().toLowerCase().replace(/[^a-z0-9]+/g,'');
      const total = isUploadedPo
        ? amountValue(documentData.orderTotal ?? documentData.totalAmount ?? documentData.grandTotal ??
          documentData.totalDue ?? documentData.amountDue ?? documentData.documentTotal ??
          documentData.total ?? documentData.invoiceTotal ?? documentData.taxInclusiveTotal ??
          ((amountValue(documentData.subtotal ?? documentData.subTotal ?? documentData.netAmount) ?? 0) +
           (amountValue(documentData.taxDue ?? documentData.totalTax ?? documentData.taxAmount ?? documentData.salesTax) ?? 0)))
        : amountValue(documentData.documentTotal ?? documentData.orderTotal ??
          documentData.invoiceTotal ?? documentData.grandTotal ?? documentData.total);
      const normCandidateParty = value => String(value ?? '').toLowerCase()
        .replace(/&/g,' and ').replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
      const candidates = (result.records || []).map(record => {
        const number = String(record.documentNumber || '').toLowerCase().replace(/[^a-z0-9]+/g,'');
        const exactReference = !!reference && number === reference;
        const amountClose = total !== null && record.total !== null && Math.abs(total - Number(record.total)) <= 0.02;
        const buyerMatches = !!poBuyer && normCandidateParty(record.partyName) === normCandidateParty(poBuyer);
        return {...record, exactReference, amountClose, buyerMatches};
      }).filter(record => isUploadedPo
        ? record.entityType === 'quotation' && record.buyerMatches && record.amountClose &&
          (!reference || record.exactReference)
        : (record.exactReference || record.amountClose)
      ).slice(0,12);
      const note = document.createElement('p');
      note.textContent = candidates.length
        ? (isUploadedPo
          ? 'Relevant quotation candidates (' + candidates.length + '): buyer and total match. Document date and reference must also match before confirmation.'
          : 'Potential accounting candidates (' + candidates.length + '). These are suggestions only; validate party, date, reference and total before confirming a match.')
        : (isUploadedPo
          ? 'No quotation currently matches this Purchase Order by buyer and total' +
            (reference ? ' and quotation reference.' : '. Add the source quotation reference if available. Matching document numbers alone are not sufficient.')
          : 'No exact document-number or total candidates were identified in the returned records. This is not a confirmed no-match if any categories failed or were incomplete.');
      note.style.cssText = 'font-size:11px;color:#475569;margin:0 0 7px;';
      panel.append(note);
      candidates.forEach(record => {
        const item = document.createElement('p');
        item.textContent = record.entityType + ' #' + (record.documentNumber || record.externalId) +
          ' · ' + (record.partyName || 'Party not specified') +
          ' · ' + (record.currency || '') + ' ' + (record.total == null ? 'amount unavailable' : Number(record.total).toFixed(2)) +
          (record.exactReference ? ' · Exact reference' : '') +
          (record.amountClose ? ' · Same total' : '');
        item.style.cssText = 'font-size:11px;color:#334155;margin:5px 0;line-height:1.5;';
        panel.append(item);
      });
      if (result.errors?.length || result.complete === false) {
        const warning = document.createElement('p');
        warning.textContent = 'Partial QuickBooks search: ' + (result.errors || []).map(error => error.type + ': ' + error.message).join(' · ');
        warning.style.cssText = 'font-size:11px;color:#92400e;margin:8px 0 0;';
        panel.append(warning);
      } else {
        const complete = document.createElement('p');
        complete.textContent = 'All requested QuickBooks categories returned successfully. Read-only search; no accounting records were changed.';
        complete.style.cssText = 'font-size:11px;color:#15803d;margin:8px 0 0;';
        panel.append(complete);
      }
      panel.hidden = false;
    } catch (error) {
      panel.replaceChildren();
      const warning = document.createElement('p');
      warning.textContent = 'QuickBooks accounting search unavailable: ' + (error.message || 'Unknown error.');
      warning.style.cssText = 'font-size:12px;color:#b45309;';
      panel.append(warning);
      panel.hidden = false;
    } finally {
      universalSearchInFlight = false;
      const nextDocument = queuedUniversalDocument;
      queuedUniversalDocument = null;
      if (nextDocument && activeRealmId) searchQuickBooksCompany(nextDocument);
    }
  }

  async function autoLoadQuickBooksRecords(realmId, force=false) {
    if (!realmId) return;
    if (autoLoadPromise) return autoLoadPromise;
    if (!force && lastAutoSyncAt && Date.now() - lastAutoSyncAt < AUTO_SYNC_INTERVAL_MS) return;
    // Stamp the attempt before starting so a failed sync does not retry every minute.
    lastAutoSyncAt = Date.now();
    autoLoadPromise = (async () => {
      setStatus('QuickBooks connected. Automatically syncing suppliers, purchase orders and bills…');
      // Load the three matching datasets concurrently so upload-time PO validation
      // waits for the slowest required dataset, not the sum of three serial requests.
      const [vendorsOk, posOk, billsOk] = await Promise.all([
        loadVendors(realmId),
        loadAccountingRecords(realmId, 'purchase-orders', 'purchase_orders', purchaseOrdersButton, purchaseOrdersPanel),
        loadAccountingRecords(realmId, 'bills', 'bills', billsButton, billsPanel)
      ]);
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
      // Reuse the in-memory QuickBooks snapshot while it is fresh; only refresh when stale.
      // This avoids re-downloading suppliers, POs and bills on every document upload.
      autoLoadQuickBooksRecords(activeRealmId);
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
  document.addEventListener('conficel:document-selected', event => {
    const mode = String(event.detail?.mode || '').toLowerCase();
    if (mode === 'cheque') return;
    // Begin the connected-company refresh as soon as a supported document is selected.
    // Extraction runs independently; once fields are ready, the existing matcher uses
    // the refreshed supplier, PO and bill records. No accounting entry is created here.
    if (activeRealmId) {
      // Use the fresh in-memory snapshot when available; only sync when stale.
      autoLoadQuickBooksRecords(activeRealmId);
    } else {
      refreshStatus();
    }
  });

  let quickbooksCreateEstimateAction = null;
  let quickbooksDestinationActionPanel = null;
  function renderUniversalDestinationAction(documentData, destination) {
    if (!destination || destination.entity !== 'Estimate' || !documentData) return;
    // Keep destination actions outside the live-search panel: searchQuickBooksCompany()
    // clears and redraws that panel while loading, which previously erased this button.
    if (!quickbooksDestinationActionPanel) {
      quickbooksDestinationActionPanel = createRecordsPanel('QuickBooks save action');
      const searchPanel = ensureUniversalSearchPanel();
      searchPanel.insertAdjacentElement('afterend', quickbooksDestinationActionPanel);
    }
    const panel = quickbooksDestinationActionPanel;
    panel.replaceChildren();
    const wrap = document.createElement('div');
    wrap.style.cssText = 'margin:10px 0;padding:12px;border:1px solid #bfdbfe;border-radius:10px;background:#eff6ff;';
    const title = document.createElement('strong');
    title.textContent = 'QUICKBOOKS DESTINATION · ESTIMATE';
    title.style.cssText = 'display:block;font-size:12px;color:#1e3a8a;margin-bottom:5px;';
    const detail = document.createElement('p');
    detail.textContent = 'Create this quotation as an Estimate in your connected QuickBooks Sandbox. ConfiCel will check for duplicate quotation numbers and verify the customer and items first.';
    detail.style.cssText = 'font-size:11px;color:#334155;margin:0 0 9px;';
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'button button-primary';
    action.textContent = 'ADD QUOTATION TO QUICKBOOKS';
    action.dataset.qboEstimateAction = 'true';
    action.style.cssText = 'width:100%;background:#15803d;border-color:#15803d;color:#fff;';
    action.addEventListener('click', async () => {
      const docNumber = documentData.documentNumber || documentData.quotationNumber || documentData.quoteNumber || documentData.estimateNumber || '';
      if (!window.confirm('Create quotation ' + (docNumber || '(number not detected)') + ' as an Estimate in QuickBooks SANDBOX? No invoice or payment will be created.')) return;
      action.disabled = true;
      action.textContent = 'Adding Estimate to QuickBooks…';
      document.dispatchEvent(new CustomEvent('conficel:quickbooks-transfer-started'));
      try {
        const session = await getSession();
        const payloadDocument = {
          ...documentData,
          documentNumber:docNumber,
          buyerCustomer:documentData.buyerCustomer || documentData.customer || documentData.customerName || documentData.buyer || '',
          documentDate:documentData.documentDate || documentData.quotationDate || documentData.date || '',
          grandTotal:documentData.grandTotal ?? documentData.quotationTotal ?? documentData.invoiceTotal ?? documentData.total,
          lineItems:Array.isArray(documentData.lineItems) ? documentData.lineItems : []
        };
        const send = () => fetch('/api/quickbooks/create-estimate', {
          method:'POST',
          headers:{authorization:'Bearer '+session.access_token,'content-type':'application/json'},
          body:JSON.stringify({realm_id:activeRealmId,document:payloadDocument}),
          cache:'no-store'
        });
        const readResult = async response => {
          const raw = await response.text();
          let data = {};
          try { data = raw ? JSON.parse(raw) : {}; } catch {}
          if (!data || typeof data !== 'object') data = {};
          if (!response.ok && !data.error && !data.message) {
            data.error = 'Estimate API returned HTTP ' + response.status + ' (' + (response.headers.get('content-type') || 'unknown content type') + '). Response: ' + raw.slice(0,1200);
          }
          return data;
        };
        let response = await send();
        let result = await readResult(response);
        if (response.status === 409 && result.code === 'refresh_required') {
          const refresh = await fetch('/api/quickbooks/refresh', {
            method:'POST',
            headers:{authorization:'Bearer '+session.access_token,'content-type':'application/json'},
            body:JSON.stringify({realm_id:activeRealmId || ''}),
            cache:'no-store'
          });
          const refreshed = await refresh.json().catch(() => ({}));
          if (!refresh.ok) throw new Error(refreshed.error || 'Could not refresh QuickBooks connection.');
          response = await send();
          result = await response.json().catch(() => ({}));
        }
        if (!response.ok || !result.ok || !result.estimate) {
          const diagnostics = [
            result.error || result.message || 'QuickBooks did not confirm Estimate creation.',
            result.intuit_code ? 'Intuit code: ' + result.intuit_code : '',
            result.intuit_message ? 'Intuit message: ' + result.intuit_message : '',
            result.intuit_detail ? 'Intuit detail: ' + result.intuit_detail : '',
            result.intuit_http_status ? 'Intuit HTTP status: ' + result.intuit_http_status : '',
            result.intuit_content_type ? 'Intuit response type: ' + result.intuit_content_type : '',
            result.intuit_response ? 'Raw Intuit response: ' + result.intuit_response : '',
            Array.isArray(result.customer_candidates) ? 'Matching customers: ' + result.customer_candidates.map(x=>x.name+' (ID '+x.id+')').join(', ') : '',
            Array.isArray(result.item_candidates) ? 'Matching items: ' + result.item_candidates.map(x=>x.name+' (ID '+x.id+')').join(', ') : '',
            Array.isArray(result.quickbooks_item_candidates) ? 'Matching QuickBooks items: ' + result.quickbooks_item_candidates.map(x=>x.name+' (ID '+x.id+')').join(', ') : '',
            result.customer_created ? 'Customer was already created in QuickBooks (ID ' + (result.customer_id || '') + ').' : '',
            Array.isArray(result.items_created) && result.items_created.length ? 'Items already created: ' + result.items_created.map(x=>x.name+' (ID '+x.id+')').join(', ') : '',
            result.code === 'refresh_required' ? 'The QuickBooks connection needs a token refresh.' : ''
          ].filter(Boolean);
          throw new Error(diagnostics.join(' · '));
        }
        action.textContent = 'ESTIMATE ADDED · #' + result.estimate.document_number;
        action.style.background = '#15803d';
        action.disabled = true;
        const confirmation = document.createElement('p');
        confirmation.style.cssText = 'font-size:11px;color:#166534;margin:8px 0 0;';
        confirmation.textContent = 'Created in QuickBooks Sandbox · Estimate ID ' + result.estimate.id + ' · Total ' + Number(result.estimate.total).toFixed(2);
        wrap.append(confirmation);
        document.dispatchEvent(new CustomEvent('conficel:quickbooks-transfer-complete'));
        setStatus('QuickBooks Sandbox Estimate created · #' + result.estimate.document_number);
      } catch (error) {
        action.disabled = false;
        action.textContent = 'RETRY ADD TO QUICKBOOKS';
        let diagnostic = wrap.querySelector('[data-qbo-estimate-error]');
        if (!diagnostic) { diagnostic=document.createElement('p'); diagnostic.dataset.qboEstimateError='true'; diagnostic.setAttribute('role','alert'); wrap.append(diagnostic); }
        diagnostic.style.cssText = 'font-size:11px;color:#9a3412;background:#fff7ed;border:1px solid #fdba74;border-radius:8px;padding:9px;margin:8px 0 0;overflow-wrap:anywhere;';
        diagnostic.textContent = 'Estimate not created: ' + (error.message || 'Check QuickBooks Sandbox before retrying.');
        document.dispatchEvent(new CustomEvent('conficel:quickbooks-transfer-failed'));
        setStatus(error.message || 'QuickBooks Estimate creation failed.', true);
      }
    });
    wrap.append(title,detail,action);
    panel.append(wrap);
    panel.hidden = false;
    quickbooksCreateEstimateAction = action;
  }

  document.addEventListener('conficel:document-extracted', event => {
    const type = String(event.detail?.documentType || '').toLowerCase();
    latestExtractedDocument = event.detail?.document ? {...event.detail.document, _conficelDocumentType:type} : null;
    if (!latestExtractedDocument || type.includes('cheque')) return;
    const destination = recommendQuickBooksDestination(type);
    document.dispatchEvent(new CustomEvent('conficel:quickbooks-destination-recommended', {
      detail: destination ? {...destination, documentType:type} : {
        entity:'ReviewRequired', label:'Review document type before saving', action:'review', documentType:type
      }
    }));
    if (destination?.entity === 'Estimate') renderUniversalDestinationAction(latestExtractedDocument, destination);
    if (type.includes('invoice') || type.includes('tax-invoice')) latestInvoice = latestExtractedDocument;
    if (activeRealmId) {
      searchQuickBooksCompany(latestExtractedDocument);
      autoLoadQuickBooksRecords(activeRealmId);
    }
    if (latestInvoice && (purchaseOrderRecords.length || billRecords.length || vendorRecords.length)) renderInvoiceMatches(latestInvoice);
  });

  refreshStatus();
    return true;
  };

  // auth.js creates the Supabase client during its own startup. If this file
  // executes first (or auth startup is delayed), wait and attach the handlers
  // as soon as the shared client becomes available instead of leaving a dead button.
  if (!initializeQuickBooks()) {
    status.textContent = 'Connecting account services…';
    const waitForSupabase = window.setInterval(() => {
      if (initializeQuickBooks()) {
        window.clearInterval(waitForSupabase);
        return;
      }
    }, 100);
    window.setTimeout(() => {
      window.clearInterval(waitForSupabase);
      if (!window.conficelSupabase) {
        status.textContent = 'ConfiCel sign-in services did not load. Refresh the page; if this continues, check the Supabase browser configuration.';
        status.classList.add('error');
      }
    }, 15000);
  }
})();