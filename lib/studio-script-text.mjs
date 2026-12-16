import { parse } from 'acorn';
import { simple } from 'acorn-walk';
import { parseFragment } from 'parse5';
import { posix } from 'node:path';
import { cleanText } from './adapt.mjs';
import { privatePath, redact, textFile } from './studio-editor.mjs';

export function pageScripts(document) {
  const scripts = [];
  function visit(node) {
    if (node.tagName === 'script') {
      const attr = name => node.attrs.find(a => a.name === name)?.value;
      const loc = node.sourceCodeLocation;
      if (attr('type') && !/^(?:module|(?:text|application)\/javascript)$/i.test(attr('type'))) return;
      if (attr('src')) scripts.push({ src:attr('src'), integrity:attr('integrity') });
      else if (loc?.endTag) scripts.push({ start:loc.startTag.endOffset,end:loc.endTag.startOffset });
    }
    for (const child of node.childNodes || []) visit(child);
  }
  visit(document);
  return scripts;
}

function localScript(workspace,page,src) {
  if (/^(?:[a-z]+:|\/\/)/i.test(src)) return;
  let path;
  try { path = decodeURIComponent(src.split(/[?#]/)[0]); } catch { return; }
  const paths = path.startsWith('/') ? [posix.normalize(path.slice(1)),posix.join(posix.dirname(workspace.entry),path)] :
    [posix.join(posix.dirname(page),path)];
  return paths.find(p => Object.hasOwn(workspace.files,p) && /\.m?js$/i.test(p) && !privatePath.test(p));
}

// Extract only display values. Never traverse a condition, selector, function argument
// of an unknown call, template expression or computed property as display text.
function literals(tree) {
  const result = [];
  const name = node => node?.type === 'Identifier' ? node.name :
    node?.type === 'MemberExpression' && !node.computed ? node.property.name : '';
  function display(node,html = false) {
    if (!node) return;
    if (node.type === 'Literal' && typeof node.value === 'string') result.push({ node,value:node.value,html });
    if (node.type === 'TemplateLiteral') {
      for (const part of node.quasis) result.push({ node:part,value:part.value.cooked,html,template:true });
    }
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      display(node.left,html);
      display(node.right,html);
    }
    if (node.type === 'ConditionalExpression') {
      display(node.consequent,html);
      display(node.alternate,html);
    }
  }
  function named(key,value) {
    if (/^(?:months?|monthNames?|monthsShort|monthsGenitive|monthsCase|monthNamesGen|monthes|monthsFull|days?|dayNames?|weekdays?|daysOfWeek|daysShort|monthsOfYear|months?_arr|m_names|d_names)$/i.test(key) &&
        value?.type === 'ArrayExpression' && [7,12,13].includes(value.elements.length)) {
      for (const item of value.elements) display(item);
    }
    if (/^(?:footerText|headerText|innerHTML|outerHTML)$/i.test(key)) display(value,true);
    if (/^(?:textContent|innerText|placeholder|buttonText|errorMessage|successMessage|validationMessage|submitText)$/i.test(key)) display(value);
  }
  simple(tree,{
    VariableDeclarator(n) { named(name(n.id),n.init); },
    AssignmentExpression(n) { if (['=','+='].includes(n.operator)) named(name(n.left),n.right); },
    Property(n) { if (!n.computed) named(name(n.key) || n.key.value,n.value); },
    CallExpression(n) {
      const method = name(n.callee);
      if (['alert','confirm','prompt','setCustomValidity','showError','showMessage','text','createTextNode'].includes(method)) display(n.arguments[0]);
      if (method === 'html' || (['write','writeln'].includes(method) && name(n.callee.object) === 'document')) {
        display(n.arguments[0],true);
      }
      if (method === 'insertAdjacentHTML') display(n.arguments[1],true);
      if (['attr','setAttribute'].includes(method) && ['placeholder','title','alt','aria-label'].includes(n.arguments[0]?.value)) display(n.arguments[1]);
    }
  });
  return result;
}

function pieces(value,html) {
  const fields = [];
  function add(raw,start) {
    const text = raw.trim();
    if (!/\p{L}/u.test(text) || !cleanText(text) || redact(text) !== text ||
        /[<>]|https?:|(?:^|\/)\S+\.(?:js|php|png|jpg|html?)\b|[{}]|%\w|\w+_\w+|^[@.#/]|\bdata:/i.test(text)) return;
    start += raw.indexOf(text);
    fields.push({ start,end:start + text.length,text });
  }
  if (!html) add(value,0);
  else {
    function visit(node) {
      if (['script','style','textarea','template'].includes(node.tagName)) return;
      if (node.nodeName === '#text' && node.sourceCodeLocation) {
        const { startOffset,endOffset } = node.sourceCodeLocation;
        add(value.slice(startOffset,endOffset),startOffset);
      }
      for (const child of node.childNodes || []) visit(child);
    }
    visit(parseFragment(value,{ sourceCodeLocationInfo:true }));
  }
  return fields;
}

function parseScript(source) {
  const options = { ecmaVersion:'latest' };
  try { return parse(source,options); }
  catch { return parse(source,{ ...options,sourceType:'module' }); }
}

function patch(source,edits) {
  for (const { start,end,value } of edits.sort((a,b) => b.start - a.start)) {
    source = source.slice(0,start) + value + source.slice(end);
  }
  return source;
}

export function scriptPlan(workspace,pages) {
  const external = new Map(), scripts = [], fields = [];
  let skipped = 0;
  let budget = 3000000;
  function collect(path,source,start,end) {
    if (source.length > 500000 || source.includes('<?') || (budget -= source.length) < 0) { skipped++; return; }
    try {
      const strings = literals(parseScript(source)).map(item => ({ ...item,parts:pieces(item.value,item.html) }))
        .filter(item => item.parts.length);
      if (strings.length) {
        scripts.push({ path,source,start,end,strings });
        for (const item of strings) fields.push(...item.parts);
      }
    } catch { skipped++; }
  }
  for (const [path,page] of pages) {
    for (const { src,start,end,integrity } of page.scripts || []) {
      if (!src) collect(path,page.html.slice(start,end),start,end);
      else {
        const local = localScript(workspace,path,src);
        if (local) external.set(local,Boolean(integrity) || external.get(local));
        else skipped++;
      }
    }
  }
  for (const [path,integrity] of external) {
    if (integrity || /(?:\.min\.|(?:^|\/)(?:jquery|bootstrap|vendor|node_modules)\b)/i.test(path)) { skipped++; continue; }
    const source = textFile(workspace.files[path]);
    if (source === null) { skipped++; continue; }
    collect(path,source,0,source.length);
  }
  function apply(files,translate) {
    const byPath = new Map();
    for (const { path,source,start,end,strings } of scripts) {
      const edits = [];
      for (const item of strings) {
        const parts = [];
        for (const part of item.parts) {
          let value = translate(part.text);
          if (value === part.text) continue;
          if (item.html) value = value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
          parts.push({ ...part,value });
        }
        if (!parts.length) continue;
        const quoted = JSON.stringify(patch(item.value,parts)).replaceAll('<','\\u003c');
        const value = item.template ? quoted.slice(1,-1).replaceAll('`','\\u0060').replaceAll('$','\\u0024') : quoted;
        edits.push({ start:item.node.start,end:item.node.end,value });
      }
      if (!edits.length) continue;
      const value = patch(source,edits);
      try { parseScript(value); } catch { throw Error('Не удалось проверить перевод интерактивных элементов. Изменения не сохранены.'); }
      if (!byPath.has(path)) byPath.set(path,[]);
      byPath.get(path).push({ start,end,value });
    }
    for (const [path,edits] of byPath) files[path] = Buffer.from(patch(textFile(files[path]),edits)).toString('base64');
    return byPath;
  }
  return { fields,apply,skipped };
}
