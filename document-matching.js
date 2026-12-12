(() => {
  const host = document.getElementById('document-match-status');
  if (!host) return;

  let latestQuotation = null;
  let latestPurchaseOrder = null;
  let latestInvoice = null;
  let quickBooksReadyForPo = '';
  let quickBooksPoMatch = null;
  let quickBooksPoSuggestions = null;
  let quickBooksQuotationMatch = null;
  let quickBooksUniversalMatch = null;
  let latestOtherDocument = null;
  let transferState = 'idle';

  const normalize = value => String(value ?? '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
  const amount = value => {
    const n = Number(String(value ?? '').replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : null;
  };
  const first = (obj, keys) => {
    for (const key of keys) {
      const value = obj?.[key];
      if (value !== undefined && value !== null && String(value).trim() !== '') return String(value).trim();
    }
    return '';
  };
  const supplier = doc => normalize(first(doc, ['supplier','supplierName','vendor','vendorName']));
  const quoteNumber = doc => first(doc, ['quotationNumber','quoteNumber','quotationNo','quoteNo','documentNumber']);
  const poNumber = doc => first(doc, ['purchaseOrderNumber','poNumber','poReference','customerPO','orderNumber','documentNumber']);
  const quoteReferenceOnPo = doc => {
    const refs = Array.isArray(doc?.relatedDocumentReferences) ? doc.relatedDocumentReferences : [];
    const quotationRef = refs.find(ref => /quotation|quote|estimate/i.test(String(ref.documentType || '') + ' ' + String(ref.label || '')) && String(ref.value || '').trim());
    if (quotationRef) return String(quotationRef.value).trim();
    return first(doc, ['quoteReference','quotationReference','referenceQuotation','customerQuotationReference']);
  };
  const documentDate = doc => {
    const value = first(doc, ['invoiceDate','purchaseOrderDate','orderDate','quotationDate','documentDate','date','txn_date','transactionDate']);
    if (!value) return '';
    const text = String(value).trim();
    const iso = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (iso) return iso[1] + '-' + iso[2].padStart(2,'0') + '-' + iso[3].padStart(2,'0');
    const parsed = new Date(text);
    return Number.isNaN(parsed.getTime()) ? '' : parsed.getFullYear() + '-' + String(parsed.getMonth()+1).padStart(2,'0') + '-' + String(parsed.getDate()).padStart(2,'0');
  };


  function comparePoToQuotation(po, quotation) {
    const poQuoteRef = normalize(quoteReferenceOnPo(po));
    const quoteId = normalize(quoteNumber(quotation));
    if (!poQuoteRef || !quoteId || poQuoteRef !== quoteId) return {ok:false, reason:'The PO does not contain the exact quotation number'};
    if (!supplier(po) || !supplier(quotation) || supplier(po) !== supplier(quotation)) {
      return {ok:false, reason:'Supplier names do not match exactly'};
    }
    const poTotal = amount(po.total ?? po.totalAmount ?? po.grandTotal);
    const quoteTotal = amount(quotation.invoiceTotal ?? quotation.grandTotal ?? quotation.total ?? quotation.documentTotal);
    if (poTotal === null || quoteTotal === null || Math.abs(poTotal - quoteTotal) > 0.02) {
      return {ok:false, reason:'PO and quotation amounts do not match'};
    }
    const datesMatch = !!documentDate(po) && !!documentDate(quotation) && documentDate(po) === documentDate(quotation);
    return {ok:true, reason:datesMatch ? 'Party, quotation reference and total amount match; date also matches. Line items are ignored.' : 'Party, quotation reference and total amount match; date differs or is unavailable and is flagged for review. Line items are ignored.'};
  }

  function compareInvoiceToPo(invoice, po) {
    const invoicePoRef = normalize(first(invoice, ['purchaseOrderNumber','poNumber','poReference','customerPO']));
    const poId = normalize(poNumber(po));
    if (!invoicePoRef || !poId || invoicePoRef !== poId) return {ok:false, reason:'The invoice does not contain the exact PO number'};
    if (!supplier(invoice) || !supplier(po) || supplier(invoice) !== supplier(po)) {
      return {ok:false, reason:'Supplier names do not match exactly'};
    }
    const invoiceTotal = amount(invoice.invoiceTotal ?? invoice.grandTotal ?? invoice.total ?? invoice.documentTotal);
    const poTotal = amount(po.total ?? po.totalAmount ?? po.grandTotal);
    if (invoiceTotal === null || poTotal === null || Math.abs(invoiceTotal - poTotal) > 0.02) {
      return {ok:false, reason:'Invoice and PO amounts do not match'};
    }
    const datesMatch = !!documentDate(invoice) && !!documentDate(po) && documentDate(invoice) === documentDate(po);
    return {ok:true, reason:datesMatch ? 'Party, PO reference and total amount match; date also matches. Line items are not used.' : 'Party, PO reference and total amount match; date differs or is unavailable and is flagged for review. Line items are not used.'};
  }

  function statusDot(ok) {
    const dot = document.createElement('span');
    const checking = host.dataset.matchState === 'checking';
    dot.className = 'document-match-dot ' + (ok ? 'is-match' : 'is-review');
    dot.style.background = ok ? '#16a34a' : (checking ? '#94a3b8' : '#d97706');
    dot.setAttribute('aria-hidden','true');
    return dot;
  }

  function render(title, ok, message, reference, actionType) {
    host.replaceChildren();
    host.hidden = false;
    const card = document.createElement('section');
    const checking = title === 'CHECKING QUICKBOOKS MATCH';
    host.dataset.matchState = checking ? 'checking' : (ok ? 'matched' : 'review');
    card.className = 'document-match-card ' + (ok ? 'match-ok' : 'match-review');
    if (!ok) {
      card.style.borderColor = checking ? '#cbd5e1' : '#f0c36d';
      card.style.background = checking ? '#f8fafc' : '#fffbeb';
    }
    const head = document.createElement('div');
    head.className = 'document-match-heading';
    head.append(statusDot(ok));
    const heading = document.createElement('strong');
    heading.textContent = title;
    head.append(heading);
    const detail = document.createElement('p');
    detail.className = 'document-match-detail';
    detail.textContent = message;
    card.append(head, detail);

    if (ok && actionType === 'invoice') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button button-primary document-match-transfer';
      button.textContent = 'ADD AGAINST PO ' + reference;
      button.disabled = transferState === 'processing' || transferState === 'success' || quickBooksReadyForPo !== normalize(reference);
      button.title = button.disabled ? 'Complete QuickBooks matching and validation before transfer.' : 'Start the manually initiated QuickBooks Sandbox transfer.';
      button.addEventListener('click', () => {
        if (button.disabled) return;
        document.dispatchEvent(new CustomEvent('conficel:request-quickbooks-transfer', {detail:{poNumber:reference}}));
      });
      card.append(button);
      if (quickBooksReadyForPo !== normalize(reference)) {
        const note = document.createElement('p');
        note.className = 'document-match-hint';
        note.textContent = 'Load QuickBooks suppliers, purchase orders and bills. The transfer button becomes available after QuickBooks confirms all checks.';
        card.append(note);
      }
      if (transferState === 'processing') {
        const label = document.createElement('p');
        label.className = 'document-match-progress-label';
        label.textContent = 'Transferring against PO ' + reference + '…';
        const track = document.createElement('div');
        track.className = 'document-match-progress';
        const bar = document.createElement('span');
        track.append(bar);
        card.append(label, track);
      } else if (transferState === 'success') {
        const success = document.createElement('p');
        success.className = 'document-match-hint';
        success.textContent = 'QuickBooks confirmed the Bill creation.';
        card.append(success);
      } else if (transferState === 'error') {
        const error = document.createElement('p');
        error.className = 'document-match-hint';
        error.textContent = 'QuickBooks did not complete the transfer. Review the QuickBooks message and retry.';
        card.append(error);
      }
    }
    host.append(card);
  }

  function universalMatchIsAuthoritative(expectedType, expectedNumber) {
    const result = quickBooksUniversalMatch;
    if (!result || result.matched !== true || result.searchComplete !== true ||
        result.partyMatches !== true || result.referenceMatches !== true ||
        result.amountMatches !== true) return false;
    const actualType = normalize(result.recordType).replace(/ /g, '');
    const wantedType = normalize(expectedType).replace(/ /g, '');
    if (actualType !== wantedType) return false;
    return !expectedNumber || normalize(result.recordNumber) === normalize(expectedNumber);
  }

  function refresh() {
    if (latestInvoice || latestPurchaseOrder || latestOtherDocument) {
      const result = quickBooksUniversalMatch;
      // Invoice-to-PO suggestion validation is authoritative for this workflow:
      // once it reports a unique three-field match, do not let a different
      // company-wide record candidate override the invoice's selected PO.
      if (latestInvoice && quickBooksPoMatch?.matched === true &&
          quickBooksPoMatch.searchComplete === true &&
          quickBooksPoMatch.referenceConfirmed === true &&
          quickBooksPoMatch.amountMatches === true &&
          quickBooksPoMatch.vendorMatches === true) {
        // Continue to the invoice-specific confirmation below.
      } else if (!result) {
        render('CHECKING QUICKBOOKS MATCH', false, 'Waiting for the full company-wide search to verify party identity, document reference and total amount. Date is informational.', '', '');
        return;
      } else {
        const expectedType = latestInvoice ? 'PurchaseOrder' : latestPurchaseOrder ? 'Estimate' : '';
        const actualType = normalize(result.recordType).replace(/ /g, '');
        const expected = normalize(expectedType).replace(/ /g, '');
        const fieldsPassed = result.matched === true && result.searchComplete === true &&
          result.partyMatches === true && result.referenceMatches === true &&
          result.amountMatches === true;
        const ok = fieldsPassed && (!expectedType || actualType === expected);
        const reference = result.recordNumber || '';
        const actionType = ok && latestInvoice && actualType === 'purchaseorder' ? 'invoice' : '';
        const title = ok
          ? (latestInvoice ? 'MATCH CONFIRMED · INVOICE AGAINST PO ' + reference
            : latestPurchaseOrder ? 'MATCH CONFIRMED · PURCHASE ORDER AGAINST ESTIMATE ' + reference
            : 'MATCH CONFIRMED · ' + String(result.recordType || 'RECORD').toUpperCase() + ' ' + reference)
          : 'QUICKBOOKS MATCH REVIEW';
        render(title, ok, ok
          ? 'Party, document reference and total amount match uniquely against QuickBooks ' + result.recordType + ' #' + reference + '. Date: ' + (result.dateMatches ? 'also matches.' : 'differs or is unavailable; review advised.')
          : (result.reason || 'The record needs manual review; no transfer is enabled.'),
          reference, actionType);
        return;
      }
    }
    if (latestInvoice) {
      if (!latestPurchaseOrder && quickBooksPoMatch) {
        const number = String(quickBooksPoMatch.poNumber || '—');
        const invoiceRef = normalize(first(latestInvoice, ['purchaseOrderNumber','poNumber','poReference','customerPO']));
        // QuickBooks performs the authoritative four-field validation: PO reference,
        // invoice total, vendor identity and document date. Do not re-check the PO
        // reference here: doing so incorrectly turns a validated QuickBooks match red
        // when the matcher has confirmed the selected PO through its own checks.
        const checksPassed = quickBooksPoMatch.referenceConfirmed === true &&
          quickBooksPoMatch.amountMatches === true &&
          quickBooksPoMatch.vendorMatches === true &&
          quickBooksPoMatch.searchComplete === true;
        const ok = quickBooksPoMatch.matched === true && checksPassed &&
          universalMatchIsAuthoritative('PurchaseOrder', number);
        render(ok ? 'MATCH CONFIRMED · INVOICE AGAINST PO ' + number : 'MATCH REVIEW REQUIRED',
          ok, ok ? 'Company-wide QuickBooks candidate matches party identity, document reference and total amount. Date: ' + (quickBooksPoMatch.dateMatches ? 'also matches. ' : 'differs or is unavailable; review advised. ') + (quickBooksPoMatch.reason || '') : (quickBooksPoMatch.reason || 'The QuickBooks candidate needs review; no accounting transfer is enabled.'),
          number, 'invoice');
        return;
      }
      if (!latestPurchaseOrder) {
        if (quickBooksPoSuggestions?.purchaseOrders?.length) {
          const refs = quickBooksPoSuggestions.purchaseOrders.map(item => '#' + item.poNumber).join(', ');
          render('PURCHASE ORDER CANDIDATE FOUND', false, 'QuickBooks found ' + quickBooksPoSuggestions.purchaseOrders.length + ' possible PO(s): ' + refs + '. Review the comparison panel below and select Compare selected PO to confirm the match.', '', 'invoice');
        } else {
          // Company-wide QuickBooks search may still be running. Do not show a
          // negative/red result while the authoritative candidate search is pending.
          render('CHECKING QUICKBOOKS MATCH', false, 'Waiting for the company-wide QuickBooks search to confirm party identity, document date, reference and total amount. The transfer button appears only after all required checks pass.', '', 'invoice');
        }
        return;
      }
      const result = compareInvoiceToPo(latestInvoice, latestPurchaseOrder);
      const number = poNumber(latestPurchaseOrder) || '—';
      const ok = result.ok && universalMatchIsAuthoritative('PurchaseOrder', number);
      render(ok ? 'INVOICE MATCHED AGAINST PO ' + number : 'NO CONFIRMED PO MATCH',
        ok, result.ok ? 'Party, document date, reference and total amount checked · ' + result.reason : result.reason,
        number, 'invoice');
      return;
    }
    if (latestPurchaseOrder) {
      if (quickBooksQuotationMatch) {
        const result = quickBooksQuotationMatch;
        const ok = result.matched === true && result.referenceMatches === true && result.buyerMatches === true && result.amountMatches === true && result.searchComplete === true &&
          universalMatchIsAuthoritative('Estimate', result.quotationNumber);
        render(ok ? 'MATCH CONFIRMED · PURCHASE ORDER AGAINST ESTIMATE ' + result.quotationNumber : 'PURCHASE ORDER MATCH REVIEW',
          ok, ok ? 'QuickBooks Estimate party, date, reference and total amount match. ' + result.reason : (result.reason || 'The QuickBooks Estimate candidate needs review; no accounting action is enabled.'),
          result.quotationNumber || '', 'po');
        return;
      }
      if (!latestQuotation) {
        render('WAITING FOR QUOTATION MATCH', false, 'Waiting for the company-wide QuickBooks search to verify party identity, reference and total amount. Date is informational.', '', 'po');
        return;
      }
      const result = comparePoToQuotation(latestPurchaseOrder, latestQuotation);
      const number = quoteNumber(latestQuotation) || '—';
      const ok = result.ok && universalMatchIsAuthoritative('Estimate', number);
      render(ok ? 'PO MATCHED AGAINST QUOTATION ' + number : 'NO CONFIRMED QUOTATION MATCH',
        ok, result.ok ? 'Quotation reference, party, date and total amount checked · ' + result.reason : result.reason,
        number, 'po');
      return;
    }
    if (latestQuotation) {
      render('QUOTATION SAVED FOR MATCHING', false, 'Upload the related Purchase Order to check its party, date, quotation reference and total amount.', '', 'quotation');
      return;
    }
    host.hidden = true;
  }

  document.addEventListener('conficel:document-cleared', () => {
    latestQuotation = null; latestPurchaseOrder = null; latestInvoice = null;
    latestOtherDocument = null; quickBooksUniversalMatch = null;
    quickBooksReadyForPo = ''; quickBooksPoMatch = null; quickBooksPoSuggestions = null; quickBooksQuotationMatch = null; transferState = 'idle'; host.replaceChildren(); host.hidden = true;
  });

  document.addEventListener('conficel:document-extracted', event => {
    const doc = event.detail?.document;
    const type = String(event.detail?.documentType || '').toLowerCase();
    if (!doc) return;
    const isQuotation = type.includes('quotation');
    const isPurchaseOrder = type.includes('purchase-order') || type === 'po';
    const isInvoice = type === 'invoice' || type.includes('tax-invoice');
    latestOtherDocument = (isQuotation || isPurchaseOrder || isInvoice) ? null : doc;
    quickBooksUniversalMatch = null;
    if (isQuotation) {
      latestQuotation = doc;
      latestPurchaseOrder = null;
      latestInvoice = null;
    } else if (isPurchaseOrder) {
      latestPurchaseOrder = doc;
      latestInvoice = null;
    } else if (isInvoice) {
      latestInvoice = doc;
    } else {
      latestQuotation = null;
      latestPurchaseOrder = null;
      latestInvoice = null;
    }
    transferState = 'idle';
    quickBooksReadyForPo = '';
    quickBooksPoMatch = null;
    quickBooksPoSuggestions = null;
    quickBooksQuotationMatch = null;
    refresh();
  });

  document.addEventListener('conficel:quickbooks-four-field-match', event => {
    quickBooksUniversalMatch = event.detail || null;
    refresh();
  });

  document.addEventListener('conficel:quickbooks-quotation-match', event => {
    quickBooksQuotationMatch = event.detail || null;
    refresh();
  });

  document.addEventListener('conficel:quickbooks-po-suggestions', event => {
    quickBooksPoSuggestions = event.detail || null;
    refresh();
  });

  document.addEventListener('conficel:quickbooks-po-match', event => {
    quickBooksPoMatch = event.detail || null;
    refresh();
  });

  document.addEventListener('conficel:quickbooks-transfer-ready', event => {
    quickBooksReadyForPo = normalize(event.detail?.poNumber);
    refresh();
  });
  document.addEventListener('conficel:quickbooks-transfer-started', () => { transferState='processing'; refresh(); });
  document.addEventListener('conficel:quickbooks-transfer-complete', () => { transferState='success'; refresh(); });
  document.addEventListener('conficel:quickbooks-transfer-failed', () => { transferState='error'; refresh(); });
  document.addEventListener('conficel:quickbooks-transfer-not-ready', () => {
    quickBooksReadyForPo = '';
    refresh();
  });
})();