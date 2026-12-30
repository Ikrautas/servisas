'use strict';
const $ = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const WORDS = ['', 'Labai blogai', 'Blogai', 'Vidutiniškai', 'Gerai', 'Puikiai'];
const form = $('form');

function finish(title, text) {
  form.hidden = true;
  $('done-title').textContent = title;
  $('done-text').textContent = text;
  $('done').hidden = false;
  $('done').focus();
}
function update() {
  const rating = Number(new FormData(form).get('rating'));
  if (rating) $('word').textContent = `${rating} iš 5 – ${WORDS[rating].toLowerCase()}`;
  // Ko trūko, klausiama tik kai kažkas buvo ne taip.
  $('improve').hidden = !rating || rating === 5;
}

const preset = query.get('r');
if (/^[1-5]$/.test(preset ?? '')) $(`r${preset}`).checked = true;
form.addEventListener('change', update);
update();
if (!/^\d+-[0-9a-f]+$/.test(query.get('t') ?? '')) finish('Nuoroda neveikia', 'Atidarykite apklausą iš gauto laiško dar kartą.');

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = new FormData(form);
  $('msg').textContent = '';
  $('go').disabled = true;
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/bright-responder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY },
      body: JSON.stringify({ action: 'survey', t: query.get('t'), rating: Number(data.get('rating')), solved: data.get('solved'), improve: $('improve').hidden ? [] : data.getAll('improve'), comment: $('comment').value }),
      signal: AbortSignal.timeout(30000),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) return finish('Ačiū!', data.get('solved') === 'Taip' ? 'Jūsų įvertinimas gautas.' : 'Jūsų įvertinimas gautas. Jei dar reikia pagalbos, atsakykite į mūsų laišką.');
    if (body.code === 'DONE') return finish('Ačiū!', body.error);
    $('msg').textContent = body.error || 'Nepavyko išsiųsti. Pabandykite dar kartą.';
  } catch {
    $('msg').textContent = 'Nepavyko išsiųsti. Patikrinkite interneto ryšį ir bandykite dar kartą.';
  } finally {
    $('go').disabled = false;
  }
});
