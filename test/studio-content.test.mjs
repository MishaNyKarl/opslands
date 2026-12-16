import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatReplies } from '../lib/studio-markdown.mjs';
import { livePreview, livePolicy } from '../lib/studio-live.mjs';

test('chat formats technical answers without activating markup or loading images', () => {
  const reply = [
    '**Путь заявки**', '', '1. `index.php` — `<form>`', '2. **Проверка**', '',
    '```js','const x = 1;','```', '', '|Файл|Роль|','|---|---|','|a|b|','',
    '<script>alert(1)</script>', '[bad](javascript:alert(1))',
    '![external](https://example.com/image.jpg)', '[Документация](https://example.com/)'
  ].join('\n');
  const [turn] = formatReplies({ turns:[{ reply }] }).turns;
  assert.equal(turn.reply,reply);
  const html = turn.replyHtml;
  assert.match(html,/<strong>Путь заявки<\/strong>/);
  assert.match(html,/<ol>[\s\S]*<code>index.php<\/code>/);
  assert.match(html,/<code>&lt;form&gt;<\/code>/);
  assert.match(html,/<pre><code class="language-js">/);
  assert.match(html,/<table>/);
  assert.match(html,/rel="noopener noreferrer"/);
  assert.doesNotMatch(html,/<script|<form|<img|href="javascript:/i);
});

const encode = value => Buffer.from(value).toString('base64');
const fixture = { entry:'site/index.php', files:{
  'site/index.php':encode(`<?php echo 'PRIVATE'; ?><!doctype html><html><head>
    <link rel="stylesheet" href="/css/site.css">
    <script src="https://example.org/tracker.js"></script></head><body>
    <button class="door">Open</button><form hidden action="lemon.php" method="post"><input name="name"><button type="submit">Send</button></form>
    <script src="js/doors.js?v=1"></script><script>
    window.addEventListener('load', () => {
      const door = document.querySelector('.door');
      door.click();
      const form = document.querySelector('form');
      form.addEventListener('submit', event => {
        if (event.defaultPrevented && !form.hidden && getComputedStyle(door).color === 'rgb(255, 0, 0)') {
          parent.postMessage('opened','*');
        }
      });
      form.querySelector('button').click();
    });
    </script></body></html>`),
  'site/js/doors.js':encode("document.querySelector('.door').onclick = () => document.querySelector('form').hidden = false;"),
  'site/css/site.css':encode('.door{color:red;background-image:url(../photo.png)}'),
  'site/photo.png':encode('placeholder'),
  'site/lemon.php':encode('<?php echo "PRIVATE";')
} };

test('interactive preview embeds local dependencies and isolates the archive', () => {
  const page = livePreview(fixture);
  assert.match(page,/src="data:text\/javascript/);
  assert.match(page,/href="data:text\/css/);
  assert.doesNotMatch(page,/PRIVATE|tracker\.js|lemon\.php/);
  assert.match(livePolicy,/sandbox allow-scripts;/);
  assert.match(livePolicy,/form-action 'none'/);
  assert.match(livePolicy,/connect-src 'none'/);
  assert.doesNotMatch(livePolicy,/allow-same-origin|allow-forms/);
});

test('Chrome opens a door and validates the form in a sandbox without submitting', {
  skip:!process.env.GITHUB_ACTIONS && !process.env.CHROME_BIN
}, async t => {
  const profile = mkdtempSync(join(tmpdir(),'studio-preview-'));
  const server = createServer((req,res) => {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    if (req.url === '/frame') {
      res.setHeader('Content-Security-Policy',livePolicy);
      return res.end(livePreview(fixture));
    }
    res.end(`<!doctype html><body><script>
      window.onmessage = event => {
        if (event.origin === 'null' && event.data === 'opened') document.body.dataset.result = 'ok';
      };
    </script><iframe sandbox="allow-scripts" src="/frame"></iframe>`);
  });
  t.after(() => {
    server.close();
    rmSync(profile,{ recursive:true, force:true, maxRetries:3 });
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const { stdout } = await promisify(execFile)(process.env.CHROME_BIN || 'google-chrome',[
    '--headless','--disable-gpu','--disable-background-networking','--user-data-dir=' + profile,
    '--virtual-time-budget=3000','--dump-dom','http://127.0.0.1:' + server.address().port
  ],{ timeout:25000 });
  assert.match(stdout,/data-result="ok"/);
});
