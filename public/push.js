// შეტყობინებები ტელეფონზე: ჩართვა/გამორთვა ამ მოწყობილობაზე, შეთავაზება და შეტყობინებიდან სწორი ადგილის გახსნა.
// iPhone-ზე მუშაობს მხოლოდ ეკრანზე დაყენებულ აპში (iOS 16.4+), და ნებართვის ფანჯარა მხოლოდ ღილაკზე შეხებით იხსნება.
// შეთავაზება თავისით მხოლოდ ეკრანიდან გახსნილ აპში ჩნდება: „მოგვიანებით“ 7 დღით მალავს, სულ არაუმეტეს 3-ჯერ. ნებისმიერ დროს მენიუშია.
(() => {
  const KEY = 'ft:push', WAIT = 7 * 864e5, MAX = 3;
  const get = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  const set = v => { try { localStorage.setItem(KEY, JSON.stringify({ ...get(), ...v })); } catch { /* პრივატული რეჟიმი */ } };
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const dlg = $('#dlg-push'), body = $('#push-body'), btn = $('#btn-push'), row = $('#nt-push');
  let key = null, reg = null, sub = null, auto = false, done = false, busy = false;

  const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const bytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0));

  // 'none' — სერვერზე გასაღები არ არის | 'install' — ჯერ ეკრანზე დაყენებაა საჭირო | 'unsupported' | 'denied' | 'off' | 'on'
  function state() {
    if (!key) return 'none';
    if (!supported) return ios && !standalone ? 'install' : 'unsupported';
    if (Notification.permission === 'denied') return 'denied';
    return Notification.permission === 'granted' && sub ? 'on' : 'off';
  }
  function paint() {
    const s = state();
    btn.hidden = s === 'none'; row.hidden = !['off', 'install'].includes(s);
    $('#push-state').textContent = s === 'on' ? 'ჩართულია' : '';
    if (dlg.open) render();
  }

  // გამოწერა და მისი სერვერზე მიბმა ამ ანგარიშზე. გასაღები თუ შეიცვალა, ძველი გამოწერა აღარ ივარგებს
  async function connect() {
    sub = await reg.pushManager.getSubscription();
    if (sub && sub.options?.applicationServerKey && b64(sub.options.applicationServerKey) !== key) { await sub.unsubscribe(); sub = null; }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
    const { endpoint, keys } = sub.toJSON();
    try { await apiRaw('push', 'POST', { endpoint, keys }); } catch (e) { sub = null; throw e; }
  }
  async function enable() {
    if (busy) return;
    busy = true;
    try {
      // შეხებიდან პირდაპირ უნდა გამოიძახოს, სხვა ლოდინის გარეშე, თორემ iPhone ნებართვას არ იკითხავს
      const p = await Notification.requestPermission();
      if (p !== 'granted') { busy = false; paint(); if (p === 'denied') render(); return; }
      await connect();
      set({ off: false }); done = true;
      if (dlg.open) dlg.close();
      toast('შეტყობინებები ჩართულია.');
    } catch (e) { toast(e instanceof ApiError ? e.message : 'ვერ ჩაირთო. სცადეთ თავიდან.'); }
    busy = false; paint();
  }
  // გასვლისას და გამორთვისას: ჯერ სერვერი ივიწყებს მოწყობილობას, მერე ბრაუზერი. უშეცდომოდ სრულდება, რომ გასვლა არ შეაფერხოს
  async function off() {
    const s = sub; sub = null;
    if (!s) return;
    try { await fetch('/api/push', { method: 'DELETE', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: s.endpoint }) }); } catch { /* ინტერნეტის გარეშე unsubscribe საკმარისია */ }
    try { await s.unsubscribe(); } catch { /* უკვე გაუქმებულია */ }
  }
  window.pushOff = off;
  window.pushRefresh = async () => { if (state() === 'on') try { await connect(); } catch { /* შემდეგ გახსნაზე განმეორდება */ } paint(); };   // პაროლის შეცვლის მერე

  const LEAD = 'გაიგებთ, როცა დანარჩენები გაყიდვას, ჩამოწერას ან ცვლას ჩაწერენ, დავალებას შეცვლიან ან ჩატში მოგწერენ. საკუთარ მოქმედებაზე შეტყობინება არ მოგივათ.';
  const VIEWS = {
    off: () => [LEAD, 'ტელეფონი ნებართვას გკითხავთ. აირჩიეთ <b>Allow</b> („დაშვება“).', '<button type="button" class="btn primary full" data-push="on">ჩართვა</button>'],
    on: () => ['შეტყობინებები ამ მოწყობილობაზე ჩართულია.', 'სხვა ტელეფონზე ცალკე უნდა ჩართოთ.', '<button type="button" class="btn ghost full" data-push="off">გამორთვა</button>'],
    install: () => ['iPhone-ზე შეტყობინებები მხოლოდ ეკრანზე დაყენებულ აპში მუშაობს.', 'დააყენეთ, ეკრანის ხატულიდან გახსენით და იქ ჩართეთ.', '<button type="button" class="btn primary full" data-push="install">როგორ დავაყენო</button>'],
    denied: () => ['შეტყობინებები ამ ტელეფონის პარამეტრებში აკრძალულია.', ios ? 'გახსენით <b>Settings</b>, მერე <b>Notifications</b>, აირჩიეთ <b>FLOWTRACKER</b> და ჩართეთ <b>Allow Notifications</b>.' : 'ბრაუზერში მისამართის გვერდით გახსენით საიტის პარამეტრები და შეტყობინებები დაუშვით.', ''],
    unsupported: () => ['ეს ბრაუზერი შეტყობინებებს ვერ იღებს.', ios ? 'საჭიროა iOS 16.4 ან უფრო ახალი.' : 'სცადეთ Chrome-ით.', ''],
  };
  function render() {
    const v = VIEWS[state()]; if (!v) return;
    const [lead, note, act] = v();
    body.innerHTML = `<p class="inst-lead">${lead}</p><p class="inst-note">${note}</p>${act}${auto ? '<div class="inst-end"><button type="button" class="btn ghost" data-push="later">მოგვიანებით</button></div>' : ''}`;
  }
  function open(byAuto = false) {
    if (dlg.open || state() === 'none') return;
    auto = byAuto; done = false; render(); dlg.showModal();
  }
  window.openPush = open;
  dlg.addEventListener('close', () => { if (auto && !done) set({ n: (get().n || 0) + 1, until: Date.now() + WAIT }); auto = false; });
  body.addEventListener('click', async e => {
    const a = e.target.closest('[data-push]')?.dataset.push;
    if (a === 'on') enable();
    else if (a === 'later') dlg.close();
    else if (a === 'install') { dlg.close(); window.openInstall?.(); }
    else if (a === 'off') { set({ off: true }); await off(); dlg.close(); paint(); toast('შეტყობინებები გამოირთო.'); }
  });
  btn.addEventListener('click', () => { $('#dlg-more').close(); open(); });
  row.addEventListener('click', () => { $('#dlg-notif').close(); open(); });

  // წაკითხული შეტყობინებები ტელეფონის სიიდანაც ქრება
  window.pushTidy = async () => {
    try {
      const read = new Set(NT.items.filter(n => n.read).map(n => n.id));
      for (const n of await reg?.getNotifications?.() || []) if (!NT.unread || read.has(n.data?.id)) n.close();
    } catch { /* ზოგ ბრაუზერს სია არ აქვს */ }
  };

  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => {
    const m = e.data || {};
    if (m.type === 'open') openFromPush(m.link, m.id);
    else if (m.type === 'push' && booted) { loadNotifs(); loadChatList(); pollThread(); maybeSync(3000); }
  });

  async function start() {
    const q = new URLSearchParams(location.search), link = q.get('n');
    if (link) { history.replaceState(history.state, '', location.pathname); openFromPush(link, Number(q.get('nid')) || null); }
    try { key = (await apiRaw('push', 'GET')).key; } catch { return; }
    if (key && supported) {
      reg = await navigator.serviceWorker.ready;
      sub = await reg.pushManager.getSubscription().catch(() => null);
      // ნებართვა უკვე არის: ყოველ გახსნაზე ვაახლებთ, რომ მოწყობილობა ამ ანგარიშს ეკუთვნოდეს
      if (Notification.permission === 'granted' && !get().off) await connect().catch(() => { sub = null; });
    }
    paint();
    const may = () => { const s = get(); return standalone && state() === 'off' && !s.off && (s.n || 0) < MAX && !(s.until > Date.now()); };
    if (!may()) return;
    const t = setInterval(() => {
      if (!may()) return clearInterval(t);
      if (document.visibilityState !== 'visible' || document.body.dataset.view !== 'orders' || document.querySelector('dialog[open]')) return;
      clearInterval(t); open(true);
    }, 1500);
  }
  const wait = setInterval(() => { if (booted) { clearInterval(wait); start(); } }, 100);
})();
