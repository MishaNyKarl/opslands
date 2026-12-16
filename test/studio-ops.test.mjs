import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { studioOps } from '../lib/studio-ops.mjs';
import { studio } from '../lib/studio.mjs';

const admin = { id:'admin', name:'Admin', role:'admin' };
const member = { id:'buyer', name:'Buyer', role:'member' };
const fakeKey = () => 'sk-or-' + randomBytes(24).toString('hex');
const signal = () => new AbortController().signal;

test('only admins manage shared credentials, personal overrides survive restarts, errors are sanitized', async () => {
  const db = new DatabaseSync(':memory:');
  const env = { SSO_ENCRYPTION_KEY:randomBytes(32).toString('base64url'), OPENROUTER_API_KEY:fakeKey() };
  const shared = fakeKey(), personal = fakeKey(), invalid = fakeKey();
  const verify = async (url,options) => options.headers.Authorization.endsWith(invalid)
    ? new Response('',{ status:401 }) : Response.json({ data:{} });
  const ops = studioOps(db,env,verify);
  assert.throws(() => ops.journal(member),{ status:403 });
  await assert.rejects(ops.changeKey(member,{ key:shared },true),{ status:403 });
  assert.equal(ops.source(member),'server');
  await ops.changeKey(admin,{ key:shared },true);
  await assert.rejects(ops.changeKey(admin,{ key:invalid },true),/401/);
  assert.equal(ops.source(member),'shared');
  await ops.changeKey(member,{ key:personal });
  const restored = studioOps(db,env,verify);
  assert.equal(restored.source(member),'personal');
  const used = [];
  const chats = studio(db,async (url,options) => {
    used.push(options.headers.Authorization);
    return Response.json({ error:{ message:invalid } },{ status:401 });
  });
  const send = () => restored.generate(member,{ prompt:'PRIVATE_MESSAGE' },chats,signal());
  await assert.rejects(send(),/Личный ключ/);
  await restored.changeKey(member,{ key:'' });
  await assert.rejects(send(),/Общий ключ/);
  assert.deepEqual(used,['Bearer ' + personal,'Bearer ' + shared]);
  const log = restored.journal(admin);
  assert.ok(log.events.some(event => event.http === 401 && event.type === 'shared' && event.operation === 'chat'));
  const storage = JSON.stringify([log,db.prepare('SELECT * FROM studio_keys').all()]);
  for (const secret of [shared,personal,invalid,'PRIVATE_MESSAGE']) assert.ok(!storage.includes(secret));
  db.close();
});

test('stop aborts the matching upstream request and leaves history intact', async () => {
  const db = new DatabaseSync(':memory:');
  const ops = studioOps(db,{ OPENROUTER_API_KEY:fakeKey() });
  const ready = Promise.withResolvers();
  const chats = studio(db,async (url,{ signal }) => {
    ready.resolve();
    return new Promise((resolve,reject) => signal.addEventListener('abort',() => reject(signal.reason)));
  });
  const result = ops.generate(member,{ prompt:'Создать страницу', task:'one' },chats,signal());
  await ready.promise;
  assert.equal(ops.cancel(admin,'one').cancelled,false);
  assert.equal(ops.cancel(member,'other').cancelled,false);
  assert.equal(ops.cancel(member,'one').cancelled,true);
  await assert.rejects(result,/отменён/);
  assert.deepEqual(chats.list(member.id).chats,[]);
  assert.equal(ops.journal(admin).events[0].status,'cancelled');
  db.close();
});

test('prompt errors are distinct in the journal and never include the rejected text', async () => {
  const db = new DatabaseSync(':memory:');
  const ops = studioOps(db,{ OPENROUTER_API_KEY:fakeKey() });
  const chats = studio(db,async () => assert.fail('Unexpected provider request'));
  for (const [prompt,reason] of [
    ['', 'prompt_empty'], ['x'.repeat(4001),'prompt_length'], [fakeKey(),'prompt_credential'],
    ['https://example.org/?api_key=SECRET_VALUE','prompt_credential'],
    ['buyer@example.org','prompt_email'], ['+1 202 555 0123','prompt_phone']
  ]) {
    await assert.rejects(ops.generate(member,{ prompt },chats,signal()),{ status:400 });
    const journal = ops.journal(admin);
    assert.ok(journal.events.some(event => event.reason === reason));
    if (prompt) assert.ok(!JSON.stringify(journal).includes(prompt));
  }
  db.close();
});

test('length triggers one compact retry, keeps token counts and never saves partial replies', async () => {
  const db = new DatabaseSync(':memory:');
  const ops = studioOps(db,{ OPENROUTER_API_KEY:fakeKey() });
  const calls = [];
  const chats = studio(db,async (url,{ body }) => {
    calls.push(JSON.parse(body));
    const done = calls.length === 2;
    const content = done ? '{"reply":"Готово"}' : calls.length === 1 ? '{"reply":"PARTIAL' : '{"reply":"PARTIAL"}';
    return Response.json({ id:'gen-' + calls.length, usage:{ prompt_tokens:30,completion_tokens:10,total_tokens:40 },
      choices:[{ finish_reason:done ? 'stop' : 'length', message:{ content } }] });
  });
  const send = () => ops.generate(member,{ prompt:'Проверь код' },chats,signal());
  const result = await send();
  assert.equal(calls.length,2);
  assert.ok(calls[0].max_tokens > 6000);
  assert.ok(calls[1].max_tokens > calls[0].max_tokens);
  assert.doesNotMatch(JSON.stringify(calls[1]),/PARTIAL/);
  assert.deepEqual(result.turns.map(t => t.reply),['Готово']);
  const event = ops.journal(admin).events[0];
  assert.equal(event.tokens,80);
  assert.deepEqual(event.attempts.map(a => [a.finish,a.input,a.output]),[['length',30,10],['stop',30,10]]);
  await assert.rejects(send(),/лимиту токенов/);
  assert.equal(calls.length,4);
  assert.equal(chats.list(member.id).chats.length,1);
  assert.ok(ops.journal(admin).events.some(e => e.reason === 'output_limit'));
  assert.doesNotMatch(JSON.stringify(ops.journal(admin)),/PARTIAL/);
  db.close();
});

test('buyer response style follows the authenticated role', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const ops = studioOps(db,{ OPENROUTER_API_KEY:fakeKey(),SSO_ENCRYPTION_KEY:randomBytes(32).toString('base64url') });
  const prompts = [];
  const chats = studio(db,async (url,{ body }) => {
    prompts.push(JSON.parse(body).messages[0].content);
    return Response.json({ choices:[{ message:{ content:'{"reply":"OK"}' } }] });
  });
  for (const user of [member,admin]) await ops.generate(user,{ prompt:'Привет',buyer:user === admin },chats,signal());
  assert.match(prompts[0],/коротко и простыми словами/);
  assert.doesNotMatch(prompts[1],/коротко и простыми словами/);
});
