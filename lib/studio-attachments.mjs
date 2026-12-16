import { safePath } from './archive.mjs';
import { compactAssets, privatePath, textFile } from './studio-editor.mjs';

export function attachmentType(file) {
  if (file?.zip) return 'ZIP';
  const ext = typeof file?.name === 'string' && /\.(php|html?)$/i.exec(file.name);
  return ext ? (ext[1].toLowerCase() === 'php' ? 'PHP' : 'HTML') : 'image';
}

export function checkPage(data,name) {
  const size = Buffer.byteLength(data,'base64');
  if (size > 20 * 1048576) throw Error(name + ' — файл больше 20 МБ. Вынесите встроенные картинки в отдельные файлы.');
  const html = textFile(data);
  if (!html?.trim()) throw Error(name + ' — нужен непустой текстовый файл HTML или PHP в UTF-8.');
  if (size > 8 * 1048576 && Buffer.byteLength(compactAssets(html)) > 8 * 1048576) {
    throw Error(name + ' — код без встроенных картинок превышает 8 МБ.');
  }
}

export function archiveEntry(files,name) {
  const pages = Object.keys(files).filter(path => !privatePath.test(path) && /\.(php|html?)$/i.test(path));
  const index = pages.filter(path => /(^|\/)index\.(php|html?)$/i.test(path))
    .sort((a,b) => a.split('/').length - b.split('/').length)[0];
  const html = pages.filter(path => /\.html?$/i.test(path));
  const entry = index || (html.length === 1 ? html[0] : pages.length === 1 ? pages[0] : null);
  if (!entry) throw Error(name + (pages.length ? ' — несколько страниц. Назовите главную index.html или index.php.' : ' — нет HTML или PHP. Проверьте содержимое ZIP.'));
  checkPage(files[entry],name + ' · ' + entry);
  return entry;
}

// Loose files live beside the entry point, including inside a wrapped ZIP.
export function addSources(uploads, project, archive) {
  const files = { ...project?.files };
  const entry = project?.entry;
  const prefix = entry ? entry.slice(0,entry.lastIndexOf('/') + 1) : '';
  const seen = new Set();
  for (const { name, data } of uploads) {
    if (name.length > 255 || /[\\/]/.test(name)) throw Error('Укажите имя HTML или PHP без пути, до 255 символов.');
    const path = safePath(prefix + name);
    if (seen.has(path) || (archive && Object.hasOwn(files,path))) {
      throw Error('Во вложениях повторяется файл ' + name + '. Оставьте один вариант.');
    }
    checkPage(data,name);
    seen.add(path);
    files[path] = data;
  }
  if (Object.keys(files).length > 500 || Object.values(files).reduce((n,data) => n + Buffer.byteLength(data,'base64'),0) > 40 * 1048576) {
    throw Error('Проект превысил 40 МБ или 500 файлов');
  }
  const names = [...seen];
  const main = !archive && !/(^|\/)index\.(php|html?)$/i.test(entry || '') && names.find(path => /(^|\/)index\.(php|html?)$/i.test(path));
  return { files, entry:main || entry || names.find(path => /\.html?$/i.test(path)) || names[0] };
}
