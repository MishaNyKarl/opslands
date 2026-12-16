import { attachmentType } from './studio-attachments.mjs';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const ttl = 24 * 60 * 60 * 1000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function studioJobs(db, operations, chats, secret = process.env.SSO_ENCRYPTION_KEY) {
  db.exec(`CREATE TABLE IF NOT EXISTS studio_jobs (
    owner TEXT NOT NULL, task TEXT NOT NULL, started INTEGER NOT NULL,
    state TEXT NOT NULL, info TEXT NOT NULL, draft BLOB, seen INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(owner,task));
    CREATE UNIQUE INDEX IF NOT EXISTS studio_one_job ON studio_jobs(owner) WHERE state='running';
    UPDATE studio_jobs SET state='interrupted' WHERE state='running'`);
  const controllers = new Map();
  const master = Buffer.from(secret || '', 'base64url');
  function key(owner,task) {
    if (master.length !== 32) throw Error('Для фоновых задач настройте SSO_ENCRYPTION_KEY');
    return hkdfSync('sha256',master,'opslands/draft',JSON.stringify([owner,task]),32);
  }
  function encrypt(owner,input) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm',key(owner,input.task),iv);
    return Buffer.concat([iv,cipher.update(JSON.stringify(input)),cipher.final(),cipher.getAuthTag()]);
  }
  function clean() {
    db.prepare("DELETE FROM studio_jobs WHERE started < ? AND state!='running'").run(Date.now()-ttl);
  }
  clean();
  const timer = setInterval(clean,3600000);
  timer.unref();
  const columns = 'task,started,state,info';
  function status(user,task) {
    const row = task
      ? db.prepare('SELECT ' + columns + ' FROM studio_jobs WHERE owner=? AND task=?').get(user.id,task)
      : db.prepare('SELECT ' + columns + ' FROM studio_jobs WHERE owner=? AND seen=0 ORDER BY started DESC,rowid DESC LIMIT 1').get(user.id);
    if (!row) return null;
    const { info,...job } = row;
    const active = controllers.get(user.id);
    if (job.state === 'running' && active?.task === job.task) {
      return { ...job,...active.info,...(!task && { prompt:active.prompt,attachments:active.attachments }) };
    }
    return { ...job,...JSON.parse(info) };
  }
  function draft(user,task) {
    const row = db.prepare('SELECT draft FROM studio_jobs WHERE owner=? AND task=? AND started>=?').get(user.id,task,Date.now()-ttl);
    if (!row?.draft) return null;
    const data = row.draft;
    const decipher = createDecipheriv('aes-256-gcm',key(user.id,task),data.subarray(0,12));
    decipher.setAuthTag(data.subarray(-16));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(12,-16)),decipher.final()]).toString());
  }
  function acknowledge(user,task) {
    db.prepare("UPDATE studio_jobs SET seen=1 WHERE owner=? AND task=? AND state!='running'").run(user.id,task);
  }
  function cancel(user,task) {
    const active = controllers.get(user.id);
    if (!active || active.task !== task) return false;
    active.controller.abort();
    return true;
  }
  function start(user,input) {
    const { task } = input;
    if (typeof task !== 'string' || !uuid.test(task) ||
        [input.chat,input.parent].some(id => id && (typeof id !== 'string' || !uuid.test(id)))) {
      throw Error('Некорректный ID задачи или версии');
    }
    const previous = status(user,task);
    if (previous) return previous;
    if (controllers.has(user.id)) throw Object.assign(Error('Уже выполняется другая задача'),{ status:409 });
    const info = { chat:input.chat || null,parent:input.parent || null,stage:'queued' };
    const blob = encrypt(user.id,input);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE studio_jobs SET seen=1,draft=NULL WHERE owner=? AND (seen=0 OR draft IS NOT NULL)').run(user.id);
      db.prepare("INSERT INTO studio_jobs(owner,task,started,state,info,draft) VALUES (?,?,?,'running',?,?)")
        .run(user.id,task,Date.now(),JSON.stringify(info),blob);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    const controller = new AbortController();
    const archives = Array.isArray(input.files) ? input.files.filter(file => file?.zip) : [];
    const attachments = Array.isArray(input.files) ? input.files.slice(0,10).map(file => ({
      name:String(file?.name || '').slice(0,255),size:typeof file?.data === 'string' ? Buffer.byteLength(file.data,'base64') : 0,
      image:attachmentType(file) === 'image',
      ...(archives.length === 2 && file?.zip ? (file === archives[0] ? { primary:true } : { sample:true }) : {})
    })) : [];
    controllers.set(user.id,{ task,controller,info,prompt:String(input.prompt || '').slice(0,4000),attachments });
    function update(state) {
      db.prepare(`UPDATE studio_jobs SET state=?, info=?, draft=CASE WHEN ?='ok' THEN NULL ELSE draft END
        WHERE owner=? AND task=? AND state='running'`).run(state,JSON.stringify(info),state,user.id,task);
    }
    // Progress stays in memory so checkpoints do not rewrite a large encrypted ZIP.
    function progress(event) {
      Object.assign(info,{ stage:event.stage, request:event.id.slice(0,8), batch:event.batch, parts:event.parts,
        purpose:event.purpose, call:event.call, retry:event.lengthRetry });
    }
    function committed(chat,turn,version) {
      // Called in the same SQLite transaction as the turn and version.
      Object.assign(info,{ chat,turn,version,stage:'save' });
      update('ok');
    }
    async function run() {
      try {
        controller.signal.throwIfAborted();
        await operations.generate(user,input,chats,controller.signal,{ progress,committed,timeout:300000 });
      } catch (error) {
        const stopped = controller.signal.aborted;
        Object.assign(info,{ chat:input.chat || null,turn:undefined,version:undefined });
        info.error = stopped ? null : error.message.slice(0,500);
        update(stopped ? 'cancelled' : 'error');
      } finally {
        controllers.delete(user.id);
      }
    }
    setImmediate(() => run().catch(() => console.error('Studio job persistence failed',task)));
    return status(user,task);
  }
  return { start,status,draft,cancel,acknowledge,close:() => clearInterval(timer) };
}
