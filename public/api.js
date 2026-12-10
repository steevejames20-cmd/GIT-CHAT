(function () {
  'use strict';

  async function request(method, url, body) {
    const options = { method: method, credentials: 'same-origin', headers: {} };
    if (method !== 'GET') {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body || {});
    }
    const response = await fetch(url, options);
    let data = null;
    if (response.status !== 204) {
      try {
        data = await response.json();
      } catch (err) {
        data = null;
      }
    }
    return { ok: response.ok, status: response.status, data: data };
  }

  function errorText(result) {
    if (result.data && typeof result.data.error === 'string') {
      return result.data.error;
    }
    return 'Une erreur est survenue. Réessayez.';
  }

  window.GitApi = { request: request, errorText: errorText };
})();
