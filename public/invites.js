(function () {
  'use strict';

  const SEARCH_DELAY = 300;
  const SEARCH_MIN = 3;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const el = {
    form: document.getElementById('search-form'),
    input: document.getElementById('search-input'),
    results: document.getElementById('search-results'),
    message: document.getElementById('search-message'),
    button: document.getElementById('invites-button'),
    badge: document.getElementById('invites-badge'),
    dialog: document.getElementById('invites-dialog'),
    close: document.getElementById('invites-close'),
    received: document.getElementById('invites-received'),
    receivedEmpty: document.getElementById('invites-received-empty'),
    sent: document.getElementById('invites-sent'),
    sentEmpty: document.getElementById('invites-sent-empty'),
    error: document.getElementById('invites-error')
  };

  const state = { received: [], sent: [], found: [], sequence: 0, timer: null };

  function chat() {
    return window.GitChat;
  }

  function clearChildren(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function createIcon(name) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', '/icons.svg#i-' + name);
    svg.append(use);
    return svg;
  }

  function hueOf(text) {
    let hash = 0;
    for (const character of text) {
      hash = (hash * 31 + character.codePointAt(0)) % 360;
    }
    return hash;
  }

  function createAvatar(name) {
    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.style.setProperty('--hue', String(hueOf(name)));
    avatar.textContent = Array.from(name)[0] || '?';
    return avatar;
  }

  function createAction(icon, label, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon-button';
    button.setAttribute('aria-label', label);
    button.title = label;
    button.append(createIcon(icon));
    button.addEventListener('click', function () {
      button.disabled = true;
      Promise.resolve(handler()).finally(function () {
        button.disabled = false;
      });
    });
    return button;
  }

  function setSearchMessage(text) {
    el.message.textContent = text;
    el.message.hidden = !text;
  }

  function clearSearch() {
    state.found = [];
    el.input.value = '';
    clearChildren(el.results);
    el.results.hidden = true;
    setSearchMessage('');
  }

  function renderResults() {
    clearChildren(el.results);
    const current = chat() ? chat().current() : null;
    state.found.forEach(function (pseudo) {
      const item = document.createElement('li');
      item.className = 'search-result';
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = pseudo;
      item.append(createAvatar(pseudo), name);
      item.append(
        createAction('message', 'Écrire en privé à ' + pseudo, function () {
          return invite('direct', pseudo);
        })
      );
      if (current && current.kind === 'group' && (current.role === 'owner' || current.role === 'admin')) {
        item.append(
          createAction('user-plus', 'Inviter ' + pseudo + ' dans ' + current.name, function () {
            return invite('group', pseudo);
          })
        );
      }
      el.results.append(item);
    });
    el.results.hidden = state.found.length === 0;
  }

  async function search() {
    const query = el.input.value.trim();
    const sequence = state.sequence + 1;
    state.sequence = sequence;
    if (query.length < SEARCH_MIN) {
      state.found = [];
      renderResults();
      setSearchMessage(query.length === 0 ? '' : 'Saisissez au moins ' + SEARCH_MIN + ' caractères.');
      return;
    }
    const result = await chat().call('GET', '/api/users/search?q=' + encodeURIComponent(query));
    if (sequence !== state.sequence) {
      return;
    }
    if (result.ok && result.data && Array.isArray(result.data.users)) {
      state.found = result.data.users.map(function (user) {
        return user.pseudo;
      });
      renderResults();
      setSearchMessage(state.found.length === 0 ? 'Aucun membre trouvé.' : '');
    } else if (result.status !== 401) {
      state.found = [];
      renderResults();
      setSearchMessage(window.GitApi.errorText(result));
    }
  }

  async function invite(kind, pseudo) {
    const body = { kind: kind, pseudo: pseudo };
    if (kind === 'group') {
      const current = chat().current();
      if (!current || current.kind !== 'group' || (current.role !== 'owner' && current.role !== 'admin')) {
        return;
      }
      body.groupId = current.id;
    }
    const result = await chat().call('POST', '/api/invitations', body);
    if (result.ok && result.data && result.data.group) {
      clearSearch();
      chat().openGroup(result.data.group);
    } else if (result.ok && result.data && result.data.invitation) {
      upsert(state.sent, result.data.invitation);
      render();
      chat().notify('Invitation envoyée à ' + pseudo + '.');
    } else if (result.status !== 401) {
      chat().notify(window.GitApi.errorText(result));
    }
  }

  function upsert(list, invitation) {
    const index = list.findIndex(function (existing) {
      return existing.id === invitation.id;
    });
    if (index === -1) {
      list.unshift(invitation);
    } else {
      list[index] = invitation;
    }
  }

  function describe(invitation, received) {
    const other = received ? invitation.sender.pseudo : invitation.recipient.pseudo;
    const target = invitation.kind === 'group' && invitation.group ? 'le groupe « ' + invitation.group.name + ' »' : 'une conversation privée';
    return received ? other + ' vous invite : ' + target + '.' : 'Pour ' + other + ' : ' + target + '.';
  }

  function renderList(list, node, received) {
    clearChildren(node);
    list.forEach(function (invitation) {
      const item = document.createElement('li');
      item.className = 'invite-item';
      const text = document.createElement('span');
      text.className = 'text';
      text.textContent = describe(invitation, received);
      item.append(text);
      if (received) {
        const accept = document.createElement('button');
        accept.type = 'button';
        accept.className = 'primary';
        accept.textContent = 'Accepter';
        accept.addEventListener('click', function () {
          answer(invitation, 'accept', accept);
        });
        const decline = document.createElement('button');
        decline.type = 'button';
        decline.className = 'secondary';
        decline.textContent = 'Refuser';
        decline.addEventListener('click', function () {
          answer(invitation, 'decline', decline);
        });
        item.append(accept, decline);
      } else {
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'secondary';
        cancel.textContent = 'Annuler';
        cancel.addEventListener('click', function () {
          answer(invitation, 'cancel', cancel);
        });
        item.append(cancel);
      }
      node.append(item);
    });
  }

  function render() {
    renderList(state.received, el.received, true);
    renderList(state.sent, el.sent, false);
    el.receivedEmpty.hidden = state.received.length > 0;
    el.sentEmpty.hidden = state.sent.length > 0;
    el.badge.hidden = state.received.length === 0;
    el.badge.textContent = state.received.length > 99 ? '99+' : String(state.received.length);
    el.button.setAttribute(
      'aria-label',
      state.received.length > 0 ? 'Invitations (' + state.received.length + ' en attente)' : 'Invitations'
    );
  }

  function remove(id) {
    state.received = state.received.filter(function (item) {
      return item.id !== id;
    });
    state.sent = state.sent.filter(function (item) {
      return item.id !== id;
    });
    render();
  }

  async function answer(invitation, action, button) {
    el.error.textContent = '';
    button.disabled = true;
    const result = await chat().call('POST', '/api/invitations/' + invitation.id + '/' + action);
    button.disabled = false;
    if (result.ok) {
      remove(invitation.id);
      if (action === 'accept' && result.data && result.data.group) {
        el.dialog.close();
        chat().openGroup(result.data.group);
      }
    } else if (result.status !== 401) {
      el.error.textContent = window.GitApi.errorText(result);
      if (result.status === 404) {
        remove(invitation.id);
      }
    }
  }

  async function load() {
    const result = await chat().call('GET', '/api/invitations');
    if (result.ok && result.data && Array.isArray(result.data.received) && Array.isArray(result.data.sent)) {
      state.received = result.data.received;
      state.sent = result.data.sent;
      render();
    }
  }

  function attach(socket) {
    socket.on('connect', load);
    socket.on('invite:new', function (event) {
      if (event && event.invitation) {
        upsert(state.received, event.invitation);
        render();
        chat().notify(event.invitation.sender.pseudo + ' vous a envoyé une invitation.');
      }
    });
    socket.on('invite:update', function (event) {
      if (event && Number.isInteger(event.id)) {
        remove(event.id);
      }
    });
  }

  function start() {
    state.received = [];
    state.sent = [];
    render();
  }

  function stop() {
    clearTimeout(state.timer);
    state.sequence += 1;
    state.received = [];
    state.sent = [];
    clearSearch();
    render();
    if (el.dialog.open) {
      el.dialog.close();
    }
  }

  function conversationChanged() {
    if (state.found.length > 0) {
      renderResults();
    }
  }

  function promptInvite(group) {
    setSearchMessage('Recherchez le membre à inviter dans « ' + group.name + ' ».');
    el.input.focus();
  }

  el.input.addEventListener('input', function () {
    clearTimeout(state.timer);
    state.timer = setTimeout(search, SEARCH_DELAY);
  });

  el.form.addEventListener('submit', function (event) {
    event.preventDefault();
    clearTimeout(state.timer);
    search();
  });

  el.button.addEventListener('click', function () {
    el.error.textContent = '';
    el.dialog.showModal();
    load();
  });

  el.close.addEventListener('click', function () {
    el.dialog.close();
  });

  window.GitInvites = {
    start: start,
    stop: stop,
    attach: attach,
    conversationChanged: conversationChanged,
    promptInvite: promptInvite
  };
})();
