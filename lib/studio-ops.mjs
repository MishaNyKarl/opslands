import { attachmentType } from './studio-attachments.mjs';
import { hkdfSync, randomUUID } from 'node:crypto';
import { CompactEncrypt, compactDecrypt } from 'jose';
import { requireAdmin } from './auth.mjs';

export function studioOps(db, env = process.env, fetcher = fetch, revision = null) {
  db.exec('CREATE TABLE IF NOT EXISTS studio_keys (scope TEXT PRIMARY KEY, encrypted TEXT NOT NULL)');
  db.exec('CREATE TABLE IF NOT EXISTS studio_journal (id TEXT PRIMARY KEY, started INTEGER NOT NULL, details TEXT NOT NULL)');
  db.exec('CREATE INDEX IF NOT EXISTS studio_dates ON studio_journal(started)');
  db.exec(`UPDATE studio_journal SET details=json_set(details,'$.status','interrupted')
    WHERE json_extract(details,'$.status')='running'`);
  const active = new Map();
  const stored = scope => db.prepare('SELECT encrypted FROM studio_keys WHERE scope=?').get(scope)?.encrypted;
  const personal = user => 'user/' + user.id;
  const common = () => stored('shared') ? 'shared' : env.OPENROUTER_API_KEY?.trim() ? 'server' : 'missing';
  const source = user => stored(personal(user)) ? 'personal' : common();

  function encryptionKey(scope) {
    const master = Buffer.from(env.SSO_ENCRYPTION_KEY || '', 'base64url');
    if (master.length !== 32) throw Error('Недоступно шифрование ключей на сервере');
    return new Uint8Array(hkdfSync('sha256',master,'opslands/openrouter',scope,32));
  }

  async function resolveKey(user, type) {
    if (type === 'server') return env.OPENROUTER_API_KEY.trim();
    if (type === 'missing') throw Error('Добавьте ключ OpenRouter в настройках чата или обратитесь к администратору');
    const scope = type === 'personal' ? personal(user) : 'shared';
    try {
      const result = await compactDecrypt(stored(scope), encryptionKey(scope), {
        keyManagementAlgorithms:['dir'], contentEncryptionAlgorithms:['A256GCM']
      });
      return Buffer.from(result.plaintext).toString();
    } catch { throw Error('Не удалось расшифровать ключ. Сохраните его заново.'); }
  }

  function record(event) {
    db.prepare('INSERT OR REPLACE INTO studio_journal VALUES (?,?,?)').run(event.id,event.started,JSON.stringify(event));
    db.prepare('DELETE FROM studio_journal WHERE started < ?').run(Date.now() - 30 * 86400000);
  }

  async function track(user, operation, type, run) {
    const event = { id:randomUUID(), started:Date.now(), user:user.name, owner:user.id, operation, type,
      stage:'settings', status:'running', revision };
    record(event);
    try {
      const result = await run(event);
      event.status = 'ok';
      return result;
    } catch (error) {
      event.status = error.name === 'AbortError' ? 'cancelled' : 'error';
      event.reason = error.name === 'TimeoutError' ? 'timeout' : error.diagnostic || event.stage;
      if (event.status === 'error' && ['validation','reference','page'].includes(event.stage)) {
        const known = ['Нужен ZIP','Не найден','В архиве','Размер файла','Достигнут суточный',
          'Нужен PNG','Модель вернула','Пустой ответ','Поврежден ZIP','Обычный ZIP','Недопустимый путь'];
        const reason = known.find(prefix => error.message.startsWith(prefix));
        if (reason) event.reason = error.message.slice(0,160);
      }
      const buyerHint = user.role !== 'admin' && ({
        edit_missing:'Не нашёл этот текст на странице. Пришлите короткую цитату или скриншот нужного места.',
        edit_ambiguous:'Этот текст встречается несколько раз. Уточните, где его изменить, или приложите скриншот.',
        missing_batch:'Не получилось закончить все изменения. Попробуйте разделить задачу на две части. Предыдущая версия сохранена.'
      })[event.reason];
      const message = event.status === 'cancelled' ? 'Запрос отменён' :
        event.reason === 'timeout' ? 'Истекло время ожидания OpenRouter' :
        event.stage === 'save' ? 'Не удалось сохранить версию' : buyerHint || error.message;
      throw Object.assign(Error(message + ' · ID ' + event.id.slice(0,8)),{ status:400 });
    } finally {
      event.duration = Date.now() - event.started;
      record(event);
    }
  }

  async function changeKey(user, input, shared = false) {
    if (shared) requireAdmin(user);
    const scope = shared ? 'shared' : personal(user);
    const type = shared ? 'shared' : 'personal';
    const key = typeof input.key === 'string' ? input.key.trim() : null;
    return track(user, input.check ? 'check' : key === '' ? 'remove' : 'replace', type, async event => {
      if (input.check) event.type = shared ? common() : source(user);
      if (!input.check && input.key === '') {
        db.prepare('DELETE FROM studio_keys WHERE scope=?').run(scope);
        return { ok:true };
      }
      const candidate = input.check ? await resolveKey(user,event.type) : key;
      if (!candidate || !/^sk-or-[a-zA-Z0-9_-]{20,256}$/.test(candidate)) throw Error('Проверьте формат ключа OpenRouter');
      event.stage = 'verify';
      const response = await fetcher('https://openrouter.ai/api/v1/key',{
        headers:{ Authorization:'Bearer ' + candidate }, signal:AbortSignal.timeout(10000), redirect:'error'
      }).catch(() => { throw Error('Нет связи с OpenRouter. Повторите проверку.'); });
      event.http = response.status;
      if (!response.ok) throw Error('OpenRouter отклонил проверку ключа (HTTP ' + response.status + ')');
      const info = await response.json().catch(() => null);
      if (!info?.data) throw Error('OpenRouter не подтвердил ключ');
      if (!input.check) {
        event.stage = 'key_save';
        const encrypted = await new CompactEncrypt(Buffer.from(candidate))
          .setProtectedHeader({ alg:'dir',enc:'A256GCM' }).encrypt(encryptionKey(scope));
        db.prepare('INSERT OR REPLACE INTO studio_keys VALUES (?,?)').run(scope,encrypted);
      }
      return { ok:true };
    });
  }

  function journal(user) {
    requireAdmin(user);
    const rows = db.prepare('SELECT details FROM studio_journal WHERE started>=? ORDER BY started DESC,rowid DESC LIMIT 300')
      .all(Date.now() - 30 * 86400000);
    return { common:common(), events:rows.map(row => JSON.parse(row.details)) };
  }

  async function generate(user, input, chats, signal, { progress, committed, timeout } = {}) {
    const type = source(user);
    return track(user,'chat',type,async event => {
      event.model = chats.model;
      const files = Array.isArray(input.files) ? input.files : input.file ? [input.file] : [];
      event.file = files.slice(0,10).map(attachmentType).join(' + ');
      event.bytes = files.reduce((n,file) => n + (typeof file?.data === 'string' ? Buffer.byteLength(file.data,'base64') : 0),0);
      const key = await resolveKey(user,type);
      signal.throwIfAborted();
      if (active.has(user.id)) throw Error('Дождитесь предыдущей генерации');
      const controller = new AbortController();
      active.set(user.id,{ controller, id:input.task });
      try {
        const result = await chats.send(user.id,input,key,{
          event, buyer:user.role !== 'admin', checkpoint:value => { record(value); progress?.(value); }, committed, timeout,
          signal:AbortSignal.any([signal,controller.signal])
        });
        event.chat = result.chat;
        event.turn = result.turns.at(-1).id;
        return result;
      } finally { active.delete(user.id); }
    });
  }

  function cancel(user, task) {
    const job = active.get(user.id);
    if (!job || !task || job.id !== task) return { cancelled:false };
    job.controller.abort();
    return { cancelled:true };
  }
  function prepare(user,input,chats) {
    if (active.has(user.id)) throw Error('Дождитесь завершения текущей задачи.');
    if (input.inspect === true) return chats.prepare(user.id,input);
    return track(user,'prepare','local',event => chats.prepare(user.id,input,event));
  }
  return { source, changeKey, journal, generate, cancel, prepare };
}
