(function () {
  'use strict';

  const DELETED_PSEUDO = '[supprime]';

  const el = {
    dialog: document.getElementById('members-dialog'),
    close: document.getElementById('members-close'),
    title: document.getElementById('members-title'),
    subtitle: document.getElementById('members-subtitle'),
    list: document.getElementById('members-list'),
    error: document.getElementById('members-error')
  };

  let groupId = null;

  function chat() {
    return window.GitChat;
  }

  function clearChildren(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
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

  function createTag(text) {
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = text;
    return tag;
  }

  function createAction(label, handler, danger) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary small' + (danger ? ' danger' : '');
    button.textContent = label;
    button.addEventListener('click', function () {
      button.disabled = true;
      Promise.resolve(handler()).finally(function () {
        button.disabled = false;
      });
    });
    return button;
  }

  async function startDirect(pseudo) {
    el.error.textContent = '';
    const result = await chat().call('POST', '/api/invitations', { kind: 'direct', pseudo: pseudo });
    if (result.ok && result.data && result.data.group) {
      close();
      chat().openGroup(result.data.group);
    } else if (result.ok && result.data && result.data.invitation) {
      chat().notify('Invitation envoyée à ' + pseudo + '. La conversation s\'ouvrira dès son acceptation.');
    } else if (result.status !== 401) {
      el.error.textContent = window.GitApi.errorText(result);
    }
  }

  async function act(method, path, body, successNotice) {
    el.error.textContent = '';
    const result = await chat().call(method, '/api/groups/' + groupId + path, body);
    if (result.ok) {
      if (successNotice) {
        chat().notify(successNotice);
      }
      await refresh();
    } else if (result.status !== 401) {
      el.error.textContent = window.GitApi.errorText(result);
    }
  }

  function actionsFor(viewer, member) {
    const actions = [];
    const ownerView = viewer.role === 'owner';
    const adminView = viewer.role === 'admin';
    if (member.id === chat().userId() || member.role === 'owner') {
      return actions;
    }
    if (!ownerView && !(adminView && member.role === 'member')) {
      return actions;
    }
    if (ownerView) {
      actions.push(
        createAction(member.role === 'admin' ? 'Retirer admin' : 'Nommer admin', function () {
          return act('PUT', '/members/' + member.id + '/role', { role: member.role === 'admin' ? 'member' : 'admin' });
        })
      );
    }
    actions.push(
      createAction(member.muted ? 'Autoriser à écrire' : 'Empêcher d\'écrire', function () {
        return act('PUT', '/members/' + member.id + '/mute', { muted: !member.muted });
      })
    );
    if (ownerView) {
      actions.push(
        createAction('Transférer la propriété', function () {
          if (!window.confirm('Transférer la propriété du groupe à ' + member.pseudo + ' ? Vous deviendrez administrateur.')) {
            return Promise.resolve();
          }
          return act('POST', '/transfer', { userId: member.id }, 'Propriété transférée à ' + member.pseudo + '.');
        })
      );
    }
    actions.push(
      createAction(
        'Retirer du groupe',
        function () {
          if (!window.confirm('Retirer ' + member.pseudo + ' du groupe ?')) {
            return Promise.resolve();
          }
          return act('DELETE', '/members/' + member.id, null, member.pseudo + ' a été retiré du groupe.');
        },
        true
      )
    );
    return actions;
  }

  function render(members) {
    const group = chat().current();
    clearChildren(el.list);
    if (!group || group.id !== groupId) {
      close();
      return;
    }
    el.title.textContent = 'Membres de « ' + group.name + ' »';
    el.subtitle.textContent = members.length + (members.length > 1 ? ' membres' : ' membre');
    members.forEach(function (member) {
      if (member.pseudo === DELETED_PSEUDO) {
        return;
      }
      const item = document.createElement('li');
      item.className = 'member-row';
      const head = document.createElement('div');
      head.className = 'member-head';
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = member.pseudo;
      head.append(createAvatar(member.pseudo), name);
      if (member.id === chat().userId()) {
        head.append(createTag('vous'));
      }
      if (member.role === 'owner') {
        head.append(createTag('créateur'));
      } else if (member.role === 'admin') {
        head.append(createTag('admin'));
      }
      if (member.muted) {
        head.append(createTag('muet'));
      }
      item.append(head);
      const actions = [];
      if (member.id !== chat().userId()) {
        actions.push(
          createAction('Message privé', function () {
            return startDirect(member.pseudo);
          })
        );
      }
      actionsFor(group, member).forEach(function (action) {
        actions.push(action);
      });
      if (actions.length > 0) {
        const row = document.createElement('div');
        row.className = 'member-actions';
        actions.forEach(function (action) {
          row.append(action);
        });
        item.append(row);
      }
      el.list.append(item);
    });
  }

  async function refresh() {
    if (!el.dialog.open || groupId === null) {
      return;
    }
    const members = await chat().loadMembers(groupId);
    if (el.dialog.open) {
      render(members);
    }
  }

  function update(id, members) {
    if (el.dialog.open && id === groupId) {
      render(members);
    }
  }

  function close() {
    if (el.dialog.open) {
      el.dialog.close();
    }
  }

  function open() {
    const group = chat().current();
    if (!group || group.kind !== 'group') {
      return;
    }
    groupId = group.id;
    el.error.textContent = '';
    clearChildren(el.list);
    el.dialog.showModal();
    refresh();
  }

  el.close.addEventListener('click', close);

  window.GitMembers = { open: open, update: update, close: close };
})();
