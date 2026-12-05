(() => {
  const openButtons = document.querySelectorAll('#open-transfer-settings, #open-transfer-settings-review');
  const modal = document.getElementById('transfer-settings-modal');
  const form = document.getElementById('transfer-settings-form');
  const message = document.getElementById('transfer-settings-message');
  const saveButton = document.getElementById('transfer-settings-save');
  if (!openButtons.length || !modal || !form || !window.conficelSupabase) return;

  const defaults = {
    transfer_mode: 'manual',
    accounting_platform: 'quickbooks',
    require_po_match: true,
    duplicate_check: true,
    validate_line_items: true,
    require_approved_supplier: false
  };

  function setMessage(text, error = false) {
    message.textContent = text;
    message.dataset.state = error ? 'error' : 'success';
  }

  function applyPreferences(value = {}) {
    const data = {...defaults, ...value};
    form.elements.transfer_mode.value = data.transfer_mode === 'approval' ? 'approval' : 'manual';
    form.elements.accounting_platform.value = data.accounting_platform === 'xero' ? 'xero' : 'quickbooks';
    form.elements.require_po_match.checked = data.require_po_match !== false;
    form.elements.duplicate_check.checked = data.duplicate_check !== false;
    form.elements.validate_line_items.checked = data.validate_line_items !== false;
    form.elements.require_approved_supplier.checked = data.require_approved_supplier === true;
  }

  async function loadPreferences() {
    const {data: sessionData, error: sessionError} = await window.conficelSupabase.auth.getSession();
    if (sessionError) throw sessionError;
    if (!sessionData.session?.user?.id) throw new Error('Please sign in to manage your transfer preferences.');
    const {data, error} = await window.conficelSupabase
      .from('accounting_transfer_preferences')
      .select('transfer_mode,accounting_platform,require_po_match,duplicate_check,validate_line_items,require_approved_supplier')
      .eq('user_id', sessionData.session.user.id)
      .maybeSingle();
    if (error) throw error;
    applyPreferences(data || defaults);
  }

  openButtons.forEach(openButton => openButton.addEventListener('click', async () => {
    modal.hidden = false;
    document.body.classList.add('transfer-settings-open');
    saveButton.disabled = true;
    setMessage('Loading your saved preferences…');
    try {
      await loadPreferences();
      setMessage('These preferences belong to your ConfiCel account.');
    } catch (error) {
      setMessage(error.message || 'Could not load preferences. Apply the database migration and try again.', true);
    } finally {
      saveButton.disabled = false;
    }
  }));

  modal.querySelectorAll('[data-transfer-close]').forEach(button => button.addEventListener('click', () => {
    modal.hidden = true;
    document.body.classList.remove('transfer-settings-open');
  }));

  form.addEventListener('submit', async event => {
    event.preventDefault();
    saveButton.disabled = true;
    saveButton.textContent = 'Saving…';
    try {
      const {data: sessionData, error: sessionError} = await window.conficelSupabase.auth.getSession();
      if (sessionError) throw sessionError;
      const userId = sessionData.session?.user?.id;
      if (!userId) throw new Error('Please sign in again.');
      const payload = {
        user_id: userId,
        transfer_mode: form.elements.transfer_mode.value,
        accounting_platform: form.elements.accounting_platform.value,
        require_po_match: form.elements.require_po_match.checked,
        duplicate_check: form.elements.duplicate_check.checked,
        validate_line_items: form.elements.validate_line_items.checked,
        require_approved_supplier: form.elements.require_approved_supplier.checked,
        updated_at: new Date().toISOString()
      };
      const {error} = await window.conficelSupabase
        .from('accounting_transfer_preferences')
        .upsert(payload, {onConflict:'user_id'});
      if (error) throw error;
      setMessage('Preferences saved for this ConfiCel account.');
    } catch (error) {
      setMessage(error.message || 'Could not save preferences.', true);
    } finally {
      saveButton.disabled = false;
      saveButton.textContent = 'Save preferences';
    }
  });

  window.conficelSupabase.auth.onAuthStateChange(() => {
    applyPreferences(defaults);
  });
})();