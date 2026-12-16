import { isUtf8 } from 'node:buffer';
import sharp from 'sharp';
import { safePath } from './archive.mjs';
import { sourceSnapshot } from './studio-source.mjs';

const privatePath = /(?:^|\/)(?:\.git|\.ssh|\.env(?:\..*)?|\.DS_Store|__MACOSX|(?:ops-)?logs?|credentials|secrets?)(?:\/|$)|\.(?:pem|p12|pfx|key|log|sql|db|sqlite|bak)$/i;
const imagePath = /\.(?:png|webp|jpe?g|avif|gif)$/i;
const mask = '⟦HIDDEN⟧';
const inputOptions = { limitInputPixels:32000000, failOn:'error' };
const encode = value => Buffer.from(value).toString('base64');

function textFile(data) {
  const bytes = Buffer.from(data,'base64');
  if (bytes.includes(0) || !isUtf8(bytes)) return null;
  return bytes.toString('utf8');
}

function redact(text) {
  return text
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

export function codeContext(project,request) {
  const paths = Object.keys(project.files).filter(path => !privatePath.test(path));
  function rank(path) {
    if (request.includes(path)) return 0;
    if (path === project.entry) return 1;
    return /\.min\./i.test(path) ? 3 : 2;
  }
  paths.sort((a,b) => rank(a) - rank(b));
  const sources = new Map();
  let budget = 360000;
  const files = paths.map(path => {
    const data = project.files[path];
    const raw = textFile(data);
    if (raw === null) return { path, bytes:Buffer.byteLength(data,'base64'), binary:true };
    const text = redact(raw);
    sources.set(path,text);
    // Keep minified dependencies available through read without filling the initial request.
    const code = text.slice(0,rank(path) === 3 ? Math.min(budget,512) : budget);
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

function replaceOnce(text,find,replacement) {
  if (typeof find !== 'string' || !find || find.includes(mask) || typeof replacement !== 'string' ||
      replacement.includes(mask)) throw Error('Укажите фрагмент кода без скрытых значений');
  const index = text.indexOf(find);
  if (index < 0 || text.indexOf(find,index + 1) !== -1) throw Error('Фрагмент не найден однозначно');
  return text.slice(0,index) + replacement + text.slice(index + find.length);
}

export async function editProject(project,edits,photos,signal) {
  if (!project || !Array.isArray(edits) || !edits.length || edits.length > 100) throw Error('Некорректный список правок');
  const files = Object.assign(Object.create(null),project.files);
  const photoPaths = new Set();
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
        try { files[path] = encode(replaceOnce(text,edit.find,edit.text)); }
        catch (error) { throw Error(path + ' — ' + error.message); }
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
