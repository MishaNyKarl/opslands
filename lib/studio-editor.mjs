import { isUtf8 } from 'node:buffer';
import sharp from 'sharp';
import { safePath } from './archive.mjs';
import { sourceSnapshot } from './studio-source.mjs';

export const privatePath = /(?:^|\/)(?:\.git|\.ssh|\.env(?:\..*)?|\.DS_Store|__MACOSX|(?:ops-)?logs?|credentials|secrets?)(?:\/|$)|\.(?:pem|p12|pfx|key|log|sql|db|sqlite|bak)$/i;
const imagePath = /\.(?:png|webp|jpe?g|avif|gif)$/i;
const mask = '⟦HIDDEN⟧';
const inputOptions = { limitInputPixels:32000000, failOn:'error' };
const encode = value => Buffer.from(value).toString('base64');

export function textFile(data) {
  const bytes = Buffer.from(data,'base64');
  if (bytes.includes(0) || !isUtf8(bytes)) return null;
  return bytes.toString('utf8');
}

// Model-only representation. Keep the actual data URLs in stored versions and downloads.
export function compactAssets(text) {
  return text.replace(/(data:[\w.+/-]+(?:;[\w=.-]+)*?;base64,)[a-z0-9+/=_\r\n-]+/gi,'$1' + mask);
}

export function redact(text) {
  return compactAssets(text)
    .replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?-----END [^\n]*PRIVATE KEY-----/g,mask)
    .replace(/(<input\b[^>]*\btype\s*=\s*['"]?hidden\b[^>]*>)/gi,
      tag => tag.replace(/(\bvalue\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,'$1"' + mask + '"'))
    .replace(/((?:token|api[_-]?key|secret|password|passwd|authorization|access[_-]?key|private[_-]?key|auth[_-]?key)[\w-]*['"]?\s*(?:=>|[:=]|,)\s*['"]?)(?:Bearer\s+)?[^\s'";,&)]+/gi,'$1' + mask)
    .replace(/\b(?:sk-[\w-]{8,}|Bearer\s+[\w.-]+|[\da-f]{32,}|[A-Za-z0-9_-]{40,}|[\w.+-]+@[\w.-]+\.[a-z]{2,})\b/gi,mask)
    .replace(/(\b(?:phone|mobile|tel)['"]?\s*(?:=>|[:=])\s*['"]?)\+?[\d ()-]{6,}/gi,'$1' + mask);
}

export function previewProject({entry,files}) {
  const html = textFile(files[entry]);
  if (html === null) throw Error('Главная страница должна быть в UTF-8');
  return sourceSnapshot(html.replace(/<\?[\s\S]*?(?:\?>|$)/g,''),files,entry);
}

export function codeContext(project,request,budget = 120000,paired = false) {
  const paths = Object.keys(project.files).filter(path => !privatePath.test(path));
  function rank(path) {
    if (request.includes(path) || request.includes(path.split('/').at(-1))) return 0;
    if (paired && /(?:^|\/)(?:lemon(?:ad)?|success|order|send|submit|postback|action)\.php$/i.test(path)) return 0;
    if (path === project.entry) return 1;
    return /\.min\./i.test(path) ? 3 : 2;
  }
  paths.sort((a,b) => rank(a) - rank(b));
  const sources = new Map();
  const files = paths.map(path => {
    const data = project.files[path];
    const raw = textFile(data);
    if (raw === null) return { path, bytes:Buffer.byteLength(data,'base64'), binary:true };
    const text = redact(raw);
    sources.set(path,text);
    // Keep minified dependencies available through read without filling the initial request.
    const cap = (paired ? [Math.min(14000,Math.floor(budget/2)),28000,8000,512] : [budget,80000,16000,512])[rank(path)];
    const code = text.slice(0,Math.min(budget,cap));
    budget -= code.length;
    return { path, code, length:text.length, next:code.length < text.length ? code.length : undefined };
  });
  function read({ path, offset = 0 }) {
    const text = sources.get(path);
    if (text == null || !Number.isSafeInteger(offset) || offset < 0 || offset >= text.length) {
      throw Error('Модель запросила недоступный участок файла. Уточните путь.');
    }
    const code = text.slice(offset,offset + 64000);
    return { path, offset, code, next:offset + code.length < text.length ? offset + code.length : undefined };
  }
  return { input:{ entry:project.entry,files }, read };
}

async function convert(data,path) {
  if (!imagePath.test(path)) throw Error('Для фотографии нужен путь PNG, JPG, WebP, GIF или AVIF');
  const format = path.split('.').pop().toLowerCase().replace(/^jpg$/,'jpeg');
  return (await sharp(Buffer.from(data,'base64'),inputOptions).rotate().toFormat(format).toBuffer()).toString('base64');
}

export async function pictureIndex(files,signal) {
  const paths = Object.keys(files).filter(path => imagePath.test(path) && !privatePath.test(path)).slice(0,64);
  const tiles = [];
  const names = [];
  for (const path of paths) {
    signal.throwIfAborted();
    try {
      const input = await sharp(Buffer.from(files[path],'base64'),inputOptions).rotate()
        .resize(144,144,{ fit:'contain', background:'#fafafa' }).png().toBuffer();
      const i = names.length;
      tiles.push({ input, left:(i % 8) * 148, top:Math.floor(i / 8) * 148 });
      names.push(path);
    } catch { /* An unsupported image can still be copied unchanged. */ }
  }
  if (!tiles.length) return [];
  const sheet = await sharp({ create:{ width:148 * Math.min(8,names.length),height:148 * Math.ceil(names.length / 8),
    channels:3,background:'#ddd' } }).composite(tiles).jpeg().toBuffer();
  return [
    { type:'text', text:'Миниатюры проекта, слева направо по 8 в строке: ' + JSON.stringify(names) },
    { type:'image_url', image_url:{ url:'data:image/jpeg;base64,' + sheet.toString('base64') } }
  ];
}

function checkPath(path) {
  if (typeof path !== 'string' || path.length > 1024 || privatePath.test(path)) throw Error('Недоступный путь файла');
  return safePath(path);
}

function locate(text,edit) {
  const { find, text:replacement, before = '', after = '' } = edit;
  if (!find || [find,replacement,before,after].some(part => typeof part !== 'string' || part.includes(mask))) {
    throw Error('Укажите фрагмент кода без скрытых значений');
  }
  const needle = before + find + after;
  const index = text.indexOf(needle);
  if (index < 0) return { reason:'missing' };
  if (text.indexOf(needle,index + 1) !== -1) return { reason:'ambiguous' };
  const start = index + before.length;
  return { value:text.slice(0,start) + replacement + text.slice(start + find.length) };
}

function repairWindows(source,find) {
  if (source.length <= 12000) return [source];
  const windows = [];
  const positions = [];
  const anchors = [find, ...find.slice(0,8000).split(/\s+/).filter(s => s.length >= 4)
    .sort((a,b) => b.length - a.length).slice(0,8)];
  for (const anchor of anchors) {
    for (let at = source.indexOf(anchor); at >= 0; at = source.indexOf(anchor,at + anchor.length)) {
      if (positions.some(position => Math.abs(position - at) < 500)) continue;
      positions.push(at);
      windows.push(source.slice(Math.max(0,at - 650),at + Math.max(1250,Math.min(anchor.length + 300,6000))));
      if (windows.length === 6) return windows;
    }
  }
  return windows.length ? windows : [source.slice(0,6000),source.slice(-6000)];
}

async function replaceOnce(text,edit,repair) {
  // Compare across line ending conventions, without altering unrelated bytes.
  const crlf = text.includes('\r\n') && !/(?<!\r)\n/.test(text);
  const normalize = value => typeof value === 'string' ? value.replace(/\r?\n/g,crlf ? '\r\n' : '\n') : value;
  const match = patch => locate(text,{ find:normalize(patch.find),text:normalize(patch.text),
    before:normalize(patch.before),after:normalize(patch.after) });
  const result = match(edit);
  if (!result.reason) return result.value;
  const ambiguous = result.reason === 'ambiguous';
  if (repair && edit.find.length + edit.text.length <= 16000) {
    const windows = repairWindows(redact(text),normalize(edit.find));
    const recovery = await repair({ reason:result.reason,path:edit.path,find:edit.find,text:edit.text,windows });
    const patch = recovery?.patch;
    if (patch && typeof patch.find === 'string' && typeof patch.text === 'string' &&
        (!ambiguous || (patch.find === edit.find && patch.text === edit.text)) &&
        windows.some(window => window.includes(normalize(patch.find)))) {
      const retry = match(patch);
      if (!retry.reason) {
        recovery.verified();
        return retry.value;
      }
    }
  }
  throw Object.assign(Error(ambiguous
    ? 'Фрагмент повторяется. Укажите соседний заголовок или блок, чтобы выбрать место однозначно.'
    : 'Фрагмент отсутствует в выбранной версии. Уточните блок или приведите короткую цитату из него.'),
    { diagnostic:'edit_' + result.reason });
}

export async function editProject(project,edits,photos,signal,repair,photoPaths = new Set()) {
  if (!project || !Array.isArray(edits) || !edits.length || edits.length > 100) throw Error('Некорректный список правок');
  const files = Object.assign(Object.create(null),project.files);
  let entry = project.entry;
  for (const edit of edits) {
    signal.throwIfAborted();
    const path = checkPath(edit?.path);
    const exists = Object.hasOwn(files,path);
    if (!exists && !['create','photo'].includes(edit.op)) throw Error('Нет файла ' + path);
    switch (edit.op) {
      case 'replace': {
        const text = textFile(files[path]);
        if (text === null) throw Error('Файл не является текстом UTF-8');
        try { files[path] = encode(await replaceOnce(text,edit,repair)); }
        catch (error) {
          if (error.name === 'AbortError' || error.name === 'TimeoutError') throw error;
          error.message = path + ' — ' + error.message;
          throw error;
        }
        break;
      }
      case 'create':
        if (exists || typeof edit.text !== 'string' || edit.text.includes(mask)) throw Error('Не удалось создать ' + path);
        files[path] = encode(edit.text);
        break;
      case 'photo': {
        if (!photos?.length) throw Error('Для этой правки приложите фотографию');
        const index = edit.photo ?? (photos.length === 1 ? 1 : null);
        if (!Number.isInteger(index) || index < 1 || index > photos.length) throw Error('Уточните номер фотографии');
        if (photoPaths.has(path)) throw Error('Для каждого фото нужен отдельный путь — ' + path);
        photoPaths.add(path);
        files[path] = await convert(photos[index - 1],path);
        break;
      }
      case 'swap': {
        const other = checkPath(edit.other);
        if (!files[other] || !imagePath.test(path) || !imagePath.test(other)) throw Error('Укажите две картинки из проекта');
        const same = path.split('.').pop().toLowerCase() === other.split('.').pop().toLowerCase();
        const left = files[path], right = files[other];
        files[path] = same ? right : await convert(right,path);
        files[other] = same ? left : await convert(left,other);
        break;
      }
      case 'move':
      case 'copy': {
        const to = checkPath(edit.to);
        if (Object.hasOwn(files,to)) throw Error('Файл уже существует');
        files[to] = files[path];
        if (edit.op === 'move') {
          delete files[path];
          if (path === entry) entry = to;
        }
        break;
      }
      case 'delete':
        if (path === entry) throw Error('Нельзя удалить точку входа');
        delete files[path];
        break;
      default: throw Error('Неизвестная операция редактирования');
    }
    const values = Object.values(files);
    if (values.length > 500 || values.reduce((n,data) => n + Buffer.byteLength(data,'base64'),0) > 40 * 1024 * 1024) {
      throw Error('Проект превысил 40 МБ или 500 файлов');
    }
  }
  const paths = new Set([...Object.keys(files),...Object.keys(project.files)]);
  const changes = [...paths].filter(path => files[path] !== project.files[path]);
  if (!changes.length) throw Error('Содержимое файлов не изменилось');
  if (!/\.(?:php|html?)$/i.test(entry) || !files[entry]?.trim()) throw Error('Нужна главная страница HTML или PHP');
  return { entry,files,changes };
}
