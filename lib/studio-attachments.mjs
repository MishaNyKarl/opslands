import { safePath } from './archive.mjs';
import { textFile } from './studio-editor.mjs';

export function attachmentType(file) {
  if (file?.zip) return 'ZIP';
  const ext = typeof file?.name === 'string' && /\.(php|html?)$/i.exec(file.name);
  return ext ? (ext[1].toLowerCase() === 'php' ? 'PHP' : 'HTML') : 'image';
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
    if (Buffer.byteLength(data,'base64') > 1500000) throw Error('Размер одного HTML или PHP до 1,5 МБ.');
    if (!textFile(data)?.trim()) throw Error('Нужен непустой текстовый файл HTML или PHP в UTF-8.');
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
