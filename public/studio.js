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
  $('#download').textContent = turns.some(turn => turn.sourceId === id) ? 'Скачать снимок ZIP' : 'Скачать ZIP';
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
  function addVersion(id,source = false) {
    numbers.set(id,numbers.size + 1);
    const label = 'Версия ' + numbers.size + (source ? ' · Исходник' : '');
    const button = element('button',label);
    button.dataset.version = id;
    button.onclick = () => preview(id);
    messages.append(button);
    $('select').prepend(new Option(label,id));
  }
  for (const turn of turns) {
    if (turn.parent) messages.append(element('small','На основе версии ' + numbers.get(turn.parent)));
    messages.append(userMessage(turn.prompt,turn.attachment));
    if (turn.sourceId) addVersion(turn.sourceId,true);
    messages.append(element('p',turn.reply));
    if (turn.ready) addVersion(turn.id);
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
    selectFile();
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
let selectedFile = null;
const units = new Intl.NumberFormat('ru-RU', { maximumFractionDigits:1 });

function fileCard(file) {
  const card = element('div','','attachment');
  const icon = element('span','ZIP','zip');
  if (file.thumbnail) {
    const image = document.createElement('img');
    image.alt = '';
    image.src = file.thumbnail;
    card.append(image);
  } else card.append(icon);
  const info = element('div','','fileInfo');
  const name = element('strong',file.name);
  name.title = file.name;
  const size = file.size < 1024 * 1024
    ? Math.ceil(file.size / 1024) + ' КБ'
    : units.format(file.size / 1024 / 1024) + ' МБ';
  info.append(name,element('small',size));
  card.append(info);
  return card;
}

function userMessage(prompt,file) {
  const message = element('div','','user');
  if (file) message.append(fileCard(file));
  message.append(element('p',prompt));
  return message;
}

function selectFile(file) {
  upload.value = '';
  if (file && (!/\.(zip|png|jpe?g|webp)$/i.test(file.name) || !file.size)) {
    return report(Error('Выберите непустой ZIP, PNG, JPEG или WebP'));
  }
  if (file?.size > 20 * 1024 * 1024) return report(Error('Размер файла до 20 МБ'));
  if (selectedFile?.thumbnail) URL.revokeObjectURL(selectedFile.thumbnail);
  selectedFile = null;
  $('textarea').required = !file;
  $('#attached').hidden = !file;
  $('#attachmentPreview').replaceChildren();
  if (file) {
    $('#error').hidden = true;
    const thumbnail = /\.zip$/i.test(file.name) ? null : URL.createObjectURL(file);
    selectedFile = { file, name:file.name, size:file.size, thumbnail };
    $('#attachmentPreview').append(fileCard(selectedFile));
  }
}
upload.onchange = () => {
  if (upload.files.length && !loading) selectFile(upload.files[0]);
};
$('#clear').onclick = () => selectFile();

const chatPanel = $('#chat');
document.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  const inside = chatPanel.contains(event.target) && !loading;
  event.dataTransfer.dropEffect = inside ? 'copy' : 'none';
  chatPanel.classList.toggle('dragging',inside);
});
chatPanel.addEventListener('dragleave',event => {
  if (!chatPanel.contains(event.relatedTarget)) chatPanel.classList.remove('dragging');
});
document.addEventListener('drop',event => {
  chatPanel.classList.remove('dragging');
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  if (loading || !chatPanel.contains(event.target)) return;
  const files = event.dataTransfer.files;
  if (files.length !== 1) return report(Error('Перетащите один файл'));
  selectFile(files[0]);
  $('textarea').focus();
});

async function attachment(file) {
  if (!file) return;
  if (file.size > 20 * 1024 * 1024) throw Error('Размер файла до 20 МБ');
  const reader = new FileReader();
  const data = await new Promise((resolve,reject) => {
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(Error('Не удалось прочитать файл'));
    reader.readAsDataURL(file);
  });
  return { data, name:file.name, zip:/\.zip$/i.test(file.name) };
}

$('#composer').onsubmit = async event => {
  event.preventDefault();
  if (loading) return;
  loading = true;
  $('#error').hidden = true;
  const prompt = $('textarea').value.trim() || (selectedFile ? 'Опиши этот референс без изменений.' : '');
  const parent = version;
  const question = userMessage(prompt,selectedFile);
  const pending = element('p','DeepSeek готовит ответ…','pending');
  $('#messages').append(question,pending);
  pending.scrollIntoView({ block:'nearest' });
  for (const control of $('#composer').elements) control.disabled = true;
  try {
    const file = await attachment(selectedFile?.file);
    const result = await request('/api/studio',{ chat, parent, prompt, file });
    chat = result.chat;
    turns = result.turns;
    $('#composer').reset();
    selectFile();
    const last = turns.at(-1);
    render(last.ready ? last.id : last.sourceId || parent);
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
  if (turns.some(turn => turn.sourceId === version)) {
    downloadZip(version, '').catch(report);
    return;
  }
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
    await downloadZip(id,offer);
    offers.set(id,offer);
    offers.set(chat,offer);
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

async function downloadZip(id,offer) {
  const blob = await request('/api/studio/' + id + '/zip',{ offer });
  const link = document.createElement('a');
  link.download = (offer ? 'landing-' : 'snapshot-') + id + '.zip';
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href),30000);
}
