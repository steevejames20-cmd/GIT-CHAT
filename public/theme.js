(function () {
  'use strict';

  const KEY = 'git-chat-theme';
  const root = document.documentElement;

  function stored() {
    try {
      const value = window.localStorage.getItem(KEY);
      return value === 'light' || value === 'dark' ? value : null;
    } catch (err) {
      return null;
    }
  }

  function preferred() {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function apply(theme) {
    root.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#14161B' : '#F2F4F8');
    }
  }

  function toggle() {
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    apply(next);
    try {
      window.localStorage.setItem(KEY, next);
    } catch (err) {
      return;
    }
  }

  apply(stored() || preferred());

  document.addEventListener('click', function (event) {
    if (event.target instanceof Element && event.target.closest('[data-theme-toggle]')) {
      toggle();
    }
  });
})();
