import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { studio, exportPage, renderPage } from '../lib/studio.mjs';
import { wantsNewLanding } from '../lib/studio-intent.mjs';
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
  let part = context.read({path,offset:next});
  while (part.next) part = context.read({path,offset:part.next});
  assert.match(part.code,/END$/);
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

test('multiple photos and a ZIP keep their order and separate contents after reopening', async () => {
  const db = new DatabaseSync(':memory:');
  const files = [
    { name:'photo.png',data:await image('red') },
    { name:'site.zip',zip:true,data:encode(zip({ 'index.html':encode('<main>Test</main>') })) },
    { name:'photo.png',data:await image('blue') }
  ];
  const provider = async (url,{ body }) => {
    const content = JSON.parse(body).messages.at(-1).content;
    assert.equal(content.filter(item => item.type === 'image_url').length,2);
    assert.deepEqual(JSON.parse(content.at(-1).text).photos,[
      { photo:1,name:'photo.png' },{ photo:2,name:'photo.png' }
    ]);
    return answer({ reply:'Готово',edits:[
      { op:'photo',photo:2,path:'cover.png' },
      { op:'photo',photo:1,path:'footer.png' }
    ] });
  };
  const chats = studio(db,provider,key);
  const { chat } = await chats.send('owner',{ prompt:'Добавь оба фото',files },'FAKE_KEY');
  const reopened = studio(db,provider,key);
  const [turn] = reopened.history('owner',chat);
  assert.deepEqual(turn.attachments.map(item => item.name),files.map(item => item.name));
  assert.equal(turn.attachment.name,'site.zip');
  assert.notEqual(turn.attachments[0].thumbnail,turn.attachments[2].thumbnail);
  const result = unzip(exportPage(reopened.version('owner',turn.id)));
  const pixel = async path => (await sharp(Buffer.from(result[path],'base64')).raw().toBuffer()).subarray(0,3);
  assert.deepEqual([...await pixel('cover.png')],[0,0,255]);
  assert.deepEqual([...await pixel('footer.png')],[255,0,0]);
  const source = reopened.version('owner',turn.sourceId).workspace;
  assert.deepEqual(Object.keys(source.files),['index.html']);
  await assert.rejects(editProject(source,[{ op:'photo',path:'x.png' }],[files[0].data,files[2].data],signal),/номер/);
  const paired = await chats.send('owner',{ prompt:'Добавь оба фото по образцу',files:[...files,files[1]] },'FAKE_KEY');
  const [withSample] = paired.turns;
  assert.equal(withSample.attachments[1].primary,true);
  assert.equal(withSample.attachments[3].sample,true);
  const updated = chats.version('owner',withSample.id).workspace;
  assert.equal(updated.files['cover.png'],result['cover.png']);
  assert.equal(updated.files['footer.png'],result['footer.png']);
  db.close();
});

test('screenshot and ZIP accept technical instructions and an empty caption', async () => {
  const db = new DatabaseSync(':memory:');
  const files = [
    { name:'screen.png',data:await image('green') },
    { name:'site.zip',zip:true,data:encode(zip({ 'index.html':encode('<main>Test</main>') })) }
  ];
  const requests = [];
  const chats = studio(db,async (url,{ body }) => {
    const content = JSON.parse(body).messages.at(-1).content;
    assert.ok(content.some(item => item.type === 'image_url'));
    const input = JSON.parse(content.at(-1).text);
    assert.equal(input.workspace.entry,'index.html');
    requests.push(input.request);
    return answer({ reply:'Разбор' });
  },key);
  const prompt = 'Сравни экран и offerId 1234567890 по https://example.org/?utm_medium=12345678, файл codex-clipboard-55259629-a1b4-4b24-99ce-191e8006aec1.jpg';
  await chats.send('owner',{ files,prompt },'FAKE_KEY');
  await chats.send('owner',{ files,prompt:'  ' },'FAKE_KEY');
  assert.deepEqual(requests,[prompt,'Изучи вложения и опиши их содержимое.']);
  db.close();
});

test('minified code can be read on demand or explicitly included by path', () => {
  const script = 'x();'.repeat(1000);
  const project = { entry:'index.html', files:{ 'index.html':encode('Test'), 'app.min.js':encode(script) } };
  const ctx = codeContext(project,'Проверь форму');
  const { code,next,path } = ctx.input.files.find(file => file.path === 'app.min.js');
  assert.equal(code.length,512);
  assert.equal(code + ctx.read({ path,offset:next }).code,script);
  assert.equal(codeContext(project,'Проверь app.min.js').input.files[0].code,script);
});

test('anchors disambiguate repeated blocks and preserve CRLF outside and inside the edit', async () => {
  const page = 'top\r\nBuy\r\nfooter\r\nBuy\r\n';
  const base = { entry:'index.html', files:{ 'index.html':encode(page) } };
  const change = { op:'replace',path:'index.html',find:'Buy\n',before:'footer\n',text:'New\nBuy\n' };
  const edited = await editProject(base,[change],[],signal);
  assert.equal(decode(edited.files['index.html']),'top\r\nBuy\r\nfooter\r\nNew\r\nBuy\r\n');
  await assert.rejects(editProject(base,[{...change,before:''}],[],signal),{ diagnostic:'edit_ambiguous' });
  await assert.rejects(editProject(base,[{...change,find:'absent'}],[],signal),{ diagnostic:'edit_missing' });
  assert.equal(decode(base.files['index.html']),page);
});

test('targeted repairs see masked current fragments, then a second batch commits one combined version', async () => {
  const db = new DatabaseSync(':memory:');
  const path = 'fu/index.php';
  const original = '<?php $token="KEEP_SECRET"; ?><h1>Hello</h1><p>Buy</p><footer>Buy</footer>';
  const file = { zip:true,data:encode(zip({ [path]:encode(original),'fu/other.txt':encode('UNRELATED_CONTENT') })) };
  let call = 0;
  const event = {};
  const chats = studio(db,async (url,{ body }) => {
    const { messages } = JSON.parse(body);
    const last = messages.at(-1).content;
    assert.doesNotMatch(body,/KEEP_SECRET/);
    switch (++call) {
      case 1:
        return answer({ reply:'Первый этап',more:'Добавить fu/theme.css',edits:[
          { op:'replace',path,find:'Hola',text:'Hi' },
          { op:'replace',path,find:'Buy',text:'Order' }
        ] });
      case 2:
        assert.doesNotMatch(body,/UNRELATED_CONTENT/);
        assert.equal(JSON.parse(last).reason,'missing');
        return answer({ find:'Hello',text:'Hi' });
      case 3:
        assert.equal(JSON.parse(last).reason,'ambiguous');
        assert.match(last,/<h1>Hi/);
        return answer({ find:'Buy',text:'Order',before:'<footer>' });
      case 4:
        assert.match(last,/<footer>Order/);
        return answer({ reply:'Готово',edits:[{ op:'create',path:'fu/theme.css',text:'p{color:red}' }] });
      default: assert.fail('Unexpected extra request');
    }
  },key);
  const { turns } = await chats.send('owner',{ file,prompt:'Измени заголовок и кнопку в подвале, добавь CSS' },'FAKE_KEY',{ event });
  assert.equal(turns.length,1);
  assert.equal(call,4);
  assert.deepEqual(event.repairs,[{reason:'missing',fixed:true},{reason:'ambiguous',fixed:true}]);
  assert.deepEqual(turns[0].changes.sort(),[path,'fu/theme.css']);
  assert.equal(decode(chats.version('owner',turns[0].sourceId).workspace.files[path]),original);
  const files = chats.version('owner',turns[0].id).workspace.files;
  assert.match(decode(files[path]),/<h1>Hi<\/h1><p>Buy<\/p><footer>Order/);
  assert.ok(files['fu/theme.css']);
  db.close();
});

test('failed continuation cannot overwrite a different block or save an incomplete version', async () => {
  const db = new DatabaseSync(':memory:');
  const file = { zip:true,data:encode(zip({ 'index.html':encode('<p>A B B</p>') })) };
  const edit = find => ({ op:'replace',path:'index.html',find,text:'X' });
  const results = [{ reply:'Исходник' },{ reply:'Часть',edits:[edit('A')],more:'Измени B' },
    { reply:'Финал',edits:[edit('B')] },{ find:'X',text:'Y' }];
  const chats = studio(db,async () => answer(results.shift()),key);
  const { chat,turns } = await chats.send('owner',{ file,prompt:'Изучи' },'FAKE_KEY');
  const parent = turns[0].sourceId;
  await assert.rejects(chats.send('owner',{ chat,parent,prompt:'Поменяй' },'FAKE_KEY'),{ diagnostic:'edit_ambiguous' });
  assert.equal(chats.history('owner',chat).length,1);
  assert.equal(decode(chats.version('owner',parent).workspace.files['index.html']),'<p>A B B</p>');
  db.close();
});

test('context overflow shrinks code once while retaining the attached screenshot', async () => {
  const db = new DatabaseSync(':memory:');
  const files = [
    { zip:true,data:encode(zip({ 'index.html':encode('x '.repeat(50000)) })) },
    { name:'image.png',data:await image('green') }
  ];
  const lengths = [];
  const chats = studio(db,async (url,{ body }) => {
    const content = JSON.parse(body).messages.at(-1).content;
    assert.ok(content.some(item => item.type === 'image_url'));
    lengths.push(JSON.parse(content.at(-1).text).workspace.files[0].code.length);
    if (lengths.length === 1) return Response.json({ error:{ message:'Maximum context length exceeded' } },{ status:400 });
    return answer({ reply:'OK' });
  },key);
  await chats.send('owner',{ files,prompt:'Изучи' },'FAKE_KEY');
  assert.deepEqual(lengths,[80000,32000]);
  db.close();
});

test('empty continuation retries against already edited files and saves only the final version', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const path = 'index.html';
  const file = { zip:true,data:encode(zip({ [path]:encode('<p>A B</p>') })) };
  const op = find => ({ op:'replace',path,find,text:'X' });
  const results = [{ reply:'Часть 1',edits:[op('A')],more:'Замени B' },
    { reply:'Продолжу' },{ reply:'Готово',edits:[op('B')] }];
  const chats = studio(db,async () => answer(results.shift()),key);
  const { turns } = await chats.send('owner',{ file,prompt:'Замени обе буквы' },'FAKE_KEY');
  assert.equal(turns.length,1);
  assert.equal(decode(chats.version('owner',turns[0].id).workspace.files[path]),'<p>X X</p>');
  assert.equal(decode(chats.version('owner',turns[0].sourceId).workspace.files[path]),'<p>A B</p>');
});

test('loose HTML and PHP share a version, preserve attachment order and never count as photos', async () => {
  const db = new DatabaseSync(':memory:');
  const php = { name:'handler.PHP',data:encode('<?php echo 123;') };
  const page = { name:'page.html',data:encode('<h1>Welcome</h1>') };
  const files = [php,{ name:'cover.png',data:await image('red') },page];
  const chats = studio(db,async (url,{ body }) => {
    const input = JSON.parse(JSON.parse(body).messages.at(-1).content.at(-1).text);
    assert.deepEqual(input.photos,[{ photo:1,name:'cover.png' }]);
    assert.equal(input.workspace.entry,page.name);
    assert.match(input.workspace.files.find(f => f.path === php.name).code,/echo 123/);
    return answer({ reply:'Готово',edits:[{ op:'replace',path:php.name,find:'echo 123;',text:'echo 456;' }] });
  },key);
  const { chat } = await chats.send('owner',{ prompt:'Измени обработчик',files },'FAKE_KEY');
  const [turn] = chats.history('owner',chat);
  assert.deepEqual(turn.attachments.map(item => item.name),files.map(f => f.name));
  assert.equal(turn.attachment.name,page.name);
  const original = chats.version('owner',turn.sourceId);
  assert.match(original.page.html,/Welcome/);
  assert.equal(original.workspace.files[php.name],php.data);
  const result = unzip(exportPage(chats.version('owner',turn.id)));
  assert.match(decode(result[php.name]),/echo 456/);
  assert.equal(result[page.name],page.data);
});

test('one PHP file, further uploads and malformed source files', async () => {
  const db = new DatabaseSync(':memory:');
  const chats = studio(db,async (url,{ body }) => {
    const input = JSON.parse(JSON.parse(body).messages.at(-1).content.at(-1).text);
    assert.equal(input.photoAttached,false);
    return answer({ reply:'Изучил' });
  },key);
  const send = (files,chat) => chats.send('owner',{ prompt:'Изучи файлы',files,chat },'FAKE_KEY');
  const php = { name:'lemon.php',data:encode('<?php echo "NOT_EXECUTED";') };
  const { chat,turns } = await send([php]);
  const first = chats.version('owner',turns[0].sourceId);
  assert.equal(first.workspace.entry,php.name);
  assert.doesNotMatch(first.page.html,/NOT_EXECUTED/);
  const page = { name:'index.htm',data:encode('<h1>Hello</h1>') };
  const next = await send([page],chat);
  const second = chats.version('owner',next.turns.at(-1).sourceId);
  assert.equal(second.workspace.entry,page.name);
  assert.equal(second.workspace.files[php.name],php.data);
  assert.equal(first.workspace.files[page.name],undefined);
  await assert.rejects(send([page,page]),/повторяется/);
  await assert.rejects(send([{ ...php,name:'../lemon.php' }]),/без пути/);
  await assert.rejects(send([{ ...php,data:encode(Buffer.from([0,255])) }]),/UTF-8/);
  const archive = { name:'archive.zip',zip:true,data:encode(zip({ 'site/index.htm':page.data })) };
  await assert.rejects(send([archive,page]),/повторяется/);
  const mixed = await send([php,archive]);
  assert.equal(chats.version('owner',mixed.turns[0].sourceId).workspace.files['site/lemon.php'],php.data);
});

const samplePage = {
  title:'Весна',intro:'Описание',cta:'Заказать',name:'Имя',phone:'Телефон',thanks:'Спасибо!',
  blocks:[{ heading:'Детали',text:'Исходный текст' }]
};

test('create landing with this text keeps the HTML original and builds a distinct Lemonad release', async () => {
  const db = new DatabaseSync(':memory:');
  const file = { name:'index.html',data:encode('<article>Исходный текст</article>') };
  const chats = studio(db,async (url,{ body }) => {
    const input = JSON.parse(JSON.parse(body).messages.at(-1).content.at(-1).text);
    assert.equal(input.mode,'create');
    assert.match(input.workspace.files[0].code,/Исходный текст/);
    return answer({ reply:'Создал лендинг',page:samplePage });
  },key);
  const { chat,turns:[turn] } = await chats.send('owner',{ prompt:'create landing with this text',file },'FAKE_KEY');
  assert.equal(turn.parent,turn.sourceId);
  assert.ok(turn.generated);
  const original = chats.version('owner',turn.sourceId);
  const generated = chats.version('owner',turn.id);
  assert.equal(original.workspace.files[file.name],file.data);
  assert.match(renderPage(generated.page),/Весна/);
  const files = unzip(exportPage(generated,'offer-123'));
  assert.match(decode(files['index.php']),/action="lemon.php" method="post"/);
  assert.match(decode(files['lemon.php']),/Location: success\.php/);
  assert.match(decode(files['success.php']),/Спасибо!/);
  assert.ok(files['ops-metrics.js'] && files['ops-metrics.php'] && files['ops-check.php']);
  const prepared = chats.prepare('owner',{ chat,parent:turn.id,offer:'offer-123',thanks:samplePage.thanks });
  assert.equal(chats.version('owner',prepared.version).workspace.files['index.php'],files['index.php']);
  assert.equal(chats.version('owner',turn.sourceId).workspace.files[file.name],file.data);
  db.close();
});

test('wrong page format on an edit is retried once and cannot overwrite the uploaded project', async () => {
  const db = new DatabaseSync(':memory:');
  const file = { name:'index.html',data:encode('<p>Before</p>') };
  let calls = 0;
  const chats = studio(db,async () => ++calls === 2 ?
    answer({ reply:'Готово',edits:[{ op:'replace',path:file.name,find:'Before',text:'After' }] }) :
    answer({ reply:'Шаблон',page:samplePage }),key);
  const event = {};
  const { chat,turns:[turn] } = await chats.send('owner',{ prompt:'Замени Before на After',file },'FAKE_KEY',{ event });
  assert.equal(calls,2);
  assert.equal(event.formatRetry,true);
  assert.equal(chats.version('owner',turn.sourceId).workspace.files[file.name],file.data);
  assert.equal(decode(chats.version('owner',turn.id).workspace.files[file.name]),'<p>After</p>');
  await assert.rejects(chats.send('owner',{ chat,prompt:'Поменяй цвет' },'FAKE_KEY'),{ diagnostic:'response_format' });
  assert.equal(calls,4);
  assert.equal(chats.history('owner',chat).length,1);
  db.close();
});

test('a new landing ignores a proposed source edit and retries using the reference', async () => {
  const db = new DatabaseSync(':memory:');
  let calls = 0;
  const chats = studio(db,async () => ++calls === 1 ?
    answer({ reply:'Правки',edits:[{ op:'delete',path:'index.html' }] }) :
    answer({ reply:'Создано',page:samplePage }),key);
  const file = { name:'index.html',data:encode('<p>Исходный текст</p>') };
  const { turns:[turn] } = await chats.send('owner',{ prompt:'Собери новый ленд по этому тексту',file },'FAKE_KEY');
  assert.equal(calls,2);
  assert.ok(turn.generated);
  assert.equal(chats.version('owner',turn.sourceId).workspace.files[file.name],file.data);
  db.close();
});

test('creation intent keeps translations, additions and negated requests in the project', () => {
  for (const prompt of ['Сделай ленд на английском','Создай страницу благодарности','Не создавай новый ленд','Make the landing page responsive']) {
    assert.equal(wantsNewLanding(prompt),false,prompt);
  }
  for (const prompt of ['Create a landing page from this HTML','Сделай из этого лендинг','Собери новый ленд']) {
    assert.equal(wantsNewLanding(prompt),true,prompt);
  }
});

test('two ZIPs keep colliding paths separate and allow sample reads without exporting the sample', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const archive = files => ({ name:'site.zip',zip:true,data:encode(zip(files)) });
  const primary = archive({ 'index.php':encode('<p>Before</p>'),'lemon.php':encode('original') });
  const sample = archive({ 'index.php':encode('<p>Example</p>'),'lemon.php':encode('pattern'),
    'extra.js':encode('sample only'),'.env':encode('NEVER_SEND') });
  let calls = 0;
  const chats = studio(db,async (url,{ body }) => {
    const content = JSON.parse(body).messages.at(-1).content;
    assert.doesNotMatch(body,/NEVER_SEND/);
    if (++calls === 1) {
      const { workspace,sample } = JSON.parse(content.at(-1).text);
      const handler = project => project.files.find(f => f.path === 'lemon.php').code;
      assert.equal(handler(workspace),'original');
      assert.equal(handler(sample),'pattern');
      return answer({ read:{ source:'sample',path:'lemon.php',offset:0 } });
    }
    const { filePart } = JSON.parse(content);
    assert.equal(filePart.source,'sample');
    assert.equal(filePart.code,'pattern');
    return answer({ reply:'Готово',edits:[{ op:'replace',path:'lemon.php',find:'original',text:'updated' }] });
  },key);
  const send = files => chats.send('owner',{ prompt:'Измени первый ленд по образцу второго',files },'FAKE_KEY');
  const { turns:[turn] } = await send([primary,sample]);
  assert.equal(turn.attachments[0].primary,true);
  assert.equal(turn.attachments[1].sample,true);
  assert.equal(decode(chats.version('owner',turn.sourceId).workspace.files['lemon.php']),'original');
  const saved = unzip(exportPage(chats.version('owner',turn.id)));
  assert.deepEqual(Object.keys(saved).sort(),['index.php','lemon.php']);
  assert.equal(decode(saved['lemon.php']),'updated');
  assert.equal(decode(saved['index.php']),'<p>Before</p>');
  await assert.rejects(send([primary,sample,sample]),/два ZIP/);
  assert.equal(calls,2);
});

test('large embedded image stays intact in the original and the edited page, outside model text', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const data = 'AA+/'.repeat(410000);
  const html = '<img src="data:image/jpeg;base64,' + data + '"><p>Before</p>';
  const file = { name:'heavy.zip',zip:true,data:encode(zip({ 'folder/index.html':encode(html) })) };
  const chats = studio(db,async (url,{ body }) => {
    const { workspace } = JSON.parse(JSON.parse(body).messages.at(-1).content.at(-1).text);
    assert.ok(body.length < 50000);
    assert.match(workspace.files[0].code,/Before/);
    return answer({ reply:'Готово',edits:[{ op:'replace',path:workspace.entry,find:'Before',text:'After' }] });
  },key);
  for (const upload of [file,{ name:'index.html',data:encode(html) }]) {
    const { turns:[turn] } = await chats.send('owner',{ prompt:'Замени текст',file:upload },'FAKE_KEY');
    const page = id => chats.version('owner',id).workspace;
    assert.equal(page(turn.sourceId).files[page(turn.sourceId).entry],encode(html));
    assert.equal(page(turn.id).files[page(turn.id).entry],encode(html.replace('Before','After')));
  }
});
