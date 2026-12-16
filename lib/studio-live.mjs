import { parse, serialize } from 'parse5';
import { posix } from 'node:path';

// Never combine allow-scripts and allow-same-origin for an uploaded project.
export const livePolicy = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

const types = new Map(Object.entries({
  png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', webp:'image/webp', gif:'image/gif',
  avif:'image/avif', svg:'image/svg+xml', ico:'image/x-icon', woff:'font/woff', woff2:'font/woff2',
  ttf:'font/ttf', otf:'font/otf', mp3:'audio/mpeg', mp4:'video/mp4', webm:'video/webm', ogg:'audio/ogg'
}));
const stripPHP = text => text.replace(/<\?[\s\S]*?(?:\?>|$)/g,'');

export function livePreview({ entry, files }) {
  const text = path => stripPHP(Buffer.from(files[path],'base64').toString('utf8'));
  const document = parse(text(entry));
  let budget = 80 * 1024 * 1024;
  function local(url,from) {
    if (!url || /^(?:[a-z]+:|\/\/|#)/i.test(url)) return;
    let clean;
    try { clean = decodeURIComponent(url.split(/[?#]/)[0]); } catch { return; }
    const path = clean.startsWith('/') ? posix.normalize(clean.slice(1)) : posix.join(posix.dirname(from),clean);
    if (Object.hasOwn(files,path)) return path;
    if (clean.startsWith('/')) {
      const wrapped = posix.join(posix.dirname(entry),path);
      if (Object.hasOwn(files,wrapped)) return wrapped;
    }
  }
  function data(type,encoded) {
    if (encoded.length > budget) return '';
    budget -= encoded.length;
    return 'data:' + type + ';base64,' + encoded;
  }
  function media(url,from) {
    if (/^(?:data:|#)/i.test(url)) return url;
    const path = local(url,from);
    const type = path && types.get(posix.extname(path).slice(1).toLowerCase());
    return type ? data(type,files[path]) : '';
  }
  function css(value,from) {
    return value.replace(/url\(\s*['"]?([^'")]+)['"]?\s*\)/gi, (_,url) =>
      'url("' + media(url.trim(),from).replace(/"/g,'%22') + '")');
  }
  function keep(node) {
    const tag = node.tagName;
    if (!tag) return true;
    const attr = name => node.attrs.find(a => a.name === name);
    if (['iframe','object','embed','base','frame'].includes(tag) || (tag === 'meta' && attr('http-equiv'))) return false;
    const src = attr('src');
    const href = attr('href');
    if (tag === 'script' && src) {
      const path = local(src.value,entry);
      if (!path || !/\.m?js$/i.test(path)) return false;
      src.value = data('text/javascript;charset=utf-8',Buffer.from(text(path)).toString('base64'));
    } else if (tag === 'link') {
      const path = local(href?.value,entry);
      if (!path || !/\.css$/i.test(path) || attr('rel')?.value.toLowerCase() !== 'stylesheet') return false;
      href.value = data('text/css;charset=utf-8',Buffer.from(css(text(path),path)).toString('base64'));
    } else if (tag === 'style') {
      for (const child of node.childNodes) child.value = css(child.value,entry).replace(/</g,'\\3c ');
    } else if (tag === 'a' && href && !href.value.startsWith('#')) {
      href.value = '#';
    } else if (['img','video','audio','source','input'].includes(tag)) {
      for (const a of node.attrs) {
        if (['src','poster','data-src','data-original','data-lazy-src'].includes(a.name)) a.value = media(a.value,entry);
      }
      if (tag === 'img' && !src?.value && attr('data-src')) {
        if (src) src.value = attr('data-src').value;
        else node.attrs.push({ name:'src', value:attr('data-src').value });
      }
    }
    const style = attr('style');
    if (style) style.value = css(style.value,entry);
    node.attrs = node.attrs.filter(a => !['action','formaction','ping','target','integrity','crossorigin','srcset','download'].includes(a.name));
    node.childNodes = node.childNodes.filter(keep);
    return true;
  }
  document.childNodes = document.childNodes.filter(keep);
  // Preserve validation and click handlers, including delegated submit handlers.
  const guard = `<meta charset="utf-8"><script>
    (() => {
      // Sandboxed forms can be stopped before submit listeners run. Dispatch
      // validation locally while leaving native submission disabled.
      function validate(form, submitter = null) {
        if (!form.noValidate && !submitter?.formNoValidate && !form.reportValidity()) return;
        form.dispatchEvent(new SubmitEvent('submit', { bubbles:true, cancelable:true, submitter }));
      }
      HTMLFormElement.prototype.requestSubmit = function(button) { validate(this,button); };
      document.addEventListener('submit', event => event.preventDefault(), true);
      window.addEventListener('click', event => {
        if (event.defaultPrevented) return;
        if (event.target.closest?.('a[href="#"]')) event.preventDefault();
        const button = event.target.closest?.('button,input');
        if (button?.form && ['submit','image'].includes(button.type)) {
          event.preventDefault();
          validate(button.form,button);
        }
      });
    })();
  </script>`;
  return serialize(document).replace(/<head[^>]*>/i, match => match + guard);
}
