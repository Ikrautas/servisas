const $ = (id) => document.getElementById(id);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let state = null;
let tickets = [];
let scope = 'mine';
let clockOffset = 0; // serverio ir telefono laikrodžių skirtumas
let weekOffset = 0;

const now = () => Date.now() + clockOffset;
const time = (t) => new Date(t).toLocaleTimeString('lt-LT', { hour: '2-digit', minute: '2-digit' });
const date = (t) => new Date(t).toLocaleDateString('lt-LT', { weekday: 'short', month: '2-digit', day: '2-digit' });
const range = (a, b) => `${date(a)} ${time(a)} – ${date(a) === date(b) ? '' : `${date(b)} `}${time(b)}`;
const pad = (n) => String(n).padStart(2, '0');
function duration(ms) {
  const min = Math.round(ms / 60_000);
  return min < 60 ? `${min} min.` : `${Math.floor(min / 60)} val. ${pad(min % 60)} min.`;
}
// jonas.petraitis@ikrautas.lt -> Jonas Petraitis
const person = (email) => email.split('@')[0].split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') || email;
const initials = (email) => person(email).split(' ').map((w) => w[0]).slice(0, 2).join('');
const localDate = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const localTime = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// Tekstas visada dedamas kaip textContent, todėl ticketų pavadinimai negali įterpti HTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}

const db = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
const OFFLINE = 'Nėra ryšio. Patikrinkite internetą ir bandykite dar kartą.';

function fail(message, code) {
  if (code === 'AUTH') {
    db.auth.signOut({ scope: 'local' });
    showLogin();
  }
  throw Object.assign(new Error(message || 'Įvyko klaida. Pabandykite dar kartą.'), { code });
}
// Duomenų bazės funkcija. Lietuviški pranešimai ateina iš jos su kodu P0001.
async function rpc(name, args) {
  const { data, error } = await db.rpc(name, args);
  if (!error) return data;
  if (error.code === 'P0001') fail(error.message, error.hint);
  if (error.code === 'PGRST301' || error.code === 'PGRST303') fail('Prisijunkite iš naujo.', 'AUTH');
  fail(error.code ? '' : OFFLINE);
}
// Supabase funkcija, kuri bendrauja su monday.
async function monday(body) {
  const { data: { session } } = await db.auth.getSession();
  if (!session) fail('Prisijunkite iš naujo.', 'AUTH');
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/bright-responder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify(body),
    });
  } catch {
    fail(OFFLINE);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) fail(data.error, data.code ?? (res.status === 401 ? 'AUTH' : undefined));
  return data;
}

function say(id, text = '', ok = false) {
  $(id).textContent = text;
  $(id).classList.toggle('ok', ok);
}

// Vykdo veiksmą užrakinęs mygtuką, kad dvigubas paspaudimas nieko nepakartotų.
async function act(button, msgId, fn) {
  button.disabled = true;
  say(msgId);
  try {
    await fn();
  } catch (e) {
    say(msgId, e.message);
  } finally {
    button.disabled = false;
  }
}

/* Prisijungimas */
function loginEmail() {
  const email = $('email').value.trim().toLowerCase();
  if (!/^[^@\s]+@ikrautas\.lt$/.test(email)) fail('Prisijungti galima tik su @ikrautas.lt paštu.');
  return email;
}
function showLogin() {
  $('app').hidden = true;
  $('login').hidden = false;
  $('email-form').hidden = false;
  $('code-form').hidden = true;
}
$('email-form').addEventListener('submit', (e) => {
  e.preventDefault();
  act(e.submitter, 'login-msg', async () => {
    const { error } = await db.auth.signInWithOtp({ email: loginEmail() });
    if (error) fail(error.status === 429 ? 'Per daug bandymų. Palaukite kelias minutes ir bandykite vėl.' : 'Nepavyko išsiųsti kodo. Pabandykite vėliau.');
    $('code-email').textContent = loginEmail();
    $('email-form').hidden = true;
    $('code-form').hidden = false;
    $('code').value = '';
    $('code').focus();
  });
});
$('code-form').addEventListener('submit', (e) => {
  e.preventDefault();
  act(e.submitter, 'login-msg', async () => {
    const { error } = await db.auth.verifyOtp({ email: loginEmail(), token: $('code').value.replace(/\s/g, ''), type: 'email' });
    if (error) fail('Kodas neteisingas arba nebegalioja.');
    await open();
  });
});
$('code-back').addEventListener('click', () => { say('login-msg'); showLogin(); });
$('logout').addEventListener('click', (e) => act(e.target, 'msg', async () => {
  await db.auth.signOut();
  state = null;
  tickets = [];
  showLogin();
}));

/* Įdėjimas į telefono ekraną */
const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const hint = {
  get hidden() { try { return localStorage.getItem('install-hidden') === '1'; } catch { return false; } },
  hide() { $('install').hidden = true; try { localStorage.setItem('install-hidden', '1'); } catch {} },
};
if (!installed && !hint.hidden && /iPhone|iPad|iPod/.test(navigator.userAgent)) $('install').hidden = false;
// Android naršyklės leidžia įdiegti vienu mygtuku.
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  if (hint.hidden || !matchMedia('(pointer: coarse)').matches) return;
  $('install-text').textContent = 'Atsidarys vienu paspaudimu, kaip įprasta programa.';
  $('install-go').hidden = false;
  $('install-go').onclick = () => { e.prompt(); $('install').hidden = true; };
  $('install').hidden = false;
});
$('install-close').addEventListener('click', () => hint.hide());

/* Duomenys */
async function refresh() {
  state = await rpc('app_state');
  clockOffset = state.now - Date.now();
  renderTimer();
  renderEntries();
  renderCaddy();
}
async function loadTickets(fresh) {
  if (!tickets.length) $('tickets').replaceChildren(el('li', { textContent: 'Kraunami ticketai…' }));
  try {
    const data = await monday({ action: 'tickets', fresh: !!fresh });
    tickets = data.tickets;
    $('setup').hidden = !data.missing.length;
    $('setup').textContent = `monday lentoje trūksta stulpelių: ${data.missing.join(', ')}. Kol jų nėra, dalis laiko į monday nepatenka.`;
    if (!tickets.some((t) => t.mine)) setScope('all');
    renderTickets();
    renderTicketOptions();
  } catch (e) {
    if (!tickets.length) $('tickets').replaceChildren(el('li', { className: 'err', textContent: e.message }));
    else say('msg', e.message);
  }
}
async function open() {
  await refresh();
  $('login').hidden = true;
  $('app').hidden = false;
  $('me').textContent = person(state.email);
  $('me').title = state.email;
  resetBookingForm();
  loadTickets();
}

/* Darbo laikas */
function setScope(value) {
  scope = value;
  for (const b of document.querySelectorAll('[data-scope]')) b.setAttribute('aria-pressed', b.dataset.scope === scope);
}
function renderTickets() {
  const q = $('search').value.trim().toLowerCase();
  const list = tickets.filter((t) => (scope === 'all' || t.mine) && (!q || `${t.name} ${t.status} ${t.people}`.toLowerCase().includes(q)));
  $('tickets').replaceChildren(...(list.length ? list.map(ticketRow) : [el('li', { textContent: q ? 'Pagal paiešką nieko nerasta.' : 'Atvirų ticketų nėra.' })]));
}
function ticketRow(t) {
  const active = state.timer?.ticketId === t.id;
  const button = el('button', { className: 'play', disabled: !!state.timer, title: state.timer ? 'Pirma baikite pradėtą darbą' : '' },
    active ? 'Vyksta' : el('span', { className: 'i-play', ariaHidden: 'true' }), active ? null : 'Pradėti');
  button.setAttribute('aria-label', `${active ? 'Vyksta' : 'Pradėti'}: ${t.name}`);
  button.addEventListener('click', () => act(button, 'msg', async () => {
    try {
      await monday({ action: 'start', ticketId: t.id });
    } finally {
      await refresh();
      renderTickets();
    }
    window.scrollTo({ top: 0 });
  }));
  return el('li', {},
    el('div', { className: 'main' },
      el('p', { className: 'name' }, el('a', { href: t.url, target: '_blank', rel: 'noopener', textContent: t.name })),
      el('p', { className: 'sub' }, t.status ? el('span', { className: 'chip', textContent: t.status }) : null, t.people || null)),
    el('span', { className: 'num', textContent: t.visitSeconds ? duration(t.visitSeconds * 1000) : '', title: 'Vizito laikas monday' }),
    button);
}
function renderTimer() {
  const t = state.timer;
  $('running').hidden = !t;
  if (!t) return void (document.title = 'Įkrautas servisas');
  $('running-name').textContent = t.ticketName;
  $('running-since').textContent = `Pradėta ${date(t.startedAt)} ${time(t.startedAt)}`;
  tickClock();
}
function tickClock() {
  if (!state?.timer) return;
  const s = Math.max(0, Math.floor((now() - state.timer.startedAt) / 1000));
  $('clock').textContent = `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
  document.title = `${$('clock').textContent} – ${state.timer.ticketName}`;
}
function renderEntries() {
  const total = state.entries.reduce((sum, e) => sum + e.endedAt - e.startedAt, 0);
  $('total').textContent = total ? duration(total) : '';
  $('entries').replaceChildren(...(state.entries.length ? state.entries.map((e) => el('li', {},
    el('div', { className: 'main' },
      el('p', { className: 'name', textContent: e.ticketName }),
      el('p', { className: 'sub', textContent: range(e.startedAt, e.endedAt) + (e.note ? `. ${e.note}` : '') }),
      e.error ? el('p', { className: 'sub err', textContent: `Dar neperduota į monday, bus bandoma vėl. ${e.error}` })
        : e.pending ? el('p', { className: 'sub', textContent: 'Perduodama į monday…' }) : null),
    el('span', { className: 'num', textContent: duration(e.endedAt - e.startedAt) }))) : [el('li', { textContent: 'Įrašų dar nėra. Pasirinkite ticketą ir spauskite „Pradėti“.' })]));
}
for (const b of document.querySelectorAll('[data-scope]')) b.addEventListener('click', () => { setScope(b.dataset.scope); renderTickets(); });
$('search').addEventListener('input', renderTickets);
$('refresh').addEventListener('click', (e) => act(e.target, 'msg', () => Promise.all([refresh(), loadTickets(true)])));

function showStopEnd() {
  $('stop-end-row').hidden = false;
  $('stop-end').required = true;
}
$('stop').addEventListener('click', () => {
  $('stop-name').textContent = state.timer.ticketName;
  $('stop-note').value = '';
  $('stop-end').value = '';
  $('stop-end-row').hidden = true;
  $('stop-end').required = false;
  say('stop-msg');
  if (now() - state.timer.startedAt > state.longTimerMs) showStopEnd();
  $('stop-dialog').showModal();
});
$('stop-cancel').addEventListener('click', () => $('stop-dialog').close());
$('stop-form').addEventListener('submit', (e) => {
  e.preventDefault();
  act(e.submitter, 'stop-msg', async () => {
    let r;
    try {
      r = await monday({ action: 'stop', note: $('stop-note').value, endedAt: $('stop-end').value ? new Date($('stop-end').value).getTime() : undefined });
    } catch (err) {
      if (err.code === 'NEEDS_END') showStopEnd();
      throw err;
    }
    $('stop-dialog').close();
    say('msg', `Įrašyta: ${r.ticketName}, ${duration(r.ms)}`, true);
    await refresh();
    renderTickets();
    // Po kelių sekundžių parodo, ar monday priėmė laiką.
    setTimeout(() => state && refresh().catch(() => {}), 4000);
  });
});

/* Caddy */
function renderCaddy() {
  const t = now();
  const current = state.bookings.find((b) => b.start <= t && b.end > t);
  const next = state.bookings.filter((b) => b.start > t).sort((a, b) => a.start - b.start)[0];
  const until = (x) => `${date(x) === date(t) ? '' : `${date(x)} `}${time(x)}`;
  $('car').classList.toggle('busy', !!current);
  $('car-now').textContent = current ? 'Caddy dabar užimtas' : 'Caddy dabar laisvas';
  $('car-next').textContent = current ? `${person(current.email)}, iki ${until(current.end)}`
    : next ? `Kita rezervacija: ${until(next.start)}, ${person(next.email)}` : 'Artimiausių rezervacijų nėra.';
  hideTip();

  const first = new Date(t);
  first.setHours(0, 0, 0, 0);
  first.setDate(first.getDate() + weekOffset * 7);
  $('prev').disabled = weekOffset === 0;
  $('next').disabled = weekOffset >= 12;
  const days = Array.from({ length: 7 }, (_, i) => {
    const a = new Date(first); a.setDate(a.getDate() + i);
    const b = new Date(a); b.setDate(b.getDate() + 1);
    const pct = (x) => `${((x - a) / (b - a)) * 100}%`;
    const track = el('div', { className: 'track' });
    for (const bk of state.bookings.filter((x) => x.start < b && x.end > a)) {
      const block = el('button', { type: 'button', className: `block${bk.mine ? ' mine' : ''}` }, el('span', { textContent: person(bk.email) }));
      block.setAttribute('aria-label', `Rezervavo ${person(bk.email)}, ${range(bk.start, bk.end)}`);
      // Pele – užvedus, klaviatūra – pažymėjus, telefone – palietus.
      block.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') showTip(block, bk); });
      block.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hideTip(); });
      block.addEventListener('focus', () => showTip(block, bk));
      block.addEventListener('blur', hideTip);
      block.addEventListener('click', () => showTip(block, bk));
      block.style.left = pct(Math.max(bk.start, a));
      block.style.right = `${100 - parseFloat(pct(Math.min(bk.end, b)))}%`;
      track.append(block);
    }
    const today = t >= a && t < b;
    if (today) {
      const line = el('div', { className: 'nowline' });
      line.style.left = pct(t);
      track.append(line);
    }
    return el('div', { className: `day${today ? ' today' : ''}` }, el('span', { textContent: date(a) }), track);
  });
  const hours = el('div', { className: 'day' }, el('span'), el('div', { className: 'hours' }, ...['0', '6', '12', '18', '24'].map((h) => el('span', { textContent: h }))));
  $('week').replaceChildren(hours, ...days, el('div', { className: 'legend' }, el('span', { className: 'mine', textContent: 'Mano' }), el('span', { textContent: 'Kolegų' })));

  const upcoming = state.bookings.filter((b) => b.end > t);
  $('bookings').replaceChildren(...(upcoming.length ? upcoming.map(bookingRow) : [el('li', { textContent: 'Būsimų rezervacijų nėra.' })]));
}
function showTip(block, b) {
  const tip = $('tip');
  tip.replaceChildren(...[
    el('strong', { textContent: person(b.email) }),
    el('span', { textContent: `${range(b.start, b.end)} (${duration(b.end - b.start)})` }),
    b.ticketName ? el('span', { textContent: b.ticketName }) : null,
    b.purpose ? el('span', { textContent: b.purpose }) : null,
    el('span', { className: 'mail', textContent: b.email }),
  ].filter(Boolean));
  tip.hidden = false;
  const r = block.getBoundingClientRect();
  const left = r.left + r.width / 2 - tip.offsetWidth / 2;
  tip.style.left = `${Math.max(8, Math.min(left, document.documentElement.clientWidth - tip.offsetWidth - 8))}px`;
  const above = r.top - tip.offsetHeight - 8;
  tip.style.top = `${above >= 8 ? above : r.bottom + 8}px`;
}
function hideTip() { $('tip').hidden = true; }
addEventListener('scroll', hideTip, { passive: true });
addEventListener('resize', hideTip);
addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });
// iPhone palietus tuščią vietą nenuima žymėjimo nuo mygtuko, todėl slepiama čia.
document.addEventListener('pointerdown', (e) => { if (!e.target.closest?.('.block')) hideTip(); });

function bookingRow(b) {
  const started = b.start <= now();
  let button = null;
  if (b.mine) {
    button = el('button', { textContent: started ? 'Grąžinau anksčiau' : 'Atšaukti' });
    button.addEventListener('click', () => {
      if (!confirm(started ? 'Užbaigti rezervaciją dabar ir atlaisvinti Caddy?' : `Atšaukti rezervaciją ${range(b.start, b.end)}?`)) return;
      act(button, 'msg', async () => { await rpc('release_booking', { p_id: b.id }); await refresh(); });
    });
  }
  return el('li', {},
    el('span', { className: `avatar${b.mine ? ' mine' : ''}`, ariaHidden: 'true', textContent: initials(b.email) }),
    el('div', { className: 'main' },
      el('p', { className: 'name', textContent: range(b.start, b.end) }),
      el('p', { className: 'sub', textContent: [person(b.email), b.ticketName, b.purpose].filter(Boolean).join(', ') })),
    el('span', { className: 'num', textContent: duration(b.end - b.start) }), button);
}
function renderTicketOptions() {
  const keep = $('b-ticket').value;
  const sorted = [...tickets].sort((a, b) => b.mine - a.mine);
  $('b-ticket').replaceChildren(new Option('Be ticketo', ''), ...sorted.map((t) => new Option(t.name, t.id)));
  $('b-ticket').value = keep;
  if ($('b-ticket').selectedIndex < 0) $('b-ticket').value = '';
}
function resetBookingForm() {
  const next = Math.ceil(now() / (HOUR / 4)) * (HOUR / 4);
  $('b-date').min = localDate(now());
  $('b-date').max = localDate(now() + 90 * DAY);
  $('b-date').value = localDate(next);
  $('b-time').value = localTime(next);
  if (!$('b-len').options.length) {
    const max = state.maxBookingMs / HOUR;
    $('b-len').append(...[0.5, ...Array.from({ length: max }, (_, i) => i + 1)].map((h) => new Option(duration(h * HOUR), h)));
  }
  $('b-len').value = '4';
  $('b-ticket').value = '';
  $('b-purpose').value = '';
  showEnd();
}
function bookingTimes() {
  const start = new Date(`${$('b-date').value}T${$('b-time').value}`).getTime();
  return { start, end: start + Number($('b-len').value) * HOUR };
}
function showEnd() {
  const { end } = bookingTimes();
  $('b-end').textContent = Number.isFinite(end) ? `Grąžinti iki ${date(end)} ${time(end)}` : '';
}
$('book').addEventListener('input', showEnd);
$('book').addEventListener('submit', (e) => {
  e.preventDefault();
  act(e.submitter, 'msg', async () => {
    const times = bookingTimes();
    try {
      if (!Number.isFinite(times.end)) fail('Nurodykite datą ir laiką.');
      const ticket = tickets.find((x) => x.id === $('b-ticket').value);
      await rpc('create_booking', {
        p_start: new Date(times.start).toISOString(), p_end: new Date(times.end).toISOString(),
        p_purpose: $('b-purpose').value, p_ticket_id: ticket?.id ?? null, p_ticket_name: ticket?.name ?? null,
      });
    } catch (err) {
      if (err.code === 'CLASH') await refresh();
      window.scrollTo({ top: 0 });
      throw err;
    }
    resetBookingForm();
    await refresh();
    say('msg', `Rezervuota: ${range(times.start, times.end)}`, true);
    window.scrollTo({ top: 0 });
  });
});
$('prev').addEventListener('click', () => { weekOffset--; renderCaddy(); });
$('next').addEventListener('click', () => { weekOffset++; renderCaddy(); });

for (const b of document.querySelectorAll('[data-tab]')) {
  b.addEventListener('click', () => {
    say('msg');
    for (const x of document.querySelectorAll('[data-tab]')) {
      x.setAttribute('aria-pressed', x === b);
      $(`tab-${x.dataset.tab}`).hidden = x !== b;
    }
  });
}

setInterval(tickClock, 1000);
const background = () => state && !document.hidden && refresh().then(renderTickets).catch(() => {});
setInterval(background, 60_000);
document.addEventListener('visibilitychange', background);

const { data: { session } } = await db.auth.getSession();
if (session) open().catch((e) => { showLogin(); say('login-msg', e.message); });
else showLogin();
