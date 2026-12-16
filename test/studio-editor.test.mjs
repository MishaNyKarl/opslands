import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { studio, exportPage, renderPage } from '../lib/studio.mjs';
import { codeContext, editProject } from '../lib/studio-editor.mjs';
import { unzip, zip } from '../lib/archive.mjs';

const encode = value => Buffer.from(value).toString('base64');
const decode = value => Buffer.from(value,'base64').toString();
const signal = new AbortController().signal;
const key = randomBytes(32).toString('base64url');
const answer = result => Response.json({ choices:[{ message:{ content:JSON.stringify(result) } }] });
const image = async color => encode(await sharp({
  create:{ width:8,height:8,channels:3,background:color }
}).png().toBuffer());

test('source edits persist across restarts, preserve folder layout, and branch without data loss', async () => {
  const db = new DatabaseSync(':memory:');
  const files = {
    'site/index.php':encode('<main><h1>Title</h1></main>'),
    'site/lemon.php':encode('<?php $token="KEEP_SECRET"; echo 123;'),
    'site/css/site.css':encode('main{color:red}'),
    'site/script.js':encode('const x = 1;'),
    'site/img/one.png':await image('green'),
    'site/img/two.png':await image('red'),
    'site/.env':encode('TOKEN=KEEP_SECRET')
  };
  let call = 0;
  const provider = async (url,{ body }) => {
    assert.doesNotMatch(body,/KEEP_SECRET/);
    const content = JSON.parse(body).messages.at(-1).content;
    const { workspace } = JSON.parse(content.at(-1).text);
    const code = Object.fromEntries(workspace.files.map(file => [file.path,file.code]));
    assert.equal(workspace.entry,'site/index.php');
    assert.match(code['site/lemon.php'],/echo 123/);
    if (++call === 1) return answer({ reply:'Импорт' });
    if (call === 2) {
      assert.ok(content.some(item => item.type === 'image_url'));
      return answer({ reply:'Готово', edits:[
        { op:'photo',path:'site/img/new.jpg' },
        { op:'replace',path:'site/index.php',find:'</h1>',text:'</h1><img src="/img/new.jpg">' },
        { op:'replace',path:'site/lemon.php',find:'echo 123;',text:'echo 456;' },
        { op:'replace',path:'site/script.js',find:'x = 1',text:'x = 2' },
        { op:'swap',path:'site/img/one.png',other:'site/img/two.png' }
      ] });
    }
    assert.doesNotMatch(code['site/index.php'],/new.jpg/);
    return answer({ reply:'Другая ветка',edits:[
      { op:'replace',path:'site/css/site.css',find:'red',text:'blue' }
    ] });
  };
  const chats = studio(db,provider,key);
  const initial = await chats.send('owner',{ prompt:'Изучи',file:{ zip:true,data:encode(zip(files)) } },'FAKE_KEY');
  const parent = initial.turns[0].sourceId;
  const chat = initial.chat;
  const result = await chats.send('owner',{ chat,parent,prompt:'Вставь фото',file:{ name:'new.png',data:await image('blue') } },'FAKE_KEY');
  const id = result.turns.at(-1).id;
  assert.equal(result.turns.at(-1).changes.length,6);
  const reopened = studio(db,provider,key);
  const edited = reopened.version('owner',id);
  const archive = unzip(exportPage(edited),{ keepRoot:true });
  assert.match(decode(archive['site/lemon.php']),/KEEP_SECRET.*456/);
  assert.match(renderPage(edited.page),/data:image\/jpeg;base64/);
  assert.equal(archive['site/img/one.png'],files['site/img/two.png']);
  assert.equal(archive['site/.env'],files['site/.env']);
  assert.equal(archive['site/css/site.css'],files['site/css/site.css']);
  assert.equal((await sharp(Buffer.from(archive['site/img/new.jpg'],'base64')).metadata()).format,'jpeg');
  assert.throws(() => reopened.version('other',id));
  const branch = await reopened.send('owner',{ chat,parent,prompt:'Поменяй цвет' },'FAKE_KEY');
  const fork = reopened.version('owner',branch.turns.at(-1).id);
  assert.equal(fork.workspace.files['site/index.php'],files['site/index.php']);
  assert.match(decode(fork.workspace.files['site/css/site.css']),/blue/);
  assert.equal(reopened.version('owner',parent).workspace.files['site/lemon.php'],files['site/lemon.php']);
  db.close();
});

test('reject ambiguous edits, traversal and partial mutations', async () => {
  const base = { entry:'index.html', files:{ 'index.html':encode('one two two') } };
  const first = { op:'replace',path:'index.html',find:'one',text:'changed' };
  await assert.rejects(editProject(base,[first,{ ...first,find:'two' }],null,signal),/однозначно/);
  await assert.rejects(editProject(base,[{ op:'create',path:'../bad',text:'a' }],null,signal));
  assert.equal(decode(base.files['index.html']),'one two two');
  const long = { entry:'index.html',files:{ 'index.html':encode('x '.repeat(190000) + 'END') } };
  const context = codeContext(long,'read');
  const { path,next } = context.input.files[0];
  assert.ok(next);
  assert.match(context.read({path,offset:next}).code,/END$/);
});

test('text-only provider can place an attached image using paths and PHP in the prompt', async () => {
  const db = new DatabaseSync(':memory:');
  const data = encode(zip({ 'index.php':encode('<img src="pic.png">'),'pic.png':await image('green') }));
  let calls = 0;
  const chats = studio(db,async (url,{ body }) => {
    const content = JSON.parse(body).messages.at(-1).content;
    if (++calls === 1) return answer({ reply:'Импорт' });
    if (calls === 2) return Response.json({ error:{ code:404 } },{ status:404 });
    assert.equal(content.some(item => item.type === 'image_url'),false);
    const input = JSON.parse(content.at(-1).text);
    assert.ok(input.photoAttached);
    assert.match(input.request,/echo 42/);
    return answer({ reply:'Готово',edits:[{ op:'photo',path:'pic.png' }] });
  },key);
  const initial = await chats.send('owner',{ prompt:'Изучи',file:{ zip:true,data } },'FAKE_KEY');
  const next = await chats.send('owner',{ chat:initial.chat,parent:initial.turns[0].sourceId,
    prompt:'Замени pic.png, оставь <?php echo 42; ?>',file:{ data:await image('red') } },'FAKE_KEY');
  assert.deepEqual(next.turns.at(-1).changes,['pic.png']);
  assert.equal(calls,3);
  db.close();
});
