(() => {
  const script = document.currentScript;
  const visit = script?.dataset.visit;
  const forms = [...document.querySelectorAll('form[data-ops-lead]')];
  const query = new URLSearchParams(location.search);
  const allow = ['clickid','subid','utm_source','utm_medium','utm_campaign','utm_content','utm_term'];
  for (const form of forms) {
    for (const key of allow) {
      const value = query.get(key);
      if (!value || value.length > 128) continue;
      const field = document.createElement('input');
      field.type = 'hidden';
      field.name = key;
      field.value = value;
      form.append(field);
    }
  }
  if (!visit || window.top !== window || navigator.globalPrivacyControl || navigator.doNotTrack === '1') return;
  for (const form of forms) {
    form.addEventListener('formdata',e => e.formData.set('_ops_visit',visit));
  }
  const seconds = Array(10).fill(0);
  let depth = 0, seen = 0, started = 0, submitted = 0;
  let previous = performance.now(), activity = previous, last = '', count = 0;
  const nowActive = () => { activity = performance.now(); };
  for (const type of ['scroll','keydown','pointerdown','touchstart']) {
    addEventListener(type,nowActive,{ passive:true });
  }
  function sample() {
    const now = performance.now();
    const dt = Math.min(now - previous,1500) / 1000;
    previous = now;
    if (document.hidden || now - activity > 30000) return;
    const height = Math.max(document.documentElement.scrollHeight,innerHeight,1);
    const y = Math.max(0,scrollY);
    const band = Math.min(9,Math.floor(10 * (y + innerHeight / 2) / height));
    seconds[band] += dt;
    depth = Math.max(depth,Math.min(100,Math.floor(100 * (y + innerHeight) / height)));
    if (!seen && forms.some(form => {
      const r = form.getBoundingClientRect();
      return r.width && r.height && r.bottom > 0 && r.top < innerHeight && getComputedStyle(form).visibility !== 'hidden';
    })) seen = 1;
  }
  function send() {
    const body = JSON.stringify({ visit,stats:[depth,seen,started,submitted,...seconds.map(Math.round)] });
    if (last === body || count >= 12) return;
    last = body;
    count++;
    if (!navigator.sendBeacon?.('ops-metrics.php',body)) {
      fetch('ops-metrics.php',{ method:'POST',body,keepalive:true }).catch(() => {});
    }
  }
  for (const form of forms) {
    form.addEventListener('input',() => { started = 1; },{ once:true });
    form.addEventListener('submit',() => { submitted = 1; sample(); send(); },true);
  }
  document.addEventListener('visibilitychange',() => {
    previous = performance.now();
    if (document.hidden) send();
    else nowActive();
  });
  addEventListener('pagehide',send);
  sample();
  if (!document.hidden) send();
  setInterval(sample,1000);
  setTimeout(() => { if (!document.hidden) send(); },30000);
})();
