import { execFileSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { studio, renderPage, exportPage } from '../lib/studio.mjs';
import { zip, unzip } from '../lib/archive.mjs';

const storageKey = randomBytes(32).toString('base64url');

test('private studio revisions, isolated preview and Lemonad export', async () => {
  const db = new DatabaseSync(':memory:');
  const titles = ['Первый', 'Второй'];
  const chats = studio(db, async (url, options) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.doesNotMatch(options.body, /PRIVATE_SCRIPT|PERSONAL_KEY/);
    if (titles.length === 2) assert.match(options.body, /Референс/);
    else assert.match(options.body, /Первый/);
    const page = {
      title:titles.shift(), intro:'<script>unsafe()</script>', language:'ru', style:'story',
      blocks:[{ heading:'Детали', text:'Описание' }], cta:'Купить', name:'Имя', phone:'Телефон', thanks:'Спасибо'
    };
    return Response.json({ choices:[{ message:{ content:JSON.stringify({ reply:'Готово', page }) } }] });
  });
  const first = await chats.send('owner',{ prompt:'Собрать страницу Референс' },'PERSONAL_KEY');
  const parent = first.turns[0].id;
  const second = await chats.send('owner',{ chat:first.chat, parent, prompt:'Изменить' },'PERSONAL_KEY');
  assert.equal(second.turns[1].parent,parent);
  assert.equal(chats.list('owner').chats.length,1);
  assert.deepEqual(chats.history('other',first.chat),[]);
  assert.throws(() => chats.version('other',parent));
  const row = chats.version('owner',parent);
  assert.equal(row.page.title,'Первый');
  assert.equal(chats.version('owner',second.turns[1].id).page.title,'Второй');
  const preview = renderPage(row.page);
  assert.match(preview,/button disabled/);
  assert.doesNotMatch(preview,/<script>/);
  assert.throws(() => exportPage(row,"'"));
  const files = unzip(exportPage(row,'offer-1'));
  const read = path => Buffer.from(files[path],'base64').toString();
  assert.match(read('index.php'),/action="lemon.php"/);
  assert.match(read('index.php'),/ops-metrics\.js/);
  assert.match(read('ops-runtime.php'),/OPSVAULT_LOG_FILE/);
  assert.match(read('lemon.php'),/Location: success\.php/);
  assert.match(read('success.php'),/Спасибо/);
  assert.match(read('index.php'),/Первый/);
  assert.doesNotMatch(read('index.php'),/button disabled|PERSONAL_KEY/);
  assert.match(read('lemon.php'),/offer-1/);
  assert.match(read('lemon.php'),/lead.accepted/);
  assert.match(read('lemon.php'),/LEMONAD_TOKEN/);
  if (process.env.PHP_PATH) {
    for (const path of ['index.php','lemon.php']) {
      execFileSync(process.env.PHP_PATH,['-l'],{ input:read(path) });
    }
  }
  db.close();
});

test('a descriptive reply preserves a private, selectable ZIP source for the next edit', async () => {
  const db = new DatabaseSync(':memory:');
  const encode = text => Buffer.from(text).toString('base64');
  const data = zip({
    'index.php':encode('<link rel="stylesheet" href="style.css"><h1>Текст исходника</h1><img src="pic.png"><input type="hidden" value="PRIVATE"><script>const token="PRIVATE";</script>'),
    'style.css':encode('h1{color:red}'),
    'pic.png':encode('image')
  }).toString('base64');
  const provider = async (url,options) => {
    assert.match(options.body,/Текст исходника/);
    assert.match(options.body,/const token/);
    assert.doesNotMatch(options.body,/PRIVATE|data:image/);
    return Response.json({ choices:[{ message:{ content:JSON.stringify({ reply:'Статья' }) } }] });
  };
  const chat = studio(db,provider,storageKey);
  const first = await chat.send('owner',{ prompt:'О чём ленд?', file:{ zip:true,name:'article.zip',data } },'PERSONAL_KEY');
  const reopened = studio(db,provider,storageKey);
  const [turn] = reopened.history('owner',first.chat);
  assert.equal(turn.ready,0);
  assert.equal(turn.attachment.name,'article.zip');
  assert.equal(turn.attachment.size,Buffer.from(data,'base64').length);
  assert.ok(turn.sourceId);
  assert.throws(() => reopened.version('other',turn.sourceId));
  const source = reopened.version('owner',turn.sourceId);
  const preview = renderPage(source.page);
  assert.match(preview,/h1\{color:red\}/);
  assert.match(preview,/data:image\/png/);
  assert.doesNotMatch(preview,/PRIVATE|<script/);
  const snapshot = unzip(exportPage(source));
  assert.deepEqual(snapshot,unzip(Buffer.from(data,'base64')));
  const second = await reopened.send('owner',{ chat:first.chat, parent:turn.sourceId, prompt:'Что в заголовке?' },'PERSONAL_KEY');
  assert.equal(second.turns[1].parent,turn.sourceId);
  assert.equal(second.turns[1].attachment,null);
  db.close();
});

test('technical questions retain the correct archive report without creating a generated page', async () => {
  const db = new DatabaseSync(':memory:');
  const encode = value => Buffer.from(value).toString('base64');
  const data = zip({
    'index.php':encode('<form action="lemon.php" method="post"><input name="phone"><input type="hidden" name="offer" value="PRIVATE_VALUE"></form><script src="form.js"></script>'),
    'lemon.php':encode('<?php\n$token="PRIVATE_SECRET";\n$phone=$_POST["phone"];\n$ch=curl_init("https://sendmelead.com/api/v3/lead/add");\nopsvault_log("lead.sent");\nheader("Location: success.php");'),
    'form.js':encode('form.addEventListener("submit",handler);'),
    'success.php':encode('<h1>Thanks</h1>'),
    'private.log':encode('PRIVATE_LOG'),
    'config.php':encode('<?php $password="PRIVATE_PASSWORD";')
  }).toString('base64');
  const provider = async (url,{ body }) => {
    const { messages } = JSON.parse(body);
    const input = JSON.parse(messages.at(-1).content.at(-1).text);
    const files = Object.fromEntries(input.workspace.files.map(file => [file.path,file.code]));
    assert.match(files['index.php'],/action="lemon\.php"/);
    assert.match(files['lemon.php'],/_POST\["phone"\]/);
    assert.match(files['lemon.php'],/curl_init/);
    assert.match(files['lemon.php'],/opsvault_log\("lead.sent"\)/);
    assert.match(files['lemon.php'],/Location: success\.php/);
    assert.match(files['form.js'],/addEventListener/);
    assert.doesNotMatch(body,/PRIVATE_|private\.log/);
    return Response.json({ choices:[{ message:{ content:JSON.stringify({ reply:'Разбор формы' }) } }] });
  };
  const first = await studio(db,provider,storageKey).send('owner',{ prompt:'Куда идёт заявка?',file:{ zip:true,data } },'FAKE_KEY');
  const second = await studio(db,provider,storageKey).send('owner',{
    chat:first.chat, parent:first.turns[0].sourceId, prompt:'Что с логами?'
  },'FAKE_KEY');
  assert.deepEqual(second.turns.map(turn => turn.ready),[0,0]);
  db.close();
});

test('chat names persist without changing prompts or order, latest activity wins timestamp ties', () => {
  const db = new DatabaseSync(':memory:');
  const chats = studio(db);
  const turn = db.prepare('INSERT INTO studio_turns VALUES (?,?,?,?,?,?,?,?)');
  turn.run('buyer','a','one',null,'Первый','Ответ',null,100);
  turn.run('buyer','b','two',null,'Второй','Ответ',null,100);
  turn.run('other','a','three',null,'Чужой','Ответ',null,101);
  chats.rename('buyer','a','  Новый заголовок  ');
  assert.deepEqual(studio(db).list('buyer').chats,[{ chat:'b',title:'Второй' },{ chat:'a',title:'Новый заголовок' }]);
  assert.equal(chats.history('buyer','a')[0].prompt,'Первый');
  assert.equal(chats.list('other').chats[0].title,'Чужой');
  assert.throws(() => chats.rename('other','b','Чужая правка'),/не найден/);
  assert.throws(() => chats.remove('other','b'),/не найден/);
  for (const bad of ['', '  ', 'a'.repeat(101), 3]) assert.throws(() => chats.rename('buyer','a',bad));
  turn.run('buyer','a','four',null,'Продолжение','Ответ',null,100);
  assert.deepEqual(chats.list('buyer').chats.map(row => row.chat),['a','b']);
  assert.equal(chats.list('buyer').chats[0].title,'Новый заголовок');
  chats.remove('buyer','a');
  assert.equal(chats.list('other').chats.length,1);
  assert.deepEqual(chats.history('buyer','a'),[]);
  assert.deepEqual(chats.list('buyer').chats.map(row => row.chat),['b']);
  assert.equal(db.prepare('SELECT count(*) n FROM studio_titles').get().n,0);
  db.close();
});
