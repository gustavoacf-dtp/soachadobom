// Painel Só Achado Bom: JavaScript puro, sem etapa de build.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const S = {
  wa: { state: 'disconnected' },
  schedule: null,
  counts: {},
  categories: [],
  destinations: [],
  queue: [],
  settings: null,
  fileLinks: [],
  job: null,
  disc: null,
  method: 'qr',
  editingId: null,
};

const STORE_NAMES = { mercadolivre: 'Mercado Livre', amazon: 'Amazon', shopee: 'Shopee', magalu: 'Magalu', awin: 'Awin', aliexpress: 'AliExpress', shein: 'Shein' };
const STATUS_NAMES = { pending: 'Pendente', sending: 'Enviando', sent: 'Enviado', failed: 'Falhou' };
const WA_LABELS = {
  connected: 'Conectado',
  connecting: 'Conectando…',
  qr: 'Aguardando a leitura do QR Code',
  pairing: 'Aguardando o código no celular',
  disconnected: 'Desconectado',
  logged_out: 'Sessão encerrada',
};

async function api(path, { method = 'GET', body } = {}) {
  const init = { method, headers: {} };
  if (body instanceof ArrayBuffer) {
    init.headers['Content-Type'] = 'application/octet-stream';
    init.body = body;
  } else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
  return data;
}

function toast(msg, kind = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 7000 : 4000);
}
async function run(fn, okMsg) {
  try {
    const r = await fn();
    if (okMsg) toast(okMsg, 'success');
    return r;
  } catch (e) {
    toast(e.message, 'error');
  }
}

// ---------- abas ----------
$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (!b) return;
  $$('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
  $$('.tab').forEach((t) => (t.hidden = t.id !== `tab-${b.dataset.tab}`));
});

// ---------- conexão ----------
function renderWa() {
  const w = S.wa;
  const id = w.connectionId ? `#${w.connectionId}` : '#—';
  const phone = w.phoneFormatted || '—';
  const label = WA_LABELS[w.state] || w.state;
  $('#waText').textContent = `Conexão ${id} | Status: ${label} | ${phone} · envia divulgações e automações`;
  $('#waDot').className = `dot ${w.state}`;
  $('#topPill .dot').className = `dot ${w.state}`;
  $('#topPillText').textContent = w.state === 'connected' ? `WhatsApp conectado · ${phone}` : `WhatsApp: ${label}`;
  const err = [w.lastError, w.reconnectInSec ? `Nova tentativa em ${w.reconnectInSec} s.` : ''].filter(Boolean).join(' ');
  $('#waError').textContent = w.state === 'connected' ? '' : err;

  const needsLink = ['qr', 'pairing', 'connecting', 'disconnected', 'logged_out'].includes(w.state);
  $('#waLink').hidden = !needsLink;
  $('#btnLogout').hidden = w.state !== 'connected';
  if (w.state === 'pairing') S.method = 'phone';
  $$('#waMethods button').forEach((b) => b.classList.toggle('on', b.dataset.method === S.method));
  $('#methodQr').hidden = S.method !== 'qr';
  $('#methodPhone').hidden = S.method !== 'phone';

  const img = $('#qrImg');
  if (w.state === 'qr' && w.qrDataUrl) {
    img.src = w.qrDataUrl;
    img.hidden = false;
    $('#qrHint').textContent = 'Escaneie com o celular. O código se renova sozinho.';
  } else {
    img.hidden = true;
    $('#qrHint').textContent = w.state === 'connecting' ? 'Conectando ao WhatsApp…' : 'Aguardando o QR Code…';
  }
  const code = $('#pairCode');
  code.hidden = !(w.state === 'pairing' && w.pairingCode);
  code.textContent = w.pairingCode || '';
}

$('#waMethods').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-method]');
  if (!b) return;
  S.method = b.dataset.method;
  if (S.method === 'qr' && S.wa.state === 'pairing') await run(() => api('/api/wa/connect', { method: 'POST', body: { restart: true } }));
  renderWa();
});
$('#btnPair').addEventListener('click', () =>
  run(() => api('/api/wa/pair', { method: 'POST', body: { phone: $('#phoneInput').value } }), 'Código gerado: digite no celular.'),
);
$('#btnLogout').addEventListener('click', async () => {
  if (!confirm('Desconectar este WhatsApp? Será preciso ler um novo QR Code para voltar.')) return;
  await run(() => api('/api/wa/logout', { method: 'POST' }), 'WhatsApp desconectado.');
});

// ---------- destinos ----------
function renderDestinations() {
  const box = $('#destList');
  if (!S.destinations.length) {
    box.innerHTML = '<div class="muted">Nenhum destino cadastrado. Adicione um canal pelo link ou busque seus grupos.</div>';
    return;
  }
  box.innerHTML = S.destinations
    .map(
      (d) => `<div class="dest" data-id="${d.id}">
      <input type="checkbox" ${d.active ? 'checked' : ''} aria-label="Enviar para ${esc(d.name)}">
      <span class="name">${esc(d.name)}</span>
      <span class="badge">${d.type === 'channel' ? 'Canal' : 'Grupo'}</span>
      <button class="btn ghost small" data-del>Remover</button>
    </div>`,
    )
    .join('');
}
$('#destList').addEventListener('click', async (e) => {
  const row = e.target.closest('.dest');
  if (!row) return;
  const id = row.dataset.id;
  if (e.target.matches('input[type=checkbox]')) {
    const r = await run(() => api(`/api/destinations/${id}`, { method: 'PATCH', body: { active: e.target.checked } }));
    if (r) S.destinations = r.destinations;
  } else if (e.target.matches('[data-del]')) {
    const r = await run(() => api(`/api/destinations/${id}`, { method: 'DELETE' }));
    if (r) S.destinations = r.destinations;
    renderDestinations();
  }
});
$('#btnAddChannel').addEventListener('click', async () => {
  const r = await run(() => api('/api/destinations/channel', { method: 'POST', body: { link: $('#channelLink').value } }));
  if (!r) return;
  $('#channelLink').value = '';
  toast(`Canal "${r.destination.name}" adicionado (${r.subscribers} inscritos).`, 'success');
  S.destinations = (await api('/api/destinations')).destinations;
  renderDestinations();
});
$('#btnSyncGroups').addEventListener('click', async () => {
  const r = await run(() => api('/api/destinations/groups/sync', { method: 'POST' }));
  if (!r) return;
  S.destinations = r.destinations;
  renderDestinations();
  toast(`${r.count} grupos encontrados. Marque os que devem receber divulgações.`, 'success');
});

// ---------- automação ----------
function renderCategories() {
  const sel = new Set(S.schedule?.categories ?? ['all']);
  $('#catGrid').innerHTML = S.categories
    .map((c) => `<label class="cat ${sel.has(c.id) ? 'on' : ''}"><input type="checkbox" value="${esc(c.id)}" ${sel.has(c.id) ? 'checked' : ''}> ${esc(c.name)}</label>`)
    .join('');
}
$('#catGrid').addEventListener('change', (e) => {
  if (!e.target.matches('input[type=checkbox]')) return;
  const boxes = $$('#catGrid input');
  if (e.target.value === 'all' && e.target.checked) boxes.forEach((b) => (b.checked = b.value === 'all'));
  else if (e.target.checked) boxes.find((b) => b.value === 'all').checked = false;
  if (!boxes.some((b) => b.checked)) boxes.find((b) => b.value === 'all').checked = true;
  boxes.forEach((b) => b.closest('.cat').classList.toggle('on', b.checked));
});

function fillScheduleForm() {
  const s = S.schedule;
  if (!s) return;
  $('#schedStart').value = s.start;
  $('#schedEnd').value = s.end;
  $('#schedInterval').value = s.intervalMin;
  renderCategories();
  renderSchedState();
}
function renderSchedState() {
  const s = S.schedule;
  if (!s) return;
  const btn = $('#btnToggleRun');
  btn.textContent = s.running ? '⏸ Pausar automação' : '▶ Retomar automação';
  btn.className = `btn big ${s.running ? 'pause' : 'run'}`;
  const st = s.state || {};
  const next = st.nextAt ? ` Próximo envio a partir de ${new Date(st.nextAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}.` : '';
  const last = st.lastMessage ? ` Último envio: ${st.lastMessage}` : '';
  $('#schedState').textContent = `${s.running ? 'Rodando' : 'Pausada'} — ${st.detail || ''}${next}${last}`;
  $('#schedHint').textContent = `Envia 1 item a cada ${s.intervalMin} min, das ${s.start} às ${s.end} (horário de Brasília).`;
}
$('#btnToggleRun').addEventListener('click', async () => {
  const running = S.schedule?.running;
  if (!running && !confirm('Retomar a automação? Os itens elegíveis da fila começarão a ser enviados aos destinos marcados.')) return;
  const r = await run(() => api(`/api/schedule/${running ? 'pause' : 'resume'}`, { method: 'POST' }));
  if (r) {
    S.schedule = r;
    renderSchedState();
  }
});
$('#btnSaveSchedule').addEventListener('click', async () => {
  const categories = $$('#catGrid input:checked').map((b) => b.value);
  const r = await run(
    () => api('/api/schedule', { method: 'PUT', body: { start: $('#schedStart').value, end: $('#schedEnd').value, intervalMin: Number($('#schedInterval').value), categories } }),
    'Programação salva.',
  );
  if (r) {
    S.schedule = r;
    fillScheduleForm();
    // A busca automática procura só nas categorias marcadas aqui.
    api('/api/discovery').then((d) => {
      S.disc = d;
      renderDisc();
    }).catch(() => {});
  }
});

// ---------- divulgações ----------
const linkRe = /https?:\/\/\S+/g;
function textLinks() {
  return [...new Set(($('#linksText').value.match(linkRe) || []).map((s) => s.replace(/[)\].,;]+$/, '')))];
}
function updateLinksCount() {
  const n = textLinks().length;
  $('#linksCount').textContent = `${n}/10 links${n > 10 ? ' — reduza para no máximo 10' : ''}`;
  $('#linksCount').className = n > 10 ? 'bad small' : 'muted small';
  $('#btnGenerate').disabled = n > 10 || (n === 0 && S.fileLinks.length === 0);
}
$('#linksText').addEventListener('input', updateLinksCount);
$('#fileInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const r = await run(async () => api(`/api/import?filename=${encodeURIComponent(file.name)}`, { method: 'POST', body: await file.arrayBuffer() }));
  if (!r) return;
  S.fileLinks = r.links;
  $('#fileInfo').textContent = `${file.name}: ${r.links.length} links`;
  $('#btnClearFile').hidden = false;
  updateLinksCount();
});
$('#btnClearFile').addEventListener('click', () => {
  S.fileLinks = [];
  $('#fileInfo').textContent = '';
  $('#btnClearFile').hidden = true;
  updateLinksCount();
});

function renderBatchCategories() {
  const opts = ['<option value="auto">Detectar automaticamente</option>', ...S.categories.filter((c) => c.id !== 'all').map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`)];
  $('#batchCategory').innerHTML = opts.join('');
}
$('#btnGenerate').addEventListener('click', async () => {
  const r = await run(() => api('/api/generate', { method: 'POST', body: { textLinks: textLinks(), fileLinks: S.fileLinks, category: $('#batchCategory').value } }));
  if (!r) return;
  $('#btnGenerate').disabled = true;
  $('#linksText').value = '';
  $('#btnClearFile').click();
  updateLinksCount();
});

function renderJob() {
  const j = S.job;
  const box = $('#jobBox');
  box.hidden = !j;
  if (!j) return;
  const pct = j.total ? Math.round((j.done / j.total) * 100) : 0;
  const lines = j.results
    .map((r) => {
      if (!r.ok) return `<li class="bad">✖ ${esc(r.url)} — ${esc(r.error)}</li>`;
      const warn = (r.warnings || []).length ? `<br><span class="warn small">⚠ ${esc(r.warnings.join(' · '))}</span>` : '';
      const cat = S.categories.find((c) => c.id === r.category)?.name || 'Sem categoria';
      return `<li class="ok">✔ ${esc(r.name || r.url)} <span class="muted">(${esc(STORE_NAMES[r.store] || r.store)} · ${esc(cat)})</span>${warn}</li>`;
    })
    .join('');
  box.innerHTML = `<strong>${j.finished ? 'Geração concluída' : 'Gerando…'}</strong> ${j.done}/${j.total}
    <div class="bar"><i style="width:${pct}%"></i></div><ul>${lines}</ul>`;
  if (j.finished) $('#btnGenerate').disabled = false;
}

// ---------- busca automática de ofertas ----------
const hhmm = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
function ago(ms) {
  const min = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  return min < 1 ? 'agora há pouco' : min < 60 ? `há ${min} min` : `há ${Math.round(min / 60)} h`;
}
const DISC_NUMBERS = { dMinDiscount: 'minDiscount', dMinRating: 'minRating', dMinSales: 'minSales', dMinReviews: 'minReviews', dMinPrice: 'minPrice', dMaxPrice: 'maxPrice', dPerRun: 'perRun', dInterval: 'intervalMin', dMaxPending: 'maxPending', dRepeat: 'repeatDays', dMaxQueries: 'maxQueries' };

// Preenche os campos com o que está salvo. Só no começo e depois de salvar: um evento do servidor
// (fim de uma busca) não pode apagar o que você está digitando.
function fillDiscForm() {
  const d = S.disc;
  if (!d) return;
  for (const [id, key] of Object.entries(DISC_NUMBERS)) $(`#${id}`).value = d.settings[key] ?? '';
  $('#dExclude').value = d.settings.excludeWords ?? '';
  $('#dWinStart').value = d.settings.windowStart;
  $('#dWinEnd').value = d.settings.windowEnd;
  renderDiscStores();
}
function renderDiscStores() {
  const d = S.disc;
  if (!d) return;
  const chosen = new Set($$('#discStores input:checked').map((b) => b.value));
  const keep = $$('#discStores input').length > 0;
  $('#discStores').innerHTML = d.stores
    .map((s) => {
      const on = keep ? chosen.has(s.id) : d.settings.stores.includes(s.id);
      return `<div class="disc-store ${on && s.available ? 'on' : ''} ${s.available ? '' : 'off'}">
        <label><input type="checkbox" value="${esc(s.id)}" ${on && s.available ? 'checked' : ''} ${s.available ? '' : 'disabled'}> ${esc(s.label)}${s.available ? '' : ' <span class="tag nok">ainda não dá</span>'}${s.pausedUntil ? ` <span class="tag nok">em pausa até ${hhmm(s.pausedUntil)}</span>` : ''}</label>
        ${s.available ? '' : `<div class="muted small why">${esc(s.reason)}</div>`}
        ${s.pausedUntil ? '<div class="muted small why">A loja pediu verificação de robô ou recusou a leitura. O app não tenta contornar: espera e tenta de novo depois.</div>' : ''}
      </div>`;
    })
    .join('');
}
$('#discStores').addEventListener('change', (e) => e.target.closest('.disc-store')?.classList.toggle('on', e.target.checked));

function renderDisc() {
  const d = S.disc;
  if (!d) return;
  const names = d.selection.includes('all') ? 'todas' : d.selection.map((id) => S.categories.find((c) => c.id === id)?.name || id).join(', ');
  $('#discCats').textContent = names;
  const btn = $('#btnDiscToggle');
  btn.textContent = d.settings.enabled ? '⏸ Desligar busca automática' : '▶ Ligar busca automática';
  btn.className = `btn big ${d.settings.enabled ? 'pause' : 'run'}`;
  $('#btnDiscRun').disabled = d.busy;
  $('#btnDiscRun').textContent = d.busy ? 'Buscando…' : 'Buscar agora';

  const r = d.report;
  const last = d.lastRunAt ? ` Última busca ${ago(d.lastRunAt)}${r ? `: ${r.added} item(ns) novo(s) na fila` : ''}.` : '';
  const st = d.settings;
  const sameDay = d.nextAt && new Date(d.nextAt).toDateString() === new Date().toDateString();
  const next = st.enabled && d.nextAt && !d.busy ? ` Próxima busca ${sameDay ? 'às' : 'amanhã às'} ${hhmm(d.nextAt)}.` : '';
  const when = st.enabled ? ` Todos os dias, das ${st.windowStart} às ${st.windowEnd}, a cada ${st.intervalMin} min${d.windowOpen ? '' : ' (fora do horário agora)'}.` : '';
  $('#discState').textContent = `${d.busy ? 'Buscando agora…' : st.enabled ? 'Ligada.' : 'Desligada.'}${when}${last}${next}`;
  $('#discHint').textContent = `Cada busca consulta até ${st.maxQueries} termos por loja (de ${d.queryCount} no total nas categorias marcadas, em rodízio) e acrescenta até ${st.perRun} itens, um pouco de cada loja. Horário de Brasília.`;

  const box = $('#discReport');
  box.hidden = !r;
  if (!r) return;
  const labels = d.rejectionLabels || {};
  const rej = Object.entries(r.rejected).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${esc(labels[k] || k)}`).join(' · ');
  const catName = (id) => S.categories.find((c) => c.id === id)?.name || 'Sem categoria';
  const items = r.items.map((i) => `<li class="ok">✔ ${esc(i.name)} <span class="muted">(${esc(STORE_NAMES[i.store] || i.store)} · ${esc(catName(i.category))}${i.discount ? ` · -${i.discount}%` : ''})</span></li>`).join('');
  const queries = r.queries.map((q) => `<li>${esc(STORE_NAMES[q.store] || q.store)} · “${esc(q.term)}” · página ${q.page} → ${q.fetched} produto(s)${q.error ? ` <span class="bad">${esc(q.error)}</span>` : ''}</li>`).join('');
  const errors = r.errors.length ? `<div class="bad small">${r.errors.map(esc).join('<br>')}</div>` : '';
  box.innerHTML = `<strong>Última busca${r.trigger === 'manual' ? ' (manual)' : ''}, ${hhmm(r.at)}</strong>
    ${r.skipped ? `<div class="warn">${esc(r.skipped)}</div>` : `<div class="muted small">${r.fetched} produtos lidos · ${r.accepted} passaram nos critérios · ${r.added} entraram na fila · ${(r.durationMs / 1000).toFixed(0)} s</div>
    ${rej ? `<div class="muted small">Descartados: ${rej}.</div>` : ''}`}
    ${errors}${items ? `<ul>${items}</ul>` : ''}
    ${queries ? `<details><summary>Consultas feitas (${r.queries.length})</summary><ul>${queries}</ul></details>` : ''}`;
}

function discForm() {
  const body = { stores: $$('#discStores input:checked').map((b) => b.value), excludeWords: $('#dExclude').value, windowStart: $('#dWinStart').value, windowEnd: $('#dWinEnd').value };
  for (const [id, key] of Object.entries(DISC_NUMBERS)) body[key] = $(`#${id}`).value;
  return body;
}
$('#btnDiscSave').addEventListener('click', async () => {
  const r = await run(() => api('/api/discovery', { method: 'PUT', body: discForm() }), 'Critérios salvos.');
  if (r) {
    S.disc = r;
    fillDiscForm();
    renderDisc();
  }
});
$('#btnDiscToggle').addEventListener('click', async () => {
  const on = S.disc?.settings.enabled;
  if (!on) {
    const warn = S.schedule?.running ? '\n\nATENÇÃO: a automação de envios está rodando, então o que for achado será enviado aos destinos sem você revisar.' : '\n\nA automação de envios está pausada: os itens só ficam na fila até você retomá-la.';
    const s = S.disc?.settings;
    if (!confirm(`Ligar a busca automática? Todos os dias, das ${s?.windowStart} às ${s?.windowEnd}, a cada ${s?.intervalMin} min, o app acrescenta produtos novos à fila.${warn}`)) return;
  }
  // Salva os critérios da tela junto, para o que você vê ser o que roda.
  const r = await run(() => api('/api/discovery', { method: 'PUT', body: { ...discForm(), enabled: !on } }), on ? 'Busca automática desligada.' : 'Busca automática ligada.');
  if (r) {
    S.disc = r;
    fillDiscForm();
    renderDisc();
  }
});
$('#btnDiscRun').addEventListener('click', async () => {
  const saved = await run(() => api('/api/discovery', { method: 'PUT', body: discForm() }));
  if (!saved) return;
  S.disc = saved;
  fillDiscForm();
  const r = await run(() => api('/api/discovery/run', { method: 'POST' }), 'Busca iniciada: pode levar cerca de um minuto.');
  if (r) {
    S.disc = r;
    renderDisc();
  }
});
$('#btnDiscClear').addEventListener('click', async () => {
  if (!confirm('Remover da fila os itens pendentes que a busca automática encontrou? Os enviados e os que você adicionou ficam.')) return;
  const r = await run(() => api('/api/queue/clear-auto', { method: 'POST' }));
  if (r) {
    toast(`${r.removed} item(ns) removido(s).`, 'success');
    loadQueue();
  }
});

// ---------- fila ----------
const money = (n) => (n == null ? '—' : n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
let queueTimer = null;
function refreshQueueSoon() {
  clearTimeout(queueTimer);
  queueTimer = setTimeout(loadQueue, 250);
}
async function loadQueue() {
  const st = $('#queueFilter').value;
  const r = await api(`/api/queue${st ? `?status=${st}` : ''}`);
  S.queue = r.items;
  S.counts = r.counts;
  renderQueue();
}
function catOptions(selected) {
  return [`<option value="">Sem categoria</option>`, ...S.categories.filter((c) => c.id !== 'all').map((c) => `<option value="${esc(c.id)}" ${c.id === selected ? 'selected' : ''}>${esc(c.name)}</option>`)].join('');
}
function renderQueue() {
  const c = S.counts;
  $('#queueCounts').textContent = `Pendentes: ${c.pending ?? 0} · Enviados: ${c.sent ?? 0} · Com falha: ${c.failed ?? 0}`;
  const body = $('#queueTable tbody');
  if (!S.queue.length) {
    body.innerHTML = '<tr><td colspan="7" class="muted">A fila está vazia. Gere divulgações ou ligue a busca automática.</td></tr>';
    return;
  }
  body.innerHTML = S.queue
    .map((i) => {
      const ready = i.imageUrl && i.affiliateUrl && i.name;
      const price = i.priceTo != null ? `${money(i.priceTo)}${i.discount ? ` <span class="ok">-${i.discount}%</span>` : ''}` : '—';
      const err = i.error ? `<div class="bad small" title="${esc(i.error)}">${esc(i.error)}</div>` : !ready && i.status === 'pending' ? '<div class="warn small">Incompleto: edite para liberar o envio</div>' : '';
      return `<tr data-id="${i.id}">
        <td>${i.id}</td>
        <td><span class="st ${i.status}">${STATUS_NAMES[i.status] || i.status}</span></td>
        <td>${esc(STORE_NAMES[i.store] || i.store || '—')}</td>
        <td><select data-cat>${catOptions(i.category)}</select></td>
        <td class="name"><div title="${esc(i.name)}">${i.origin === 'auto' ? '<span class="badge auto" title="Achado pela busca automática">🤖 auto</span>' : ''}${esc(i.name || '(sem nome)')}</div>${err}</td>
        <td>${price}</td>
        <td><div class="acts">
          <button class="btn ghost small" data-act="edit">Editar</button>
          <button class="btn ghost small" data-act="send">Enviar agora</button>
          ${i.status === 'failed' || i.status === 'sent' ? '<button class="btn ghost small" data-act="retry">Recolocar na fila</button>' : ''}
          <button class="btn ghost small danger" data-act="del">Excluir</button>
        </div></td>
      </tr>`;
    })
    .join('');
}
$('#queueFilter').addEventListener('change', loadQueue);
$('#queueTable').addEventListener('change', async (e) => {
  if (!e.target.matches('[data-cat]')) return;
  const id = e.target.closest('tr').dataset.id;
  await run(() => api(`/api/queue/${id}`, { method: 'PATCH', body: { category: e.target.value || null } }), 'Categoria atualizada.');
});
$('#queueTable').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const id = b.closest('tr').dataset.id;
  const act = b.dataset.act;
  if (act === 'edit') return openEdit(Number(id));
  if (act === 'del') {
    if (!confirm('Excluir este item da fila?')) return;
    await run(() => api(`/api/queue/${id}`, { method: 'DELETE' }));
  }
  if (act === 'retry') await run(() => api(`/api/queue/${id}/retry`, { method: 'POST' }), 'Item recolocado na fila.');
  if (act === 'send') {
    const names = S.destinations.filter((d) => d.active).map((d) => d.name).join(', ') || '(nenhum destino marcado)';
    if (!confirm(`Enviar agora para: ${names}?\nA mensagem fica visível para os inscritos.`)) return;
    b.disabled = true;
    await run(() => api(`/api/queue/${id}/send-now`, { method: 'POST' }), 'Envio concluído.');
  }
  loadQueue();
});

// ---------- editar item ----------
function openEdit(id) {
  const item = S.queue.find((i) => i.id === id);
  if (!item) return;
  S.editingId = id;
  const f = $('#editForm');
  $('#editId').textContent = `#${id}`;
  f.headline.value = item.headline ?? '';
  f.name.value = item.name ?? '';
  f.highlights.value = item.highlights ?? '';
  f.priceFrom.value = item.priceFrom ?? '';
  f.priceTo.value = item.priceTo ?? '';
  f.imageUrl.value = item.imageUrl ?? '';
  f.category.innerHTML = catOptions(item.category);
  $('#previewBox').hidden = true;
  $('#editDialog').showModal();
}
$('#btnPreview').addEventListener('click', async () => {
  const f = $('#editForm');
  const id = S.editingId;
  await run(() => api(`/api/queue/${id}`, { method: 'PATCH', body: formToPatch(f) }));
  const cap = await run(() => api(`/api/queue/${id}/caption`));
  $('#previewImg').src = `/api/queue/${id}/card.jpg?t=${Date.now()}`;
  $('#previewCaption').textContent = cap?.caption ?? '';
  $('#previewBox').hidden = false;
});
function formToPatch(f) {
  return { headline: f.headline.value, name: f.name.value, highlights: f.highlights.value, priceFrom: f.priceFrom.value, priceTo: f.priceTo.value, imageUrl: f.imageUrl.value, category: f.category.value || null };
}
$('#editForm').addEventListener('submit', async (e) => {
  if (e.submitter?.value !== 'save') return;
  await run(() => api(`/api/queue/${S.editingId}`, { method: 'PATCH', body: formToPatch($('#editForm')) }), 'Item atualizado.');
  loadQueue();
});

// ---------- configurações ----------
const AFF_FIELDS = {
  ml: { title: 'Mercado Livre', store: 'mercadolivre', fields: [['tag', 'Tag de rastreamento'], ['mattTool', 'matt_tool (ID da ferramenta)'], ['token', 'Token da sessão (cookie ssid)', true], ['sessionLinks', 'Link curto meli.la pela sessão (sim/não)']] },
  amazon: { title: 'Amazon', store: 'amazon', fields: [['tag', 'Tag de associado'], ['credentialId', 'ID da credencial API'], ['credentialSecret', 'Secret da credencial API', true], ['apiVersion', 'Versão da API']] },
  shopee: { title: 'Shopee', store: 'shopee', fields: [['appId', 'AppID'], ['appSecret', 'Senha da API', true]] },
  magalu: { title: 'Magalu', store: 'magalu', fields: [['store', 'Nome da loja']] },
  awin: { title: 'Awin e AliExpress (via Awin)', store: 'awin', extra: 'aliexpress', fields: [['publisherId', 'Awin ID'], ['token', 'Token OAuth2', true], ['aliexpressAdvertiserId', 'ID do anunciante AliExpress na Awin']] },
  shein: { title: 'Shein', store: 'shein', fields: [['token', 'Token de afiliado', true], ['param', 'Nome do parâmetro no link']] },
};
function renderSettings() {
  const st = S.settings;
  if (!st) return;
  $('#affForm').innerHTML = Object.entries(AFF_FIELDS)
    .map(([section, def]) => {
      const v = st.validation[def.store];
      const ex = def.extra ? st.validation[def.extra] : null;
      const tags = [v, ex].filter(Boolean).map((x) => `<span class="tag ${x.ok ? 'okk' : 'nok'}" title="${esc(x.note)}">${esc(x.label)}: ${x.ok ? 'validado' : 'a confirmar'}</span>`).join('');
      const notes = [v, ex].filter((x) => x && !x.ok).map((x) => `<div class="warn small">${esc(x.label)}: ${esc(x.note)}</div>`).join('');
      const inputs = def.fields
        .map(([key, label, secret]) => `<label>${esc(label)}<input data-sec="${section}" data-key="${key}" value="${esc(st.affiliates[section][key])}" ${secret ? 'autocomplete="off"' : ''}></label>`)
        .join('');
      return `<div class="aff"><h3>${esc(def.title)} ${tags}</h3>${notes}<div class="grid3">${inputs}</div></div>`;
    })
    .join('');
  $('#watermark').value = st.watermark;
  $('#template').value = st.template;
}
$('#btnSaveSettings').addEventListener('click', async () => {
  const affiliates = {};
  $$('#affForm input[data-sec]').forEach((i) => {
    (affiliates[i.dataset.sec] ??= {})[i.dataset.key] = i.value;
  });
  const r = await run(() => api('/api/settings', { method: 'PUT', body: { affiliates, watermark: $('#watermark').value, template: $('#template').value } }), 'Configurações salvas.');
  if (r) {
    S.settings = r;
    renderSettings();
  }
});
$('#btnResetTemplate').addEventListener('click', () => {
  $('#template').value = S.settings.defaultTemplate;
  toast('Modelo padrão restaurado. Clique em Salvar configurações.');
});
$('#btnTestConvert').addEventListener('click', async () => {
  const out = $('#testResult');
  out.hidden = false;
  out.textContent = 'Convertendo…';
  try {
    const r = await api('/api/convert-test', { method: 'POST', body: { url: $('#testUrl').value } });
    out.textContent = `Loja: ${STORE_NAMES[r.store] || r.store}\nMétodo: ${r.method}\nLink de afiliado:\n${r.affiliateUrl}${r.warnings.length ? `\n\nAvisos:\n- ${r.warnings.join('\n- ')}` : ''}`;
  } catch (e) {
    out.textContent = `Erro: ${e.message}`;
  }
});

// ---------- tempo real ----------
// Pelo túnel da Cloudflare o SSE não passa (o Worker responde 204 e o navegador desiste). Nesse caso, e
// sempre que a conexão cair, o painel passa a consultar o estado a cada poucos segundos.
// Uma consulta leve a cada 10 s, só com a aba visível (o plano grátis da Cloudflare tem limite diário).
let pollTimer = null;
let lastJobSig = null;
let lastDiscSig = null;
async function pollOnce() {
  if (document.visibilityState === 'hidden') return;
  try {
    const state = await api('/api/state');
    S.wa = state.wa;
    renderWa();
    S.schedule = state.schedule;
    renderSchedState();
    const before = JSON.stringify(S.counts);
    S.counts = state.counts;
    if (JSON.stringify(state.counts) !== before) refreshQueueSoon();
    if (state.jobSig !== lastJobSig) {
      lastJobSig = state.jobSig;
      S.job = (await api('/api/job')).job;
      renderJob();
    }
    if (state.discSig !== lastDiscSig) {
      lastDiscSig = state.discSig;
      S.disc = await api('/api/discovery');
      renderDisc();
      renderDiscStores();
    }
  } catch {
    // sem rede ou computador desligado: tenta de novo no próximo ciclo
  }
}
function startPolling() {
  if (pollTimer) return;
  pollOnce();
  pollTimer = setInterval(pollOnce, 10_000);
}
function stopPolling() {
  clearInterval(pollTimer);
  pollTimer = null;
}
document.addEventListener('visibilitychange', () => {
  if (pollTimer && document.visibilityState === 'visible') pollOnce();
});

function connectEvents() {
  const es = new EventSource('/api/events');
  es.onopen = stopPolling;
  es.onerror = startPolling;
  es.addEventListener('wa', (e) => {
    S.wa = JSON.parse(e.data);
    renderWa();
  });
  es.addEventListener('scheduler', (e) => {
    S.schedule = JSON.parse(e.data);
    renderSchedState();
  });
  es.addEventListener('queue', (e) => {
    S.counts = JSON.parse(e.data);
    refreshQueueSoon();
  });
  es.addEventListener('job', (e) => {
    S.job = JSON.parse(e.data);
    renderJob();
  });
  es.addEventListener('discovery', (e) => {
    S.disc = JSON.parse(e.data);
    renderDisc();
  });
}

async function init() {
  const [state, cats, dests, queue, settings, job, disc] = await Promise.all([
    api('/api/state'),
    api('/api/categories'),
    api('/api/destinations'),
    api('/api/queue'),
    api('/api/settings'),
    api('/api/job'),
    api('/api/discovery'),
  ]);
  S.wa = state.wa;
  S.schedule = state.schedule;
  S.counts = queue.counts;
  S.categories = cats.categories;
  S.destinations = dests.destinations;
  S.queue = queue.items;
  S.settings = settings;
  S.job = job.job;
  S.disc = disc;
  lastDiscSig = state.discSig;
  renderWa();
  renderDestinations();
  fillScheduleForm();
  fillDiscForm();
  renderDisc();
  renderBatchCategories();
  renderQueue();
  renderSettings();
  renderJob();
  updateLinksCount();
  connectEvents();
}
init().catch((e) => toast(`Não consegui carregar o painel: ${e.message}`, 'error'));
