import { execFileSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { studio, renderPage, exportPage } from '../lib/studio.mjs';
import { zip, unzip } from '../lib/archive.mjs';

test('private studio revisions, sanitized ZIP reference, isolated preview and Lemonad export', async () => {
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
  const html = '<?php echo "PRIVATE_SCRIPT"; ?><h1>Референс</h1><script>PRIVATE_SCRIPT</script>';
  const data = zip({ 'index.php':Buffer.from(html).toString('base64') }).toString('base64');
  const first = await chats.send('owner',{ prompt:'Собрать', file:{ zip:true, data } },'PERSONAL_KEY');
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
  assert.match(read('index.php'),/OPSVAULT_LOG_FILE/);
  assert.match(read('index.php'),/Первый/);
  assert.doesNotMatch(read('index.php'),/button disabled|PERSONAL_KEY/);
  assert.match(read('submit.php'),/offer-1/);
  assert.match(read('submit.php'),/lead.accepted/);
  assert.match(read('submit.php'),/LEMONAD_TOKEN/);
  if (process.env.PHP_PATH) {
    for (const path of ['index.php','submit.php']) {
      execFileSync(process.env.PHP_PATH,['-l'],{ input:read(path) });
    }
  }
  db.close();
});
