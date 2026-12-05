(() => {
  const button = document.getElementById('quickbooks-connect-button');
  const status = document.getElementById('quickbooks-connection-status');
  if (!button || !status || !window.conficelSupabase) return;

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
        setStatus('Connected to QuickBooks Online · Sandbox company ' + (connection?.realm_id || ''));
        button.textContent = 'QuickBooks connected';
        button.disabled = true;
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