(() => {
  const openBtn = document.getElementById('auth-open-button');
  const modal = document.getElementById('auth-modal');
  if (!openBtn || !modal) return;
  const form = document.getElementById('auth-form');
  const nameWrap = document.getElementById('auth-name-wrap');
  const nameInput = document.getElementById('auth-name');
  const emailInput = document.getElementById('auth-email');
  const passwordInput = document.getElementById('auth-password');
  const submitBtn = document.getElementById('auth-submit');
  const forgotBtn = document.getElementById('auth-forgot');
  const message = document.getElementById('auth-message');
  const userPanel = document.getElementById('auth-user');
  const verifyPanel = document.getElementById('auth-verify');
  const verifyEmailLabel = document.getElementById('auth-verify-email');
  const verifyMessage = document.getElementById('auth-verify-message');
  const resendVerifyBtn = document.getElementById('auth-resend-verify');
  const otpInput = document.getElementById('auth-otp');
  const verifyOtpBtn = document.getElementById('auth-verify-otp');
  const backToLoginBtn = document.getElementById('auth-back-to-login');
  const verificationStatus = document.getElementById('auth-verification-status');
  const resendBtn = document.getElementById('auth-resend');
  const signoutBtn = document.getElementById('auth-signout');
  const profileName = document.getElementById('auth-profile-name');
  const profileEmail = document.getElementById('auth-profile-email');
  const profileCreated = document.getElementById('auth-profile-created');
  const editProfileBtn = document.getElementById('auth-edit-profile');
  const editProfileModal = document.getElementById('auth-edit-modal');
  const editProfileForm = document.getElementById('auth-edit-form');
  const editNameInput = document.getElementById('auth-edit-name');
  const editEmailInput = document.getElementById('auth-edit-email');
  const editPasswordInput = document.getElementById('auth-edit-password');
  const editSaveBtn = document.getElementById('auth-edit-save');
  const editMessage = document.getElementById('auth-edit-message');
  let mode = window.location.hash.includes('type=recovery') ? 'recovery' : 'signup';
  let supabaseClient = null;
  let pendingVerificationEmail = '';
  function getConficelRegion() {
    const path = window.location.pathname.toLowerCase();
    if (path === '/in' || path.startsWith('/in/')) return 'India';
    if (path === '/us' || path.startsWith('/us/')) return 'United States';
    if (path === '/ae' || path.startsWith('/ae/')) return 'United Arab Emirates';
    if (path === '/eu' || path.startsWith('/eu/')) return 'Europe';
    return '';
  }
  async function ensureUserRegion(user) {
    const region = getConficelRegion();
    if (!region || !user || user.user_metadata?.region) return;
    const { error } = await supabaseClient.auth.updateUser({
      data: { ...user.user_metadata, region }
    });
    if (error) console.warn('[ConfiCel account] Could not save regional information:', error.message);
  }
  function addPasswordVisibilityToggle(input) {
    if (!input || input.dataset.visibilityToggle === 'ready') return;
    input.dataset.visibilityToggle = 'ready';
    const wrapper = document.createElement('span');
    wrapper.className = 'auth-password-wrap';
    input.parentNode.insertBefore(wrapper, input);
    wrapper.appendChild(input);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'auth-password-toggle';
    toggle.setAttribute('aria-label', 'Show password');
    toggle.setAttribute('aria-pressed', 'false');
    toggle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"></path><circle cx="12" cy="12" r="3"></circle></svg>';
    toggle.addEventListener('click', () => {
      const showing = input.type === 'password';
      input.type = showing ? 'text' : 'password';
      toggle.setAttribute('aria-label', showing ? 'Hide password' : 'Show password');
      toggle.setAttribute('aria-pressed', String(showing));
      toggle.innerHTML = showing
        ? '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8"></path><path d="M9.9 5.2A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a16 16 0 0 1-3.1 3.9M6.2 6.2C3.5 8 2 12 2 12s3.6 7 10 7c1.2 0 2.3-.2 3.3-.6"></path></svg>'
        : '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"></path><circle cx="12" cy="12" r="3"></circle></svg>';
    });
    wrapper.appendChild(toggle);
  }
  addPasswordVisibilityToggle(passwordInput);
  addPasswordVisibilityToggle(editPasswordInput);
  function say(text, kind='') { message.textContent = text; message.className = 'auth-message' + (kind ? ' ' + kind : ''); }
  function setMode(next) {
    mode = next;
    if (verifyPanel) verifyPanel.hidden = true;
    document.querySelectorAll('[data-auth-mode]').forEach(b => b.classList.toggle('active', b.dataset.authMode === mode));
    nameWrap.hidden = mode !== 'signup';
    nameInput.required = mode === 'signup';
    passwordInput.autocomplete = (mode === 'signup' || mode === 'recovery') ? 'new-password' : 'current-password';
    passwordInput.placeholder = mode === 'recovery' ? 'Enter your new password' : 'At least 8 characters';
    submitBtn.textContent = mode === 'signup' ? 'Create account' : (mode === 'recovery' ? 'Update password' : 'Sign in');
    forgotBtn.hidden = mode !== 'signin';
    say('');
  }
  function showModal() { modal.hidden = false; document.body.style.overflow = 'hidden'; emailInput.focus(); }
  function hideModal() { modal.hidden = true; document.body.style.overflow = ''; }
  function showVerification(email, messageText='') {
    pendingVerificationEmail = (email || '').trim().toLowerCase();
    verifyEmailLabel.textContent = pendingVerificationEmail;
    verifyMessage.textContent = messageText || 'Enter the 6-digit code sent by email to verify your address.';
    verifyMessage.className = 'auth-message success';
    form.hidden = true; userPanel.hidden = true; verifyPanel.hidden = false;
    forgotBtn.hidden = true;
  }
  function updateSession(session) {
    if (!session) {
      openBtn.textContent = 'Sign in / Create account';
      userPanel.hidden = true;
      if (!verifyPanel || verifyPanel.hidden) form.hidden = false;
      forgotBtn.hidden = mode !== 'signin';
      return;
    }
    openBtn.textContent = session.user.user_metadata?.full_name || session.user.user_metadata?.name || 'My account';
    userPanel.hidden = true; form.hidden = true; verifyPanel.hidden = true; forgotBtn.hidden = true;
    const displayName = session.user.user_metadata?.full_name || session.user.user_metadata?.name || '';
    const email = session.user.email || '';
    openBtn.textContent = displayName || 'My account';
    profileName.textContent = displayName || 'Name not set';
    profileEmail.textContent = email || '—';
    profileCreated.textContent = session.user.created_at ? new Date(session.user.created_at).toLocaleDateString(undefined, {day:'numeric', month:'short', year:'numeric'}) : '—';
    const verified = !!session.user.email_confirmed_at;
    verificationStatus.textContent = verified ? 'Verified' : 'Pending';
    resendBtn.hidden = verified;
  }
  async function notifyAdminAfterVerification(session) {
    const accessToken = session?.access_token;
    if (!accessToken) {
      console.warn('[ConfiCel admin email] No access token was available after verification.');
      return;
    }
    try {
      const response = await fetch('/api/admin/customer-verified', {
        method:'POST',
        headers:{authorization:'Bearer '+accessToken}
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.notification_sent !== true) {
        console.error('[ConfiCel admin email] Notification was not confirmed as sent.', {
          http_status: response.status,
          notification_sent: result.notification_sent ?? null,
          error: result.error || null
        });
        return;
      }
      console.info('[ConfiCel admin email] New-customer notification accepted by SMTP.', {
        http_status: response.status,
        notification_sent: true
      });
    } catch (error) {
      console.error('[ConfiCel admin email] Notification request failed.', {
        message: String(error?.message || 'Network error')
      });
    }
  }
  openBtn.addEventListener('click', async () => {
    if (!supabaseClient) { showModal(); say('Authentication is not configured yet. Check the Supabase project settings and reload.', 'error'); return; }
    const {data} = await supabaseClient.auth.getSession();
    updateSession(data.session);
    if (data.session) {
      userPanel.hidden = !userPanel.hidden;
    } else {
      showModal();
    }
  });
  document.addEventListener('click', e => {
    if (!e.target.closest('.auth-account-wrap')) userPanel.hidden = true;
  });
  modal.querySelectorAll('[data-auth-close]').forEach(el => el.addEventListener('click', hideModal));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !modal.hidden) hideModal(); });
  document.querySelectorAll('[data-auth-mode]').forEach(b => b.addEventListener('click', () => { form.hidden = false; userPanel.hidden = true; setMode(b.dataset.authMode); }));
  if (!window.supabase || !window.CONFICEL_SUPABASE_URL || !window.CONFICEL_SUPABASE_PUBLISHABLE_KEY) {
    openBtn.addEventListener('click', () => say('Supabase client library or public configuration did not load. Refresh the page and try again.', 'error'));
    return;
  }
  supabaseClient = window.supabase.createClient(window.CONFICEL_SUPABASE_URL, window.CONFICEL_SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });
  window.conficelSupabase = supabaseClient;
  let deviceRegistrationPromise = null;
  let deviceRegistrationUserId = '';
  async function ensureTrialDeviceRegistered(session) {
    if (!session?.user?.id || !session.access_token) return;
    const userId = session.user.id;
    if (deviceRegistrationUserId === userId && deviceRegistrationPromise) return deviceRegistrationPromise;
    deviceRegistrationUserId = userId;
    deviceRegistrationPromise = (async () => {
      let deviceId = localStorage.getItem('conficel_trial_device_id');
      if (!deviceId) {
        deviceId = crypto.randomUUID();
        localStorage.setItem('conficel_trial_device_id', deviceId);
      }
      const postRegistration = async turnstileToken => {
        const response = await fetch('/api/register-device', {
          method:'POST',
          headers:{'content-type':'application/json',authorization:'Bearer '+session.access_token},
          body:JSON.stringify({device_id:deviceId,turnstile_token:turnstileToken || ''})
        });
        const result = await response.json().catch(()=>({}));
        return {response,result};
      };
      let {response,result} = await postRegistration('');
      if (result.requires_turnstile) {
        say('Securing this device…');
        if (!window.turnstile) {
          await new Promise((resolve,reject) => {
            const existing = document.querySelector('script[data-conficel-turnstile]');
            if (existing) {
              existing.addEventListener('load',resolve,{once:true});
              existing.addEventListener('error',reject,{once:true});
              return;
            }
            const script = document.createElement('script');
            script.dataset.conficelTurnstile = 'true';
            script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
            script.async = true;
            script.defer = true;
            script.onload = resolve;
            script.onerror = () => reject(new Error('Cloudflare device verification could not load. Please refresh and sign in again.'));
            document.head.appendChild(script);
          });
        }
        const target = document.createElement('div');
        target.style.cssText = 'position:fixed;left:-10000px;top:-10000px;width:1px;height:1px;overflow:hidden';
        document.body.appendChild(target);
        const challengeToken = await new Promise((resolve,reject) => {
          try {
            const widgetId = window.turnstile.render(target, {
              sitekey:'0x4AAAAAAGLxcC686YkM2pUS',
              size:'invisible',
              callback:resolve,
              'error-callback':() => reject(new Error('Cloudflare device verification failed. Please try again.')),
              'expired-callback':() => reject(new Error('Cloudflare device verification expired. Please sign in again.'))
            });
            window.turnstile.execute(widgetId);
          } catch (error) { reject(error); }
        });
        target.remove();
        ({response,result} = await postRegistration(challengeToken));
      }
      if (!response.ok || !result.allowed) throw new Error(result.message || 'This device could not be registered for the free trial.');
      say('Device security check complete.', 'success');
      return result;
    })().catch(error => {
      deviceRegistrationPromise = null;
      deviceRegistrationUserId = '';
      console.warn('[ConfiCel device registration]', error);
      say('Signed in, but device security verification could not complete. Free trial extraction may be unavailable until you sign in again.', 'error');
      throw error;
    });
    return deviceRegistrationPromise;
  }
  supabaseClient.auth.getSession().then(({data}) => { updateSession(data.session); if (data.session) ensureTrialDeviceRegistered(data.session).catch(() => {}); });
  supabaseClient.auth.onAuthStateChange((event, session) => { updateSession(session); if (session && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION')) ensureTrialDeviceRegistered(session).catch(() => {}); });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    submitBtn.disabled = true; say(mode === 'signup' ? 'Creating your account…' : 'Signing you in…');
    const email = emailInput.value.trim();
    const password = passwordInput.value;
    try {
      if (mode === 'recovery') {
        const {error} = await supabaseClient.auth.updateUser({password});
        if (error) throw error;
        history.replaceState(null, '', window.location.pathname);
        setMode('signin');
        say('Password updated. You can now sign in with your new password.', 'success');
      } else if (mode === 'signup') {
        const {data, error} = await supabaseClient.auth.signUp({
          email, password,
          options: { data: { full_name: nameInput.value.trim(), region: getConficelRegion() || null } }
        });
        if (error) throw error;
        if (data.session && data.user?.email_confirmed_at) {
          say('Account created successfully.', 'success');
          updateSession(data.session);
          await notifyAdminAfterVerification(data.session);
        } else {
          if (data.session) await supabaseClient.auth.signOut();
          showVerification(email, 'Enter the 6-digit code sent by email to verify your address.');
        }
      } else {
        const {data, error} = await supabaseClient.auth.signInWithPassword({email, password});
        if (error) throw error;
        await ensureUserRegion(data.user);
        if (!data.user.email_confirmed_at) {
          await supabaseClient.auth.signOut();
          showVerification(email, 'Enter the 6-digit code sent by email to verify your address.');
        } else {
          say('Signed in successfully.', 'success');
          updateSession(data.session);
          await ensureTrialDeviceRegistered(data.session);
        }
      }
    } catch (err) {
      if (mode === 'signin' && (err.code === 'email_not_confirmed' || /email not confirmed/i.test(err.message || ''))) {
        showVerification(email, 'Enter the 6-digit code sent by email to verify your address.');
      } else {
        say(err.message || 'Authentication failed. Please try again.', 'error');
      }
    }
    finally { submitBtn.disabled = false; }
  });
  forgotBtn.addEventListener('click', async () => {
    const email = emailInput.value.trim();
    if (!email) { say('Enter your email address first, then select Forgot password.', 'error'); emailInput.focus(); return; }
    forgotBtn.disabled = true;
    try {
      const {error} = await supabaseClient.auth.resetPasswordForEmail(email, {redirectTo: window.location.origin + window.location.pathname});
      if (error) throw error;
      say('If an account exists for that address, a password-reset email will be sent.', 'success');
    } catch (err) { say(err.message || 'Could not request a password reset.', 'error'); }
    finally { forgotBtn.disabled = false; }
  });
  verifyOtpBtn?.addEventListener('click', async () => {
    const token = (otpInput?.value || '').replace(/\\D/g, '').slice(0, 6);
    if (!pendingVerificationEmail || token.length !== 6) {
      verifyMessage.textContent = 'Enter the 6-digit code from your email.';
      verifyMessage.className = 'auth-message error';
      return;
    }
    verifyOtpBtn.disabled = true;
    verifyMessage.textContent = 'Verifying code…';
    try {
      const {data, error} = await supabaseClient.auth.verifyOtp({
        email: pendingVerificationEmail, token, type: 'signup'
      });
      if (error) throw error;
      verifyPanel.hidden = true;
      form.hidden = true;
      say('Email verified. Your account is ready.', 'success');
      updateSession(data.session);
      await notifyAdminAfterVerification(data.session);
    } catch (err) {
      verifyMessage.textContent = err.message || 'The code could not be verified. Request a new code and try again.';
      verifyMessage.className = 'auth-message error';
    } finally { verifyOtpBtn.disabled = false; }
  });
  backToLoginBtn?.addEventListener('click', () => {
    verifyPanel.hidden = true; form.hidden = false; userPanel.hidden = true; setMode('signin');
    if (pendingVerificationEmail) emailInput.value = pendingVerificationEmail;
  });
  resendBtn.addEventListener('click', async () => {
    const email = profileEmail.textContent.trim();
    if (!email || email === 'Signed in') return;
    const {error} = await supabaseClient.auth.resend({type:'signup', email});
    say(error ? error.message : 'A new 6-digit verification code has been sent. Check your inbox.', error ? 'error' : 'success');
  });
  function closeEditProfile() {
    if (editProfileModal) editProfileModal.hidden = true;
    document.body.style.overflow = '';
  }
  editProfileBtn?.addEventListener('click', async () => {
    const {data:{user}, error} = await supabaseClient.auth.getUser();
    if (error || !user) {
      editMessage.textContent = error?.message || 'Please sign in again to edit your profile.';
      editMessage.className = 'auth-message error';
      return;
    }
    editNameInput.value = user.user_metadata?.full_name || user.user_metadata?.name || '';
    editEmailInput.value = user.email || '';
    editPasswordInput.value = '';
    editMessage.textContent = '';
    editMessage.className = 'auth-message';
    editProfileModal.hidden = false;
    document.body.style.overflow = 'hidden';
    editNameInput.focus();
  });
  editProfileModal?.querySelectorAll('[data-edit-profile-close]').forEach(el => el.addEventListener('click', closeEditProfile));
  editProfileForm?.addEventListener('submit', async e => {
    e.preventDefault();
    const fullName = editNameInput.value.trim();
    const nextEmail = editEmailInput.value.trim().toLowerCase();
    const newPassword = editPasswordInput.value;
    if (!fullName || !nextEmail) {
      editMessage.textContent = 'Please enter your name and email address.';
      editMessage.className = 'auth-message error';
      return;
    }
    if (newPassword && newPassword.length < 8) {
      editMessage.textContent = 'Password must contain at least 8 characters.';
      editMessage.className = 'auth-message error';
      return;
    }
    editSaveBtn.disabled = true;
    editMessage.textContent = 'Saving changes…';
    editMessage.className = 'auth-message';
    try {
      const {data:{user:currentUser}, error:getError} = await supabaseClient.auth.getUser();
      if (getError) throw getError;
      const changes = {data:{...currentUser.user_metadata, full_name:fullName}};
      const emailChanged = nextEmail !== (currentUser.email || '').toLowerCase();
      if (emailChanged) changes.email = nextEmail;
      if (newPassword) changes.password = newPassword;
      const {data, error} = await supabaseClient.auth.updateUser(changes);
      if (error) throw error;
      profileName.textContent = fullName;
      openBtn.textContent = fullName;
      if (emailChanged) {
        editMessage.textContent = 'Name saved. Check your new email address and confirm the change before it becomes your login email.';
      } else {
        profileEmail.textContent = data.user.email || currentUser.email || '';
        editMessage.textContent = newPassword ? 'Profile and password updated successfully.' : 'Profile updated successfully.';
      }
      editMessage.className = 'auth-message success';
      editPasswordInput.value = '';
    } catch (err) {
      editMessage.textContent = err.message || 'Could not update your profile.';
      editMessage.className = 'auth-message error';
    } finally { editSaveBtn.disabled = false; }
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && editProfileModal && !editProfileModal.hidden) closeEditProfile(); });
  signoutBtn.addEventListener('click', async () => {
    const {error} = await supabaseClient.auth.signOut();
    if (error) say(error.message, 'error'); else { updateSession(null); form.hidden = false; setMode('signin'); say('You are signed out.', 'success'); }
  });
  if (mode === 'recovery') { showModal(); setMode('recovery'); say('Enter a new password to finish resetting your account.', 'success'); }
})();
