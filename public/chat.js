(function () {
  'use strict';

  const api = window.GitApi;
  const MAX_LOCAL_MESSAGES = 1000;
  const TYPING_TTL = 5000;
  const TYPING_THROTTLE = 2000;
  const TYPING_IDLE = 3000;
  const READ_DELAY = 300;
  const TOAST_DURATION = 4000;
  const MENTION_TOKEN = /(?:^|[^A-Za-z0-9_-])@([A-Za-z0-9_-]{0,20})$/;
  const MENTION_SCAN = /@([A-Za-z0-9_-]{3,20})(?![A-Za-z0-9_-])/g;
  const NAME_CHARACTER = /[A-Za-z0-9_-]/;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const DELETED_PSEUDO = '[supprime]';
  const DELETED_LABEL = 'Compte supprimé';

  const el = {
    layout: document.getElementById('layout'),
    status: document.getElementById('status'),
    toast: document.getElementById('toast'),
    groupList: document.getElementById('group-list'),
    groupEmpty: document.getElementById('group-empty'),
    directList: document.getElementById('direct-list'),
    directEmpty: document.getElementById('direct-empty'),
    createForm: document.getElementById('create-form'),
    createInput: document.getElementById('create-name'),
    joinForm: document.getElementById('join-form'),
    joinInput: document.getElementById('join-code'),
    sidebarError: document.getElementById('sidebar-error'),
    emptyState: document.getElementById('empty-state'),
    conversation: document.getElementById('conversation-view'),
    back: document.getElementById('back-button'),
    avatar: document.getElementById('conv-avatar'),
    title: document.getElementById('group-title'),
    subtitle: document.getElementById('group-subtitle'),
    codeBox: document.getElementById('code-box'),
    code: document.getElementById('group-code'),
    copy: document.getElementById('copy-code'),
    members: document.getElementById('members-button'),
    invite: document.getElementById('invite-button'),
    muteNotice: document.getElementById('mute-notice'),
    leave: document.getElementById('leave-button'),
    loadMore: document.getElementById('load-more'),
    messages: document.getElementById('messages'),
    typing: document.getElementById('typing'),
    chatError: document.getElementById('chat-error'),
    replyBar: document.getElementById('reply-bar'),
    replyAuthor: document.getElementById('reply-author'),
    replyExcerpt: document.getElementById('reply-excerpt'),
    replyCancel: document.getElementById('reply-cancel'),
    messageForm: document.getElementById('message-form'),
    messageInput: document.getElementById('message-input'),
    mentionList: document.getElementById('mention-list')
  };

  const typingSelf = { groupId: null, lastSent: 0, timer: null };

  const state = {
    user: null,
    socket: null,
    connectedOnce: false,
    groups: [],
    currentId: null,
    messages: new Map(),
    history: new Map(),
    typing: new Map(),
    members: new Map(),
    replyTo: null,
    pendingRead: new Map(),
    readSent: new Map(),
    readTimer: null,
    toastTimer: null,
    mention: { items: [], index: 0, start: 0 },
    onSessionLost: null
  };

  function roleLabel(role) {
    if (role === 'owner') {
      return 'créateur';
    }
    return role === 'admin' ? 'administrateur' : 'membre';
  }

  function formatCode(code) {
    return code.slice(0, 5) + '-' + code.slice(5);
  }

  function formatTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    return date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  }

  function formatTyping(names) {
    if (names.length === 0) {
      return '';
    }
    if (names.length === 1) {
      return names[0] + ' écrit…';
    }
    if (names.length === 2) {
      return names[0] + ' et ' + names[1] + ' écrivent…';
    }
    if (names.length === 3) {
      return names[0] + ', ' + names[1] + ' et ' + names[2] + ' écrivent…';
    }
    return names[0] + ', ' + names[1] + ' et ' + (names.length - 2) + ' autres écrivent…';
  }

  function badgeText(count) {
    return count > 99 ? '99+' : String(count);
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

  function createIcon(name) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', '/icons.svg#i-' + name);
    svg.append(use);
    return svg;
  }

  function createIconButton(icon, label, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon-button';
    button.setAttribute('aria-label', label);
    button.title = label;
    button.append(createIcon(icon));
    button.addEventListener('click', handler);
    return button;
  }

  function isManager(group) {
    return Boolean(group && group.kind === 'group' && (group.role === 'owner' || group.role === 'admin'));
  }

  function findGroup(id) {
    return state.groups.find(function (group) {
      return group.id === id;
    }) || null;
  }

  function historyInfo(groupId) {
    let info = state.history.get(groupId);
    if (!info) {
      info = { loaded: false, stale: false, hasMore: false, loading: false };
      state.history.set(groupId, info);
    }
    return info;
  }

  function clearChildren(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function scrollToBottom() {
    el.messages.scrollTop = el.messages.scrollHeight;
  }

  function notify(message) {
    clearTimeout(state.toastTimer);
    el.toast.textContent = message;
    el.toast.hidden = false;
    state.toastTimer = setTimeout(function () {
      el.toast.hidden = true;
    }, TOAST_DURATION);
  }

  function mentionsMe(message) {
    if (!state.user || !Array.isArray(message.mentions)) {
      return false;
    }
    const mine = state.user.pseudo.toLowerCase();
    return message.mentions.some(function (pseudo) {
      return pseudo.toLowerCase() === mine;
    });
  }

  function updateTitle() {
    const total = state.groups.reduce(function (sum, group) {
      return sum + group.unread;
    }, 0);
    document.title = (total > 0 ? '(' + badgeText(total) + ') ' : '') + 'Chat GIT';
  }

  function clearTypingTimers() {
    state.typing.forEach(function (users) {
      users.forEach(function (entry) {
        clearTimeout(entry.timer);
      });
    });
    state.typing = new Map();
  }

  function renderTyping() {
    const users = state.currentId === null ? null : state.typing.get(state.currentId);
    const names = users
      ? Array.from(users.values()).map(function (entry) {
          return entry.pseudo;
        })
      : [];
    el.typing.textContent = formatTyping(names);
  }

  function noteTyping(groupId, user) {
    let users = state.typing.get(groupId);
    if (!users) {
      users = new Map();
      state.typing.set(groupId, users);
    }
    const existing = users.get(user.id);
    if (existing) {
      clearTimeout(existing.timer);
    }
    const timer = setTimeout(function () {
      removeTyping(groupId, user.id);
    }, TYPING_TTL);
    users.set(user.id, { pseudo: user.pseudo, timer: timer });
    if (groupId === state.currentId) {
      renderTyping();
    }
  }

  function removeTyping(groupId, userId) {
    const users = state.typing.get(groupId);
    if (!users) {
      return;
    }
    const entry = users.get(userId);
    if (entry) {
      clearTimeout(entry.timer);
      users.delete(userId);
    }
    if (users.size === 0) {
      state.typing.delete(groupId);
    }
    if (groupId === state.currentId) {
      renderTyping();
    }
  }

  function stopTyping() {
    clearTimeout(typingSelf.timer);
    if (typingSelf.groupId !== null && state.socket && state.socket.connected) {
      state.socket.emit('typing:stop', { groupId: typingSelf.groupId });
    }
    typingSelf.groupId = null;
    typingSelf.lastSent = 0;
    typingSelf.timer = null;
  }

  function showPane(pane) {
    el.layout.dataset.pane = pane;
  }

  function closeConversation() {
    stopTyping();
    cancelReply();
    closeMentions();
    state.currentId = null;
    clearChildren(el.messages);
    el.typing.textContent = '';
    el.conversation.hidden = true;
    el.emptyState.hidden = false;
    showPane('list');
    if (window.GitMembers) {
      window.GitMembers.close();
    }
  }

  function resetView() {
    clearChildren(el.groupList);
    clearChildren(el.directList);
    clearChildren(el.messages);
    el.conversation.hidden = true;
    el.emptyState.hidden = false;
    el.loadMore.hidden = true;
    el.title.textContent = '';
    el.subtitle.textContent = '';
    el.code.textContent = '';
    el.typing.textContent = '';
    el.sidebarError.textContent = '';
    el.chatError.textContent = '';
    el.status.textContent = '';
    el.toast.hidden = true;
    el.createInput.value = '';
    el.joinInput.value = '';
    el.messageInput.value = '';
    el.replyBar.hidden = true;
    closeMentions();
    showPane('list');
    document.title = 'Chat GIT';
  }

  function stop() {
    stopTyping();
    clearTypingTimers();
    clearTimeout(state.readTimer);
    clearTimeout(state.toastTimer);
    if (state.socket) {
      state.socket.removeAllListeners();
      state.socket.disconnect();
    }
    if (window.GitInvites) {
      window.GitInvites.stop();
    }
    if (window.GitMembers) {
      window.GitMembers.close();
    }
    state.socket = null;
    state.user = null;
    state.connectedOnce = false;
    state.groups = [];
    state.currentId = null;
    state.messages = new Map();
    state.history = new Map();
    state.members = new Map();
    state.replyTo = null;
    state.pendingRead = new Map();
    state.readSent = new Map();
    resetView();
  }

  function sessionLost() {
    if (!state.user) {
      return;
    }
    const callback = state.onSessionLost;
    stop();
    if (callback) {
      callback();
    }
  }

  async function call(method, url, body) {
    const result = await api.request(method, url, body);
    if (result.status === 401) {
      sessionLost();
    }
    return result;
  }

  function flushRead() {
    if (!state.socket || !state.socket.connected) {
      return;
    }
    state.pendingRead.forEach(function (upTo, groupId) {
      state.socket.emit('conversation:read', { groupId: groupId, upTo: upTo });
    });
    state.pendingRead.clear();
  }

  function queueRead(groupId, upTo) {
    if (!upTo || upTo <= (state.readSent.get(groupId) || 0)) {
      return;
    }
    state.readSent.set(groupId, upTo);
    state.pendingRead.set(groupId, upTo);
    clearTimeout(state.readTimer);
    state.readTimer = setTimeout(flushRead, READ_DELAY);
  }

  function markCurrentRead() {
    const group = findGroup(state.currentId);
    if (!group || document.visibilityState !== 'visible') {
      return;
    }
    const list = state.messages.get(group.id) || [];
    if (list.length === 0) {
      return;
    }
    if (group.unread > 0 || group.unreadMentions > 0) {
      group.unread = 0;
      group.unreadMentions = 0;
      renderGroups();
      updateTitle();
    }
    queueRead(group.id, list[list.length - 1].id);
  }

  function renderGroupItem(group) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'conv-item';
    if (group.id === state.currentId) {
      button.classList.add('active');
      button.setAttribute('aria-current', 'true');
    }
    if (group.unread > 0) {
      button.classList.add('has-unread');
    }
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = group.name;
    const badges = document.createElement('span');
    badges.className = 'conv-badges';
    if (group.unreadMentions > 0) {
      const mention = document.createElement('span');
      mention.className = 'badge badge-mention';
      mention.textContent = '@';
      mention.title = 'Vous êtes mentionné';
      badges.append(mention);
    }
    if (group.unread > 0) {
      const count = document.createElement('span');
      count.className = 'badge';
      count.textContent = badgeText(group.unread);
      count.setAttribute('aria-label', group.unread + ' message(s) non lu(s)');
      badges.append(count);
    }
    button.append(createAvatar(group.name), name, badges);
    button.addEventListener('click', function () {
      selectGroup(group.id);
    });
    item.append(button);
    return item;
  }

  function renderGroups() {
    clearChildren(el.groupList);
    clearChildren(el.directList);
    let groups = 0;
    let directs = 0;
    state.groups.forEach(function (group) {
      if (group.kind === 'direct') {
        directs += 1;
        el.directList.append(renderGroupItem(group));
      } else {
        groups += 1;
        el.groupList.append(renderGroupItem(group));
      }
    });
    el.groupEmpty.hidden = groups > 0;
    el.directEmpty.hidden = directs > 0;
  }

  function renderHeader(group) {
    clearChildren(el.avatar);
    el.avatar.style.setProperty('--hue', String(hueOf(group.name)));
    el.avatar.textContent = Array.from(group.name)[0] || '?';
    el.title.textContent = group.name;
    const direct = group.kind === 'direct';
    el.subtitle.textContent = direct
      ? 'Conversation privée'
      : group.memberCount + (group.memberCount > 1 ? ' membres' : ' membre');
    el.codeBox.hidden = direct || !group.inviteCode;
    el.code.textContent = group.inviteCode ? formatCode(group.inviteCode) : '';
    el.leave.hidden = direct;
    el.members.hidden = direct;
    el.invite.hidden = !isManager(group);
    updateComposer(group);
  }

  function updateComposer(group) {
    const muted = Boolean(group && group.muted);
    el.messageInput.disabled = muted;
    el.messageForm.querySelector('button[type="submit"]').disabled = muted;
    el.muteNotice.hidden = !muted;
    if (muted) {
      cancelReply();
      closeMentions();
    }
  }

  function authorStatus(message) {
    if (message.author.status === 'deleted') {
      return 'deleted';
    }
    const members = state.members.get(message.groupId);
    if (members) {
      return members.some(function (member) {
        return member.id === message.author.id;
      })
        ? 'member'
        : 'former';
    }
    return message.author.status === 'former' ? 'former' : 'member';
  }

  function displayName(pseudo) {
    return pseudo === DELETED_PSEUDO ? DELETED_LABEL : pseudo;
  }

  function appendMentionedText(node, text, message) {
    const known = new Set(
      (Array.isArray(message.mentions) ? message.mentions : []).map(function (pseudo) {
        return pseudo.toLowerCase();
      })
    );
    const mine = state.user ? state.user.pseudo.toLowerCase() : '';
    let last = 0;
    for (const match of text.matchAll(MENTION_SCAN)) {
      const before = match.index > 0 ? text[match.index - 1] : '';
      if ((before && NAME_CHARACTER.test(before)) || !known.has(match[1].toLowerCase())) {
        continue;
      }
      if (match.index > last) {
        node.append(text.slice(last, match.index));
      }
      const span = document.createElement('span');
      span.className = 'mention';
      if (match[1].toLowerCase() === mine) {
        span.classList.add('me');
      }
      span.textContent = '@' + match[1];
      node.append(span);
      last = match.index + match[0].length;
    }
    if (last < text.length) {
      node.append(text.slice(last));
    }
  }

  function buildQuote(message) {
    const quote = document.createElement('button');
    quote.type = 'button';
    quote.className = 'quote';
    if (message.replyTo.deleted) {
      quote.classList.add('gone');
      quote.textContent = 'Message supprimé';
    } else {
      const author = document.createElement('strong');
      author.textContent = displayName(message.replyTo.authorPseudo);
      quote.append(author, ' ' + message.replyTo.excerpt);
    }
    quote.addEventListener('click', function () {
      jumpToMessage(message.replyTo.id);
    });
    return quote;
  }

  function buildMessage(message) {
    const mine = Boolean(state.user && message.author.id === state.user.id);
    const item = document.createElement('li');
    item.className = 'message' + (mine ? ' mine' : '');
    item.dataset.id = String(message.id);

    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    const meta = document.createElement('div');
    meta.className = 'meta';
    if (!mine) {
      const status = authorStatus(message);
      const author = document.createElement('span');
      author.className = 'author' + (status === 'deleted' ? ' gone' : '');
      author.textContent = displayName(message.author.pseudo);
      meta.append(author);
      if (status === 'former') {
        const tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = 'ancien membre';
        meta.append(tag);
      }
    }
    const time = document.createElement('time');
    time.dateTime = message.createdAt;
    time.textContent = formatTime(message.createdAt);
    meta.append(time);
    bubble.append(meta);

    if (message.replyTo) {
      bubble.append(buildQuote(message));
    }

    const content = document.createElement('p');
    content.className = 'content';
    if (message.deleted) {
      content.classList.add('deleted');
      content.textContent = 'Message supprimé';
    } else {
      appendMentionedText(content, message.content, message);
    }
    bubble.append(content);
    item.append(bubble);

    if (!message.deleted) {
      const actions = document.createElement('div');
      actions.className = 'message-actions';
      actions.append(
        createIconButton('reply', 'Répondre', function () {
          startReply(message);
        })
      );
      if (mine) {
        actions.append(
          createIconButton('trash', 'Supprimer ce message', function () {
            deleteMessage(message);
          })
        );
      }
      item.append(actions);
    }
    return item;
  }

  function renderMessages(keepPosition) {
    const previousHeight = el.messages.scrollHeight;
    const previousTop = el.messages.scrollTop;
    clearChildren(el.messages);
    const list = state.messages.get(state.currentId) || [];
    list.forEach(function (message) {
      el.messages.append(buildMessage(message));
    });
    if (keepPosition) {
      el.messages.scrollTop = previousTop + (el.messages.scrollHeight - previousHeight);
    } else {
      scrollToBottom();
    }
  }

  function updateLoadMore() {
    const info = state.currentId === null ? null : state.history.get(state.currentId);
    el.loadMore.hidden = !(info && info.hasMore);
    el.loadMore.disabled = Boolean(info && info.loading);
    el.loadMore.textContent = info && info.loading ? 'Chargement…' : 'Voir plus';
  }

  function mergeMessages(groupId, incoming) {
    const byId = new Map();
    (state.messages.get(groupId) || []).concat(incoming).forEach(function (message) {
      byId.set(message.id, message);
    });
    const merged = Array.from(byId.values()).sort(function (a, b) {
      return a.id - b.id;
    });
    state.messages.set(groupId, merged);
  }

  async function loadHistory(groupId, older) {
    const info = historyInfo(groupId);
    if (info.loading) {
      return;
    }
    let url = '/api/groups/' + groupId + '/messages';
    if (older) {
      const known = state.messages.get(groupId) || [];
      if (known.length === 0) {
        return;
      }
      url += '?before=' + known[0].id;
    }
    info.loading = true;
    updateLoadMore();
    const result = await call('GET', url);
    info.loading = false;
    if (!state.user) {
      return;
    }
    if (!result.ok || !result.data || !Array.isArray(result.data.messages)) {
      if (result.status !== 401 && groupId === state.currentId) {
        el.chatError.textContent = api.errorText(result);
      }
      updateLoadMore();
      return;
    }
    const page = result.data.messages;
    const known = state.messages.get(groupId) || [];
    const newestKnown = known.length > 0 ? known[known.length - 1].id : 0;
    const hasGap = !older && known.length > 0 && result.data.hasMore && page.length > 0 && page[0].id > newestKnown;
    if (hasGap) {
      state.messages.set(groupId, page);
      info.hasMore = result.data.hasMore;
    } else {
      mergeMessages(groupId, page);
      if (older || !info.loaded) {
        info.hasMore = result.data.hasMore;
      }
    }
    info.loaded = true;
    info.stale = false;
    if (groupId === state.currentId) {
      renderMessages(Boolean(older));
    }
    updateLoadMore();
  }

  async function jumpToMessage(id) {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const target = el.messages.querySelector('[data-id="' + id + '"]');
      if (target) {
        target.scrollIntoView({ block: 'center' });
        target.classList.remove('flash');
        void target.offsetWidth;
        target.classList.add('flash');
        return;
      }
      const info = state.currentId === null ? null : state.history.get(state.currentId);
      if (!info || !info.hasMore) {
        break;
      }
      await loadHistory(state.currentId, true);
    }
    notify('Le message d\'origine n\'est plus disponible.');
  }

  async function ensureMembers(groupId, force) {
    if (!force && state.members.has(groupId)) {
      return state.members.get(groupId);
    }
    const result = await call('GET', '/api/groups/' + groupId + '/members');
    if (state.user && result.ok && result.data && Array.isArray(result.data.members)) {
      state.members.set(groupId, result.data.members);
      if (groupId === state.currentId) {
        renderMessages(true);
      }
      return result.data.members;
    }
    return state.members.get(groupId) || [];
  }

  async function refreshMembers(groupId) {
    const members = await ensureMembers(groupId, true);
    if (window.GitMembers) {
      window.GitMembers.update(groupId, members);
    }
    return members;
  }

  function selectGroup(id) {
    const group = findGroup(id);
    if (!group) {
      return;
    }
    if (state.currentId !== id) {
      stopTyping();
      cancelReply();
      closeMentions();
    }
    state.currentId = id;
    renderHeader(group);
    el.emptyState.hidden = true;
    el.conversation.hidden = false;
    el.chatError.textContent = '';
    showPane('conversation');
    renderGroups();
    renderMessages(false);
    renderTyping();
    updateLoadMore();
    ensureMembers(id);
    const info = historyInfo(id);
    if (!info.loaded || info.stale) {
      loadHistory(id, false).then(markCurrentRead);
    } else {
      markCurrentRead();
    }
    if (window.GitInvites) {
      window.GitInvites.conversationChanged();
    }
    if (window.matchMedia('(min-width: 721px)').matches) {
      el.messageInput.focus();
    }
  }

  function addMessage(message) {
    const list = state.messages.get(message.groupId) || [];
    if (list.some(function (existing) {
      return existing.id === message.id;
    })) {
      return;
    }
    list.push(message);
    if (list.length > MAX_LOCAL_MESSAGES) {
      list.shift();
    }
    state.messages.set(message.groupId, list);
    if (message.groupId === state.currentId) {
      const nearBottom = el.messages.scrollHeight - el.messages.scrollTop - el.messages.clientHeight < 80;
      el.messages.append(buildMessage(message));
      while (el.messages.children.length > MAX_LOCAL_MESSAGES) {
        el.messages.removeChild(el.messages.firstChild);
      }
      if (nearBottom || (state.user && message.author.id === state.user.id)) {
        scrollToBottom();
      }
    }
  }

  function onNewMessage(message) {
    removeTyping(message.groupId, message.author.id);
    addMessage(message);
    const group = findGroup(message.groupId);
    if (!group || !state.user || message.author.id === state.user.id) {
      return;
    }
    if (message.groupId === state.currentId && document.visibilityState === 'visible') {
      queueRead(message.groupId, message.id);
      return;
    }
    group.unread += 1;
    if (mentionsMe(message)) {
      group.unreadMentions += 1;
    }
    renderGroups();
    updateTitle();
  }

  function applyDeletion(groupId, messageId) {
    const list = state.messages.get(groupId);
    if (!list) {
      return;
    }
    list.forEach(function (message) {
      if (message.id === messageId) {
        message.deleted = true;
        message.content = '';
        message.mentions = [];
      }
      if (message.replyTo && message.replyTo.id === messageId) {
        message.replyTo.deleted = true;
        message.replyTo.excerpt = '';
      }
    });
    if (state.replyTo && state.replyTo.id === messageId) {
      cancelReply();
    }
    if (groupId === state.currentId) {
      renderMessages(true);
    }
  }

  async function deleteMessage(message) {
    if (!window.confirm('Supprimer ce message pour tout le monde ?')) {
      return;
    }
    const result = await call('DELETE', '/api/messages/' + message.id);
    if (result.ok) {
      applyDeletion(message.groupId, message.id);
    } else if (result.status !== 401) {
      el.chatError.textContent = api.errorText(result);
    }
  }

  function startReply(message) {
    state.replyTo = {
      id: message.id,
      groupId: message.groupId,
      author: message.author.pseudo,
      excerpt: Array.from(message.content).slice(0, 100).join('')
    };
    el.replyAuthor.textContent = state.replyTo.author;
    el.replyExcerpt.textContent = ' ' + state.replyTo.excerpt;
    el.replyBar.hidden = false;
    el.messageInput.focus();
  }

  function cancelReply() {
    state.replyTo = null;
    el.replyBar.hidden = true;
  }

  function upsertGroup(group) {
    const index = state.groups.findIndex(function (existing) {
      return existing.id === group.id;
    });
    if (index === -1) {
      state.groups.push(group);
    } else {
      state.groups[index] = group;
    }
    state.groups.sort(function (a, b) {
      return a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
    });
    renderGroups();
    updateTitle();
  }

  function openGroup(group) {
    upsertGroup(group);
    selectGroup(group.id);
  }

  async function loadGroups() {
    const result = await call('GET', '/api/groups');
    if (!state.user) {
      return;
    }
    if (result.ok && result.data && Array.isArray(result.data.groups)) {
      state.groups = result.data.groups;
      if (state.currentId !== null && !findGroup(state.currentId)) {
        closeConversation();
      }
      renderGroups();
      updateTitle();
      markCurrentRead();
    } else if (result.status !== 401) {
      el.sidebarError.textContent = api.errorText(result);
    }
  }

  function removeGroup(groupId) {
    state.groups = state.groups.filter(function (existing) {
      return existing.id !== groupId;
    });
    state.messages.delete(groupId);
    state.history.delete(groupId);
    state.typing.delete(groupId);
    state.members.delete(groupId);
    if (state.currentId === groupId) {
      closeConversation();
    }
    renderGroups();
    updateTitle();
  }

  function onReconnect() {
    clearTypingTimers();
    renderTyping();
    state.history.forEach(function (info) {
      info.stale = true;
    });
    loadGroups();
    if (state.currentId !== null) {
      loadHistory(state.currentId, false).then(markCurrentRead);
    }
  }

  function connectSocket() {
    if (typeof window.io !== 'function') {
      el.status.textContent = 'Bibliothèque temps réel introuvable.';
      return;
    }
    const socket = window.io({ transports: ['websocket'] });
    state.socket = socket;
    if (window.GitInvites) {
      window.GitInvites.attach(socket);
    }

    socket.on('connect', function () {
      el.status.textContent = '';
      if (state.connectedOnce) {
        onReconnect();
      }
      state.connectedOnce = true;
      flushRead();
    });

    socket.on('connect_error', function (err) {
      if (err && err.message === 'unauthorized') {
        sessionLost();
        return;
      }
      el.status.textContent = 'Connexion temps réel indisponible. Nouvelle tentative…';
    });

    socket.on('disconnect', function (reason) {
      if (reason === 'io server disconnect') {
        sessionLost();
        return;
      }
      el.status.textContent = 'Connexion perdue. Reconnexion…';
    });

    socket.on('auth:expired', function () {
      sessionLost();
    });

    socket.on('message:new', function (message) {
      if (message && message.author && typeof message.content === 'string') {
        onNewMessage(message);
      }
    });

    socket.on('message:deleted', function (event) {
      if (event && Number.isInteger(event.id) && Number.isInteger(event.groupId)) {
        applyDeletion(event.groupId, event.id);
        loadGroups();
      }
    });

    socket.on('read:update', function (event) {
      const group = event ? findGroup(event.groupId) : null;
      if (group && Number.isInteger(event.unread) && Number.isInteger(event.unreadMentions)) {
        group.unread = event.unread;
        group.unreadMentions = event.unreadMentions;
        renderGroups();
        updateTitle();
      }
    });

    socket.on('conversation:added', function (event) {
      if (event && event.group && Number.isInteger(event.group.id)) {
        const isNew = !findGroup(event.group.id);
        upsertGroup(event.group);
        if (isNew) {
          notify('Nouvelle conversation : ' + event.group.name);
        }
      }
    });

    socket.on('conversation:removed', function (event) {
      if (event && Number.isInteger(event.groupId)) {
        const group = findGroup(event.groupId);
        removeGroup(event.groupId);
        if (group && event.reason === 'removed') {
          notify('Vous avez été retiré du groupe « ' + group.name + ' ».');
        } else if (group) {
          notify('La conversation avec ' + group.name + ' a été supprimée.');
        }
      }
    });

    socket.on('conversation:updated', function (event) {
      if (event && event.group && Number.isInteger(event.group.id) && findGroup(event.group.id)) {
        const previous = findGroup(event.group.id);
        upsertGroup(event.group);
        if (event.group.id === state.currentId) {
          renderHeader(event.group);
          if (window.GitInvites) {
            window.GitInvites.conversationChanged();
          }
        }
        if (previous.role !== event.group.role) {
          notify('Votre rôle dans « ' + event.group.name + ' » : ' + roleLabel(event.group.role) + '.');
        } else if (!previous.muted && event.group.muted) {
          notify('Vous ne pouvez plus écrire dans « ' + event.group.name + ' ».');
        }
        refreshMembers(event.group.id);
      }
    });

    socket.on('group:members', function (event) {
      const group = event ? findGroup(event.groupId) : null;
      if (group && Number.isInteger(event.memberCount)) {
        group.memberCount = event.memberCount;
        if (group.id === state.currentId) {
          renderHeader(group);
        }
        refreshMembers(group.id);
      }
    });

    socket.on('typing:update', function (event) {
      if (!event || !event.user || !Number.isInteger(event.groupId)) {
        return;
      }
      if (state.user && event.user.id === state.user.id) {
        return;
      }
      if (event.typing) {
        noteTyping(event.groupId, event.user);
      } else {
        removeTyping(event.groupId, event.user.id);
      }
    });
  }

  function closeMentions() {
    state.mention.items = [];
    el.mentionList.hidden = true;
    clearChildren(el.mentionList);
    el.messageInput.setAttribute('aria-expanded', 'false');
    el.messageInput.removeAttribute('aria-activedescendant');
  }

  function renderMentions() {
    clearChildren(el.mentionList);
    state.mention.items.forEach(function (member, index) {
      const option = document.createElement('li');
      option.id = 'mention-option-' + index;
      option.className = 'mention-option';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(index === state.mention.index));
      option.append(createAvatar(member.pseudo), member.pseudo);
      option.addEventListener('mousedown', function (event) {
        event.preventDefault();
        applyMention(member);
      });
      el.mentionList.append(option);
    });
    el.mentionList.hidden = false;
    el.messageInput.setAttribute('aria-expanded', 'true');
    el.messageInput.setAttribute('aria-activedescendant', 'mention-option-' + state.mention.index);
  }

  function updateMentions() {
    const input = el.messageInput;
    const caret = input.selectionStart;
    const members = state.currentId === null ? null : state.members.get(state.currentId);
    if (caret === null || !members || !state.user) {
      closeMentions();
      return;
    }
    const match = MENTION_TOKEN.exec(input.value.slice(0, caret));
    if (!match) {
      closeMentions();
      return;
    }
    const query = match[1].toLowerCase();
    const items = members
      .filter(function (member) {
        return member.id !== state.user.id && member.pseudo.toLowerCase().startsWith(query);
      })
      .slice(0, 6);
    if (items.length === 0) {
      closeMentions();
      return;
    }
    state.mention = { items: items, index: 0, start: caret - match[1].length - 1 };
    renderMentions();
  }

  function applyMention(member) {
    const input = el.messageInput;
    const caret = input.selectionStart === null ? input.value.length : input.selectionStart;
    const insertion = '@' + member.pseudo + ' ';
    input.value = input.value.slice(0, state.mention.start) + insertion + input.value.slice(caret);
    const position = state.mention.start + insertion.length;
    input.setSelectionRange(position, position);
    closeMentions();
    input.focus();
  }

  el.messageInput.addEventListener('keydown', function (event) {
    if (state.mention.items.length === 0 || el.mentionList.hidden) {
      return;
    }
    const count = state.mention.items.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      state.mention.index = (state.mention.index + (event.key === 'ArrowDown' ? 1 : count - 1)) % count;
      renderMentions();
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      applyMention(state.mention.items[state.mention.index]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeMentions();
    }
  });

  el.messageInput.addEventListener('keyup', function (event) {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      updateMentions();
    }
  });

  el.messageInput.addEventListener('blur', closeMentions);

  el.messageInput.addEventListener('input', function () {
    updateMentions();
    const groupId = state.currentId;
    if (groupId === null || !state.socket || !state.socket.connected) {
      return;
    }
    if (el.messageInput.value.trim() === '') {
      stopTyping();
      return;
    }
    const now = Date.now();
    if (typingSelf.groupId !== groupId || now - typingSelf.lastSent >= TYPING_THROTTLE) {
      state.socket.emit('typing:start', { groupId: groupId });
      typingSelf.groupId = groupId;
      typingSelf.lastSent = now;
    }
    clearTimeout(typingSelf.timer);
    typingSelf.timer = setTimeout(stopTyping, TYPING_IDLE);
  });

  el.loadMore.addEventListener('click', function () {
    if (state.currentId !== null) {
      loadHistory(state.currentId, true);
    }
  });

  el.back.addEventListener('click', function () {
    showPane('list');
  });

  el.invite.addEventListener('click', function () {
    const group = findGroup(state.currentId);
    if (isManager(group) && window.GitInvites) {
      showPane('list');
      window.GitInvites.promptInvite(group);
    }
  });

  el.members.addEventListener('click', function () {
    if (window.GitMembers) {
      window.GitMembers.open();
    }
  });

  el.replyCancel.addEventListener('click', function () {
    cancelReply();
    el.messageInput.focus();
  });

  el.copy.addEventListener('click', async function () {
    const group = findGroup(state.currentId);
    if (!group || !group.inviteCode) {
      return;
    }
    try {
      await navigator.clipboard.writeText(formatCode(group.inviteCode));
      notify('Code copié.');
    } catch (err) {
      notify('Copie impossible : code ' + formatCode(group.inviteCode));
    }
  });

  el.createForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    el.sidebarError.textContent = '';
    const name = el.createInput.value.trim();
    if (!name) {
      return;
    }
    const result = await call('POST', '/api/groups', { name: name });
    if (result.ok) {
      el.createInput.value = '';
      openGroup(result.data.group);
    } else if (result.status !== 401) {
      el.sidebarError.textContent = api.errorText(result);
    }
  });

  el.joinForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    el.sidebarError.textContent = '';
    const code = el.joinInput.value.trim();
    if (!code) {
      return;
    }
    const result = await call('POST', '/api/groups/join', { code: code });
    if (result.ok) {
      el.joinInput.value = '';
      openGroup(result.data.group);
    } else if (result.status !== 401) {
      el.sidebarError.textContent = api.errorText(result);
    }
  });

  el.leave.addEventListener('click', async function () {
    const group = findGroup(state.currentId);
    if (!group || group.kind === 'direct') {
      return;
    }
    if (!window.confirm('Quitter le groupe « ' + group.name + ' » ?')) {
      return;
    }
    const result = await call('POST', '/api/groups/' + group.id + '/leave');
    if (result.ok) {
      removeGroup(group.id);
    } else if (result.status !== 401) {
      el.chatError.textContent = api.errorText(result);
    }
  });

  el.messageForm.addEventListener('submit', function (event) {
    event.preventDefault();
    el.chatError.textContent = '';
    const content = el.messageInput.value.trim();
    if (!content || state.currentId === null) {
      return;
    }
    if (!state.socket || !state.socket.connected) {
      el.chatError.textContent = 'Connexion temps réel indisponible.';
      return;
    }
    stopTyping();
    closeMentions();
    const groupId = state.currentId;
    const payload = { groupId: groupId, content: content };
    if (state.replyTo && state.replyTo.groupId === groupId) {
      payload.replyToId = state.replyTo.id;
    }
    state.socket.timeout(5000).emit('message:send', payload, function (err, response) {
      if (err || !response) {
        el.chatError.textContent = 'Le serveur n\'a pas répondu.';
        return;
      }
      if (!response.ok) {
        el.chatError.textContent = response.error || 'Envoi impossible.';
        return;
      }
      if (el.messageInput.value.trim() === content) {
        el.messageInput.value = '';
        cancelReply();
      }
    });
  });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      markCurrentRead();
    }
  });

  function start(user, options) {
    stop();
    state.user = user;
    state.onSessionLost = options && options.onSessionLost ? options.onSessionLost : null;
    if (window.GitInvites) {
      window.GitInvites.start();
    }
    loadGroups();
    connectSocket();
  }

  window.GitChat = {
    start: start,
    stop: stop,
    call: call,
    notify: notify,
    openGroup: openGroup,
    loadMembers: function (groupId) {
      return ensureMembers(groupId, true);
    },
    userId: function () {
      return state.user ? state.user.id : null;
    },
    current: function () {
      return findGroup(state.currentId);
    }
  };
})();
