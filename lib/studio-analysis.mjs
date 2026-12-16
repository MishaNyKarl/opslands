import { parse } from 'parse5';
import { cleanText } from './adapt.mjs';

// Keep evidence with line numbers, without transferring executable files, arbitrary
// string literals, hidden field values, query strings or configuration contents.
const skip = /(?:^|\/)(?:__MACOSX|vendor|node_modules|logs?|ops-logs|\.|backup)|(?:^|\/)(?:config|credentials|secrets?|ops-config)(?:\.|$)|\.min\.(?:css|js)$/i;
const localFile = /^(?:\.{0,2}\/)?[\w./-]{1,140}\.(?:php|html?|js|css)$/i;
const field = /^(?:name|phone|phonecc|offer_?id|offer|flow|sub_?id\d*|click_?id|localClickId|utm_\w+|fbpxl|pixel_id|domain|ip|country|result|status|errors?|id|ok|success|data|message|request_id|provider|partner_lead_id|response_code)$/i;
const calls = /\b(?:curl_\w+|CURLOPT_\w+|CURLINFO_\w+|json_encode|json_decode|http_build_query|file_get_contents|file_put_contents|error_log|fopen|fwrite|flock|fclose|mkdir|opsvault_log\w*|register_shutdown_function|header|require_once|include_once|require|include|die|exit|http_response_code|fetch|ajax|sendBeacon|XMLHttpRequest|FormData|URLSearchParams|submit|preventDefault|addEventListener|localStorage|sessionStorage|setInterval|setTimeout|location|redirect|_POST|_GET|_REQUEST|_SERVER|_COOKIE|filter_input|INPUT_POST|INPUT_GET|X-Token|Authorization|application\/json|lead\.[a-z_]+|POST|GET)\b/gi;

function codeFacts(text, lineOffset, add) {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].slice(0,4000);
    if (/^\s*(?:\/\/|#|\/\*|\*)/.test(line)) continue;
    const tokens = new Set(line.match(calls) || []);
    for (const match of line.matchAll(/['"]([^'"\n]{1,200})['"]/g)) {
      const value = match[1].replace(/^Location:\s*/i,'').split(/[?#]/)[0];
      if (field.test(value) || (localFile.test(value) && cleanText(value))) tokens.add(value);
      if (/^https:\/\/(?:sendmelead\.com\/api\/v3\/lead\/add|portalwiki\.world\/logs\/api\/v[12]\/events\/?)$/i.test(value)) tokens.add(value);
    }
    for (const match of line.matchAll(/\b(CURLOPT_\w+)\s*(?:=>|,)\s*(true|false|\d{1,4})\b/gi)) {
      tokens.add(match[1] + '=' + match[2]);
    }
    if (tokens.size) {
      const conditions = line.match(/\b(?:if|elseif|else|return|empty|isset)\b|===|!==|>=|<=|[245]\d\d\b/g) || [];
      add(i + lineOffset,[...tokens,...conditions.slice(0,6)].join(' '));
    }
  }
}

function inspect(path, text) {
  const facts = [];
  function add(line, evidence) {
    if (facts.length < 220) facts.push(line + ' ' + evidence);
  }
  if (/\.js$/i.test(path)) codeFacts(text,1,add);
  else if (/\.css$/i.test(path)) {
    const rules = text.match(/@media[^{]{1,120}|(?:display|position|font-size|grid-template-columns)\s*:\s*[\w .%()-]{1,40}/gi) || [];
    for (const rule of new Set(rules.slice(0,40))) {
      if (/^[\w\s@.:%()\-]+$/.test(rule) && cleanText(rule)) add('-',rule.trim());
    }
  } else {
    let line = 1;
    let offset = 0;
    const markup = text.replace(/<\?[\s\S]*?(?:\?>|$)/g,(block,index) => {
      line += text.slice(offset,index).split('\n').length - 1;
      codeFacts(block,line,add);
      offset = index + block.length;
      const breaks = block.split('\n').length - 1;
      line += breaks;
      return '\n'.repeat(breaks);
    });
    const stack = [parse(markup,{ sourceCodeLocationInfo:true })];
    while (stack.length) {
      const node = stack.pop();
      const tag = node.tagName;
      const start = node.sourceCodeLocation?.startLine;
      if (start && ['form','input','button','textarea','select','script','link'].includes(tag)) {
        const parts = [tag];
        for (const { name,value } of node.attrs) {
          const path = value.split(/[?#]/)[0];
          if (['src','action','href','formaction'].includes(name)) {
            parts.push(name + '=' + (localFile.test(path) && cleanText(path) ? path : '[external/dynamic]'));
          }
          if (['method','type','name'].includes(name) && /^[a-z][\w-]{0,30}$/i.test(value) && cleanText(value)) {
            parts.push(name + '=' + value);
          }
          if (name === 'onsubmit') parts.push('onsubmit');
        }
        if (parts.length > 1 || tag === 'form') add(start,parts.join(' '));
        if (tag === 'script') codeFacts(node.childNodes.map(child => child.value).join(''),start,add);
      }
      for (let i = (node.childNodes?.length || 0) - 1; i >= 0; i--) stack.push(node.childNodes[i]);
    }
  }
  return { facts, limited:facts.length >= 220 };
}

export function projectReport(files,entry) {
  const paths = Object.keys(files).filter(path => /\.(php|html?|js|css)$/i.test(path) && cleanText(path) && !skip.test(path));
  const priority = path => path === entry ? 0 : /\.php$/i.test(path) ? 1 : /\.js$/i.test(path) ? 2 : 3;
  paths.sort((a,b) => priority(a) - priority(b));
  const report = { entry:cleanText(entry), files:[], omitted:0 };
  let remaining = 32000;
  let bytes = 3000000;
  for (const path of paths) {
    const size = Buffer.byteLength(files[path],'base64');
    if (remaining <= 0 || size > bytes || report.files.length >= 60 || path.length > 160) {
      report.omitted++;
      continue;
    }
    bytes -= size;
    const { facts, limited } = inspect(path,Buffer.from(files[path],'base64').toString('utf8'));
    const findings = facts.join('\n');
    const excerpt = findings.slice(0,Math.min(remaining,7000));
    report.files.push({ path, findings:excerpt, limited:limited || excerpt.length < findings.length });
    remaining -= excerpt.length;
  }
  return report;
}
