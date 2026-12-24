// PWA: service worker და ფანჯარა „ეკრანზე დაყენება“ (მხოლოდ მთავარ გვერდზე, ანუ შესვლის შემდეგ; იტვირთება app.js-ის მერე).
// თავისით მხოლოდ ტელეფონზე ჩნდება: „მოგვიანებით“ 7 დღით მალავს, სულ არაუმეტეს 3-ჯერ. ნებისმიერ დროს იხსნება მენიუდან.
(() => {
  if ('serviceWorker' in navigator) {
    const sw = navigator.serviceWorker, t0 = Date.now(), mine = new URL(document.currentScript.src).searchParams.get('v');
    let had = !!sw.controller, stale = false, touched = false, checked = t0, reg = null;
    window.addEventListener('load', async () => {
      try { reg = await sw.register('/sw.js'); } catch { /* აპი მის გარეშეც მუშაობს */ }
    });
    // ახალი ვერსია უკვე ჩაიწერა: გვერდი თავისით იტვირთება თავიდან, ოღონდ მხოლოდ მაშინ, როცა არაფერი იკარგება —
    // ახლახან გახსნილზე, სანამ ხელი არ უხლია, ან აპში დაბრუნებისას
    const idle = () => booted && document.body.dataset.view === 'orders' && !document.querySelector('dialog[open]') && !$('#search').value && !inflight && editingId == null && !hasDraft() && !$('#w-rows .row') && !UP.busy
      && !CHAT.out.length && ![...CHAT.drafts.values()].some(d => d.pend?.length) && navigator.onLine;
    const renew = () => {
      if (!stale || document.visibilityState !== 'visible' || !idle()) return;
      try { const k = 'ft:renew'; if (Date.now() - (+sessionStorage.getItem(k) || 0) < 60000) return; sessionStorage.setItem(k, Date.now()); } catch { return; }
      location.reload();
    };
    for (const t of ['pointerdown', 'keydown']) addEventListener(t, () => { touched = true; }, { capture: true, once: true });
    sw.addEventListener('controllerchange', async () => {
      if (!had) { had = true; return; }
      const ks = (await caches.keys().catch(() => [])).filter(k => k.startsWith('ft-static-'));   // შექმნის რიგით: ბოლო ახალი ვერსიისაა. ეს გვერდი შეიძლება უკვე ახალი იყოს
      stale = ks.length > 0 && ks.at(-1) !== 'ft-static-v' + mine;
      if (!touched && Date.now() - t0 < 15000) renew();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      renew();
      if (Date.now() - checked > 30 * 60000) { checked = Date.now(); reg?.update().catch(() => {}); }   // დიდხანს ღია აპმაც გაიგოს ახალი ვერსია
    });
  }

  const KEY = 'ft:install', WAIT = 7 * 864e5, MAX = 3;
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const get = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  const set = v => { try { localStorage.setItem(KEY, JSON.stringify({ ...get(), ...v })); } catch { /* პრივატული რეჟიმი */ } };

  const dlg = $('#dlg-install'), body = $('#inst-body'), btn = $('#btn-install');
  if (standalone()) { set({ installed: true }); btn.hidden = true; return; }

  // iPhone-ზე საიტს დაყენების ფანჯრის გახსნა არ შეუძლია, ამიტომ ნაბიჯებს ვაჩვენებთ. Safari 26-დან Share „⋯“ მენიუშია.
  function detect(ua = navigator.userAgent) {
    const iPad = /iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (/iPhone|iPod/.test(ua) || iPad) {
      if (/CriOS|FxiOS|EdgiOS|OPiOS|OPT\//.test(ua)) return 'ios-other';
      if (!/Safari\//.test(ua) || /FBA[NV]|Instagram|Line\//.test(ua)) return 'ios-inapp';
      return !iPad && +(/Version\/(\d+)/.exec(ua)?.[1] || 0) >= 26 ? 'ios-menu' : 'ios';
    }
    return /Android/.test(ua) ? 'android' : 'desktop';
  }

  const ic = id => `<svg class="ic" aria-hidden="true"><use href="#${id}"/></svg>`;
  const key = (id, name) => `<span class="inst-k">${ic(id)}${name}</span>`;
  const li = (t, small) => `<li><div>${t}${small ? `<small>${small}</small>` : ''}</div></li>`;
  const addHome = small => li(`სიაში აირჩიეთ ${key('i-new', 'Add to Home Screen')}`, `თუ არ ჩანს, ${small}.`);
  const MORE = 'შეეხეთ ღილაკს, რომელსაც More აწერია', DOWN = 'სიას ბოლომდე ჩაჰყევით';
  const iosNote = 'ეკრანიდან პირველად გახსნისას შეიძლება ხელახლა შესვლა დაგჭირდეთ.';
  const COPY = `<button type="button" class="btn primary full" data-inst="copy">მისამართის კოპირება</button>`;
  const VIEWS = {
    'ios-menu': { steps: li(`მისამართის გვერდით შეეხეთ ${key('i-more', '')}, მერე ${key('i-share', 'Share')}`, 'თუ Share პირდაპირ ჩანს, შეეხეთ მას.') + addHome(MORE)
      + li('დატოვეთ ჩართული <b>Open as Web App</b> და შეეხეთ <b>Add</b>-ს'), note: iosNote },
    ios: { steps: li(`Safari-ში შეეხეთ ${key('i-share', 'Share')}`) + addHome(DOWN) + li('ზედა კუთხეში შეეხეთ <b>Add</b>-ს'), note: iosNote },
    'ios-other': { steps: li(`მისამართის გვერდით ან მენიუში შეეხეთ ${key('i-share', 'Share')}`) + addHome(`${DOWN} ან ${MORE}`) + li('შეეხეთ <b>Add</b>-ს'), note: 'თუ არ გამოვიდა, იგივე ნაბიჯები Safari-ში გაიმეორეთ. ' + iosNote },
    'ios-inapp': { steps: li('დააკოპირეთ მისამართი') + li('გახსენით Safari და ჩასვით იქ') + li('შედით აპში: შემდეგ ნაბიჯებს იქ გაჩვენებთ'), note: 'ახლა საიტი სხვა აპის შიგნითაა გახსნილი, აქედან კი ეკრანზე ვერ დაყენდება.', act: COPY },
    'android-ready': { act: '<button type="button" class="btn primary full" data-inst="go">დაყენება</button>' },
    android: { steps: li(`ბრაუზერის კუთხეში შეეხეთ ${key('i-more-v', '')}`) + li(`აირჩიეთ ${key('i-new', 'Add to Home screen')} ან <b>Install app</b>`) + li('შეეხეთ <b>Install</b>-ს'),
      note: 'ტელეფონის ენის მიხედვით ღილაკებს შეიძლება სხვანაირად ეწეროს.' },
    'desktop-ready': { act: '<button type="button" class="btn primary full" data-inst="go">დაყენება</button>', note: 'აპი ამ კომპიუტერზე დაყენდება. ტელეფონზე დასაყენებლად იგივე მისამართი ტელეფონით გახსენით.' },
    desktop: { steps: li('ეს მისამართი ტელეფონით გახსენით') + li('შედით აპში') + li('აირჩიეთ <b>მეტი</b>, მერე <b>ეკრანზე დაყენება</b>'), act: COPY },
  };

  let evt = null, auto = false, done = false;
  // kind: რომელი მოწყობილობის ნაბიჯები ვაჩვენოთ (საჩვენებელ ვერსიას სჭირდება); თავისით ამოსვლისას byAuto = true
  function open(kind = detect(), byAuto = false) {
    if (dlg.open) return;
    if (evt && (kind === 'android' || kind === 'desktop')) kind += '-ready';
    const v = VIEWS[kind];
    auto = byAuto; done = false;
    body.innerHTML = `<p class="inst-lead">${/^ios|^android/.test(kind) ? 'აპი ტელეფონის ეკრანიდან ერთი შეხებით გაიხსნება, ბრაუზერის ზოლების გარეშე.' : 'აპი ეკრანიდან ერთი შეხებით გაიხსნება.'}</p>`
      + (v.steps ? `<ol class="inst-steps">${v.steps}</ol>` : '') + (v.note ? `<p class="inst-note">${v.note}</p>` : '') + (v.act || '')
      + (byAuto ? `<div class="inst-end"><button type="button" class="btn ghost" data-inst="later">მოგვიანებით</button>${v.act ? '' : '<button type="button" class="btn ghost" data-inst="have">უკვე დავაყენე</button>'}</div>` : '');
    dlg.showModal();
  }
  window.openInstall = open;

  // დახურვა ნებისმიერი გზით (ღილაკი, ჯვარი, ფონი) „მოგვიანებით“-ს ნიშნავს, თუ ფანჯარა თავისით ამოვიდა
  dlg.addEventListener('close', () => {
    if (auto && !done) set({ n: (get().n || 0) + 1, until: Date.now() + WAIT });
    auto = false;
  });
  body.addEventListener('click', async e => {
    const a = e.target.closest('[data-inst]')?.dataset.inst; if (!a) return;
    if (a === 'copy') {
      try { await navigator.clipboard.writeText(location.origin); toast('მისამართი დაკოპირდა.'); } catch { toast(`მისამართია ${location.host}`); }
      return;
    }
    if (a === 'have') { done = true; set({ installed: true }); toast('კარგი, აღარ შეგახსენებთ.'); }
    dlg.close();
    if (a === 'go' && evt) {
      const p = evt; evt = null; p.prompt();
      try { if ((await p.userChoice).outcome === 'accepted') set({ installed: true }); } catch { /* ბრაუზერმა დახურა */ }
    }
  });
  btn.addEventListener('click', () => { $('#dlg-more').close(); open(); });

  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); evt = e; });
  window.addEventListener('appinstalled', () => { evt = null; done = true; set({ installed: true }); btn.hidden = true; if (dlg.open) dlg.close(); });

  // თავისით: ტელეფონზე, გაყიდვების სიაზე, როცა სხვა ფანჯარა ღია არ არის. Android-ზე მხოლოდ მაშინ, როცა ბრაუზერი დაყენებას გვთავაზობს
  // (თორემ უკვე დაყენებულ აპზეც ამოვიდოდა).
  const may = () => { const s = get(); return !s.installed && (s.n || 0) < MAX && !(s.until > Date.now()); };
  const kind = detect();
  if (kind === 'desktop' || !may()) return;
  const t = setInterval(() => {
    if (!may()) return clearInterval(t);
    if (!booted || document.visibilityState !== 'visible' || document.body.dataset.view !== 'orders' || document.querySelector('dialog[open]') || (kind === 'android' && !evt)) return;
    clearInterval(t); open(kind, true);
  }, 1500);
})();
