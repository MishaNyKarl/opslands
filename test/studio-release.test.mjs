import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { studio, exportPage } from '../lib/studio.mjs';
import { buildRelease } from '../lib/studio-release.mjs';
import { unzip, zip } from '../lib/archive.mjs';

const encode = value => Buffer.from(value).toString('base64');
const decode = value => Buffer.from(value,'base64').toString();
const form = '<form action="old.php" class="order"><input name="name"><input name="phone"><input type="hidden" name="token" value="LEGACY_SECRET"></form>';
const entry = 'fu/index.php';
const files = {
  [entry]:encode('<html><body>' + form + form + '<script src="doors.js"></script></body></html>'),
  'fu/doors.js':encode('document.title = "Test"'),
  'fu/lemon.php':encode("<?php const OFFER_ID = '123'; const WEBMASTER_TOKEN = 'LEGACY_SECRET';"),
  'fu/success.php':encode('<?php echo $_GET["phone"];'),
  'fu/.env':encode('LEGACY_SECRET'),
  'fu/logs/test.js':encode('LEGACY_SECRET')
};
const options = { offer:'123',thanks:'Thank you!' };

test('release from saved ZIP is owner scoped, keeps the original and never calls AI', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let calls = 0;
  const chats = studio(db,async () => {
    calls++;
    return Response.json({ choices:[{ message:{ content:'{"reply":"OK"}' } }] });
  },randomBytes(32).toString('base64url'));
  const { chat,turns } = await chats.send('owner',{ prompt:'Изучи',file:{ zip:true,data:encode(zip(files)) } },'FAKE_KEY');
  const parent = turns[0].sourceId;
  assert.equal(chats.prepare('owner',{ chat,parent,inspect:true }).offer,'123');
  assert.throws(() => chats.prepare('other',{ chat,parent,...options }));
  assert.throws(() => chats.prepare('owner',{ chat,parent,...options,offer:"';" }));
  assert.equal(chats.history('owner',chat).length,1);
  const result = chats.prepare('owner',{ chat,parent,...options });
  assert.equal(result.turns.at(-1).parent,parent);
  assert.ok(result.turns.at(-1).prepared);
  assert.equal(chats.version('owner',parent).workspace.files[entry],files[entry]);
  const built = unzip(exportPage(chats.version('owner',result.version)));
  assert.equal(decode(built['index.php']).match(/action="lemon.php"/g).length,2);
  assert.equal(built['doors.js'],files['fu/doors.js']);
  assert.doesNotMatch(Object.values(built).map(decode).join(''),/LEGACY_SECRET|__RELEASE__|__OFFER__/);
  assert.match(decode(built['success.php']),/Thank you!/);
  const handler = decode(built['lemon.php']);
  assert.match(handler,/lead\.accepted/);
  assert.match(handler,/\$contact = \['name' => \$name, 'phone' => \$phone\]/);
  assert.match(handler,/'partner_offer_id' => \$offer/);
  assert.equal(handler.match(/opsvault_log\([^;]+, \$context, \$contact\);/g).length,3);
  const next = chats.prepare('owner',{ chat,parent:result.version,...options });
  assert.equal(decode(chats.version('owner',next.version).workspace.files['index.php']).match(/ops-metrics\.js/g).length,1);
  assert.equal(calls,1);
  if (process.env.PHP_PATH) {
    for (const [path,content] of Object.entries(built)) {
      if (!path.endsWith('.php')) continue;
      const lint = spawnSync(process.env.PHP_PATH,['-l'],{ input:decode(content),encoding:'utf8' });
      assert.equal(lint.status,0,lint.stderr);
    }
  }
});

test('refuse incompatible forms and arbitrary server code', () => {
  for (const html of ['<p>Empty</p>',form.replace('<form','<form onsubmit="run()"'),'<base href="/">' + form,
    '<?php include "secret.php"; ?>' + form]) {
    assert.throws(() => buildRelease({ entry,files:{ [entry]:encode(html) } },options,'release'));
  }
});
