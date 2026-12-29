/* A repository path is a relative file name with no parent segments. */
function safeRepoPath(path) {
  if (typeof path !== 'string') return '';
  const text = path.replace(/\\/g, '/').trim().replace(/^\/+/, '');
  if (!text || text.length > 240 || text.split('/').includes('..')) return '';
  const parts = text.split('/');
  if (!parts.every((part) => part && part !== '.' && !/[\u0000-\u001f:]/.test(part))) return '';
  return parts.join('/');
}

/* Pulls a goliath-edit block out of a reply. The commit stays off until the user confirms it. */
function splitGitHubEdit(text, target) {
  const source = String(text || '');
  const match = /```goliath-edit[^\n]*\n([\s\S]*?)```/i.exec(source)
    || /```goliath-edit[^\n]*\n([\s\S]*)$/i.exec(source);
  if (!match) return { text: source, edit: null };
  const prose = (source.slice(0, match.index) + source.slice(match.index + match[0].length)).replace(/\n{3,}/g, '\n\n').trim();
  let data;
  try {
    data = JSON.parse(match[1].trim());
  } catch {
    return { text: prose ? prose + '\n\nThat edit was not valid, so nothing was committed.' : 'That edit was not valid, so nothing was committed.', edit: null };
  }
  const files = [];
  const list = Array.isArray(data.files) ? data.files : [];
  for (const file of list.slice(0, 6)) {
    const repoPath = safeRepoPath(file && file.path);
    if (!repoPath || files.some((item) => item.path === repoPath)) continue;
    /* Find-and-replace edits change part of an existing file; the commit checks each one matches once. */
    if (Array.isArray(file.edits) && file.edits.length) {
      const edits = file.edits.slice(0, 60).map((edit) => ({
        find: edit && typeof (edit.find ?? edit.old ?? edit.search) === 'string' ? (edit.find ?? edit.old ?? edit.search) : '',
        replace: edit && typeof (edit.replace ?? edit.new ?? edit.with) === 'string' ? (edit.replace ?? edit.new ?? edit.with) : ''
      })).filter((edit) => edit.find && !(edit.find + edit.replace).includes('\0'));
      if (edits.length && edits.reduce((total, edit) => total + edit.find.length + edit.replace.length, 0) <= 200000) files.push({ path: repoPath, edits });
      continue;
    }
    const content = file && typeof file.content === 'string' ? file.content : '';
    if (!content.trim() || content.length > 200000 || content.includes('\0')) continue;
    files.push({ path: repoPath, content });
  }
  if (!files.length) {
    return { text: prose ? prose + '\n\nThat edit did not include a file, so nothing was committed.' : 'That edit did not include a file, so nothing was committed.', edit: null };
  }
  if (!target || typeof target.repo !== 'string' || typeof target.branch !== 'string' || !target.repo || !target.branch) {
    return { text: (prose ? prose + '\n\n' : '') + 'Connect GitHub and choose a repository before this can be committed.', edit: null };
  }
  const message = typeof data.message === 'string' && data.message.trim()
    ? data.message.trim().replace(/\s+/g, ' ').slice(0, 120)
    : 'Update from Goliath';
  return {
    text: prose || 'Ready to commit ' + files.length + (files.length === 1 ? ' file.' : ' files.'),
    edit: { message, repo: target.repo, branch: target.branch, files, status: 'ready', detail: '' }
  };
}

/* Replies are rendered from Markdown into DOM nodes. Nothing here assigns HTML strings. */
function renderInline(parent, text) {
  const pattern = /(`+)([^\n]+?)\1|\*\*([^\n]+?)\*\*|\*([^\s*](?:[^*\n]*?[^\s*])?)\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/g;
  let last = 0;
  let match;
  while ((match = pattern.exec(text))) {
    if (match.index > last) parent.append(text.slice(last, match.index));
    if (match[2] !== undefined) {
      const code = document.createElement('code');
      code.textContent = match[2];
      parent.append(code);
    } else if (match[3] !== undefined) {
      const strong = document.createElement('strong');
      renderInline(strong, match[3]);
      parent.append(strong);
    } else if (match[4] !== undefined) {
      const em = document.createElement('em');
      renderInline(em, match[4]);
      parent.append(em);
    } else {
      const link = document.createElement('a');
      link.href = match[6] || match[7];
      link.textContent = match[5] || match[7];
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      parent.append(link);
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) parent.append(text.slice(last));
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    area.remove();
    return copied;
  }
}

function copyButton(label, getText) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'thread-action';
  button.textContent = label;
  button.addEventListener('click', async () => {
    const copied = await copyText(getText());
    button.textContent = copied ? 'Copied' : 'Copy failed';
    button.dataset.done = copied ? 'ok' : 'fail';
    clearTimeout(button.resetTimer);
    button.resetTimer = setTimeout(() => {
      button.textContent = label;
      delete button.dataset.done;
    }, 1400);
  });
  return button;
}

function codeBlock(code, language) {
  const box = document.createElement('div');
  box.className = 'code';
  const head = document.createElement('div');
  head.className = 'code-head';
  const name = document.createElement('span');
  name.textContent = language || 'code';
  head.append(name, copyButton('Copy', () => code));
  const pre = document.createElement('pre');
  const inner = document.createElement('code');
  inner.textContent = code;
  pre.append(inner);
  box.append(head, pre);
  return box;
}

function tableCells(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
}

function renderMarkdown(source) {
  const root = document.createElement('div');
  root.className = 'md';
  const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
  const tableRule = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
  let paragraph = [];
  let list = null;
  let item = null;

  function flush() {
    if (!paragraph.length) return;
    const node = document.createElement('p');
    renderInline(node, paragraph.join('\n'));
    root.append(node);
    paragraph = [];
  }
  function endList() {
    list = null;
    item = null;
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fence = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/.exec(line);
    if (fence) {
      flush();
      endList();
      const close = new RegExp('^\\s{0,3}\\' + fence[1][0] + '{' + fence[1].length + ',}\\s*$');
      const code = [];
      i += 1;
      while (i < lines.length && !close.test(lines[i])) {
        code.push(lines[i]);
        i += 1;
      }
      root.append(codeBlock(code.join('\n'), fence[2]));
      continue;
    }
    if (!line.trim()) {
      flush();
      item = null;
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      flush();
      endList();
      const level = heading[1].length;
      const node = document.createElement(level <= 2 ? 'h3' : level === 3 ? 'h4' : 'h5');
      renderInline(node, heading[2]);
      root.append(node);
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      endList();
      root.append(document.createElement('hr'));
      continue;
    }
    const quote = /^\s{0,3}>\s?(.*)$/.exec(line);
    if (quote) {
      flush();
      endList();
      const parts = [quote[1]];
      while (i + 1 < lines.length && /^\s{0,3}>/.test(lines[i + 1])) {
        i += 1;
        parts.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
      }
      const node = document.createElement('blockquote');
      renderInline(node, parts.join('\n'));
      root.append(node);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && lines[i + 1].includes('-') && tableRule.test(lines[i + 1]) && !paragraph.length) {
      flush();
      endList();
      const wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      const table = document.createElement('table');
      const head = table.createTHead().insertRow();
      for (const cell of tableCells(line)) {
        const th = document.createElement('th');
        renderInline(th, cell);
        head.append(th);
      }
      const body = table.createTBody();
      i += 1;
      while (i + 1 < lines.length && lines[i + 1].includes('|') && lines[i + 1].trim()) {
        i += 1;
        const row = body.insertRow();
        for (const cell of tableCells(lines[i])) renderInline(row.insertCell(), cell);
      }
      wrap.append(table);
      root.append(wrap);
      continue;
    }
    const bullet = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      flush();
      const ordered = /\d/.test(bullet[2]);
      if (!list || list.ordered !== ordered) {
        const node = document.createElement(ordered ? 'ol' : 'ul');
        if (ordered) node.start = parseInt(bullet[2], 10);
        root.append(node);
        list = { node, ordered };
      }
      item = document.createElement('li');
      const depth = Math.min(2, Math.floor(bullet[1].replace(/\t/g, '  ').length / 2));
      if (depth) item.dataset.depth = String(depth);
      item.raw = bullet[3];
      renderInline(item, item.raw);
      list.node.append(item);
      continue;
    }
    if (item && /^\s+\S/.test(line)) {
      item.raw += '\n' + line.trim();
      item.replaceChildren();
      renderInline(item, item.raw);
      continue;
    }
    endList();
    paragraph.push(line);
  }
  flush();
  return root;
}

const quickPrompts = [
  ['Write code', 'Write a working implementation with tests for this task:\n\n', 'M8 6l-6 6 6 6m8-12 6 6-6 6M14 4l-4 16'],
  ['Plan a task', 'Break this goal into steps with priorities, dependencies and a way to verify each step:\n\n', 'M9 6h12M9 12h12M9 18h12M2 6l1.5 1.5L6 4M2 12l1.5 1.5L6 10M2 18l1.5 1.5L6 16'],
  ['Summarize', 'Summarize the key points, decisions and action items in this text:\n\n', 'M5 3h10l4 4v14H5zM14 3v5h5M9 12h6M9 16h4'],
  ['Debug an error', 'Find the cause of this error, suggest a minimal fix and explain how to verify it:\n\n', 'M6 10h12v5a6 6 0 0 1-12 0zM8 10V8a4 4 0 0 1 8 0v2M8 5 6 3m10 2 2-2M3 8l3 3m12 0 3-3M2 14h4m12 0h4M3 20l3-3m12 0 3 3M12 14v7']
];
const historyBudget = 16000;

function setupChat(hooks) {
  const list = document.getElementById('thread');
  const scroller = document.getElementById('console-body') || list;
  const select = document.getElementById('thread-id');
  const newButton = document.getElementById('thread-new');
  const branchButton = document.getElementById('thread-branch');
  const deleteButton = document.getElementById('thread-delete');
  const instructions = document.getElementById('project-instructions');
  const bodies = new Map();
  let pendingEdit = null;
  const editBar = document.getElementById('edit-bar');
  document.getElementById('cancel-edit').addEventListener('click', cancelEdit);
  let paintQueued = false;
  let streaming = null;
  let approval = null;
  let confirmTimer;

  const toolbar = document.getElementById('thread-toolbar');
  const instructionsPanel = document.getElementById('project-instructions-panel');

  function logging() {
    return hooks.session.mode === 'project';
  }

  function currentProject() {
    return hooks.session.projects.find((project) => project.id === hooks.session.currentProjectId) || hooks.session.projects[0];
  }

  function syncInstructions() {
    const project = currentProject();
    if (instructionsPanel) instructionsPanel.hidden = !logging();
    if (instructions && document.activeElement !== instructions) instructions.value = logging() ? project.instructions : '';
  }

  instructions?.addEventListener('input', () => {
    if (!logging()) return;
    currentProject().instructions = instructions.value.slice(0, 4000);
    hooks.persist();
  });

  function currentThread() {
    if (!logging()) return hooks.session.chatThread;
    const project = currentProject();
    return project.threads.find((thread) => thread.id === project.currentThreadId) || project.threads[0];
  }

  function titleFrom(messages) {
    const first = messages.find((message) => message.role === 'user');
    return first ? first.content.trim().replace(/\s+/g, ' ').slice(0, 48) : 'New thread';
  }

  function nearBottom() {
    return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 90;
  }

  function scrollToEnd() {
    scroller.scrollTop = scroller.scrollHeight;
  }

  const jump = document.getElementById('jump-latest');
  function updateJump() { jump.hidden = nearBottom(); }
  scroller.addEventListener('scroll', updateJump, { passive: true });
  jump.addEventListener('click', scrollToEnd);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(updateJump).observe(list);

  function resetDelete() {
    clearTimeout(confirmTimer);
    if (!deleteButton) return;
    deleteButton.removeAttribute('data-confirm');
    deleteButton.textContent = 'Delete';
  }

  function fillSelect() {
    const thread = currentThread();
    const running = hooks.isRunning();
    const threads = logging() ? currentProject().threads : [thread];
    if (toolbar) toolbar.hidden = !logging();
    const clearChat = document.getElementById('chat-clear');
    if (clearChat) clearChat.hidden = logging() || !thread.messages.length;
    document.getElementById('save-chat').hidden = logging() || !thread.messages.length;
    document.getElementById('new-thread').hidden = !logging() || !thread.messages.length;
    document.getElementById('dashboard').toggleAttribute('data-chatting', Boolean(thread.messages.length));
    syncInstructions();
    select.replaceChildren(...threads.map((entry) => new Option(entry.title, entry.id)));
    select.value = thread.id;
    select.disabled = running;
    newButton.disabled = running || !thread.messages.length;
    branchButton.disabled = running;
    branchButton.hidden = !thread.messages.length;
    if (deleteButton) {
      deleteButton.disabled = running;
      deleteButton.hidden = !logging() || (currentProject().threads.length < 2 && !thread.messages.length);
    }
  }

  function fillBody(body, message) {
    if (message.role === 'user') {
      body.textContent = message.content;
    } else if (message.status === 'error') {
      body.textContent = message.content;
    } else {
      const shown = message.role === 'assistant'
        ? message.content.replace(/```goliath-edit[\s\S]*$/i, '').trimEnd()
        : message.content;
      body.replaceChildren(renderMarkdown(shown));
    }
  }

  function action(label, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'thread-action';
    button.textContent = label;
    button.addEventListener('click', handler);
    return button;
  }

  const quick = document.getElementById('quick');
  for (const [label, text, shape] of quickPrompts) {
    const button = action(label, () => {
      const prompt = document.getElementById('prompt');
      if (text.length + prompt.value.length > prompt.maxLength) {
        hooks.setFeedback('error', 'Shorten the draft before adding this prompt starter.');
        return;
      }
      hooks.fillPrompt(text + prompt.value);
    });
    button.className = '';
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(icon.namespaceURI, 'path');
    path.setAttribute('d', shape);
    icon.append(path);
    button.prepend(icon);
    quick.append(button);
  }

  /* Turns already on screen. Only a turn that is new to the thread being shown gets the entrance motion,
     so switching threads or re-rendering never replays it. */
  const shown = new Set();
  let shownThread = null;

  // Keep one active answer in the conversation and the other versions out of model context.
  function replies(message) {
    const { versions = [], selected = versions.length, ...current } = message;
    const ordered = versions.slice();
    ordered.splice(selected, 0, current);
    return ordered;
  }

  function versionPicker(thread, message) {
    const group = document.createElement('span');
    group.className = 'reply-versions';
    const count = message.versions.length + 1;
    function arrow(step, label) {
      const index = message.selected + step;
      const button = action(step < 0 ? '‹' : '›', () => {
        if (hooks.isRunning() || thread.messages.at(-1) !== message) return;
        const versions = replies(message);
        const [selected] = versions.splice(index, 1);
        thread.messages[thread.messages.length - 1] = { ...selected, versions, selected: index };
        hooks.persist();
        renderThread();
        hooks.setFeedback('idle', 'Follow-ups will use reply ' + (index + 1) + ' of ' + count + '.');
        const arrows = list.querySelectorAll('.reply-versions button');
        const next = arrows[step < 0 ? 0 : 1];
        (next?.disabled ? list.querySelector('.reply-versions button:enabled') : next)?.focus({ preventScroll: true });
      });
      button.disabled = index < 0 || index >= count;
      button.setAttribute('aria-label', label);
      button.title = label;
      return button;
    }
    group.append(arrow(-1, 'Previous reply'), (message.selected + 1) + ' / ' + count, arrow(1, 'Next reply'));
    return group;
  }

  // Older turns are read-only so comparing them cannot change the meaning of later prompts.
  function olderReplies(message) {
    const details = document.createElement('details');
    details.className = 'reply-history';
    const summary = document.createElement('summary');
    summary.textContent = 'Other replies (' + message.versions.length + ')';
    details.append(summary);
    details.addEventListener('toggle', () => {
      if (!details.open || details.childElementCount > 1) return;
      for (const version of message.versions) {
        const section = document.createElement('section');
        const body = document.createElement('div');
        body.className = 'turn-body';
        fillBody(body, version);
        section.append(paragraph([version.model, version.status === 'complete' ? version.meta : version.status].filter(Boolean).join(' · '), 'turn-meta'),
          body, copyButton('Copy', () => version.content));
        details.append(section);
      }
    });
    return details;
  }

  function renderThread(keepScroll = false) {
    const thread = currentThread();
    const sameThread = shownThread === thread.id;
    if (!sameThread) {
      hooks.onThreadChange?.(thread.id, pendingEdit?.draft);
      pendingEdit = null;
      shown.clear();
      shownThread = thread.id;
    }
    editBar.hidden = !pendingEdit;
    const stick = !keepScroll || nearBottom();
    const running = hooks.isRunning();
    fillSelect();
    bodies.clear();
    list.replaceChildren();
    if (!thread.messages.length) return;
    const editIndex = pendingEdit && pendingEdit.threadId === thread.id
      ? thread.messages.findIndex((message) => message.id === pendingEdit.messageId)
      : -1;
    thread.messages.forEach((message, index) => {
      const isLast = index === thread.messages.length - 1;
      const article = document.createElement('article');
      article.className = 'turn';
      article.dataset.role = message.role;
      article.dataset.status = message.status;
      if (streaming && streaming.id === message.id) article.dataset.streaming = '';
      if (editIndex >= 0 && index >= editIndex) article.dataset.editing = '';
      if (sameThread && !shown.has(message.id)) article.dataset.enter = '';
      shown.add(message.id);
      const head = document.createElement('div');
      head.className = 'turn-head';
      const who = document.createElement('b');
      who.textContent = message.role === 'user' ? 'You' : (message.model ? modelLabel(message.model) : 'Assistant');
      head.append(who);
      const label = message.status === 'error' ? 'Error' : message.status === 'stopped' ? 'Stopped' : '';
      if (label) {
        const tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = label;
        head.append(tag);
      }
      const body = document.createElement('div');
      body.className = 'turn-body';
      fillBody(body, message);
      bodies.set(message.id, body);
      article.append(head, body);
      const isStreaming = streaming && streaming.id === message.id;
      if (!isStreaming) {
        const foot = document.createElement('div');
        foot.className = 'turn-foot';
        if (message.role === 'assistant' && message.meta) {
          const meta = document.createElement('span');
          meta.className = 'turn-meta';
          meta.textContent = message.meta;
          foot.append(meta);
        }
        if (!running && isLast && message.versions?.length) foot.append(versionPicker(thread, message));
        if (message.content.trim()) foot.append(copyButton('Copy', () => message.content));
        if (!running && message.role === 'user') foot.append(action('Edit', () => editMessage(message.id)));
        if (!running && !pendingEdit && isLast) {
          const text = message.role === 'user' ? 'Retry' : message.status === 'complete' ? 'Regenerate' : 'Retry';
          const retry = action(text, () => {
            if ((message.usedTools || message.edit) && !retry.dataset.confirm) {
              retry.dataset.confirm = 'yes';
              retry.textContent = 'Run again with tools?';
              hooks.setFeedback('idle', 'This may repeat actions from the previous run. Select again to confirm.');
              setTimeout(() => {
                delete retry.dataset.confirm;
                retry.textContent = text;
              }, 5000);
              return;
            }
            regenerate();
          });
          retry.title = 'Run with the selected model. Keeps up to ' + replyLimit + ' replies.';
          foot.append(retry);
        }
        if (foot.childElementCount) article.append(foot);
        if (!isLast && message.versions?.length) article.append(olderReplies(message));
      }
      if (message.role === 'assistant' && message.edit && !isStreaming) article.append(renderGitHubEdit(message));
      if (approval && approval.messageId === message.id) article.append(renderApproval());
      list.append(article);
    });
    if (stick) scrollToEnd();
  }

  function paintStreaming() {
    paintQueued = false;
    if (!streaming) return;
    const body = bodies.get(streaming.id);
    if (!body) return;
    const stick = nearBottom();
    fillBody(body, streaming);
    if (stick) scrollToEnd();
  }

  function queuePaint() {
    if (paintQueued) return;
    paintQueued = true;
    (window.requestAnimationFrame || setTimeout)(paintStreaming);
  }

  function showCapabilities() {
    renderThread(true);
  }

  function cancelEdit() {
    if (!pendingEdit || hooks.isRunning()) return false;
    hooks.fillPrompt(pendingEdit.draft);
    pendingEdit = null;
    hooks.setFeedback('idle', 'Edit canceled. The thread is unchanged.');
    renderThread(true);
    return true;
  }

  function addThread(thread) {
    const project = currentProject();
    if (project.threads.length >= threadLimit) {
      const warning = 'Thread limit reached. Delete a thread before adding another.';
      document.getElementById('project-status').textContent = warning;
      hooks.setFeedback('error', warning);
      return false;
    }
    project.threads.unshift(thread);
    project.currentThreadId = thread.id;
    resetDelete();
    hooks.persist();
    renderThread();
    return true;
  }

  function newThread() {
    if (hooks.isRunning()) return false;
    if (!logging()) {
      hooks.session.chatThread = emptyThread();
      renderThread();
      return true;
    }
    if (!currentThread().messages.length) return true;
    return addThread(emptyThread());
  }

  select.addEventListener('change', () => {
    if (hooks.isRunning()) {
      select.value = currentThread().id;
      return;
    }
    currentProject().currentThreadId = select.value;
    resetDelete();
    hooks.persist();
    renderThread();
  });

  newButton.addEventListener('click', () => {
    if (newThread()) document.getElementById('projects').close();
  });

  branchButton.addEventListener('click', () => {
    if (hooks.isRunning()) return;
    const source = currentThread();
    const branch = emptyThread(source.id);
    branch.title = ('Branch of ' + source.title).slice(0, 80);
    branch.messages = structuredClone(source.messages).map((message) => ({ ...message, id: newId() }));
    if (!addThread(branch)) return;
    document.getElementById('projects').close();
    hooks.setFeedback('idle', 'Branched this thread. The original is kept; new replies stay on the branch.');
  });

  if (deleteButton) {
    deleteButton.addEventListener('click', () => {
      if (hooks.isRunning()) return;
      if (!deleteButton.hasAttribute('data-confirm')) {
        deleteButton.setAttribute('data-confirm', '');
        deleteButton.textContent = 'Confirm delete';
        confirmTimer = setTimeout(resetDelete, 4000);
        return;
      }
      resetDelete();
      const gone = currentThread();
      const project = currentProject();
      project.threads = project.threads.filter((thread) => thread.id !== gone.id);
      if (!project.threads.length) project.threads.push(emptyThread());
      project.currentThreadId = project.threads[0].id;
      hooks.persist();
      renderThread();
      hooks.setFeedback('idle', 'Deleted “' + gone.title + '”.');
    });
  }

  // A canceled, failed or interrupted prompt must never become part of an unrelated request.
  function chatMessages(thread) {
    const instructionsText = logging() ? currentProject().instructions.trim() : '';
    const current = thread.messages.at(-1);
    const kept = [{ role: 'user', content: current.content }];
    let remaining = historyBudget - instructionsText.length - current.content.length;
    for (let i = thread.messages.length - 2; i > 0; i -= 1) {
      const answer = thread.messages[i];
      const question = thread.messages[i - 1];
      if (answer.role !== 'assistant' || question.role !== 'user' || answer.status !== 'complete' || !answer.content.trim()) continue;
      const content = answer.content.length > 8000
        ? answer.content.slice(0, 3950) + '\n[… middle omitted …]\n' + answer.content.slice(-4000) : answer.content;
      remaining -= question.content.length + content.length;
      if (remaining < 0) break;
      kept.unshift({ role: 'user', content: question.content }, { role: 'assistant', content });
      i -= 1;
    }
    if (instructionsText) kept.unshift({ role: 'system', content: instructionsText });
    return kept;
  }

  function paragraph(text, className) {
    const node = document.createElement('p');
    node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  /* Files in a change, each with its added and removed lines. Text only: nothing is parsed as HTML. */
  function renderChangeFiles(files) {
    const list = document.createElement('ul');
    list.className = 'change-files';
    for (const file of files) {
      const item = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'change-name';
      name.textContent = file.name;
      const stat = document.createElement('span');
      stat.className = 'change-stat';
      stat.dataset.kind = file.status === 'new' ? 'new' : file.status === 'delete' ? 'delete' : 'change';
      stat.textContent = file.status === 'new' ? 'new' : file.status === 'delete' ? 'deleted' : file.status;
      if (!file.rows || !file.rows.length) {
        item.append(name);
        if (stat.textContent) item.append(stat);
        list.append(item);
        continue;
      }
      const details = document.createElement('details');
      details.open = files.length <= 2;
      const summary = document.createElement('summary');
      summary.append(name, stat);
      const pre = document.createElement('pre');
      pre.className = 'change-diff';
      for (const row of file.rows) {
        const line = document.createElement('span');
        line.dataset.sign = row.sign === '+' ? 'add' : row.sign === '-' ? 'del' : 'at';
        line.textContent = (row.sign === '@' ? '⋯ ' : row.sign + ' ') + row.text + '\n';
        pre.append(line);
      }
      details.append(summary, pre);
      item.append(details);
      list.append(item);
    }
    return list;
  }

  function renderGitHubEdit(message) {
    const edit = message.edit;
    const card = document.createElement('div');
    card.className = 'github-edit';
    card.append(paragraph(edit.repo + (edit.branch ? ' · ' + edit.branch : ''), 'approval-title'), paragraph(edit.message, 'approval-text'));
    card.append(renderChangeFiles(edit.files.map((file) => ({
      name: file.path,
      status: file.edits ? file.edits.length + (file.edits.length === 1 ? ' edit' : ' edits') : 'whole file',
      rows: file.edits
        ? file.edits.flatMap((change) => [{ sign: '-', text: change.find }, { sign: '+', text: change.replace }])
        : [{ sign: '+', text: file.content }]
    }))));
    if (edit.detail) card.append(paragraph(edit.detail, 'approval-note'));
    for (const link of edit.links || []) {
      const anchor = document.createElement('a');
      anchor.href = link.url;
      anchor.textContent = link.text;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      const line = document.createElement('p');
      line.className = 'approval-note';
      line.append(anchor);
      card.append(line);
    }
    const busy = ['committing', 'merging'].includes(edit.status) || hooks.isRunning();
    const row = document.createElement('div');
    row.className = 'tool-approval-actions';
    if (edit.status === 'ready' || edit.status === 'committing') {
      const pull = action(edit.status === 'committing' ? 'Working…' : 'Open pull request', () => hooks.commitGitHub?.(message, 'pull'));
      pull.dataset.primary = '';
      pull.disabled = busy;
      const direct = action('Commit to ' + (edit.branch || 'main'), () => hooks.commitGitHub?.(message, 'direct'));
      direct.disabled = busy;
      row.append(pull, direct);
    } else if (edit.status === 'pr-open' || edit.status === 'merging') {
      const merge = action(edit.status === 'merging' ? 'Merging…' : 'Merge and publish', () => hooks.commitGitHub?.(message, 'merge'));
      merge.dataset.primary = '';
      merge.disabled = busy;
      row.append(merge);
    } else {
      const done = action(edit.status === 'merged' ? 'Merged' : 'Committed', () => {});
      done.disabled = true;
      row.append(done);
    }
    card.append(row);
    return card;
  }

  /* A tool call waiting for the user's answer, shown under the reply that made it. */
  function renderApproval() {
    const card = document.createElement('div');
    card.className = 'github-edit tool-approval';
    const view = approval.view;
    card.append(paragraph(view ? view.title : 'Run ' + approval.label + '?', 'approval-title'));
    if (view) {
      if (view.text) card.append(paragraph(view.text, 'approval-text'));
      for (const note of view.notes || []) {
        const line = paragraph(note, 'approval-note');
        if (note.startsWith('⚠')) line.dataset.warn = '';
        card.append(line);
      }
      if (view.files?.length) card.append(renderChangeFiles(view.files));
    } else {
      const input = JSON.stringify(approval.args || {}, null, 2);
      if (input !== '{}') {
        const pre = document.createElement('pre');
        pre.textContent = input;
        card.append(pre);
      }
    }
    const row = document.createElement('div');
    row.className = 'tool-approval-actions';
    const allow = action('Allow', () => approval?.answer(true));
    allow.dataset.primary = '';
    row.append(allow);
    if (approval.allowTool) {
      row.append(action('Allow this tool for this run', approval.allowTool));
    }
    row.append(action('Deny', () => approval?.answer(false)));
    card.append(row);
    queueMicrotask(() => { if (card.isConnected) card.scrollIntoView({ block: 'nearest' }); });
    return card;
  }

  function askApproval(run, assistant, request) {
    return new Promise((resolve) => {
      if (run.controller.signal.aborted) return resolve(false);
      if (request.tool && run.allowedTools?.has(request.tool)) return resolve(true);
      /* Waiting on the user is not the model going silent, so keep the stall timer from ending the run. */
      const keepAlive = setInterval(() => run.touch?.(), 30000);
      const onAbort = () => answer(false);
      function answer(allowed) {
        if (!approval || approval.answer !== answer) return;
        clearInterval(keepAlive);
        run.controller.signal.removeEventListener('abort', onAbort);
        approval = null;
        run.touch?.();
        hooks.setFeedback('running', allowed ? 'Running ' + request.label + '…' : 'Declined ' + request.label + '.');
        renderThread(true);
        resolve(allowed);
      }
      // Only the very same MCP tool can be reused, and only until this run ends.
      const allowTool = request.tool && request.allowAlways !== false ? () => {
        run.allowedTools ??= new Set();
        run.allowedTools.add(request.tool);
        answer(true);
      } : null;
      approval = { messageId: assistant.id, label: request.label, args: request.args, view: request.view || null, allowTool, answer };
      run.controller.signal.addEventListener('abort', onAbort);
      hooks.setFeedback('running', 'Allow ' + request.label + '? Choose Allow or Deny under the reply.');
      window.goliathDisplay?.push('Waiting for approval · ' + request.label, 'queued');
      renderThread(true);
    });
  }

  function describe(startedAt, firstAt, usage) {
    const end = performance.now();
    const seconds = (end - startedAt) / 1000;
    const parts = [];
    const tokens = usage && usage.completionTokens;
    if (tokens > 0) {
      parts.push(tokens + (tokens === 1 ? ' token' : ' tokens'));
      const span = (end - (firstAt || startedAt)) / 1000;
      if (span > 0.2) parts.push((tokens / span).toFixed(tokens / span < 10 ? 1 : 0) + ' tok/s');
    }
    parts.push(seconds.toFixed(seconds < 10 ? 1 : 0) + 's');
    return parts.join(' · ');
  }

  function checkpoint() {
    if (streaming && logging()) hooks.persist();
  }
  window.addEventListener('pagehide', checkpoint);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) checkpoint();
  });

  async function runAssistant(run, thread, previous = null) {
    const assistant = {
      id: newId(),
      role: 'assistant',
      content: '',
      status: 'partial',
      model: (run.agent ? run.agent.name + ' · ' : '') + modelLabel(run.model.id),
      meta: '',
      createdAt: new Date().toISOString()
    };
    if (previous && (previous.status !== 'error' || previous.versions?.length)) {
      const versions = replies(previous);
      if (versions.length === replyLimit) versions.splice(previous.selected === 0 ? 1 : 0, 1);
      assistant.versions = versions;
      assistant.selected = versions.length;
    }
    const request = chatMessages(thread);
    thread.messages.push(assistant);
    thread.messages = thread.messages.slice(-40);
    streaming = assistant;
    renderThread();
    const startedAt = performance.now();
    let firstAt = 0;
    let savedAt = startedAt;
    const info = {
      onProgress: () => run.touch?.(),
      onTool: (label) => {
        assistant.usedTools = true;
        window.goliathDisplay?.push(label, 'running');
      },
      approve: (request) => askApproval(run, assistant, request),
      agent: run.agent || null,
      onStep: (progress) => hooks.onAgentStep?.(run, progress),
      onPlan: (plan) => hooks.onAgentPlan?.(run, plan)
    };
    try {
      const text = await generateLocalReply(run.model, request, run.controller.signal, (partial) => {
        if (!firstAt) firstAt = performance.now();
        hooks.onReplyText?.(partial, partial.length - assistant.content.length);
        assistant.content = partial;
        if (logging() && performance.now() - savedAt >= 2500) {
          savedAt = performance.now();
          checkpoint();
        }
        run.touch?.();
        queuePaint();
      }, info);
      const prepared = splitGitHubEdit(text, run.githubTarget);
      assistant.content = prepared.text;
      if (prepared.edit) assistant.edit = prepared.edit;
      assistant.status = 'complete';
      assistant.meta = (run.agent && info.steps ? info.steps + (info.steps === 1 ? ' step · ' : ' steps · ') : '')
        + describe(startedAt, firstAt, info.usage) + (info.toolNote ? ' · ' + info.toolNote : '');
      thread.title = titleFrom(thread.messages);
      return { result: 'complete', text: prepared.text, meta: assistant.meta };
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || run.controller.signal.reason?.name === 'TimeoutError';
      const reason = timedOut ? 'The model stopped responding, so the request was ended.' : (error?.message || 'The model request failed.');
      if (previous && previous.status !== 'error' && !assistant.usedTools) {
        thread.messages[thread.messages.length - 1] = previous;
        if (run.controller.signal.aborted && !timedOut) return { result: 'stopped', restored: true };
        return { result: 'error', text: reason + ' Your previous reply is still here.' };
      }
      if (run.controller.signal.aborted && !timedOut) {
        if (!assistant.content.trim() && assistant.usedTools) assistant.content = 'Stopped during tool use. Check the results before retrying.';
        if (!assistant.content.trim()) {
          thread.messages = thread.messages.filter((message) => message.id !== assistant.id);
        } else {
          assistant.status = 'stopped';
        }
        return { result: 'stopped', text: assistant.content };
      }
      if (assistant.content.trim()) {
        assistant.status = 'stopped';
      } else {
        assistant.status = 'error';
        assistant.content = reason;
      }
      return { result: 'error', text: reason };
    } finally {
      streaming = null;
      hooks.persist();
    }
  }

  async function send(run) {
    let thread = currentThread();
    if (pendingEdit && pendingEdit.threadId === thread.id) {
      const index = thread.messages.findIndex((message) => message.id === pendingEdit.messageId);
      if (index >= 0) thread.messages = thread.messages.slice(0, index);
      if (pendingEdit.draft) hooks.fillPrompt(pendingEdit.draft);
    }
    pendingEdit = null;
    thread = currentThread();
    thread.messages.push({
      id: newId(),
      role: 'user',
      content: run.command,
      status: 'complete',
      model: null,
      createdAt: new Date().toISOString()
    });
    thread.title = titleFrom(thread.messages);
    thread.messages = thread.messages.slice(-messageLimit);
    hooks.persist();
    return runAssistant(run, thread);
  }

  function editMessage(id) {
    const thread = currentThread();
    const message = thread.messages.find((entry) => entry.id === id);
    if (!message || message.role !== 'user' || hooks.isRunning()) return;
    pendingEdit = { threadId: thread.id, messageId: id, draft: pendingEdit?.draft ?? hooks.getDraft() };
    hooks.fillPrompt(message.content);
    renderThread(true);
    hooks.setFeedback('idle', '');
  }

  async function regenerate() {
    if (hooks.isRunning()) return;
    if (!hooks.getModel()) {
      hooks.setFeedback('error', 'Connect a model to try again.');
      return;
    }
    const thread = currentThread();
    const last = thread.messages[thread.messages.length - 1];
    const user = last?.role === 'assistant' ? thread.messages[thread.messages.length - 2] : last;
    if (user?.role !== 'user') {
      hooks.setFeedback('error', 'There is no prompt to run again.');
      return;
    }
    const run = hooks.beginRun(user.content);
    if (!run) return;
    pendingEdit = null;
    if (last.role === 'assistant') thread.messages.pop();
    const outcome = await runAssistant(run, thread, last.role === 'assistant' ? last : null);
    hooks.finish(run, outcome);
  }

  function recordExchange(command, reply) {
    const thread = currentThread();
    const now = new Date().toISOString();
    thread.messages.push(
      { id: newId(), role: 'user', content: command, status: 'complete', model: null, createdAt: now },
      { id: newId(), role: 'assistant', content: reply, status: 'complete', model: 'Goliath', createdAt: now }
    );
    thread.messages = thread.messages.slice(-40);
    thread.title = titleFrom(thread.messages);
    hooks.persist();
    renderThread();
  }

  renderThread();
  return {
    send,
    renderThread,
    showCapabilities,
    recordExchange,
    cancelEdit,
    newThread,
    refresh() {
      resetDelete();
      renderThread();
    },
    isEditing: () => Boolean(pendingEdit)
  };
}
