import test from 'node:test';
import assert from 'node:assert/strict';
import { mainText, translatePages } from '../lib/studio-language.mjs';
import { scriptPlan } from '../lib/studio-script-text.mjs';

const encode = value => Buffer.from(value).toString('base64');
const decode = value => Buffer.from(value,'base64').toString();
const entry = 'fu/index.php';

test('HTML and local JS translate together without changing form settings or executing scripts', async () => {
  const page = `<script>
    const footerText = '<a href="pp_en.html">Mentions légales</a>';
    const months = ['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'];
    const offer = 'OFFER_PRIVATE';
    if (false) throw Error("not a label");
  </script><h1>Bonjour</h1><script src="/js/app.js?v=1"></script>`;
  const code = [
    "const button = document.querySelector('#acheter');",
    'button.textContent = `Acheter ${price} maintenant`;',
    "phone.setCustomValidity('Numéro incorrect');",
    "fetch('/api/submit');"
  ].join('\n');
  const workspace = { entry,files:{ [entry]:encode(page),'fu/js/app.js':encode(code) } };
  const labels = new Map([
    ['Bonjour','Hello'],['Mentions légales','Legal notice'],['décembre','December'],
    ['Acheter','Buy'],['maintenant','now'],['Numéro incorrect','Invalid number']
  ]);
  const event = {};
  const result = await translatePages(workspace,mainText(workspace),{ target:['eng','en','английский'],all:true },async messages => {
    const { fields } = JSON.parse(messages.at(-1).content);
    assert.doesNotMatch(JSON.stringify(fields),/OFFER_PRIVATE|pp_en|price|#acheter|fetch|submit|not a label/);
    return { translations:Object.fromEntries(fields.map(({ id,text }) => [id,labels.get(text) || text])) };
  },event);
  const html = decode(result.edited.files[entry]);
  const js = decode(result.edited.files['fu/js/app.js']);
  assert.match(html,/pp_en\.html.*Legal notice/);
  assert.match(html,/December/);
  assert.match(html,/<h1>Hello<\/h1>/);
  assert.ok(js.includes('`Buy ${price} now`'));
  assert.ok(js.includes('phone.setCustomValidity("Invalid number")'));
  assert.ok(js.includes("document.querySelector('#acheter')"));
  assert.ok(js.includes("fetch('/api/submit')"));
  assert.equal(event.scriptTexts,16);
  assert.equal(decode(workspace.files[entry]),page);
});

test('unsupported scripts are skipped and template translations cannot add expressions', () => {
  const page = '<script src="broken.js"></script><script src="https://example.com/app.js"></script>' +
    '<script src="signed.js" integrity="hash"></script><script>el.innerText = `Merci`;</script>';
  const files = { [entry]:encode(page),'fu/broken.js':encode('bad('),'fu/signed.js':encode('alert("test")') };
  const workspace = { entry,files };
  const plan = scriptPlan(workspace,new Map([[entry,mainText(workspace)]]));
  assert.equal(plan.skipped,3);
  assert.deepEqual(plan.fields.map(f => f.text),['Merci']);
  plan.apply(files,() => '`${price}</script>');
  const updated = decode(files[entry]);
  assert.ok(updated.includes('\\u0060\\u0024{price}\\u003c/script>'));
  assert.equal(decode(files['fu/signed.js']),'alert("test")');
});
