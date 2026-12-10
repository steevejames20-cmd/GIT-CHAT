(function () {
  'use strict';

  const api = window.localChat;

  const el = {
    notice: document.getElementById('notice'),
    toggle: document.getElementById('host-toggle'),
    details: document.getElementById('host-details'),
    open: document.getElementById('host-open'),
    addresses: document.getElementById('host-addresses'),
    qr: document.getElementById('host-qr'),
    url: document.getElementById('host-url'),
    fingerprint: document.getElementById('host-fingerprint'),
    empty: document.getElementById('hosts-empty'),
    list: document.getElementById('host-list'),
    form: document.getElementById('manual-form'),
    manual: document.getElementById('manual-address')
  };

  let selectedAddress = '';
  let renderedAddresses = '';

  function showNotice(message) {
    el.notice.textContent = message || '';
    el.notice.hidden = !message;
  }

  function clearChildren(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  async function showQr(address) {
    selectedAddress = address;
    const result = await api.getQr(address);
    if (result.error) {
      showNotice(result.error);
      return;
    }
    el.qr.src = result.image;
    el.qr.hidden = false;
    el.url.textContent = result.url;
    highlightAddress();
  }

  function highlightAddress() {
    for (const button of el.addresses.querySelectorAll('button')) {
      button.classList.toggle('active', button.dataset.address === selectedAddress);
    }
  }

  function renderAddresses(addresses) {
    const signature = JSON.stringify(addresses);
    if (signature === renderedAddresses) {
      return;
    }
    renderedAddresses = signature;
    clearChildren(el.addresses);
    for (const entry of addresses) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary address';
      button.dataset.address = entry.address;
      button.textContent = entry.address + '  (' + entry.name + ')';
      button.addEventListener('click', function () {
        showQr(entry.address);
      });
      item.append(button);
      el.addresses.append(item);
    }
    const known = addresses.some(function (entry) {
      return entry.address === selectedAddress;
    });
    if (!known) {
      selectedAddress = '';
      el.qr.hidden = true;
      el.url.textContent = '';
      if (addresses.length > 0) {
        showQr(addresses[0].address);
      }
    } else {
      highlightAddress();
    }
  }

  function renderHosts(hosts) {
    clearChildren(el.list);
    el.empty.hidden = hosts.length > 0;
    for (const host of hosts) {
      const item = document.createElement('li');
      const label = document.createElement('div');
      const name = document.createElement('strong');
      name.textContent = host.name;
      const where = document.createElement('span');
      where.className = 'where';
      where.textContent = host.address + ':' + host.port;
      label.append(name, where);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      button.textContent = 'Rejoindre';
      button.addEventListener('click', function () {
        join({ id: host.id }, button);
      });
      item.append(label, button);
      el.list.append(item);
    }
  }

  function render(state) {
    showNotice(state.discoveryError || '');
    const hosting = state.hosting || { active: false };
    el.toggle.textContent = hosting.active ? 'Arrêter l\'hébergement' : 'Démarrer l\'hébergement';
    el.toggle.classList.toggle('danger', hosting.active);
    el.details.hidden = !hosting.active;
    if (hosting.active) {
      el.fingerprint.textContent = hosting.fingerprint;
      renderAddresses(hosting.addresses || []);
    } else {
      renderedAddresses = '';
      selectedAddress = '';
      el.qr.hidden = true;
    }
    renderHosts(state.hosts || []);
  }

  async function join(target, button) {
    showNotice('');
    button.disabled = true;
    try {
      const result = await api.connect(target);
      if (result && result.error) {
        showNotice(result.error);
      }
    } finally {
      button.disabled = false;
    }
  }

  el.toggle.addEventListener('click', async function () {
    el.toggle.disabled = true;
    showNotice('');
    try {
      const state = await api.getState();
      const result = state.hosting && state.hosting.active ? await api.stopHosting() : await api.startHosting();
      if (result.error) {
        showNotice(result.error);
      } else {
        render(result);
      }
    } finally {
      el.toggle.disabled = false;
    }
  });

  el.open.addEventListener('click', async function () {
    const result = await api.openOwnChat();
    if (result && result.error) {
      showNotice(result.error);
    }
  });

  el.form.addEventListener('submit', function (event) {
    event.preventDefault();
    const value = el.manual.value.trim();
    if (value) {
      join({ address: value }, el.form.querySelector('button'));
    }
  });

  api.onState(render);
  api.getState().then(function (state) {
    if (!state.error) {
      render(state);
    }
  });
})();
