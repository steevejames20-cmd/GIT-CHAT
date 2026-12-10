(function () {
  'use strict';

  const api = window.GitApi;
  const PSEUDO_PATTERN = /^[A-Za-z0-9_-]{3,20}$/;

  const authView = document.getElementById('auth-view');
  const chatView = document.getElementById('chat-view');
  const welcome = document.getElementById('welcome');
  const tabLogin = document.getElementById('tab-login');
  const tabRegister = document.getElementById('tab-register');
  const loginForm = document.getElementById('login-form');
  const registerForm = document.getElementById('register-form');
  const loginError = document.getElementById('login-error');
  const registerError = document.getElementById('register-error');
  const logoutButton = document.getElementById('logout-button');
  const accountButton = document.getElementById('account-button');
  const accountDialog = document.getElementById('account-dialog');
  const accountClose = document.getElementById('account-close');
  const accountName = document.getElementById('account-name');
  const deleteForm = document.getElementById('delete-form');
  const deleteError = document.getElementById('delete-error');

  function setMode(mode) {
    const isLogin = mode === 'login';
    loginForm.hidden = !isLogin;
    registerForm.hidden = isLogin;
    tabLogin.classList.toggle('active', isLogin);
    tabRegister.classList.toggle('active', !isLogin);
    tabLogin.setAttribute('aria-selected', String(isLogin));
    tabRegister.setAttribute('aria-selected', String(!isLogin));
    loginError.textContent = '';
    registerError.textContent = '';
  }

  function showChat(user) {
    welcome.textContent = user.pseudo;
    accountName.textContent = user.pseudo;
    authView.hidden = true;
    chatView.hidden = false;
    document.body.classList.add('chat-mode');
    window.GitChat.start(user, {
      onSessionLost: function () {
        showAuth('Session expirée. Reconnectez-vous.');
      }
    });
  }

  function showAuth(notice) {
    window.GitChat.stop();
    closeAccountDialog();
    loginForm.reset();
    registerForm.reset();
    chatView.hidden = true;
    authView.hidden = false;
    document.body.classList.remove('chat-mode');
    setMode('login');
    loginError.textContent = notice || '';
  }

  function closeAccountDialog() {
    if (accountDialog.open) {
      accountDialog.close();
    }
    deleteForm.reset();
    deleteError.textContent = '';
  }

  function setBusy(form, busy) {
    form.querySelector('button[type="submit"]').disabled = busy;
  }

  tabLogin.addEventListener('click', function () {
    setMode('login');
  });

  tabRegister.addEventListener('click', function () {
    setMode('register');
  });

  loginForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    loginError.textContent = '';
    const pseudo = document.getElementById('login-pseudo').value.trim();
    const password = document.getElementById('login-password').value;
    if (!pseudo || !password) {
      loginError.textContent = 'Pseudo et mot de passe requis.';
      return;
    }
    setBusy(loginForm, true);
    try {
      const result = await api.request('POST', '/api/auth/login', { pseudo: pseudo, password: password });
      if (result.ok) {
        loginForm.reset();
        showChat(result.data.user);
      } else {
        loginError.textContent = api.errorText(result);
      }
    } catch (err) {
      loginError.textContent = 'Serveur injoignable.';
    } finally {
      setBusy(loginForm, false);
    }
  });

  registerForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    registerError.textContent = '';
    const pseudo = document.getElementById('register-pseudo').value.trim();
    const password = document.getElementById('register-password').value;
    const confirm = document.getElementById('register-confirm').value;
    if (!PSEUDO_PATTERN.test(pseudo)) {
      registerError.textContent = 'Pseudo invalide : 3 à 20 caractères (lettres, chiffres, _ et -).';
      return;
    }
    if (password.length < 8) {
      registerError.textContent = 'Le mot de passe doit contenir au moins 8 caractères.';
      return;
    }
    if (password !== confirm) {
      registerError.textContent = 'Les mots de passe ne correspondent pas.';
      return;
    }
    setBusy(registerForm, true);
    try {
      const result = await api.request('POST', '/api/auth/register', { pseudo: pseudo, password: password });
      if (result.ok) {
        registerForm.reset();
        showChat(result.data.user);
      } else {
        registerError.textContent = api.errorText(result);
      }
    } catch (err) {
      registerError.textContent = 'Serveur injoignable.';
    } finally {
      setBusy(registerForm, false);
    }
  });

  logoutButton.addEventListener('click', async function () {
    logoutButton.disabled = true;
    try {
      await api.request('POST', '/api/auth/logout');
    } catch (err) {
      logoutButton.disabled = false;
      return;
    }
    logoutButton.disabled = false;
    showAuth();
  });

  accountButton.addEventListener('click', function () {
    deleteError.textContent = '';
    accountDialog.showModal();
  });

  accountClose.addEventListener('click', closeAccountDialog);

  deleteForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    deleteError.textContent = '';
    const password = document.getElementById('delete-password').value;
    if (!password) {
      deleteError.textContent = 'Saisissez votre mot de passe pour confirmer.';
      return;
    }
    if (!window.confirm('Supprimer définitivement votre compte et toutes vos données ?')) {
      return;
    }
    setBusy(deleteForm, true);
    try {
      const result = await api.request('DELETE', '/api/auth/account', { password: password });
      if (result.ok) {
        showAuth('Votre compte a été supprimé.');
      } else {
        deleteError.textContent = api.errorText(result);
      }
    } catch (err) {
      deleteError.textContent = 'Serveur injoignable.';
    } finally {
      setBusy(deleteForm, false);
    }
  });

  async function init() {
    try {
      const result = await api.request('GET', '/api/auth/me');
      if (result.ok && result.data && result.data.user) {
        showChat(result.data.user);
        return;
      }
    } catch (err) {
      authView.hidden = false;
      return;
    }
    showAuth();
  }

  init();
})();
