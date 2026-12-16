import { readFileSync } from 'node:fs';
import { parse } from 'parse5';
import { privatePath, textFile } from './studio-editor.mjs';

const encode = value => Buffer.from(value).toString('base64');
const template = name => readFileSync(new URL('./templates/' + name,import.meta.url),'utf8');
const escape = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const get = (node,key) => node.attrs?.find(attr => attr.name === key)?.value;
function walk(node,fn) {
  fn(node);
  for (const child of node.childNodes || []) walk(child,fn);
}

export function offerHint(project) {
  const values = new Set();
  for (const [path,data] of Object.entries(project?.files || {})) {
    if (!/(?:^|\/)(?:lemon(?:ad)?|submit|ops-runtime|index)\.php$/i.test(path)) continue;
    const source = textFile(data) || '';
    for (const match of source.matchAll(/(?:\bOFFER_ID\b|\bofferId\b|\bOPS_OFFER\b|\$offer\b)['"]?\s*(?:=>|=|:|,)\s*['"]([a-z0-9_-]{1,128})['"]/gi)) {
      if (/^(?:\d{1,15}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(match[1])) values.add(match[1]);
    }
  }
  return values.size === 1 ? [...values][0] : '';
}

const bootstrap = `<?php
define('OPSVAULT_LOG_HINTS_ONLY', true);
require __DIR__.'/ops-runtime.php';
?>`;
const tag = `<script defer src="ops-metrics.js" data-visit="<?= ops_visit() ?>"></script>`;
function connect(html) {
  html = html.replace(bootstrap,'').replace(tag,'').replace(/<\?(?:php|=)[\s\S]*?\?>/gi,block => {
    if (/\$_GET\s*\[|opsvault[_-]log|opsvault-log\.php|^<\?php\s*endif\s*;?\s*\?>$/i.test(block)) return '';
    throw Error('На странице есть дополнительная серверная логика. Проверьте её перед сборкой.');
  });
  if (html.includes('<?')) throw Error('В основной странице остался серверный код. Нужна ручная проверка.');
  const document = parse(html,{ sourceCodeLocationInfo:true });
  let forms = 0;
  const edits = [];
  walk(document,node => {
    if (node.tagName === 'base') throw Error('У страницы изменён базовый адрес. Сначала сделайте ссылки локальными.');
    if (get(node,'formaction') !== undefined || get(node,'formmethod') !== undefined) throw Error('Кнопка меняет адрес или метод отправки. Нужна ручная проверка.');
    if (node.tagName !== 'form') return;
    const controls = [];
    walk(node,c => { if (['input','select','textarea'].includes(c.tagName)) controls.push(c); });
    const field = key => controls.filter(c => get(c,'name') === key && get(c,'disabled') === undefined);
    if (!field('phone').length && !field('name').length) return;
    if (field('phone').some(c => get(c,'type')?.toLowerCase() === 'hidden') || field('phone').length !== 1 || field('name').length !== 1 || get(node,'onsubmit') !== undefined ||
        !node.sourceCodeLocation?.endTag) throw Error('Нужна обычная форма с одним полем имени и одним полем телефона без встроенного обработчика отправки.');
    const attrs = node.attrs.filter(a => !['action','method','target','enctype','data-ops-lead'].includes(a.name));
    const loc = node.sourceCodeLocation.startTag;
    edits.push([loc.startOffset,loc.endOffset,'<form' + attrs.map(a => ' ' + a.name + '="' + escape(a.value) + '"').join('') +
      ' data-ops-lead action="lemon.php" method="post">']);
    for (const c of controls) {
      if (get(c,'type')?.toLowerCase() !== 'hidden') continue;
      if (/^(?:utm_\w+|clickid|subid\d*|offer(?:Id|_id)?|flow|token|key|api_key|_ops_visit)$/i.test(get(c,'name'))) {
        const pos = c.sourceCodeLocation;
        edits.push([pos.startOffset,pos.endOffset,'']);
      }
    }
    forms++;
  });
  if (!forms) throw Error('Не нашёл форму заявки с полями name и phone. Сначала добавьте форму.');
  for (const [start,end,value] of edits.sort((a,b) => b[0]-a[0])) html = html.slice(0,start) + value + html.slice(end);
  const close = html.toLowerCase().lastIndexOf('</body>');
  html = close < 0 ? html + tag : html.slice(0,close) + tag + html.slice(close);
  return { html:bootstrap + html,forms };
}

function checkPublic(path,source) {
  if (source == null || /<\?(?:php|=)|\bsk-or-[\w-]+|(?:\b(?:(?:[a-z0-9]+[_-])*(?:api[_-]?key|token|password|secret)|X-Token)\b["']?\s*[:=]\s*['"])[^'"]{8,}|sendmelead\.com\/api\/|(?:fetch|\.post)\s*\(\s*["'][^"']*\.php/i.test(source)) {
    throw Error(path + ' — проверьте код на ключи, старую отправку формы или неподдерживаемую кодировку.');
  }
}

export function buildRelease(project,{ offer,thanks },release) {
  if (typeof offer !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(offer)) throw Error('Укажите ID оффера Lemonad.');
  if (typeof thanks !== 'string' || !thanks.trim() || thanks.length > 500) throw Error('Введите текст страницы благодарности.');
  const source = textFile(project.files[project.entry]);
  if (!source) throw Error('Нужна главная страница в UTF-8.');
  const { html,forms } = connect(source);
  checkPublic(project.entry,html.replace(bootstrap,'').replace(tag,''));
  const prefix = project.entry.slice(0,project.entry.lastIndexOf('/') + 1);
  const files = Object.create(null);
  for (const [path,data] of Object.entries(project.files)) {
    if (!path.startsWith(prefix) || path === project.entry || privatePath.test(path)) continue;
    const local = path.slice(prefix.length);
    if (/(?:^|\/)\.|\.php\d*\.|^(?:index\.html?|success\.html?|ops-(?:metrics|tracking)\.js)$/i.test(local) ||
        !/\.(?:html?|css|m?js|jpe?g|png|gif|svg|webp|avif|ico|woff2?|otf|ttf|mp4|webm|mp3|ogg|wav)$/i.test(local)) continue;
    if (/\.(?:html?|css|m?js|svg)$/i.test(local)) checkPublic(local,textFile(data));
    files[local] = data;
  }
  const compile = name => encode(template(name).replaceAll('__RELEASE__',release).replaceAll('__OFFER__',offer)
    .replace('// __OPS_RUNTIME__',"require __DIR__.'/ops-runtime.php';"));
  files['index.php'] = encode(html);
  files['lemon.php'] = compile('lemonad.php');
  files['ops-check.php'] = compile('ops-check.php');
  files['ops-runtime.php'] = compile('ops-runtime.php');
  files['ops-metrics.php'] = compile('ops-metrics.php');
  files['ops-metrics.js'] = compile('ops-metrics.js');
  files['success.html'] = encode('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><h1>' + escape(thanks.trim()) + '</h1>');
  if (Object.keys(files).length > 500 || Object.values(files).reduce((n,s) => n + Buffer.byteLength(s,'base64'),0) > 40 * 1024 * 1024) throw Error('Сборка превышает 500 файлов или 40 МБ.');
  return { entry:'index.php',files,forms };
}
