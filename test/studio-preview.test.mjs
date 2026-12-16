import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'parse5';

test('studio starts without a preview and exposes its controls in the appropriate panels', () => {
  const page = parse(readFileSync(new URL('../public/studio.html',import.meta.url),'utf8'));
  const elements = new Map();
  function visit(node, parentIds = []) {
    const attrs = Object.fromEntries((node.attrs || []).map(attr => [attr.name,attr.value]));
    if (attrs.id) {
      assert.ok(!elements.has(attrs.id),attrs.id);
      elements.set(attrs.id,{ attrs,parentIds });
      parentIds = [...parentIds,attrs.id];
    }
    for (const child of node.childNodes || []) visit(child,parentIds);
  }
  visit(page);
  const show = elements.get('showPreview');
  assert.ok(show.parentIds.includes('chat'));
  assert.equal(show.attrs['aria-controls'],'canvas');
  assert.equal(show.attrs.hidden,'');
  assert.equal(elements.get('canvas').attrs.hidden,'');
  for (const id of ['hidePreview','expandPreview','versions','size','download','open']) {
    assert.ok(elements.get(id).parentIds.includes('canvas'),id);
  }
  assert.equal(elements.get('expandPreview').attrs['aria-pressed'],'false');
  assert.equal(elements.get('divider').attrs.role,'separator');
});

test('opening a new or existing chat selects the latest revision independently of preview', async () => {
  const { runInNewContext } = await import('node:vm');
  const source = readFileSync(new URL('../public/studio.js',import.meta.url),'utf8');
  const render = source.slice(source.indexOf('function renderTurns('),source.indexOf('async function switchChat('));
  const element = () => ({ append() {},dataset:{},children:[],
    replaceChildren(...items) { this.options = items; },
    prepend(item) { this.options.unshift(item); }
  });
  const nodes = new Map();
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector,element());
    return nodes.get(selector);
  };
  let previewed;
  const context = { $,element,userMessage:element,isAdmin:false,turns:[],chat:null,
    preview:id => { previewed = id; },Option:class { constructor(text,value) { Object.assign(this,{ text,value }); } }
  };
  runInNewContext(render + '\nrender();',context);
  assert.equal(previewed,'');
  assert.equal($('#baseChoice').hidden,true);
  context.turns.push({ sourceId:'original',ready:true,id:'edited',prompt:'Правка',reply:'Готово' });
  runInNewContext("render('original')",context);
  assert.equal(previewed,'original');
  assert.equal($('#baseChoice').hidden,false);
  assert.equal($('#editBase').options[0].value,'');
  assert.match($('#editBase').options[0].text,/версия 2/);
  assert.equal($('#editBase').options[1].value,'original');
  runInNewContext('render()',context);
  assert.equal(previewed,'edited');
});
