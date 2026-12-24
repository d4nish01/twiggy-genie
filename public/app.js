/**
 * Genie web client. No framework, no build step: it talks to the same HTTP API
 * the MCP server wraps, and renders the tool trace as it streams.
 */

const $ = (selector) => document.querySelector(selector);
const state = {
  token: localStorage.getItem('twiggy_token') || '',
  user: null,
  conversationId: '',
  streaming: false,
};

/* ------------------------------- auth ------------------------------- */

function showAuth() {
  $('#auth').hidden = false;
  $('#workspace').hidden = true;
  $('#logout').hidden = true;
}

function showWorkspace() {
  $('#auth').hidden = true;
  $('#workspace').hidden = false;
  $('#logout').hidden = false;
  $('#profile-line').textContent = `${state.user.name} · ${state.user.city} · ${state.user.diet}${
    state.user.allergens.length ? ` · no ${state.user.allergens.join(', ')}` : ''
  } · budget ₹${state.user.budget}`;
}

async function api(path, options = {}) {
  const headers = { 'content-type': 'application/json', ...(options.headers || {}) };
  if (state.token) headers.authorization = `Bearer ${state.token}`;
  const response = await fetch(path, { ...options, headers });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error?.message || `Request failed (${response.status})`);
  return body;
}

let authMode = 'login';

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    authMode = tab.dataset.tab;
    document.querySelectorAll('.tab').forEach((other) => other.classList.toggle('active', other === tab));
    $('#signup-fields').hidden = authMode !== 'signup';
    $('#auth-submit').textContent = authMode === 'signup' ? 'Create account' : 'Sign in';
  });
});

$('#auth-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  const payload = Object.fromEntries(form.entries());
  if (payload.allergens) {
    payload.allergens = String(payload.allergens)
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
  } else {
    delete payload.allergens;
  }
  if (payload.budget) payload.budget = Number(payload.budget);
  try {
    $('#auth-error').hidden = true;
    const path = authMode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
    const body = await api(path, { method: 'POST', body: JSON.stringify(payload) });
    state.token = body.token;
    state.user = body.user;
    localStorage.setItem('twiggy_token', state.token);
    showWorkspace();
    greet();
  } catch (error) {
    $('#auth-error').textContent = error.message;
    $('#auth-error').hidden = false;
  }
});

$('#logout').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  state.token = '';
  state.user = null;
  localStorage.removeItem('twiggy_token');
  showAuth();
});

/* ------------------------------- chat ------------------------------- */

function addMessage(role, text = '') {
  const element = document.createElement('div');
  element.className = `msg ${role}`;
  element.textContent = text;
  $('#messages').appendChild(element);
  $('#messages').scrollTop = $('#messages').scrollHeight;
  return element;
}

function greet() {
  $('#messages').innerHTML = '';
  addMessage('agent', `Hi ${state.user.name.split(' ')[0]}. What are you in the mood for?`);
  loadCart();
}

function renderTraceEntry(name, args, ok, summary) {
  const item = document.createElement('li');
  if (ok === false) item.className = 'fail';
  const label = document.createElement('strong');
  label.textContent = name;
  item.appendChild(label);
  if (args && Object.keys(args).length) {
    const code = document.createElement('code');
    code.textContent = JSON.stringify(args);
    item.appendChild(code);
  }
  if (summary) {
    const note = document.createElement('div');
    note.className = 'muted small';
    note.textContent = summary;
    item.appendChild(note);
  }
  $('#trace').appendChild(item);
}

async function loadCart() {
  try {
    const cart = await api('/api/cart');
    renderCart(cart);
  } catch {
    /* signed out or empty */
  }
}

function renderCart(cart) {
  const node = $('#cart');
  if (!cart || cart.empty) {
    node.className = 'cart empty';
    node.textContent = 'Nothing here yet.';
    return;
  }
  node.className = 'cart';
  node.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'cart-meta';
  head.textContent = cart.restaurant ? cart.restaurant.name : '';
  node.appendChild(head);

  cart.items.forEach((item) => {
    const line = document.createElement('div');
    line.className = 'cart-line';
    const left = document.createElement('span');
    left.textContent = `${item.quantity} × ${item.name}`;
    const right = document.createElement('span');
    right.textContent = `₹${item.line_total}`;
    line.append(left, right);
    node.appendChild(line);
  });

  const total = document.createElement('div');
  total.className = 'cart-total';
  total.innerHTML = `<span>Total</span><span>₹${cart.totals.total}</span>`;
  node.appendChild(total);

  const meta = document.createElement('div');
  meta.className = 'cart-meta';
  meta.textContent = `Delivery ₹${cart.totals.delivery_fee} · tax ₹${cart.totals.tax} · about ${cart.eta_minutes} min`;
  node.appendChild(meta);
}

async function sendMessage(text) {
  if (!text.trim() || state.streaming) return;
  state.streaming = true;
  $('#send').disabled = true;
  addMessage('user', text);
  $('#chat-input').value = '';

  const agentNode = addMessage('agent', '');
  const caret = document.createElement('span');
  caret.className = 'typing';
  agentNode.appendChild(caret);
  let buffer = '';

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${state.token}` },
      body: JSON.stringify({ message: text, conversation_id: state.conversationId }),
    });

    if (!response.ok || !response.body) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body?.error?.message || 'Genie is unavailable right now.');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      const frames = pending.split('\n\n');
      pending = frames.pop() || '';

      for (const frame of frames) {
        const eventLine = frame.split('\n').find((line) => line.startsWith('event:'));
        const dataLine = frame.split('\n').find((line) => line.startsWith('data:'));
        if (!eventLine || !dataLine) continue;
        const event = eventLine.slice(6).trim();
        let payload;
        try { payload = JSON.parse(dataLine.slice(5).trim()); } catch { continue; }

        if (event === 'session') {
          state.conversationId = payload.conversation_id;
        } else if (event === 'token') {
          buffer += payload.text;
          agentNode.textContent = buffer;
          agentNode.appendChild(caret);
          $('#messages').scrollTop = $('#messages').scrollHeight;
        } else if (event === 'tool_call') {
          renderTraceEntry(payload.name, payload.args, undefined, 'running…');
        } else if (event === 'tool_result') {
          const last = $('#trace').lastElementChild;
          if (last) last.remove();
          renderTraceEntry(payload.name, null, payload.ok, payload.summary);
        } else if (event === 'cart') {
          renderCart(payload);
        } else if (event === 'error') {
          buffer += `\n${payload.message}`;
          agentNode.textContent = buffer;
        }
      }
    }
  } catch (error) {
    buffer += (buffer ? '\n' : '') + error.message;
  } finally {
    caret.remove();
    if (!buffer.trim()) agentNode.textContent = '(no reply)';
    speak(buffer);
    state.streaming = false;
    $('#send').disabled = false;
    $('#messages').scrollTop = $('#messages').scrollHeight;
  }
}

$('#chat-form').addEventListener('submit', (event) => {
  event.preventDefault();
  sendMessage($('#chat-input').value);
});

$('#suggestions').addEventListener('click', (event) => {
  if (event.target.tagName === 'BUTTON') sendMessage(event.target.textContent);
});

/* --------------------------- voice (bonus) --------------------------- */

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let speakReplies = false;

if (SpeechRecognition) {
  const mic = $('#mic');
  mic.hidden = false;
  const recognition = new SpeechRecognition();
  recognition.lang = 'en-IN';
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  mic.addEventListener('click', () => {
    mic.textContent = '●';
    try {
      recognition.start();
    } catch {
      mic.textContent = '🎙';
    }
  });
  recognition.addEventListener('result', (event) => {
    const transcript = event.results[0][0].transcript;
    $('#chat-input').value = transcript;
    mic.textContent = '🎙';
    sendMessage(transcript);
  });
  recognition.addEventListener('error', () => {
    mic.textContent = '🎙';
  });
}

if ('speechSynthesis' in window) {
  const toggle = $('#speak-toggle');
  toggle.hidden = false;
  toggle.addEventListener('click', () => {
    speakReplies = !speakReplies;
    toggle.textContent = speakReplies ? '🔊 Speaking' : '🔈 Speak';
  });
}

function speak(text) {
  if (!speakReplies || !('speechSynthesis' in window) || !text.trim()) return;
  const utterance = new SpeechSynthesisUtterance(text.slice(0, 600));
  utterance.lang = 'en-IN';
  utterance.rate = 1.02;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utterance);
}

/* Suggestions that fit the time of day. */
(function timeAwareSuggestions() {
  const hour = new Date().getHours();
  const first = hour < 11
    ? 'Breakfast under ₹200 that arrives in 30 minutes'
    : hour < 16
      ? 'A light lunch under ₹250, no dairy'
      : hour < 19
        ? 'Something to snack on under ₹150'
        : 'Dinner for two, not too spicy';
  const buttons = document.querySelectorAll('#suggestions button');
  if (buttons[0]) buttons[0].textContent = first;
})();

$('#new-chat').addEventListener('click', () => {
  state.conversationId = '';
  $('#messages').innerHTML = '';
  $('#trace').innerHTML = '';
  greet();
});

/* ------------------------------ boot ------------------------------ */

(async function boot() {
  if (!state.token) return showAuth();
  try {
    const body = await api('/api/me');
    state.user = body.user;
    showWorkspace();
    greet();
  } catch {
    state.token = '';
    localStorage.removeItem('twiggy_token');
    showAuth();
  }
})();
