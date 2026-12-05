(() => {
  // Standalone accounting-card actions: deliberately independent of Supabase
  // and the QuickBooks connection module so the workspace cards always respond.
  const showFeedback = (message) => {
    const feedback = document.getElementById('accounting-card-feedback');
    if (feedback) {
      feedback.textContent = message;
      feedback.hidden = false;
    }
  };

  document.addEventListener('click', (event) => {
    const quickBooksCard = event.target.closest('#quickbooks-workspace-open');
    if (quickBooksCard) {
      event.preventDefault();
      const accountButton = document.getElementById('auth-open-button');
      if (accountButton) {
        accountButton.click();
        showFeedback('Account menu opened. Choose Connect QuickBooks to continue.');
      } else {
        showFeedback('The account menu could not be found. Please refresh the page and try again.');
      }
      return;
    }

    const xeroCard = event.target.closest('#xero-workspace-open');
    if (xeroCard) {
      event.preventDefault();
      showFeedback('Xero integration is planned but is not connected yet. QuickBooks Online is the first supported accounting integration.');
    }
  });
})();
