(() => {
  const button = document.getElementById('quickbooks-connect-button');
  const status = document.getElementById('quickbooks-connection-status');
  if (!button || !status || !window.conficelSupabase) return;

  let companyButton = null;
  let vendorsButton = null;
  let vendorsPanel = null;
  let vendorRecords = [];

  const setStatus = (message, isError=false) => {
    status.textContent = message;
    status.classList.toggle('error', isError);
  };

  async function getSession() {
    const {data, error} = await window.conficelSupabase.auth.getSession();
    if (error) throw error;
    if (!data.session?.access_token) throw new Error('Please sign in to ConfiCel first.');
    return data.session;
  }

  async function refreshStatus() {
    try {
      const session = await getSession();
      const response = await fetch('/api/quickbooks/status', {
        headers:{authorization:'Bearer '+session.access_token},
        cache:'no-store'
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Could not check QuickBooks status.');
      if (result.connected) {
        const connection = result.connections?.[0];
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
      } else {
        setStatus('Not connected. Connect your QuickBooks Online sandbox to continue.');
        button.textContent = 'Connect QuickBooks';
        button.disabled = false;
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

  async function loadVendors(realmId) {
    if (!realmId || !vendorsButton) return;
    vendorsButton.disabled = true;
    vendorsButton.textContent = 'Loading suppliers…';
    setStatus('Reading supplier records from your QuickBooks sandbox…');
    try {
      const session = await getSession();
      const requestVendors = () => fetch('/api/quickbooks/vendors?realm_id=' + encodeURIComponent(realmId) + '&start=1', {
        headers:{authorization:'Bearer '+session.access_token},
        cache:'no-store'
      });
      let response = await requestVendors();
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
        response = await requestVendors();
        result = await response.json().catch(() => ({}));
      }
      if (!response.ok || !Array.isArray(result.vendors)) throw new Error(result.error || 'Could not retrieve supplier records.');
      vendorRecords = result.vendors;
      renderVendors(result);
      setStatus('QuickBooks supplier query successful: ' + result.count + ' supplier(s) retrieved on this page.');
      vendorsButton.textContent = result.has_more ? 'Refresh first 100 suppliers' : 'Refresh supplier records';
    } catch (error) {
      setStatus(error.message || 'Supplier lookup failed.', true);
      vendorsButton.textContent = 'Retry supplier lookup';
    } finally {
      vendorsButton.disabled = false;
    }
  }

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
    if (session?.access_token) refreshStatus();
    else {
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