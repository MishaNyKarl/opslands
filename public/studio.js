const $ = selector => document.querySelector(selector);
let chat = null;
let turns = [];
let version = '';
let loading = false;
const offers = new Map();

function report(error) {
  $('#error').hidden = false;
  $('#error').textContent = error.message;
}
$('#error').onclick = () => $('#error').hidden = true;

async function request(path, data) {
  const response = await fetch(path, data ? {
    method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(data)
  } : {});
  if (response.status === 401) location.reload();
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    throw Error(details.error || 'Ошибка сервера ' + response.status);
  }
  return response.headers.get('Content-Type').includes('application/zip') ? response.blob() : response.json();
}

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function preview(id) {
  version = id;
  $('select').value = id;
  $('#canvas header').hidden = !id;
  $('#empty').hidden = Boolean(id);
  $('iframe').hidden = !id;
  if (id) {
    $('#open').href = '/api/studio/' + id + '/preview';
    $('iframe').src = $('#open').href;
  } else $('iframe').removeAttribute('src');
  for (const button of document.querySelectorAll('[data-version]')) {
    button.classList.toggle('selected', button.dataset.version === id);
  }
}

function render(selected) {
  const messages = $('#messages');
  messages.replaceChildren();
  $('select').replaceChildren();
  if (!turns.length) {
    const intro = element('div', '', 'intro');
    intro.append(element('h2','Какой ленд соберём?'), element('p','Укажите продукт, страну, язык и условия оффера. Можно приложить текст из ZIP или скриншот для DeepSeek.'));
    messages.append(intro);
  }
  const numbers = new Map();
  for (const turn of turns) {
    if (turn.parent) messages.append(element('small','На основе версии ' + numbers.get(turn.parent)));
    messages.append(element('p',turn.prompt,'user'),element('p',turn.reply));
    if (turn.ready) {
      numbers.set(turn.id, numbers.size + 1);
      const label = 'Версия ' + numbers.size;
      const button = element('button',label);
      button.dataset.version = turn.id;
      button.onclick = () => preview(turn.id);
      messages.append(button);
      $('select').prepend(new Option(label,turn.id));
    }
  }
  preview(selected || $('select').options[0]?.value || '');
  messages.scrollTop = messages.scrollHeight;
  for (const button of $('nav').children) button.classList.toggle('selected',button.dataset.chat === chat);
}

async function switchChat(id) {
  if (loading) return;
  loading = true;
  try {
    const result = id ? await request('/api/studio/' + id + '/history') : { turns:[] };
    chat = id;
    turns = result.turns;
    $('#composer').reset();
    updateFile();
    render();
  } catch (error) { report(error); }
  finally { loading = false; }
}

async function sidebar() {
  const result = await request('/api/studio');
  $('#model').textContent = result.personal || result.enabled ? result.model.split('/').pop() + ' ⚙' : 'Подключить OpenRouter';
  $('#keyStatus').textContent = result.personal ? 'Выбран личный ключ' : result.enabled ? 'Используется ключ сервера' : 'Ключ ещё не задан';
  $('#forget').hidden = !result.personal;
  $('nav').replaceChildren();
  for (const item of result.chats) {
    const button = element('button',item.title,chat === item.chat ? 'selected' : '');
    button.dataset.chat = item.chat;
    button.onclick = () => switchChat(item.chat);
    $('nav').append(button);
  }
  return result.chats;
}

const upload = $('[type=file]');
function updateFile() {
  $('#filename').textContent = upload.files[0]?.name || '＋ ZIP или скриншот';
  $('#clear').hidden = !upload.files.length;
}
upload.onchange = updateFile;
$('#clear').onclick = () => { upload.value = ''; updateFile(); };

async function attachment(file) {
  if (!file) return;
  if (file.size > 20 * 1024 * 1024) throw Error('Размер файла до 20 МБ');
  const reader = new FileReader();
  const data = await new Promise((resolve,reject) => {
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(Error('Не удалось прочитать файл'));
    reader.readAsDataURL(file);
  });
  return { data, zip:/\.zip$/i.test(file.name) };
}

$('#composer').onsubmit = async event => {
  event.preventDefault();
  if (loading) return;
  loading = true;
  $('#error').hidden = true;
  const prompt = $('textarea').value.trim();
  const parent = version;
  const question = element('p',prompt,'user');
  const pending = element('p','DeepSeek готовит ответ…','pending');
  $('#messages').append(question,pending);
  pending.scrollIntoView({ block:'nearest' });
  for (const control of $('#composer').elements) control.disabled = true;
  try {
    const file = await attachment(upload.files[0]);
    const result = await request('/api/studio',{ chat, parent, prompt, file });
    chat = result.chat;
    turns = result.turns;
    $('#composer').reset();
    updateFile();
    render(turns.at(-1).ready ? turns.at(-1).id : parent);
    await sidebar();
  } catch (error) {
    question.remove();
    pending.remove();
    report(error);
  } finally {
    for (const control of $('#composer').elements) control.disabled = false;
    loading = false;
    $('textarea').focus();
  }
};
$('textarea').onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('#composer').requestSubmit();
  }
};
$('#new').onclick = () => switchChat(null);
$('select').onchange = event => preview(event.target.value);
$('#size').onclick = () => {
  const mobile = $('iframe').classList.toggle('mobile');
  $('#size').setAttribute('aria-pressed',String(mobile));
  $('#size').textContent = mobile ? 'На всю ширину' : 'Телефон';
};
$('#download').onclick = () => {
  $('#revision').textContent = $('select').selectedOptions[0].text;
  $('#export').dataset.id = version;
  $('[name=offer]').value = offers.get(version) || offers.get(chat) || '';
  $('dialog').showModal();
};
$('#close').onclick = () => $('dialog').close();
$('#export').onsubmit = async event => {
  event.preventDefault();
  const id = $('#export').dataset.id;
  const offer = $('[name=offer]').value.trim();
  try {
    const blob = await request('/api/studio/' + id + '/zip',{ offer });
    offers.set(id,offer);
    offers.set(chat,offer);
    const link = document.createElement('a');
    link.download = 'landing-' + id + '.zip';
    link.href = URL.createObjectURL(blob);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href),30000);
    $('dialog').close();
  } catch (error) { $('dialog').close(); report(error); }
};
$('#logout').onclick = async () => {
  try { await request('/api/auth/logout',{}); location.reload(); }
  catch (error) { report(error); }
};

try {
  const auth = await request('/api/auth/me');
  if (auth.user) {
    $('main').hidden = false;
    const chats = await sidebar();
    await switchChat(chats[0]?.chat || null);
  } else {
    $('#login').hidden = false;
    if (!auth.ssoEnabled) {
      $('#loginStatus').textContent = 'Вход через OpsVault временно недоступен';
      $('#login a').hidden = true;
    } else if (location.search.includes('opsvault=error')) $('#loginStatus').textContent = 'Не удалось войти. Повторите попытку.';
  }
} catch (error) { report(error); }

$('#model').onclick = () => $('#credentials').showModal();
$('#credentials').onclose = () => $('#keyForm').reset();
$('#cancelKey').onclick = () => $('#credentials').close();
async function setKey(key) {
  $('#credentials').close();
  try {
    await request('/api/studio/key',{ key });
    await sidebar();
  } catch (error) { report(error); }
}
$('#forget').onclick = () => setKey('');
$('#keyForm').onsubmit = event => {
  event.preventDefault();
  setKey($('[name=key]').value.trim());
};
