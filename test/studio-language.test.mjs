import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { zip } from '../lib/archive.mjs';
import { studio } from '../lib/studio.mjs';
import { languageTask } from '../lib/studio-language.mjs';

const encode = text => Buffer.from(text).toString('base64');
const decode = data => Buffer.from(data,'base64').toString();
const answer = result => Response.json({ choices:[{ message:{ content:JSON.stringify(result) } }] });
const french = 'Les habitants de la ville ont décidé de travailler ensemble pour améliorer la qualité de vie dans leur quartier. Ils ont organisé plusieurs réunions pour discuter des solutions possibles et partager leurs expériences avec les autres familles.';
const english = 'The people who live in the city have decided to work together to improve the quality of life in their neighbourhood. They have organised several meetings to discuss the possible solutions and share their experiences with other families.';
const entry = 'fu/index.php';
const files = {
  [entry]:encode('<html lang="en"><body><h1>Manorin</h1><?php echo $date; ?><p>' + french + '</p><script>const text="Bonjour"</script></body></html>'),
  'fu/pp_en.html':encode('<p>' + english + '</p>'),
  'fu/success.php':encode('<p>Merci</p>'),
  'fu/lemon.php':encode('<?php echo "INTERNAL";'),
  'fu/img/prod.png':encode('original bytes')
};
const file = { zip:true,name:'fu.zip',data:encode(zip(files)) };

test('language requests distinguish new instructions from photo and multi-edit tasks', () => {
  const request = 'а зачем тебе фото препарата? я не прошу переводить фото препарата. фото препарата присутсвует на ленде и оно верное. переведи весь текст, который там есть в версии 3 с французского на английский';
  assert.equal(languageTask(request).target[1],'en');
  assert.equal(languageTask('поменяй язык на французский').target[1],'fr');
  assert.equal(languageTask('переведи все на французский и замени фото'),undefined);
  assert.equal(languageTask('переведи только заголовок на английский'),undefined);
});

test('translation uses latest files, checks main article separately and preserves the original ZIP', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let calls = 0;
  const provider = async (url,{ body }) => {
    if (++calls === 1) return answer({ reply:'Правка',edits:[
      { op:'replace',path:entry,find:'Manorin',text:'Prostalix' }
    ] });
    assert.doesNotMatch(body,/Manorin|INTERNAL|photoAttached|\\\$date|Bonjour|старое задание/);
    const { fields } = JSON.parse(JSON.parse(body).messages.at(-1).content);
    assert.ok(fields.some(f => f.text === 'Prostalix'));
    assert.ok(!fields.some(f => f.text === english));
    return answer({ translations:Object.fromEntries(fields.map(({ id,text }) =>
      [id,text === french ? english : text === 'Merci' ? 'Thanks' : text])) });
  };
  const chats = studio(db,provider,randomBytes(32).toString('base64url'));
  const { chat,turns:[first] } = await chats.send('owner',{ file,prompt:'старое задание' },'FAKE_KEY');
  assert.equal(first.parent,first.sourceId);
  const send = async prompt => (await chats.send('owner',{ chat,prompt },'FAKE_KEY')).turns.at(-1);
  assert.match((await send('на каком языке ленд?')).reply,/французский/);
  const translated = await send('переведи все на англ');
  assert.equal(translated.parent,first.id);
  const read = id => chats.version('owner',id).workspace.files;
  assert.equal(read(first.sourceId)[entry],files[entry]);
  assert.ok(decode(read(first.id)[entry]).includes(french));
  const result = read(translated.id);
  assert.ok(decode(result[entry]).includes(english));
  assert.match(decode(result[entry]),/Prostalix.*<\?php echo \$date; \?>.*Bonjour/);
  assert.equal(decode(result['fu/success.php']),'<p>Thanks</p>');
  for (const path of ['fu/img/prod.png','fu/lemon.php','fu/pp_en.html']) assert.equal(result[path],files[path]);
  assert.match((await send('какой язык в версии 1?')).reply,/французский/);
  assert.match((await send('какой язык?')).reply,/английский/);
  assert.equal(calls,2);
});

test('missing translation fields are retried once without publishing a partial version', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let calls = 0;
  const chats = studio(db,async () => ++calls === 1 ? answer({ reply:'Импорт' }) :
    answer({ translations:{} }),randomBytes(32).toString('base64url'));
  const { chat } = await chats.send('owner',{ file,prompt:'Изучи' },'FAKE_KEY');
  await assert.rejects(chats.send('owner',{ chat,prompt:'Переведи всё на английский' },'FAKE_KEY'),
    { diagnostic:'translation_incomplete' });
  assert.equal(calls,3);
  assert.equal(chats.history('owner',chat).length,1);
});
