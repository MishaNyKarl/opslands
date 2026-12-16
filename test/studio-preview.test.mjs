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
