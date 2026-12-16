import { parse, serialize } from 'parse5';
import { posix } from 'node:path';

const tags = new Set(('html head title body main header footer aside article section nav div span p ' +
  'h1 h2 h3 h4 h5 h6 strong b em i u s small sub sup time cite br hr blockquote figure figcaption ' +
  'ul ol li dl dt dd table thead tbody tr th td a img style link form input button label').split(' '));
const attrs = new Set('id class style dir lang alt width height colspan rowspan placeholder'.split(' '));
const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";

// Rebuild a static document. No active resources, handlers, form values or navigable URLs.
export function sourceSnapshot(html, files, entry) {
  const document = parse(html);
  let remaining = 24000000;
  function local(path, from) {
    if (!path || /^(?:[a-z]+:|\/\/)/i.test(path)) return '';
    const clean = path.split(/[?#]/)[0];
    if (!clean.startsWith('/')) return posix.join(posix.dirname(from),clean);
    const key = posix.normalize(clean.slice(1));
    return Object.hasOwn(files,key) ? key : posix.join(posix.dirname(entry),key);
  }
  function asset(path, from) {
    const key = local(path,from);
    const data = files[key];
    const ext = key.split('.').pop().toLowerCase();
    if (typeof data !== 'string' || data.length > remaining || !/^(png|jpe?g|gif|webp|avif|woff2?)$/.test(ext)) return '';
    remaining -= data.length;
    const type = ext.startsWith('woff') ? 'font/' + ext : 'image/' + (ext === 'jpg' ? 'jpeg' : ext);
    return 'data:' + type + ';base64,' + data;
  }
  function css(text, from) {
    return text.replace(/<\?[\s\S]*?(?:\?>|$)/g,'').replace(/</g,'\\3c ')
      .replace(/url\(\s*['"]?([^'")]+)['"]?\s*\)/gi, (_,path) => 'url("' + asset(path.trim(),from) + '")');
  }
  function keep(node) {
    if (node.nodeName === '#text') return true;
    if (!tags.has(node.tagName) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return false;
    const original = Object.fromEntries(node.attrs.map(({ name,value }) => [name,value]));
    node.attrs = node.attrs.filter(attr => attrs.has(attr.name));
    for (const attr of node.attrs) if (attr.name === 'style') attr.value = css(attr.value,entry);
    if (node.tagName === 'link') {
      const path = local(original.href,entry);
      if (!/\.css$/i.test(path) || !files[path] || files[path].length > remaining) return false;
      remaining -= files[path].length;
      node.nodeName = node.tagName = 'style';
      node.childNodes = [{ nodeName:'#text', value:css(Buffer.from(files[path],'base64').toString(),path), parentNode:node }];
    } else if (node.tagName === 'style') {
      for (const child of node.childNodes) child.value = css(child.value,entry);
    } else if (node.tagName === 'img') {
      const src = asset(original['data-src'] || original.src,entry);
      if (src) node.attrs.push({ name:'src', value:src });
    } else if (node.tagName === 'input' || node.tagName === 'button') {
      if (original.type?.toLowerCase() === 'hidden') return false;
      node.attrs.push({ name:'disabled', value:'' });
    }
    node.childNodes = node.childNodes.filter(keep);
    return true;
  }
  document.childNodes = document.childNodes.filter(keep);
  const meta = '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="' + policy + '">';
  return '<!doctype html>' + serialize(document).replace(/<head[^>]*>/, match => match + meta);
}
