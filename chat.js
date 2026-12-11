function setupChat(hooks) {
  const list = document.getElementById('thread');
  const toolbar = document.getElementById('thread-toolbar');
  const select = document.getElementById('thread-id');
  const branchButton = document.getElementById('thread-branch');
  const instructions = document.getElementById('project-instructions');
  const capabilities = document.getElementById('model-capabilities');
  let streamingId = null;

  instructions.value = hooks.session.projectInstructions;
  instructions.addEventListener('input', () => {
    hooks.session.projectInstructions = instructions.value.slice(0, 4000);
    hooks.persist();
  });

  function currentThread() {
    return hooks.session.threads.find((thread) => thread.id === hooks.session.currentThreadId) || hooks.session.threads[0];
  }

  function titleFrom(messages) {
    const first = messages.find((message) => message.role === 'user');
    return first ? first.content.trim().slice(0, 48) : 'New thread';
  }

  function fillSelect() {
    select.replaceChildren(...hooks.session.threads.map((thread) => new Option(thread.title, thread.id)));
    select.value = currentThread().id;
    branchButton.hidden = !currentThread().messages.length;
  }

  function renderThread() {
    const thread = currentThread();
    fillSelect();
    const hasMessages = thread.messages.length > 0;
    toolbar.hidden = !hooks.getModel();
    list.hidden = !hasMessages;
    list.replaceChildren();
    for (const message of thread.messages) {
      const article = document.createElement('article');
      article.className = 'turn';
      article.dataset.role = message.role;
      article.dataset.status = message.status;
      const head = document.createElement('div');
      head.className = 'turn-head';
      const who = document.createElement('b');
      who.textContent = message.role === 'user' ? 'You' : (message.model || 'Assistant');
      head.append(who);
      if (message.status === 'partial') {
        const tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = 'Partial';
        head.append(tag);
      }
      if (message.status === 'error') {
        const tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = 'Error';
        head.append(tag);
      }
      const body = document.createElement('div');
      body.className = 'turn-body';
      body.textContent = message.content || (message.role === 'assistant' ? '…' : '');
      article.append(head, body);
      if (!hooks.isRunning() && message.role === 'user') {
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.className = 'thread-action';
        edit.textContent = 'Edit';
        edit.addEventListener('click', () => editMessage(message.id));
        article.append(edit);
      }
      if (!hooks.isRunning() && message.role === 'assistant' && message === thread.messages.at(-1)) {
        const regen = document.createElement('button');
        regen.type = 'button';
        regen.className = 'thread-action';
        regen.textContent = message.status === 'complete' ? 'Regenerate' : 'Retry';
        regen.addEventListener('click', () => regenerate());
        article.append(regen);
      }
      list.append(article);
    }
    if (hasMessages) list.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }

  function showCapabilities(model) {
    const name = model ? providerName(model) : null;
    const cap = name ? modelAdapter.capabilities[name] : null;
    if (!capabilities) {
      renderThread();
      return;
    }
    capabilities.hidden = !cap;
    if (!cap) {
      capabilities.replaceChildren();
      renderThread();
      return;
    }
    capabilities.replaceChildren();
    const intro = document.createElement('p');
    intro.textContent = cap.label + ' adapter: streaming and system instructions are supported. ' + cap.unsupported;
    capabilities.append(intro);
    renderThread();
  }

  select.addEventListener('change', () => {
    if (hooks.isRunning()) {
      select.value = currentThread().id;
      return;
    }
    hooks.session.currentThreadId = select.value;
    hooks.persist();
    renderThread();
  });

  document.getElementById('thread-new').addEventListener('click', () => {
    if (hooks.isRunning()) return;
    const thread = emptyThread();
    hooks.session.threads.unshift(thread);
    hooks.session.threads.length = Math.min(hooks.session.threads.length, 20);
    hooks.session.currentThreadId = thread.id;
    hooks.persist();
    renderThread();
  });

  branchButton.addEventListener('click', () => {
    if (hooks.isRunning()) return;
    const source = currentThread();
    const branch = emptyThread(source.id);
    branch.title = 'Branch of ' + source.title;
    branch.messages = source.messages.map((message) => ({ ...message, id: newId() }));
    hooks.session.threads.unshift(branch);
    hooks.session.threads.length = Math.min(hooks.session.threads.length, 20);
    hooks.session.currentThreadId = branch.id;
    hooks.persist();
    renderThread();
    hooks.setFeedback('idle', 'Branched this thread. History is kept; new replies stay on the branch.');
  });

  function chatMessages(thread) {
    const messages = [];
    const instructionsText = hooks.session.projectInstructions.trim();
    if (instructionsText) messages.push({ role: 'system', content: instructionsText });
    for (const message of thread.messages) {
      if (message.role === 'assistant' && message.status !== 'complete') continue;
      if (!message.content.trim()) continue;
      messages.push({ role: message.role, content: message.content });
    }
    return messages;
  }

  async function runAssistant(run, thread) {
    const assistant = {
      id: newId(),
      role: 'assistant',
      content: '',
      status: 'partial',
      model: run.model.id,
      createdAt: new Date().toISOString()
    };
    thread.messages.push(assistant);
    thread.messages = thread.messages.slice(-40);
    streamingId = assistant.id;
    renderThread();
    try {
      const text = await generateLocalReply(run.model, chatMessages(thread), run.controller.signal, (partial) => {
        assistant.content = partial;
        renderThread();
      });
      assistant.content = text;
      assistant.status = 'complete';
      thread.title = titleFrom(thread.messages);
      hooks.persist();
      renderThread();
      return { result: 'complete', text };
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || run.controller.signal.reason?.name === 'TimeoutError';
      if (run.controller.signal.aborted && !timedOut) {
        if (!assistant.content.trim()) {
          thread.messages = thread.messages.filter((message) => message.id !== assistant.id);
        } else {
          assistant.status = 'stopped';
        }
        hooks.persist();
        renderThread();
        return { result: 'stopped', text: assistant.content };
      }
      assistant.status = 'error';
      assistant.content = assistant.content.trim() || (timedOut ? 'The model request timed out.' : error.message);
      hooks.persist();
      renderThread();
      return { result: 'error', text: timedOut ? 'The model request timed out.' : error.message };
    } finally {
      streamingId = null;
    }
  }

  async function send(run) {
    const thread = currentThread();
    thread.messages.push({
      id: newId(),
      role: 'user',
      content: run.command,
      status: 'complete',
      model: null,
      createdAt: new Date().toISOString()
    });
    thread.title = titleFrom(thread.messages);
    hooks.persist();
    return runAssistant(run, thread);
  }

  function editMessage(id) {
    const thread = currentThread();
    const index = thread.messages.findIndex((message) => message.id === id);
    if (index < 0 || thread.messages[index].role !== 'user') return;
    hooks.fillPrompt(thread.messages[index].content);
    thread.messages = thread.messages.slice(0, index);
    hooks.persist();
    renderThread();
    hooks.setFeedback('idle', 'Edit the prompt and run it again. Later turns on this thread were removed.');
  }

  async function regenerate() {
    if (!hooks.getModel()) {
      hooks.setFeedback('error', 'Connect a local model to regenerate.');
      return;
    }
    const thread = currentThread();
    const last = thread.messages.at(-1);
    if (last?.role === 'assistant') thread.messages.pop();
    const user = thread.messages.at(-1);
    if (user?.role !== 'user') {
      hooks.setFeedback('error', 'There is no prompt to regenerate.');
      return;
    }
    const run = hooks.beginRun(user.content);
    if (!run) return;
    const outcome = await runAssistant(run, thread);
    hooks.finish(run, outcome.result, outcome.text);
  }

  function recordExchange(command, reply) {
    const thread = currentThread();
    const now = new Date().toISOString();
    thread.messages.push({
      id: newId(),
      role: 'user',
      content: command,
      status: 'complete',
      model: null,
      createdAt: now
    });
    thread.messages.push({
      id: newId(),
      role: 'assistant',
      content: reply,
      status: 'complete',
      model: 'Goliath',
      createdAt: now
    });
    thread.messages = thread.messages.slice(-40);
    thread.title = titleFrom(thread.messages);
    hooks.persist();
    renderThread();
  }

  renderThread();
  return { send, renderThread, showCapabilities, recordExchange };
}
