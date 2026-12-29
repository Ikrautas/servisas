const $ = (id) => document.getElementById(id);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let state = null;
let tickets = [];
let scope = 'mine';
let clockOffset = 0; // serverio ir telefono laikrodžių skirtumas
let weekOffset = 0;
const picked = new Map(); // rezervacijai pasirinkti ticketai: id -> pavadinimas
let untilTouched = false;
let viewing = null; // administratoriui: kolega, kurio darbas rodomas (tik peržiūra)
let colleagues = [];
let openTicket = null;
const contacts = new Map(); // ticketo id -> kontaktai, laikomi tik kol atidarytas puslapis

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
  if (code === 'PASSWORD') recheck();
  if (code === 'AUTH') {
    db.auth.signOut({ scope: 'local' });
    showLogin();
  }
  throw Object.assign(new Error(message || 'Įvyko klaida. Pabandykite dar kartą.'), { code });
}
// Neprisijungta, o ne tiesiog nėra ryšio: be interneto prisijungimas neprarandamas.
async function getSession() {
  if (!navigator.onLine) fail(OFFLINE, 'OFFLINE');
  const { data: { session }, error } = await db.auth.getSession();
  // Kitos klaidos reiškia, kad prisijungimas nebegalioja.
  if (!session && error?.name === 'AuthRetryableFetchError') fail(OFFLINE, 'OFFLINE');
  return session;
}
// Duomenų bazės funkcija. Lietuviški pranešimai ateina iš jos su kodu P0001.
async function rpc(name, args) {
  if (!navigator.onLine) fail(OFFLINE, 'OFFLINE');
  const { data, error, status } = await db.rpc(name, args).abortSignal(AbortSignal.timeout(20_000));
  if (!error) return data;
  if (error.code === 'P0001') fail(error.message, error.hint);
  if (error.code === 'PGRST301' || error.code === 'PGRST303') fail('Prisijunkite iš naujo.', 'AUTH');
  if (status === 0) fail(OFFLINE, 'OFFLINE');
  if (error.code === '42501' && !(await getSession())) fail('Prisijunkite iš naujo.', 'AUTH');
  fail();
}
// Supabase funkcija, kuri bendrauja su monday.
async function monday(body) {
  const session = await getSession();
  if (!session) fail('Prisijunkite iš naujo.', 'AUTH');
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/bright-responder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    fail(OFFLINE, 'OFFLINE');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) fail(data.error, data.code ?? (res.status === 401 ? 'AUTH' : res.status >= 500 || res.status === 429 ? 'RETRY' : undefined));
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

/* Darbas be interneto */
// Paskutinis matytas vaizdas. Kontaktai nesaugomi, o atsijungus viskas ištrinama.
const cache = {
  save() { try { if (state) localStorage.setItem('offline-data', JSON.stringify({ at: Date.now(), state, tickets, clockOffset })); } catch {} },
  load() {
    try {
      const c = JSON.parse(localStorage.getItem('offline-data'));
      return c && Date.now() - c.at < 7 * DAY ? c : null;
    } catch { return null; }
  },
  clear() { try { localStorage.removeItem('offline-data'); } catch {} },
};
// Dar neišsiųsti darbai: { id, ticketId, ticketName, startedAt, endedAt, note, error }. Lieka telefone, kol serveris patvirtina.
const works = {
  memory: {}, // jei naršyklė neleidžia nieko saugoti
  key: (email) => `works:${email}`,
  all(email = state?.email) {
    if (!email) return [];
    try { return JSON.parse(localStorage.getItem(this.key(email))) ?? []; } catch { return this.memory[email] ?? []; }
  },
  write(email, list) {
    this.memory[email] = list;
    try { localStorage.setItem(this.key(email), JSON.stringify(list)); } catch {}
  },
  put(email, work) {
    const list = this.all(email);
    const i = list.findIndex((w) => w.id === work.id);
    if (i < 0) list.push(work); else list[i] = work;
    this.write(email, list);
  },
  remove(email, id) { this.write(email, this.all(email).filter((w) => w.id !== id)); },
};
// Vykstantis darbas: telefone esantis įrašas svarbesnis už serverio.
function currentTimer() {
  const local = works.all();
  const open = local.find((w) => !w.endedAt);
  if (open) return open;
  return state?.timer && !local.some((w) => w.id === state.timer.id) ? state.timer : null;
}
function myEntries() {
  const local = works.all();
  return [...local.filter((w) => w.endedAt).reverse().map((w) => ({ ...w, unsent: true })), ...state.entries.filter((e) => !local.some((w) => w.id === e.id))];
}
let offline = false;
function setOffline(value) {
  offline = value;
  const waitingCount = works.all().length;
  $('offline').hidden = !offline;
  $('offline').textContent = 'Nėra interneto. Darbą pradėti ir baigti galite: laikas įrašomas telefone ir bus išsiųstas atsiradus ryšiui, kai programa atidaryta.'
    + (waitingCount ? ` Laukia išsiuntimo: ${waitingCount}.` : '');
}
function renderWork() {
  if (!state) return;
  setOffline(offline);
  renderTimer();
  renderEntries();
  renderTickets();
}
// Išsiunčia telefone laukiančius darbus. Kartoti saugu: serveris įrašą atpažįsta iš id.
let syncing = null;
const sync = () => (syncing ??= sendWorks().finally(() => (syncing = null)));
async function sendWorks() {
  const email = state?.email;
  const tried = new Set();
  const version = (w) => `${w.id}:${w.endedAt ?? ''}`;
  while (state?.email === email) {
    const w = works.all(email).find((x) => !tried.has(version(x)));
    if (!w) return;
    tried.add(version(w));
    let error = null;
    try {
      const { id, ticketId, startedAt, endedAt, note } = w;
      await monday({ action: 'save', id, ticketId, startedAt, endedAt, note });
    } catch (e) {
      if (['OFFLINE', 'AUTH', 'PASSWORD'].includes(e.code)) throw e;
      error = e;
    }
    // Kol buvo siunčiama pradžia, darbas galėjo būti jau baigtas – tada siunčiama dar kartą.
    const latest = works.all(email).find((x) => x.id === w.id);
    if (!latest || version(latest) !== version(w)) continue;
    if (!error) {
      works.remove(email, w.id);
      if (state?.email !== email) return;
      if (w.endedAt) {
        if (state.timer?.id === w.id) state.timer = null;
        if (!state.entries.some((e) => e.id === w.id)) state.entries.unshift({ ...w, error: null, pending: true });
      } else state.timer = { ...w };
      cache.save();
    } else if (!w.endedAt && error.code !== 'RETRY' && now() - w.startedAt < 60_000) {
      // Ką tik paspausta „Pradėti“, o serveris neleidžia: laikas neprasideda.
      works.remove(email, w.id);
      say('msg', error.message);
    } else works.put(email, { ...latest, error: error.message });
  }
}
// Išsiunčia, atnaujina vaizdą ir pažymi, ar yra ryšys.
async function update() {
  const was = offline;
  try {
    await sync();
    await refresh();
    if (was) loadTickets();
  } catch (e) {
    if (e.code === 'OFFLINE') setOffline(true);
    throw e;
  } finally {
    renderWork();
  }
}
const updateQuietly = () => update().catch(() => {});

/* Prisijungimas */
function loginEmail() {
  const email = $('email').value.trim().toLowerCase();
  if (!/^[^@\s]+@ikrautas\.lt$/.test(email)) fail('Prisijungti galima tik su @ikrautas.lt paštu.');
  return email;
}
function showLogin() {
  state = null;
  tickets = [];
  cache.clear();
  document.title = 'Įkrautas servisas';
  $('app').hidden = true;
  $('login').hidden = false;
  $('email-form').hidden = false;
  $('code-form').hidden = true;
  $('pass-form').hidden = true;
}
// Laukiantis kodas prisimenamas valandą: grįžus iš pašto ar perkrovus puslapį jį vis tiek galima įvesti.
const waiting = {
  get() {
    try {
      const w = JSON.parse(localStorage.getItem('login-waiting'));
      return w && Date.now() - w.at < HOUR ? w.email : null;
    } catch { return null; }
  },
  set(email) { try { localStorage.setItem('login-waiting', JSON.stringify({ email, at: Date.now() })); } catch {} },
  clear() { try { localStorage.removeItem('login-waiting'); } catch {} },
};
function showCode(email) {
  showLogin();
  $('email').value = email;
  $('code-email').textContent = email;
  $('email-form').hidden = true;
  $('code-form').hidden = false;
  $('code').value = '';
  $('code').focus();
}
// Kodas įvestas – toliau slaptažodis. Praėjus 30 dienų pradedama nuo kodo.
async function passwordStep() {
  const s = await rpc('login_state');
  if (s.verified) return open();
  if (!s.fresh) {
    await db.auth.signOut({ scope: 'local' });
    showLogin();
    return say('login-msg', 'Prisijungimas galioja 30 dienų. Prisijunkite iš naujo.');
  }
  showLogin();
  $('email-form').hidden = true;
  $('pass-form').hidden = false;
  $('pass-info').textContent = s.hasPassword ? 'Įveskite savo slaptažodį. Jei pamiršote, kreipkitės į Mykolą.' : 'Susikurkite slaptažodį, bent 8 simbolių. Jo reikės kiekvieną kartą prisijungiant.';
  $('pass-user').value = s.email;
  $('pass').value = $('pass2').value = '';
  $('pass').autocomplete = s.hasPassword ? 'current-password' : 'new-password';
  $('pass2-row').hidden = s.hasPassword;
  $('pass-go').textContent = s.hasPassword ? 'Prisijungti' : 'Sukurti ir prisijungti';
  $('pass').focus();
}
// Serveris atmetė prisijungimą darbo metu: ekranas užrakinamas.
let checking = null;
function recheck() {
  state = null;
  checking ??= passwordStep().catch((e) => { showLogin(); say('login-msg', e.message); }).finally(() => (checking = null));
}
$('pass-form').addEventListener('submit', (e) => {
  e.preventDefault();
  act(e.submitter, 'login-msg', async () => {
    if (!$('pass2-row').hidden && $('pass').value !== $('pass2').value) fail('Slaptažodžiai nesutampa.');
    const r = await rpc('login_password', { p_password: $('pass').value });
    if (r.error) fail(r.error);
    $('pass').value = $('pass2').value = '';
    await open();
  });
});
$('pass-back').addEventListener('click', async () => { await db.auth.signOut({ scope: 'local' }); say('login-msg'); showLogin(); });
$('email-form').addEventListener('submit', (e) => {
  e.preventDefault();
  act(e.submitter, 'login-msg', async () => {
    const email = loginEmail();
    const { error } = await db.auth.signInWithOtp({ email });
    if (error && error.status !== 429) fail('Nepavyko išsiųsti kodo. Pabandykite vėliau.');
    if (!error) waiting.set(email);
    showCode(email);
    if (error) fail('Naują kodą bus galima siųsti vėliau. Jei kodas jau atėjo, įveskite jį iš naujausio laiško.');
  });
});
$('code-form').addEventListener('submit', (e) => {
  e.preventDefault();
  act(e.submitter, 'login-msg', async () => {
    const { error } = await db.auth.verifyOtp({ email: loginEmail(), token: $('code').value.replace(/\s/g, ''), type: 'email' });
    if (error) fail(error.status === 429 ? 'Per daug bandymų. Palaukite kelias minutes.' : 'Kodas neteisingas arba nebegalioja.');
    waiting.clear();
    await passwordStep();
  });
});
$('code-back').addEventListener('click', () => { waiting.clear(); say('login-msg'); showLogin(); });
$('logout').addEventListener('click', (e) => act(e.target, 'msg', async () => {
  const unsent = works.all().length;
  if (unsent && !confirm(`Telefone dar yra neišsiųsto darbo laiko (${unsent}). Jis liks šiame telefone ir bus išsiųstas, kai vėl prisijungsite. Atsijungti?`)) return;
  if (!navigator.onLine || (await db.auth.signOut({ scope: 'local' })).error) fail('Nėra ryšio. Atsijungti galėsite atsiradus internetui.');
  state = null;
  tickets = [];
  viewing = null;
  colleagues = [];
  openTicket = null;
  contacts.clear();
  for (const id of ['tickets', 'entries', 'bookings', 'b-tickets', 'view-as', 'week']) $(id).replaceChildren();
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
  setOffline(false);
  cache.save();
  if (viewing) Object.assign(viewing, await rpc('admin_view', { p_email: viewing.email }));
  renderAdmin();
  renderTimer();
  renderEntries();
  renderCaddy();
}
async function loadTickets(fresh) {
  if (!tickets.length) $('tickets').replaceChildren(el('li', { textContent: 'Kraunami ticketai…' }));
  try {
    const data = await monday({ action: 'tickets', fresh: !!fresh });
    tickets = data.tickets;
    colleagues = data.colleagues ?? [];
    if (!state) return;
    cache.save();
    if (fresh) contacts.clear();
    renderAdmin();
    $('setup').hidden = !data.missing.length;
    $('setup').textContent = `monday lentoje trūksta stulpelių: ${data.missing.join(', ')}. Kol jų nėra, dalis laiko į monday nepatenka.`;
    if (scope === 'mine' && !viewing && !tickets.some((t) => t.mine)) setScope('all');
    renderTickets();
    renderPicker();
  } catch (e) {
    if (!tickets.length) $('tickets').replaceChildren(el('li', { className: 'err', textContent: e.message }));
    else if (e.code !== 'OFFLINE') say('msg', e.message);
  }
}
async function open() {
  await refresh();
  showApp();
  loadTickets();
  if (works.all().length) updateQuietly();
}
// Be ryšio rodomas paskutinis matytas vaizdas.
function openSaved() {
  const saved = cache.load();
  if (!saved) return false;
  ({ state, tickets, clockOffset } = saved);
  if (!tickets.some((t) => t.mine)) setScope('all');
  renderAdmin();
  renderCaddy();
  renderWork();
  showApp();
  return true;
}
function showApp() {
  const first = $('app').hidden;
  $('login').hidden = true;
  $('app').hidden = false;
  $('me').textContent = person(state.email);
  $('me').title = state.email;
  if (first) resetBookingForm();
}

/* Kolegų peržiūra. Teisę tikrina duomenų bazė ir funkcija, čia tik rodymas. */
const isMine = (t) => (viewing ? !!t.owners?.includes(viewing.email) : t.mine);
function renderAdmin() {
  $('admin').hidden = !state?.isAdmin;
  if (!state?.isAdmin) return;
  const names = new Map(state.colleagues.map((email) => [email, person(email)]));
  for (const c of colleagues) names.set(c.email, c.name);
  names.delete(state.email);
  if (viewing) names.set(viewing.email, viewing.name);
  const list = [...names].sort((a, b) => a[1].localeCompare(b[1], 'lt'));
  $('view-as').replaceChildren(new Option('Mano', ''), ...list.map(([email, name]) => new Option(name, email)));
  $('view-as').value = viewing?.email ?? '';
  $('view-info').textContent = !viewing ? ''
    : viewing.timer ? `Dabar dirba: ${viewing.timer.ticketName}, nuo ${time(viewing.timer.startedAt)}. Tik peržiūra.` : 'Dabar laikas neskaičiuojamas. Tik peržiūra.';
  $('admin').classList.toggle('on', !!viewing);
  $('reset-pass').hidden = !viewing;
  document.querySelector('[data-scope=mine]').textContent = viewing?.name ?? 'Mano';
}
$('view-as').addEventListener('change', (e) => act(e.target, 'msg', async () => {
  const email = e.target.value;
  const name = e.target.selectedOptions[0].text;
  try {
    viewing = email ? { email, name, ...await rpc('admin_view', { p_email: email }) } : null;
  } finally {
    setScope('mine');
    renderAdmin();
    renderTickets();
    renderEntries();
  }
}));

$('reset-pass').addEventListener('click', (e) => {
  if (!confirm(`${viewing.name} bus atjungtas visuose įrenginiuose ir kitą kartą turės susikurti naują slaptažodį. Tęsti?`)) return;
  act(e.target, 'msg', async () => {
    await rpc('admin_reset_password', { p_email: viewing.email });
    say('msg', `Atjungta: ${viewing.name}`, true);
  });
});

/* Darbo laikas */
function setScope(value) {
  scope = value;
  for (const b of document.querySelectorAll('[data-scope]')) b.setAttribute('aria-pressed', b.dataset.scope === scope);
}
function renderTickets() {
  const q = $('search').value.trim().toLowerCase();
  const forgotten = staleTickets();
  $('stale').hidden = !forgotten.length || scope === 'stale';
  $('stale-text').textContent = `Ticketai be komentaro ilgiau nei 72 val.: ${forgotten.length}`;
  const source = scope === 'stale' ? forgotten : tickets.filter((t) => scope === 'all' || isMine(t));
  const list = source.filter((t) => (!q || `${t.name} ${t.status} ${t.people}`.toLowerCase().includes(q)));
  $('tickets').replaceChildren(...(list.length ? list.map(ticketRow) : [el('li', { textContent: q ? 'Pagal paiešką nieko nerasta.' : 'Atvirų ticketų nėra.' })]));
}
// Savi pamiršti ticketai, seniausi viršuje. Kas ticketų neturi, mato visų.
function staleTickets() {
  const all = !viewing && !tickets.some((t) => t.mine);
  return tickets.filter((t) => t.stale && (all || isMine(t))).sort((a, b) => a.lastUpdateAt - b.lastUpdateAt);
}
function ticketRow(t) {
  const running = currentTimer();
  const active = running?.ticketId === t.id;
  const button = el('button', { className: 'play', disabled: !!running, title: running ? 'Pirma baikite pradėtą darbą' : '' },
    active ? 'Vyksta' : el('span', { className: 'i-play', ariaHidden: 'true' }), active ? null : 'Pradėti');
  button.setAttribute('aria-label', `${active ? 'Vyksta' : 'Pradėti'}: ${t.name}`);
  button.addEventListener('click', () => {
    if (currentTimer()) return;
    say('msg');
    works.put(state.email, { id: crypto.randomUUID(), ticketId: t.id, ticketName: t.name, startedAt: now() });
    navigator.storage?.persist?.().catch(() => {});
    renderWork();
    window.scrollTo({ top: 0 });
    updateQuietly();
  });
  const opened = openTicket === t.id;
  const card = el('button', { type: 'button', className: 'main card-open' },
      el('span', { className: 'name', textContent: t.name }),
      el('span', { className: 'sub' }, t.status ? el('span', { className: 'chip', textContent: t.status }) : null,
        t.stale ? el('span', { className: 'chip late', textContent: `Be komentaro ${Math.floor((now() - t.lastUpdateAt) / DAY)} d.` }) : null, t.people || null));
  card.setAttribute('aria-expanded', opened);
  card.addEventListener('click', () => {
    openTicket = opened ? null : t.id;
    renderTickets();
    if (!opened) loadContacts(t.id);
    [...document.querySelectorAll('.card-open')].find((x) => x.dataset.id === t.id)?.focus({ preventScroll: true });
  });
  card.dataset.id = t.id;
  return el('li', { className: opened ? 'opened' : '' }, card,
    el('span', { className: 'num', textContent: t.visitSeconds ? duration(t.visitSeconds * 1000) : '', title: 'Vizito laikas monday' }),
    viewing ? null : button,
    opened ? contactCard(t) : null);
}
// Kliento kontaktai iš ticketo ir susieto „Single Project“.
async function loadContacts(id) {
  if (contacts.has(id) && !contacts.get(id).error) return;
  contacts.delete(id);
  try {
    contacts.set(id, await monday({ action: 'contacts', ticketId: id }));
  } catch (e) {
    contacts.set(id, { error: e.message });
  }
  if (state && openTicket === id) renderTickets();
}
// 370…, 86… ir 06… paverčiami į +370…, kad telefonas paskambintų ir iš užsienio.
function phoneLink(text) {
  const digits = text.replace(/\D/g, '');
  const number = text.trim().startsWith('+') ? `+${digits}` : /^370\d{8}$/.test(digits) ? `+${digits}` : /^[80]\d{8}$/.test(digits) ? `+370${digits.slice(1)}` : /^[3-6]\d{7}$/.test(digits) ? `+370${digits}` : digits;
  return el('a', { href: `tel:${number}`, textContent: number });
}
function contactCard(t) {
  const c = contacts.get(t.id);
  const box = el('div', { className: 'contacts' });
  const line = (label, ...content) => box.append(el('div', {}, el('span', { className: 'label', textContent: label }), el('span', { className: 'value' }, ...content)));
  if (!c) box.append(el('p', { textContent: 'Kraunami kontaktai…' }));
  else if (c.error) box.append(el('p', { className: 'err', textContent: c.error }));
  else {
    const links = new Map([...c.projects.flatMap((p) => p.phones), ...c.phones].map((p) => { const a = phoneLink(p); return [a.href, a]; }));
    line('Telefonas', ...(links.size ? links.values() : ['Nenurodytas']));
    const addresses = [...new Set(c.projects.map((p) => p.address).filter(Boolean))];
    line('Adresas', ...(addresses.length ? addresses.map((a) => el('a', { href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a)}`, target: '_blank', rel: 'noopener noreferrer', textContent: a })) : ['Nenurodytas']));
    line('Projektas', ...(c.projects.length ? c.projects.map((p) => el('a', { href: p.url, target: '_blank', rel: 'noopener', textContent: p.name })) : ['Prie ticketo projektas nepridėtas']));
  }
  box.append(el('a', { className: 'to-monday', href: t.url, target: '_blank', rel: 'noopener', textContent: 'Atidaryti ticketą monday' }));
  return box;
}
function renderTimer() {
  const t = currentTimer();
  $('running').hidden = !t;
  if (!t) return void (document.title = 'Įkrautas servisas');
  $('running-name').textContent = t.ticketName;
  $('running-since').textContent = `Pradėta ${date(t.startedAt)} ${time(t.startedAt)}${t.error ? `. Dar neišsiųsta: ${t.error}` : ''}`;
  tickClock();
}
function tickClock() {
  const t = currentTimer();
  if (!t) return;
  const s = Math.max(0, Math.floor((now() - t.startedAt) / 1000));
  $('clock').textContent = `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
  document.title = `${$('clock').textContent} – ${t.ticketName}`;
}
function renderEntries() {
  const entries = viewing ? viewing.entries : myEntries();
  $('entries-title').textContent = viewing ? `${viewing.name}: laikas` : 'Mano laikas';
  const total = entries.reduce((sum, e) => sum + e.endedAt - e.startedAt, 0);
  $('total').textContent = total ? duration(total) : '';
  $('entries').replaceChildren(...(entries.length ? entries.map((e) => el('li', {},
    el('div', { className: 'main' },
      el('p', { className: 'name', textContent: e.ticketName }),
      el('p', { className: 'sub', textContent: range(e.startedAt, e.endedAt) + (e.note ? `. ${e.note}` : '') }),
      e.unsent ? unsentInfo(e)
        : e.error ? el('p', { className: 'sub err', textContent: `Dar neperduota į monday, bus bandoma vėl. ${e.error}` })
        : e.pending ? el('p', { className: 'sub', textContent: 'Perduodama į monday…' }) : null),
    el('span', { className: 'num', textContent: duration(e.endedAt - e.startedAt) }))) : [el('li', { textContent: viewing ? 'Įrašų nėra.' : 'Įrašų dar nėra. Pasirinkite ticketą ir spauskite „Pradėti“.' })]));
}
function unsentInfo(w) {
  if (!w.error) return el('p', { className: 'sub', textContent: offline ? 'Įrašyta telefone, bus išsiųsta atsiradus ryšiui.' : 'Siunčiama…' });
  const drop = el('button', { type: 'button', textContent: 'Ištrinti iš telefono' });
  drop.addEventListener('click', () => {
    if (!confirm(`Šis laikas (${w.ticketName}, ${duration(w.endedAt - w.startedAt)}) nebus įrašytas. Ištrinti?`)) return;
    works.remove(state.email, w.id);
    renderWork();
  });
  return el('div', {}, el('p', { className: 'sub err', textContent: `Laikas liko telefone, bus bandoma vėl. ${w.error}` }), drop);
}
for (const b of document.querySelectorAll('[data-scope]')) b.addEventListener('click', () => { setScope(b.dataset.scope); renderTickets(); });
$('search').addEventListener('input', renderTickets);
$('stale-show').addEventListener('click', () => { $('search').value = ''; setScope('stale'); renderTickets(); });
$('refresh').addEventListener('click', (e) => act(e.target, 'msg', () => Promise.all([update(), loadTickets(true)])));

function showStopEnd() {
  $('stop-end-row').hidden = false;
  $('stop-end').required = true;
}
$('stop').addEventListener('click', () => {
  const t = currentTimer();
  if (!t) return;
  $('stop-name').textContent = t.ticketName;
  $('stop-note').value = '';
  $('stop-end').value = '';
  $('stop-end-row').hidden = true;
  $('stop-end').required = false;
  say('stop-msg');
  if (now() - t.startedAt > state.longTimerMs) showStopEnd();
  $('stop-dialog').showModal();
});
$('stop-cancel').addEventListener('click', () => $('stop-dialog').close());
$('stop-form').addEventListener('submit', (e) => {
  e.preventDefault();
  act(e.submitter, 'stop-msg', async () => {
    const t = currentTimer();
    if (!t) fail('Šis darbas jau baigtas kitame įrenginyje.');
    const endedAt = $('stop-end').value ? new Date($('stop-end').value).getTime() : now();
    if (endedAt <= t.startedAt || endedAt > now()) fail('Pabaiga turi būti po darbo pradžios ir ne ateityje.');
    if (!$('stop-end').value && endedAt - t.startedAt > state.longTimerMs) {
      showStopEnd();
      fail('Nurodykite, kada iš tikrųjų baigėte.');
    }
    works.put(state.email, { id: t.id, ticketId: t.ticketId, ticketName: t.ticketName, startedAt: t.startedAt, endedAt, note: $('stop-note').value.trim() });
    $('stop-dialog').close();
    say('msg', `Įrašyta: ${t.ticketName}, ${duration(endedAt - t.startedAt)}`, true);
    renderWork();
    await update().catch(() => {});
    if (offline) return;
    // Po kelių sekundžių parodo, ar monday priėmė laiką.
    setTimeout(() => state && refresh().then(() => loadTickets()).catch(() => {}), 4000);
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
    ...b.tickets.map((t) => el('span', { textContent: `• ${t.name}` })),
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
      el('p', { className: 'sub', textContent: [person(b.email), b.purpose].filter(Boolean).join(', ') }),
      ...b.tickets.map((t) => {
        const url = tickets.find((x) => x.id === t.id)?.url;
        return el('p', { className: 'sub' }, '• ', url ? el('a', { href: url, target: '_blank', rel: 'noopener', textContent: t.name }) : t.name);
      })),
    el('span', { className: 'num', textContent: duration(b.end - b.start) }), button);
}
// Pasirinkti viršuje, tada savi, tada kitų.
function renderPicker() {
  const q = $('b-search').value.trim().toLowerCase();
  const list = tickets.filter((t) => picked.has(t.id) || !q || `${t.name} ${t.status} ${t.people}`.toLowerCase().includes(q))
    .sort((a, b) => picked.has(b.id) - picked.has(a.id) || b.mine - a.mine);
  $('b-tickets').replaceChildren(...(list.length ? list.map((t) => {
    const box = el('input', { type: 'checkbox', checked: picked.has(t.id) });
    box.addEventListener('change', () => {
      if (box.checked) picked.set(t.id, t.name); else picked.delete(t.id);
      showPicked();
    });
    return el('label', {}, box, el('span', { textContent: t.name }));
  }) : [el('p', { textContent: tickets.length ? 'Nieko nerasta.' : 'Ticketai dar kraunami.' })]));
  showPicked();
}
function showPicked() { $('b-count').textContent = picked.size ? `(pasirinkta: ${picked.size})` : ''; }
function resetBookingForm() {
  const next = Math.ceil(now() / (HOUR / 4)) * (HOUR / 4);
  $('b-date').min = localDate(now());
  $('b-date').max = localDate(now() + 90 * DAY);
  $('b-date').value = localDate(next);
  $('b-time').value = localTime(next);
  $('b-until').value = localTime(next + 4 * HOUR);
  untilTouched = false;
  picked.clear();
  $('b-search').value = '';
  renderPicker();
  $('b-purpose').value = '';
  showEnd();
}
function bookingTimes() {
  const start = new Date(`${$('b-date').value}T${$('b-time').value}`).getTime();
  // Ankstesnis ar toks pat laikas reiškia kitą dieną.
  const end = new Date(`${$('b-date').value}T${$('b-until').value}`);
  if (end <= start) end.setDate(end.getDate() + 1);
  return { start, end: end.getTime() };
}
function showEnd() {
  const { start, end } = bookingTimes();
  const long = end - start > state.maxBookingMs;
  $('b-end').classList.toggle('err', long);
  $('b-end').textContent = !Number.isFinite(end - start) ? ''
    : long ? `Išeina ${duration(end - start)} Daugiausia galima 12 val.`
      : `Trukmė ${duration(end - start)} Grąžinti iki ${date(end)} ${time(end)}`;
}
// Keičiant pradžią pabaiga pasislenka kartu, kol jos nepakeitėte patys.
$('b-time').addEventListener('input', () => {
  const start = new Date(`${$('b-date').value || localDate(now())}T${$('b-time').value}`).getTime();
  if (!untilTouched && Number.isFinite(start)) $('b-until').value = localTime(start + 4 * HOUR);
});
$('b-until').addEventListener('input', () => { untilTouched = true; });
$('b-search').addEventListener('input', renderPicker);
$('b-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
$('book').addEventListener('input', showEnd);
$('book').addEventListener('submit', (e) => {
  e.preventDefault();
  act(e.submitter, 'msg', async () => {
    const times = bookingTimes();
    try {
      if (!Number.isFinite(times.end - times.start)) fail('Nurodykite datą ir laiką.');
      await rpc('create_booking', {
        p_start: new Date(times.start).toISOString(), p_end: new Date(times.end).toISOString(),
        p_purpose: $('b-purpose').value, p_tickets: [...picked].map(([id, name]) => ({ id, name })),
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
const background = () => state && !document.hidden && updateQuietly();
setInterval(background, 60_000);
document.addEventListener('visibilitychange', background);
addEventListener('online', background);
addEventListener('offline', () => state && setOffline(true));
addEventListener('storage', (e) => e.key?.startsWith('works:') && renderWork());
navigator.serviceWorker?.register('sw.js', { updateViaCache: 'none' }).catch(() => {});

openSaved();
try {
  if (await getSession()) await passwordStep();
  else {
    const expired = !!state;
    if (waiting.get()) showCode(waiting.get());
    else showLogin();
    if (expired) say('login-msg', 'Prisijunkite iš naujo.');
  }
} catch (e) {
  if (e.code === 'OFFLINE' && state) setOffline(true);
  else {
    showLogin();
    say('login-msg', e.message);
  }
}
