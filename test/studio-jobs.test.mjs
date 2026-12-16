import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate as tick } from 'node:timers/promises';
import { studioJobs } from '../lib/studio-jobs.mjs';
import { studioOps } from '../lib/studio-ops.mjs';
import { studio } from '../lib/studio.mjs';
import { zip } from '../lib/archive.mjs';

const user = { id:'buyer',name:'Buyer' };
const other = { id:'admin',name:'Admin',role:'admin' };
const secret = randomBytes(32).toString('base64url');
const prompt = 'PRIVATE_DRAFT';
const answer = () => Response.json({ choices:[{ message:{ content:JSON.stringify({ reply:'Ответ' }) } }] });

function setup(t,provider) {
  const db = new DatabaseSync(':memory:');
  const chats = studio(db,provider,secret);
  const ops = studioOps(db,{ OPENROUTER_API_KEY:'FAKE_KEY' });
  const jobs = studioJobs(db,ops,chats,secret);
  t.after(() => { jobs.close(); db.close(); });
  return { db,chats,ops,jobs };
}

test('job survives UI disconnect, is idempotent and commits a selectable ZIP once', async t => {
  const ready = Promise.withResolvers(), release = Promise.withResolvers();
  let calls = 0;
  const { jobs,db,chats } = setup(t,async () => {
    calls++;
    ready.resolve();
    await release.promise;
    return answer();
  });
  const file = { zip:true,name:'landing.zip',data:zip({ 'index.html':Buffer.from('<h1>Test</h1>').toString('base64') }).toString('base64') };
  const input = { task:randomUUID(),prompt,files:[file] };
  assert.equal(jobs.start(user,input).stage,'queued');
  await ready.promise;
  assert.equal(jobs.status(user).stage,'openrouter');
  assert.equal(jobs.start(user,input).call,1);
  assert.throws(() => jobs.start(user,{ ...input,task:randomUUID() }),{ status:409 });
  assert.equal(jobs.status(other,input.task),null);
  assert.equal(jobs.draft(other,input.task),null);
  assert.equal(jobs.cancel(other,input.task),false);
  assert.equal(jobs.cancel(user,randomUUID()),false);
  assert.deepEqual(jobs.draft(user,input.task),input);
  const row = db.prepare('SELECT info,draft FROM studio_jobs').get();
  assert.ok(!row.info.includes(prompt));
  assert.ok(!Buffer.from(row.draft).includes(prompt));
  release.resolve();
  await tick();
  const result = jobs.status(user);
  assert.equal(result.state,'ok');
  assert.equal(jobs.draft(user,input.task),null);
  assert.equal(jobs.start(user,input).turn,result.turn);
  assert.equal(calls,1);
  const turns = chats.history(user.id,result.chat);
  assert.equal(turns.length,1);
  assert.equal(turns[0].sourceId,result.version);
  jobs.acknowledge(user,input.task);
  assert.equal(jobs.status(user),null);
});

test('cancellation stops the provider, preserves the draft and allows resubmission', async t => {
  const ready = Promise.withResolvers();
  let calls = 0;
  const { jobs,chats } = setup(t,async (url,{ signal }) => {
    if (++calls > 1) return answer();
    ready.resolve();
    return new Promise((resolve,reject) => signal.addEventListener('abort',() => reject(signal.reason),{ once:true }));
  });
  const input = { task:randomUUID(),prompt };
  jobs.start(user,input);
  await ready.promise;
  assert.ok(jobs.cancel(user,input.task));
  await tick();
  assert.equal(jobs.status(user).state,'cancelled');
  assert.deepEqual(jobs.draft(user,input.task),input);
  assert.deepEqual(chats.list(user.id).chats,[]);
  jobs.start(user,{ task:randomUUID(),prompt:'Исправленный запрос' });
  await tick();
  assert.equal(jobs.status(user).state,'ok');
  assert.equal(jobs.draft(user,input.task),null);
});

test('interruption restores the encrypted draft without another paid request', async t => {
  let calls = 0;
  const { jobs,db,ops,chats } = setup(t,async () => { calls++; return Response.json({}, { status:429 }); });
  const input = { task:randomUUID(),prompt };
  jobs.start(user,input);
  await tick();
  assert.equal(jobs.status(user).state,'error');
  assert.match(jobs.status(user).error,/429/);
  db.exec("UPDATE studio_jobs SET state='running'");
  jobs.close();
  const restarted = studioJobs(db,ops,chats,secret);
  t.after(() => restarted.close());
  assert.equal(restarted.status(user).state,'interrupted');
  assert.deepEqual(restarted.draft(user,input.task),input);
  assert.equal(calls,1);
});

test('deleting a thread removes its drafts and versions but preserves shared files', async t => {
  const { db,chats } = setup(t,async () => answer());
  const file = { name:'index.html',data:Buffer.from('<p>Shared</p>').toString('base64') };
  const create = () => chats.send(user.id,{ prompt:'Посмотри',file },'FAKE_KEY');
  const a = await create(), b = await create();
  const task = randomUUID();
  db.prepare('INSERT INTO studio_jobs(owner,task,started,state,info) VALUES(?,?,?,?,?)')
    .run(user.id,task,Date.now(),'running',JSON.stringify({ chat:a.chat }));
  assert.throws(() => chats.remove(user.id,a.chat),/задачу/);
  assert.equal(chats.list(user.id).chats.length,2);
  db.prepare("UPDATE studio_jobs SET state='cancelled' WHERE task=?").run(task);
  chats.remove(user.id,a.chat);
  assert.throws(() => chats.version(user.id,a.turns[0].sourceId));
  assert.equal(chats.version(user.id,b.turns[0].sourceId).workspace.files[file.name],file.data);
  assert.equal(db.prepare('SELECT count(*) n FROM studio_jobs').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM studio_files').get().n,1);
  chats.remove(user.id,b.chat);
  assert.equal(db.prepare('SELECT count(*) n FROM project_versions').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM project_blobs').get().n,0);
});
