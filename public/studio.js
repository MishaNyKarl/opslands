const $ = selector => document.querySelector(selector);
const showingLandings = ['/landings','/library'].includes(location.pathname);
let selectedGroup = null;
let isAdmin = false;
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

let redirecting = false;
function signInAgain() {
  if (redirecting) return;
  redirecting = true;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  $('main').hidden = true;
  $('#login').hidden = false;
  $('#loginStatus').textContent = 'Сессия завершена. Войдите через OpsVault ещё раз.';
  // A persistent denial after SSO must leave a usable manual login.
  try {
    const key = 'opslands.lastReauth';
    if (Date.now() - Number(sessionStorage.getItem(key)) < 60000) return;
    sessionStorage.setItem(key, String(Date.now()));
  } catch { /* SSO also works when web storage is unavailable. */ }
  location.replace('/auth/opsvault/login');
}

async function request(path, data, signal) {
  const response = await fetch(path, data ? {
    method:'POST', signal, headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(data)
  } : {});
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    if (details.code === 'OPSVAULT_REAUTH' || response.status === 401) {
      signInAgain();
      throw Error('Сессия завершена. Войдите через OpsVault ещё раз.');
    }
    throw Object.assign(Error(details.error || 'Ошибка сервера ' + response.status),{ status:response.status });
  }
  return response.headers.get('Content-Type').includes('application/zip') ? response.blob() : response.json();
}

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function isProject(id) {
  if (showingLandings) return selectedGroup?.versions.some(item => item.id === id && item.project);
  return turns.some(turn => (turn.sourceId === id && turn.attachment?.project) || (turn.id === id && turn.changes));
}

function isSource(id) {
  return showingLandings ? selectedGroup?.versions.some(item => item.id === id && item.source) :
    turns.some(turn => turn.sourceId === id);
}

const main = $('main');
const narrow = matchMedia('(max-width:700px)');
const divider = $('#divider');
const expand = $('#expandPreview');
let collapsed = narrow.matches;
let scriptsEnabled = true;

function loadPreview() {
  const previous = $('iframe');
  const url = $('#open').href;
  if (previous.src === url) return;
  const frame = previous.cloneNode(false);
  frame.setAttribute('sandbox',!$('#live').hidden && scriptsEnabled ? 'allow-scripts' : '');
  frame.src = url;
  previous.replaceWith(frame);
}
$('#live').onclick = () => {
  scriptsEnabled = !scriptsEnabled;
  preview(version);
};
$('#restart').onclick = () => { $('iframe').src = $('#open').href; };

function setView(view) {
  const full = view === 'full';
  main.dataset.view = view;
  $('#canvas').hidden = view === 'chat';
  $('#showPreview').hidden = !version || view !== 'chat';
  expand.setAttribute('aria-pressed',String(full));
  expand.title = full ? 'Свернуть (Esc)' : 'На весь экран';
  expand.setAttribute('aria-label',expand.title);
  if (!full && document.fullscreenElement === document.documentElement) {
    document.exitFullscreen().catch(() => {});
  }
  if (view === 'split') updateDivider();
}

function reveal() {
  collapsed = false;
  loadPreview();
  setView('split');
  $('#versions').focus();
}

$('#showPreview').onclick = reveal;
$('#hidePreview').onclick = () => {
  collapsed = true;
  setView('chat');
  $('#showPreview').focus();
};
expand.onclick = async () => {
  if (main.dataset.view === 'full') return setView('split');
  setView('full');
  try { await document.documentElement.requestFullscreen(); }
  catch { /* The full-window layout also works without browser fullscreen. */ }
};
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && main.dataset.view === 'full') setView('split');
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || $('dialog[open]') || $('#chatMenu').matches(':popover-open')) return;
  if (main.dataset.view === 'full') setView('split');
  else if (main.dataset.view === 'split' && narrow.matches) $('#hidePreview').click();
});

function updateDivider() {
  const width = Math.round($('#chat').getBoundingClientRect().width);
  divider.setAttribute('aria-valuenow',String(width));
  divider.setAttribute('aria-valuetext',width + ' пикселей');
  divider.setAttribute('aria-valuemin','320');
  divider.setAttribute('aria-valuemax',String(Math.round(main.clientWidth - $('#chat').offsetLeft - 320)));
}
function resizeChat(width) {
  main.style.setProperty('--chat-width',width + 'px');
  updateDivider();
}
divider.onpointerdown = event => {
  if (event.button !== 0) return;
  divider.setPointerCapture(event.pointerId);
  main.classList.add('resizing');
};
divider.onpointermove = event => {
  if (divider.hasPointerCapture(event.pointerId)) resizeChat(event.clientX - $('#chat').offsetLeft);
};
divider.onlostpointercapture = () => main.classList.remove('resizing');
divider.ondblclick = () => {
  main.style.removeProperty('--chat-width');
  updateDivider();
};
divider.onkeydown = event => {
  if (event.key === 'Enter') return divider.ondblclick();
  if (!['ArrowLeft','ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  resizeChat($('#chat').offsetWidth + (event.key === 'ArrowLeft' ? -32 : 32));
};
window.addEventListener('resize', () => {
  if (main.dataset.view === 'split') updateDivider();
});

function preview(id, explicit = false) {
  const item = selectedGroup?.versions.find(item => item.id === id);
  $('#prepareLanding').hidden = !id || showingLandings;
  $('#download').hidden = Boolean(item?.entry);
  $('#backToChat').hidden = !selectedGroup?.chat;
  if (selectedGroup?.chat) $('#backToChat').href = '/?chat=' + selectedGroup.chat + '&version=' + id;
  version = id;
  $('#versions').value = id;
  if (explicit) collapsed = false;
  setView(!id || collapsed ? 'chat' : main.dataset.view === 'full' ? 'full' : 'split');
  $('#download').textContent = isProject(id) ? 'Скачать проект ZIP' : isSource(id) ? 'Скачать снимок ZIP' : 'Скачать ZIP';
  if (!showingLandings) {
    $('textarea').placeholder = isProject(id) ? 'Что изменить на странице?' : 'Задайте вопрос или опишите правку…';
  }
  $('iframe').hidden = !id;
  if (id) {
    const interactive = isProject(id) || /\.html?$/i.test(item?.entry || '');
    $('#live').hidden = $('#restart').hidden = !interactive;
    $('#live').setAttribute('aria-pressed',String(scriptsEnabled));
    $('#live').textContent = scriptsEnabled ? 'JS вкл.' : 'JS выкл.';
    const path = item?.entry
      ? '/preview/' + id + '/' + item.entry.split('/').map(encodeURIComponent).join('/')
      : '/api/studio/' + id + '/preview';
    $('#open').href = path + (interactive && scriptsEnabled ? '?js=1' : '');
    if (!collapsed) loadPreview();
    else if ($('iframe').src !== $('#open').href) $('iframe').removeAttribute('src');
    if (explicit && narrow.matches) $('#versions').focus();
  } else $('iframe').removeAttribute('src');
  for (const button of document.querySelectorAll('[data-version]')) {
    button.classList.toggle('selected', button.dataset.version === id);
  }
}

function dialogButton(params) {
  const button = element('button','Открыть диалог');
  button.type = 'button';
  button.onclick = async () => {
    const modal = $('#conversation');
    const list = $('#transcript');
    const loading = element('small','Загрузка…');
    list.replaceChildren(loading);
    modal.onclose = () => list.replaceChildren();
    modal.showModal();
    try {
      const result = await request('/api/studio/dialog?' + new URLSearchParams(params));
      if (!loading.isConnected) return;
      if (!result.turns.length) {
        loading.textContent = 'Нет сохранённых сообщений.';
        return;
      }
      loading.remove();
      renderTurns(list,result.turns,true);
      list.scrollTop = 0;
    } catch (error) { loading.textContent = error.message; }
  };
  return button;
}

function renderTurns(messages,turns,readonly) {
  const numbers = new Map();
  function addVersion(id,source = false,filename = '',prepared = false,generated = false) {
    numbers.set(id,numbers.size + 1);
    const label = 'Версия ' + numbers.size + (source ? ' · Оригинал' + (filename ? ' · ' + filename : '') : prepared ? ' · Сборка для сервера' : generated ? ' · Лендинг' : ' · Правки');
    if (readonly) {
      const link = element('a',label + ' ↗');
      link.href = '/api/studio/' + id + '/preview?js=1';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      messages.append(link);
      return;
    }
    const button = element('button',label,source ? 'origin' : '');
    button.dataset.version = id;
    button.onclick = () => preview(id,true);
    messages.append(button);
    $('#versions').prepend(new Option(label,id));
  }
  for (const turn of turns) {
    if (readonly) messages.append(element('small',new Date(turn.created).toLocaleString('ru-RU')));
    if (!turn.sourceId && turn.parent && numbers.has(turn.parent)) messages.append(element('small','На основе версии ' + numbers.get(turn.parent)));
    messages.append(userMessage(turn.prompt,turn.attachments || (turn.attachment ? [turn.attachment] : [])));
    if (turn.sourceId) addVersion(turn.sourceId,true,turn.attachment?.name);
    const reply = element('div','','reply');
    // Only the server-rendered Markdown field may contain markup.
    if (turn.replyHtml) reply.innerHTML = turn.replyHtml;
    else reply.textContent = turn.reply;
    messages.append(reply);
    if (turn.ready) {
      if (turn.sourceId) messages.append(element('small','На основе версии ' + numbers.get(turn.sourceId)));
      addVersion(turn.id,false,'',turn.prepared,turn.generated);
    }
    if (!turn.ready && numbers.size) messages.append(element('small','Файлы без изменений'));
    if (isAdmin && turn.changes?.length) {
      const changes = element('details','','changes');
      changes.append(element('summary','Изменённые файлы · ' + turn.changes.length));
      for (const path of turn.changes) changes.append(element('div',path));
      messages.append(changes);
    }
  }
}

function render(selected) {
  const messages = $('#messages');
  messages.replaceChildren();
  $('#versions').replaceChildren();
  if (!turns.length) {
    const intro = element('div', '', 'intro');
    intro.append(element('h2','Что сделаем с лендингом?'), element('p','Прикрепите ZIP, HTML, PHP или фото. Для правок по образцу добавьте два ZIP. Первый — основной ленд, второй — образец.'),
      element('small','Код и изображения передаются в OpenRouter. Удалите ключи и персональные данные перед загрузкой.'));
    messages.append(intro);
  }
  renderTurns(messages,turns,false);
  const options = Array.from($('#versions').options);
  $('#editBase').replaceChildren(new Option(options.length ? 'Последнюю · версия ' + options.length : 'Последнюю',''),
    ...options.slice(1).map(option => new Option(option.text,option.value)));
  $('#baseChoice').hidden = options.length < 2;
  preview(selected || options[0]?.value || '');
  messages.scrollTop = messages.scrollHeight;
  for (const button of $('nav').children) button.classList.toggle('selected',button.dataset.chat === chat);
}

async function switchChat(id,selected) {
  if (loading) return;
  loading = true;
  try {
    const result = id ? await request('/api/studio/' + id + '/history') : { turns:[] };
    collapsed = narrow.matches && !selected;
    chat = id;
    turns = result.turns;
    $('#composer').reset();
    clearFiles();
    render(turns.some(turn => turn.sourceId === selected || (turn.ready && turn.id === selected)) ? selected : null);
  } catch (error) { report(error); }
  finally { loading = false; }
}

async function sidebar() {
  const result = await request('/api/studio');
  $('#model').textContent = result.personal || result.enabled ? result.model.split('/').pop() + ' ⚙' : 'Подключить OpenRouter';
  $('#keyStatus').textContent = result.personal ? 'Выбран личный ключ' : result.enabled ? 'Используется общий ключ' : 'Ключ ещё не задан';
  $('#forget').hidden = !result.personal;
  $('#chatMenu').hidePopover();
  $('nav').replaceChildren();
  for (const item of result.chats) {
    const row = element('div','','chatRow');
    row.dataset.chat = item.chat;
    row.classList.toggle('selected',chat === item.chat);
    const button = element('button',item.title,'chatName');
    button.title = item.title;
    button.onclick = () => {
      if (showingLandings) location.assign('/?chat=' + item.chat);
      else switchChat(item.chat);
    };
    const more = element('button','⋯','chatMore');
    more.setAttribute('aria-label','Действия с чатом «' + item.title + '»');
    more.popoverTargetElement = $('#chatMenu');
    more.onclick = () => {
      menuItem = item;
      const rect = more.getBoundingClientRect();
      const menu = $('#chatMenu');
      menu.style.left = Math.max(8,Math.min(innerWidth - 192,rect.left)) + 'px';
      menu.style.top = (rect.bottom + 110 < innerHeight ? rect.bottom + 4 : rect.top - 108) + 'px';
    };
    row.append(button,more);
    $('nav').append(row);
  }
  if (generation) promoteChat(generation.origin);
  return result.chats;
}

function promoteChat(id) {
  const nav = $('nav');
  const row = Array.from(nav.children).find(item => item.dataset.chat === id);
  if (!row) return;
  nav.prepend(row);
  nav.scrollTo(0,0);
}

let menuItem;
const chatDialog = $('#chatDialog');
function editChat(deleting) {
  $('#chatMenu').hidePopover();
  const item = menuItem;
  const title = $('#chatTitle');
  const confirm = $('#confirmChat');
  const cancel = $('#cancelChat');
  $('#chatHeading').textContent = deleting ? 'Удалить чат?' : 'Переименовать чат';
  title.hidden = title.disabled = deleting;
  title.value = item.title;
  $('#chatWarning').hidden = !deleting;
  $('#chatWarning').textContent = 'Чат «' + item.title + '», его вложения и все версии в разделе «Лендинги» будут удалены без возможности восстановления. Файлы на сайте останутся.';
  $('#chatError').textContent = '';
  confirm.textContent = deleting ? 'Удалить чат' : 'Сохранить';
  confirm.classList.toggle('danger',deleting);
  cancel.onclick = () => chatDialog.close();
  chatDialog.oncancel = event => { if (confirm.disabled) event.preventDefault(); };
  $('#chatForm').onsubmit = async event => {
    event.preventDefault();
    if (confirm.disabled) return;
    if (deleting && (loading || generation?.origin === item.chat)) {
      $('#chatError').textContent = 'Дождитесь завершения задачи или остановите её.';
      return;
    }
    confirm.disabled = cancel.disabled = true;
    try {
      await request('/api/studio/' + item.chat + (deleting ? '/delete' : '/rename'),deleting ? {} : { title:title.value });
      chatDialog.close();
      if (deleting) {
        offers.delete(item.chat);
        if (showingLandings) return location.reload();
        if ($('#jobAction').dataset.chat === item.chat) {
          $('#jobStatus').hidden = true;
          $('#jobAction').onclick = null;
        }
        if (chat === item.chat) await switchChat(null);
      }
      await sidebar();
    } catch (error) {
      if (chatDialog.open) $('#chatError').textContent = error.message;
      else report(error);
    } finally { confirm.disabled = cancel.disabled = false; }
  };
  chatDialog.showModal();
  if (deleting) cancel.focus();
  else title.select();
}
$('#renameChat').onclick = () => editChat(false);
$('#deleteChat').onclick = () => editChat(true);
$('nav').onscroll = () => $('#chatMenu').hidePopover();

const upload = $('[type=file]');
const selectedFiles = [];
const units = new Intl.NumberFormat('ru-RU', { maximumFractionDigits:1 });

function fileCard(file) {
  const card = element('div','','attachment');
  const type = file.type || file.name?.match(/\.(php|html?)$/i)?.[1].toUpperCase();
  const icon = element('span',file.thumbnail || file.image ? 'Фото' : type || 'ZIP','zip');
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
  const role = file.primary ? 'Основной ленд' : file.sample ? 'Образец' : '';
  info.append(name,element('small',role ? role + ' · ' + size : size));
  card.append(info);
  return card;
}

function userMessage(prompt,files) {
  const message = element('div','','user');
  for (const file of files) message.append(fileCard(file));
  message.append(element('p',prompt));
  return message;
}

function refreshFiles() {
  const list = $('#attachmentPreview');
  list.replaceChildren();
  $('textarea').required = !selectedFiles.length;
  $('#attached').hidden = !selectedFiles.length;
  $('#baseChoice').hidden = $('#versions').options.length < 2 || selectedFiles.some(item => item.zip);
  const total = selectedFiles.reduce((sum,item) => sum + item.size,0);
  $('#fileCount').textContent = 'Файлов ' + selectedFiles.length + ' · ' + units.format(total / 1048576) + ' из 20 МБ';
  const hasCode = selectedFiles.some(item => !item.zip && !item.thumbnail);
  if (selectedFiles.some(item => /\.php$/i.test(item.name))) {
    list.append(element('small','В предпросмотре видна только разметка. PHP-код доступен для анализа и правок.'));
  }
  if (hasCode && turns.some(turn => turn.sourceId) && !selectedFiles.some(item => item.zip)) {
    list.append(element('small','Файлы добавятся к выбранной версии. Одноимённые файлы заменятся в новой версии.'));
  }
  const archives = selectedFiles.filter(item => item.zip);
  for (const item of selectedFiles) {
    item.primary = archives.length === 2 && item === archives[0];
    item.sample = item === archives[1];
    const card = fileCard(item);
    const remove = element('button','×','removeFile');
    remove.type = 'button';
    remove.setAttribute('aria-label','Убрать ' + item.name);
    remove.onclick = () => {
      if (loading) return;
      selectedFiles.splice(selectedFiles.indexOf(item),1);
      if (item.thumbnail) URL.revokeObjectURL(item.thumbnail);
      refreshFiles();
      $('#error').hidden = true;
    };
    card.append(remove);
    list.append(card);
  }
  if (archives.length === 2) {
    const swap = element('button','Поменять ZIP местами','file');
    swap.type = 'button';
    swap.onclick = () => {
      if (loading || generation) return;
      const [a,b] = archives.map(item => selectedFiles.indexOf(item));
      [selectedFiles[a],selectedFiles[b]] = [selectedFiles[b],selectedFiles[a]];
      refreshFiles();
    };
    list.append(swap);
  }
}

function clearFiles() {
  for (const item of selectedFiles) if (item.thumbnail) URL.revokeObjectURL(item.thumbnail);
  selectedFiles.length = 0;
  refreshFiles();
}

function addFiles(files) {
  const issues = new Set();
  for (const file of files) {
    const zip = /\.zip$/i.test(file.name);
    const code = /\.(php|html?)$/i.test(file.name);
    if (!/\.(zip|php|html?|png|jpe?g|webp)$/i.test(file.name) || !file.size) {
      issues.add('Выберите непустые ZIP, HTML, PHP, PNG, JPEG или WebP.');
    } else if (code && selectedFiles.some(item => item.name === file.name)) {
      issues.add('Файл с этим именем уже прикреплён. Чтобы заменить его, удалите предыдущий.');
    } else if (zip && selectedFiles.filter(item => item.zip).length >= 2) {
      issues.add('Можно прикрепить два ZIP. Основной ленд и образец уже добавлены.');
    } else if (selectedFiles.length >= 10 || selectedFiles.reduce((n,item) => n + item.size,file.size) > 20 * 1048576) {
      issues.add('Часть файлов не добавлена. Лимит сообщения — 10 файлов и 20 МБ суммарно.');
    } else {
      selectedFiles.push({ file,zip,name:file.name,size:file.size,thumbnail:zip || code ? null : URL.createObjectURL(file) });
    }
  }
  refreshFiles();
  const list = $('#attachmentPreview');
  list.scrollTop = list.scrollHeight;
  $('#error').hidden = true;
  if (issues.size) report(Error([...issues].join(' ')));
}
upload.onchange = () => {
  if (!loading && !generation) addFiles(Array.from(upload.files));
  upload.value = '';
};

const chatPanel = $('#chat');
document.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  const inside = !showingLandings && chatPanel.contains(event.target) && !loading && !generation;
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
  if (showingLandings || loading || generation || !chatPanel.contains(event.target)) return;
  addFiles(event.dataTransfer.files);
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

let generation = null;
const jobPath = task => '/api/studio/jobs/' + task;

function generating(value) {
  $('#composer').classList.toggle('busy',value);
  for (const control of $('#composer').elements) control.disabled = value && control.id !== 'stop';
  $('#stop').hidden = !value;
  $('#send').hidden = value;
  $('#jobStatus').hidden = !value;
  $('#jobStatus').classList.toggle('running',value);
  $('#jobAction').hidden = true;
}

function statusText(job) {
  const purpose = { create:'Создаю лендинг', format:'Исправляю формат ответа', translate:'Перевожу текст страницы', edit:'DeepSeek готовит ответ', read:'Читаю исходники', repair:'Уточняю место правки', continue:'Продолжаю правки' };
  const labels = { queued:'Задача принята', validation:'Проверяю запрос', reference:'Разбираю вложения',
    openrouter:purpose[job.purpose] || 'Запрашиваю модель', page:'Проверяю изменения', save:'Сохраняю результат' };
  const seconds = Math.max(0,Math.floor((Date.now() - job.started)/1000));
  return [labels[job.stage] || 'Обрабатываю задачу',job.batch && 'часть ' + job.batch + (job.parts ? ' из ' + job.parts : ''),
    isAdmin && job.call && 'запрос ' + job.call,Math.floor(seconds/60) + ':' + String(seconds%60).padStart(2,'0')].filter(Boolean).join(' · ');
}

function drawJob(job) {
  $('#jobLabel').textContent = generation.stopping ? 'Останавливаю задачу…' : statusText(job);
  $('#jobNote').textContent = 'Можно закрыть вкладку. Задача продолжится на сервере.';
  const away = chat !== generation.origin;
  if (!away && !generation.question?.isConnected && generation.pending) {
    const { prompt,attachments } = generation.pending;
    generation.question = userMessage(prompt,attachments);
    $('#messages .intro')?.remove();
    $('#messages').append(generation.question);
    generation.question.scrollIntoView({ block:'nearest' });
  }
  $('#jobAction').hidden = !away;
  $('#jobAction').textContent = 'К задаче';
  $('#jobAction').dataset.chat = generation.origin || '';
  $('#jobAction').onclick = () => switchChat(generation.origin,job.parent);
}

function decodeFiles(files) {
  return files.map(file => {
    const data = Uint8Array.fromBase64 ? Uint8Array.fromBase64(file.data) :
      Uint8Array.from(atob(file.data),char => char.charCodeAt(0));
    const type = file.zip ? 'application/zip' : /\.(php|html?)$/i.test(file.name) ? 'text/plain' : /\.png$/i.test(file.name) ? 'image/png' :
      /\.webp$/i.test(file.name) ? 'image/webp' : 'image/jpeg';
    return new File([data],file.name,{ type });
  });
}

async function openResult(job,local) {
  if (loading || generation) return;
  loading = true;
  try {
    const ok = job.state === 'ok';
    const draft = ok ? null : local || (await request(jobPath(job.task) + '/draft')).draft;
    const history = job.chat ? await request('/api/studio/' + job.chat + '/history') : { turns:[] };
    const files = draft ? (draft.originals || decodeFiles(draft.files || [])) : [];
    chat = job.chat;
    turns = history.turns;
    $('#composer').reset();
    clearFiles();
    render(ok ? job.version : job.parent);
    if (draft) {
      if (draft.parent && Array.from($('#editBase').options).some(o => o.value === draft.parent)) $('#editBase').value = draft.parent;
      $('textarea').value = draft.prompt;
      addFiles(files);
    }
    if (!ok) {
      if (job.state === 'interrupted') report(Error('Сервер перезапущен. Проверьте черновик и отправьте его снова.'));
      else if (job.error) report(Error(job.error));
      if (!narrow.matches) $('textarea').focus();
    }
    $('#jobStatus').hidden = true;
    $('#jobAction').onclick = null;
    request(jobPath(job.task) + '/ack',{}).catch(report);
    if (ok) sidebar().catch(report);
  } catch (error) { report(error); }
  finally { loading = false; }
}

function finish(job,current = generation) {
  const { origin,local,question } = current;
  generation = null;
  question?.remove();
  generating(false);
  const ok = job.state === 'ok';
  $('#jobStatus').hidden = false;
  $('#jobLabel').textContent = ok ? 'Ответ готов' : job.state === 'cancelled' ? 'Задача отменена' : 'Задача остановлена';
  $('#jobNote').textContent = ok ? 'Результат сохранён в чате.' : 'Можно отредактировать запрос и повторить.';
  $('#jobAction').hidden = false;
  $('#jobAction').textContent = ok ? 'Открыть' : 'Вернуть черновик';
  $('#jobAction').dataset.chat = job.chat || '';
  $('#jobAction').onclick = () => openResult(job,local);
  const open = chat === origin && !current.defer;
  if (open) openResult(job,local);
  if (!ok || !open) sidebar().catch(report);
}

async function pollJob(current) {
  if (generation !== current) return;
  let delay = 1800;
  try {
    const { job } = await request(jobPath(current.task),null,AbortSignal.timeout(15000));
    if (generation !== current) return;
    if (!job) {
      if (++current.misses < 3) throw Error('Жду подтверждения');
      generation = null;
      current.question?.remove();
      generating(false);
      sidebar().catch(report);
      report(Error('Сервер не подтвердил задачу. Проверьте историю перед повторной отправкой.'));
      return;
    }
    current.misses = 0;
    if (job.state !== 'running' && !loading) return finish(job);
    drawJob(job);
  } catch {
    $('#jobLabel').textContent = 'Восстанавливаю связь…';
    $('#jobNote').textContent = 'Проверю состояние задачи без повторной отправки.';
    delay = 4500;
  }
  setTimeout(() => pollJob(current),delay);
}

$('#stop').onclick = async () => {
  const current = generation;
  if (!current || current.stopping) return;
  current.stopping = true;
  $('#jobLabel').textContent = 'Останавливаю задачу…';
  if (!current.accepted) return;
  try { await request('/api/studio/cancel',{ task:current.task }); }
  catch (error) { current.stopping = false; report(error); }
};

function observe(current,job) {
  generation = current;
  current.accepted = true;
  promoteChat(current.origin);
  current.misses = 0;
  generating(true);
  if (job) drawJob(job);
  if (current.stopping) {
    current.stopping = false;
    $('#stop').click();
  }
  pollJob(current);
}

$('#composer').onsubmit = async event => {
  event.preventDefault();
  if (loading || generation) return;
  loading = true;
  $('#error').hidden = true;
  const prompt = $('textarea').value.trim() || (selectedFiles.length ? 'Изучи вложения и опиши их содержимое.' : '');
  const command = /^(?:пожалуйста,?\s+)?(?:проработа(?:й|ть) (?:ленд(?:инг)?|страницу)|подготовь (?:ленд(?:инг)?|страницу)(?: к запуску| к заливке| для сервера)?|(?:добавь|подключи) (?:логи|логирование) и метрики)(?:\s+(?:в )?верси[юия]\s*(\d+))?[.!]?$/iu.exec(prompt);
  if (!selectedFiles.length && command) {
    loading = false;
    return openPreparation(true,command[1]);
  }
  const task = crypto.randomUUID();
  const question = userMessage(prompt,selectedFiles);
  $('#jobAction').onclick = null;
  const pending = { prompt,attachments:selectedFiles.map(item => ({ name:item.name,size:item.size,image:!!item.thumbnail,primary:item.primary,sample:item.sample })) };
  const current = { task,origin:chat,question,pending,local:{ prompt,parent:$('#editBase').value,originals:selectedFiles.map(item => item.file) } };
  generation = current;
  generating(true);
  $('#jobLabel').textContent = 'Загружаю задачу…';
  $('#jobNote').textContent = 'Дождитесь подтверждения перед закрытием вкладки.';
  $('#messages').append(question);
  question.scrollIntoView({ block:'nearest' });
  const parent = $('#editBase').value || null;
  let submitted = false;
  try {
    const files = await Promise.all(current.local.originals.map(attachment));
    if (current.stopping) throw Error('Отменено');
    submitted = true;
    const job = await request('/api/studio/jobs',{ chat,parent,prompt,files,task },AbortSignal.timeout(90000));
    observe(current,job);
  } catch (error) {
    if (submitted && (!error.status || error.status >= 500)) {
      observe(current,null);
    } else {
      question.remove();
      generation = null;
      generating(false);
      if (!current.stopping) report(error);
    }
  } finally { loading = false; }
};
$('textarea').onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('#composer').requestSubmit();
  }
};
$('#new').onclick = () => showingLandings ? location.assign('/?new=1') : switchChat(null);
let preparation;
async function openPreparation(command = false,number) {
  if (loading || generation) return report(Error('Дождитесь окончания текущей задачи.'));
  const options = Array.from($('#versions').options);
  const parent = $('#editBase').value || options[0]?.value;
  const item = number ? options[options.length - Number(number)] : options.find(option => option.value === parent);
  if (!item) return report(Error(number ? 'Такой версии нет.' : 'Сначала создайте ленд или загрузите ZIP, HTML или PHP.'));
  const draft = { chat,parent:item.value,command };
  preparation = draft;
  $('#error').hidden = true;
  $('#releaseForm').reset();
  $('#prepareVersion').textContent = 'Основа сборки — ' + item.text;
  $('#releaseError').textContent = 'Проверяю версию…';
  $('#buildRelease').disabled = true;
  $('#prepareInfo').showModal();
  try {
    const hints = await request('/api/studio/prepare',{ ...draft,inspect:true });
    if (preparation !== draft) return;
    $('#releaseOffer').value = hints.offer || offers.get(chat) || '';
    $('#releaseThanks').value = hints.thanks || 'Thank you! Your request has been received.';
    $('#releaseError').textContent = '';
    $('#buildRelease').disabled = false;
    $('#releaseOffer').focus();
  } catch (error) {
    if (preparation === draft) $('#releaseError').textContent = error.message;
  }
}
$('#prepareLanding').onclick = () => openPreparation();
$('#cancelRelease').onclick = () => $('#prepareInfo').close();
$('#prepareInfo').oncancel = event => { if (loading) event.preventDefault(); };
$('#prepareInfo').onclose = () => { preparation = null; };
$('#releaseForm').onsubmit = async event => {
  event.preventDefault();
  if (!preparation || loading || $('#buildRelease').disabled) return;
  loading = true;
  $('#buildRelease').disabled = $('#cancelRelease').disabled = true;
  $('#releaseError').textContent = 'Собираю версию…';
  const offer = $('#releaseOffer').value.trim();
  try {
    const result = await request('/api/studio/prepare',{ ...preparation,offer,thanks:$('#releaseThanks').value });
    if (preparation.command) $('textarea').value = '';
    offers.set(chat,offer);
    turns = result.turns;
    collapsed = false;
    render(result.version);
    refreshFiles();
    $('#prepareInfo').close();
    sidebar().catch(report);
  } catch (error) { $('#releaseError').textContent = error.message; }
  finally {
    $('#buildRelease').disabled = $('#cancelRelease').disabled = false;
    loading = false;
  }
};
$('#versions').onchange = event => preview(event.target.value);
$('#size').onclick = () => {
  const mobile = $('iframe').classList.toggle('mobile');
  $('#size').setAttribute('aria-pressed',String(mobile));
  $('#size').textContent = mobile ? 'На всю ширину' : 'Телефон';
};
$('#download').onclick = () => {
  if (isProject(version) || isSource(version)) {
    downloadZip(version, '').catch(report);
    return;
  }
  $('#revision').textContent = $('#versions').selectedOptions[0].text;
  $('#export').dataset.id = version;
  $('[name=offer]').value = offers.get(version) || offers.get(selectedGroup || chat) || '';
  $('#exportDialog').showModal();
};
$('#close').onclick = () => $('#exportDialog').close();
$('#export').onsubmit = async event => {
  event.preventDefault();
  const id = $('#export').dataset.id;
  const offer = $('[name=offer]').value.trim();
  try {
    await downloadZip(id,offer);
    offers.set(id,offer);
    offers.set(selectedGroup || chat,offer);
    $('#exportDialog').close();
  } catch (error) { $('#exportDialog').close(); report(error); }
};
$('#logout').onclick = async () => {
  try { await request('/api/auth/logout',{}); location.reload(); }
  catch (error) { report(error); }
};

try {
  const auth = await request('/api/auth/me');
  if (auth.user) {
    $('main').hidden = false;
    isAdmin = auth.user.role === 'admin';
    $('#journalButton').hidden = !isAdmin;
    const chats = await sidebar();
    if (showingLandings) await showLandings(auth.user.role === 'admin');
    else {
      const query = new URLSearchParams(location.search);
      const target = chats.find(item => item.chat === query.get('chat')) || chats[0];
      const { job } = await request('/api/studio/jobs').catch(error => { report(error); return {}; });
      const requested = query.has('chat') || query.has('new');
      const id = job && !requested ? job.chat : query.has('new') ? null : target?.chat || null;
      if (job && job.state !== 'running' && !requested) {
        await openResult(job);
      } else {
        await switchChat(id,query.get('version') || (job?.chat === id ? job.version || job.parent : null));
        if (job?.state === 'running') observe({ task:job.task,origin:job.chat,pending:job },job);
        else if (job) finish(job,{ origin:job.chat,defer:true });
      }
      if (query.has('chat') || query.has('new')) history.replaceState(null,'','/');
    }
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
  link.download = (isProject(id) ? 'project-' : offer ? 'landing-' : 'snapshot-') + id + '.zip';
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href),30000);
}

const keyTypes = { local:'Без модели', shared:'Общий', server:'Общий из окружения', missing:'Не задан', personal:'Личный' };
const actions = { prepare:'Сборка', chat:'Чат', check:'Проверка', replace:'Замена', remove:'Удаление' };
const stages = {
  settings:'Настройки', verify:'Проверка ключа', key_save:'Сохранение ключа',
  validation:'Проверка запроса', reference:'Разбор файла', openrouter:'OpenRouter',
  response:'Разбор ответа', page:'Проверка страницы', save:'Сохранение версии'
};
const statuses = { ok:'Успех', cancelled:'Отменено', running:'В работе', error:'Ошибка', interrupted:'Прервано' };
let events = [];
function showEvents() {
  const body = $('#journal tbody');
  body.replaceChildren();
  const search = $('#filter').value.toLowerCase().trim();
  for (const event of events) {
    if ($('#errorsOnly').checked && !['error','interrupted'].includes(event.status)) continue;
    const row = element('tr','',event.status);
    const code = event.providerCode || event.http;
    const summary = [
      new Date(event.started).toLocaleString('ru-RU'),event.user,actions[event.operation],
      keyTypes[event.type],statuses[event.status] + (code ? ' · ' + code : '')
    ];
    for (const value of summary) row.append(element('td',value));
    const details = element('details');
    const duration = event.duration == null ? '' : ' · ' + event.duration + ' мс';
    details.append(element('summary',event.id.slice(0,8) + ' · ' + stages[event.stage] + duration));
    if (event.chat && event.owner) details.append(dialogButton({ chat:event.chat,owner:event.owner }));
    const fields = {
      'ID запроса':event.id,'ID пользователя':event.owner,'Чат':event.chat,'Ответ':event.turn,'Базовая версия':event.base,'Язык главной страницы':event.language,
      'Фрагментов текста в JS':event.scriptTexts,'Пропущено скриптов':event.skippedScripts,
      'Режим':({ create:'Новый лендинг',edit:'Исходники',page:'Страница' })[event.mode],
      'Повтор из-за формата':event.formatRetry ? 'Да' : undefined,
      'Этап':stages[event.stage],'Причина':event.reason,'Модель':event.model,
      'HTTP':event.http,'Код OpenRouter':event.providerCode,'ID OpenRouter':event.generation,
      'Завершение':event.finish,'Токены всего':event.tokens,
      'Сокращение контекста':event.compacted && 'Да','Частей правки':event.batch,'Повтор после обрыва':event.lengthRetry && 'Да',
      'Вложение':event.file && event.file + ' · ' + event.bytes + ' Б',
      'Ревизия':event.revision
    };
    for (const [label,value] of Object.entries(fields)) {
      if (value) details.append(element('div',label + ' — ' + value));
    }
    for (const repair of event.repairs || []) {
      const problem = repair.reason === 'missing' ? 'Фрагмент отсутствует' : 'Несколько совпадений';
      details.append(element('div',problem + (repair.fixed ? ' · исправлено' : ' · исправление не подтверждено')));
    }
    const purposes = { create:'создание лендинга',format:'повтор формата',translate:'перевод', edit:'задача',read:'чтение',repair:'исправление',continue:'следующая часть' };
    for (const [index,attempt] of (event.attempts || []).entries()) {
      const summary = ['Ответ ' + (index + 1),purposes[attempt.purpose],attempt.finish, 'вход ' + (attempt.input ?? '—'),
        'выход ' + (attempt.output ?? '—') + ' из ' + attempt.limit,attempt.generation];
      details.append(element('div',summary.filter(Boolean).join(' · ')));
    }
    const cell = element('td');
    cell.append(details);
    row.append(cell);
    if (row.textContent.toLowerCase().includes(search)) body.append(row);
  }
  if (!body.children.length) {
    const row = element('tr');
    const cell = element('td','Записей нет');
    cell.colSpan = 6;
    row.append(cell);
    body.append(row);
  }
}

async function refreshJournal() {
  const result = await request('/api/studio/journal');
  $('#commonState').textContent = keyTypes[result.common] + ' · для всех, кто не подключил личный ключ';
  $('#checkCommon').disabled = result.common === 'missing';
  events = result.events;
  showEvents();
}

$('#journalButton').onclick = async () => {
  try {
    await refreshJournal();
    $('#journal').showModal();
  } catch (error) { report(error); }
};
$('#journal').onclose = () => {
  $('#commonForm').reset();
  $('#commonResult').textContent = '';
  events = [];
  $('#journal tbody').replaceChildren();
};
$('#closeJournal').onclick = () => $('#journal').close();
$('#filter').oninput = showEvents;
$('#errorsOnly').onchange = showEvents;
$('#refresh').onclick = () => refreshJournal().catch(error => $('#commonResult').textContent = error.message);
async function commonKey(data) {
  const form = $('#commonForm');
  form.reset();
  for (const control of form.elements) control.disabled = true;
  $('#commonResult').textContent = 'Проверяем ключ…';
  try {
    await request('/api/studio/journal',data);
    $('#commonResult').textContent = data.check ? 'OpenRouter принял ключ' : 'Общий ключ сохранён';
    await sidebar();
  } catch (error) {
    $('#commonResult').textContent = error.message;
  } finally {
    for (const control of form.elements) control.disabled = false;
    $('#refresh').click();
  }
}
$('#commonForm').onsubmit = event => {
  event.preventDefault();
  commonKey({ key:$('#commonForm input').value });
};
$('#checkCommon').onclick = () => commonKey({ check:true });

async function showLandings(admin) {
  const title = admin ? 'Лендинги команды' : 'Мои лендинги';
  document.title = 'OPSLands · ' + title;
  $('#studioTitle strong').textContent = title;
  $('#model').hidden = true;
  $('#composer').hidden = true;
  $('#landingsLink').textContent = 'Вернуться в студию';
  $('#landingsLink').href = '/';
  $('#landingFilters').hidden = false;
  preview('');
  const { groups } = await request('/api/studio/landings');
  const buyer = $('#buyer');
  const search = $('#landingSearch');
  const list = $('#messages');
  const owners = new Map(groups.map(group => [group.owner,group.buyer]));
  if (admin) {
    buyer.hidden = false;
    for (const [id,name] of owners) buyer.add(new Option(name,id));
  }

  function choose(group,item,explicit = false) {
    selectedGroup = group;
    const versions = $('#versions');
    versions.replaceChildren();
    for (const revision of group.versions) {
      versions.prepend(new Option('Версия ' + revision.number + (revision.source ? ' · Исходник' : ''),revision.id));
    }
    preview(item.id,explicit);
  }

  function filter() {
    list.replaceChildren();
    selectedGroup = null;
    const query = search.value.trim().toLowerCase();
    for (const [owner,name] of owners) {
      if (buyer.value && owner !== buyer.value) continue;
      const matches = groups.filter(group => group.owner === owner &&
        group.versions.some(item => item.title.toLowerCase().includes(query)));
      if (!matches.length) continue;
      if (admin) list.append(element('strong',name,'buyerHeading'));
      for (const group of matches) {
        const panel = element('details','','landingGroup');
        panel.open = !selectedGroup || Boolean(query);
        const summary = element('summary',group.title);
        summary.append(element('small',' · ' + group.versions.length));
        panel.append(summary);
        if (admin && !group.versions[0].entry) panel.append(dialogButton({ version:group.versions[0].id }));
        for (const item of group.versions.slice().reverse()) {
          const label = 'Версия ' + item.number + (item.source ? ' · Исходник' : '');
          const button = element('button',label);
          button.dataset.version = item.id;
          button.append(element('small',new Date(item.created).toLocaleString('ru-RU',{ dateStyle:'short',timeStyle:'short' })));
          button.onclick = () => choose(group,item,true);
          panel.append(button);
        }
        list.append(panel);
        if (!selectedGroup) choose(group,group.versions.at(-1));
      }
    }
    if (!selectedGroup) {
      preview('');
      list.append(element('p',groups.length ? 'По этому запросу ничего не найдено' : 'Здесь появятся сохранённые версии лендингов.'));
    }
  }
  buyer.onchange = filter;
  search.oninput = filter;
  filter();
}
