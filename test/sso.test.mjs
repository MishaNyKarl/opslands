import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ssoStore } from '../lib/sso.mjs';

function fixture(fetcher, enabled = true) {
  const records = new Map([['session:s1', { id: 's1', userId: 'u1' }]]);
  const user = { id: 'u1', role: 'admin', sso: { issuer: 'https://portalwiki.world/sso', subject: 'subject1' } };
  const store = ssoStore({ all: () => [], get: (k, id) => { const value = records.get(`${k}:${id}`); if (!value) throw Error('missing'); return value; }, save: (k,v) => records.set(`${k}:${v.id}`,v), remove: (k,id) => records.delete(`${k}:${id}`), db: {}, auth: {}, env: { SSO_CLIENT_ID:'test', SSO_CLIENT_SECRET:'test-only-secret', SSO_ENCRYPTION_KEY:randomBytes(32).toString('base64url'), SSO_ENABLED: enabled ? '1' : '0' }, fetcher });
  return { store, user, records, req: { opsSession: { id:'s1', mode:'local-linked' } } };
}
test('central role replaces stale local admin, fresh writes bypass cache', async () => {
  let calls = 0, role = 'user';
  const f = fixture(async () => { calls++; return Response.json({ role, valid_for:60 }); });
  assert.equal((await f.store.authorize(f.user,f.req)).role,'member');
  role = 'admin'; await f.store.authorize(f.user,f.req); assert.equal(calls,1);
  assert.equal((await f.store.authorize(f.user,f.req,true)).role,'admin'); assert.equal(calls,2);
});
test('central denial revokes the session and gateoff blocks linked accounts', async () => {
  for (const status of [401,403]) {
    const f = fixture(async () => new Response('', { status }));
    await assert.rejects(f.store.authorize(f.user,f.req), { status:403, code:'OPSVAULT_REAUTH' });
    assert.equal(f.records.has('session:s1'),false);
  }
  const off = fixture(async () => { throw Error('must not run'); },false);
  await assert.rejects(off.store.authorize(off.user,off.req), error => error.status === 403 && !error.code);
});
test('outage and malformed policy do not authorize, an ended session cannot revive', async () => {
  for (const result of [new Response('',{status:500}), Response.json({role:'OWNER',valid_for:60}), Response.json({role:'admin',valid_for:600})]) {
    const f = fixture(async () => result); await assert.rejects(f.store.authorize(f.user,f.req), { status:503 });
  }
  const f = fixture(async () => Response.json({role:'admin',valid_for:60}));
  f.records.delete('session:s1'); await assert.rejects(f.store.authorize(f.user,f.req), {status:401});
});

test('studio redirects once for revoked access, not for permission errors or outages', async () => {
  const { runInNewContext } = await import('node:vm');
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../public/studio.js',import.meta.url),'utf8');
  const request = source.slice(source.indexOf('let redirecting ='),source.indexOf('function element('));
  const redirects = [], storage = new Map(), login = { hidden:true };
  const context = {
    $:selector => selector === '#login' ? login : {},
    document:{ querySelectorAll:() => [] },
    location:{ replace:url => redirects.push(url) },
    sessionStorage:{ getItem:key => storage.get(key),setItem:(key,value) => storage.set(key,value) },
    fetch:async status => Response.json(status === 403 ? { error:'Forbidden' } :
      status === 503 ? { error:'Unavailable' } : { code:'OPSVAULT_REAUTH' },{ status:status || 403 })
  };
  const load = () => runInNewContext(request + '\nrequest', { ...context });
  const call = load();
  await assert.rejects(call(403),/Forbidden/);
  await assert.rejects(call(503),/Unavailable/);
  assert.deepEqual(redirects,[]);
  await assert.rejects(call(),/OpsVault/);
  await assert.rejects(call(),/OpsVault/);
  login.hidden = true;
  await assert.rejects(load()(),/OpsVault/);
  assert.equal(login.hidden,false);
  assert.deepEqual(redirects,['/auth/opsvault/login']);
});
