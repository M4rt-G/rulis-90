(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const ENDPOINT = window.RULIS_ENDPOINT || '';
  const LS = { pw: 'rulis.pw', name: 'rulis.name', queue: 'rulis.queue' };

  let key = null;          // AES key derived from the password
  let password = '';
  let items = [];          // photos from the encrypted manifest
  let answers = {};        // photo id -> [answers]
  let filter = 'all';
  let visible = [];        // items currently shown in the grid
  let current = -1;        // index into `visible` for the viewer
  const urlCache = new Map();

  // ---------- crypto ----------
  async function deriveKey(pw) {
    const meta = await (await fetch('d/k.json', { cache: 'no-cache' })).json();
    const salt = Uint8Array.from(atob(meta.salt), c => c.charCodeAt(0));
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: meta.iter, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  }
  async function decrypt(path) {
    const buf = new Uint8Array(await (await fetch(path)).arrayBuffer());
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12));
  }
  async function imageUrl(code) {
    if (!urlCache.has(code)) {
      urlCache.set(code, decrypt(`d/${code}.bin`).then(b => URL.createObjectURL(new Blob([b], { type: 'image/jpeg' }))));
    }
    return urlCache.get(code);
  }

  // ---------- gate ----------
  async function unlock(pw) {
    key = await deriveKey(pw);
    const manifest = JSON.parse(new TextDecoder().decode(await decrypt('d/m.bin'))); // throws if wrong password
    password = pw;
    items = manifest.items;
    localStorage.setItem(LS.pw, pw);
    $('gate').hidden = true;
    $('app').hidden = false;
    render();
    loadAnswers();
    flushQueue();
  }
  $('gateForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('gateError').hidden = true;
    $('gateBtn').disabled = true;
    $('gateBtn').textContent = 'Abriendo…';
    try { await unlock($('pw').value.trim()); }
    catch { $('gateError').hidden = false; }
    finally { $('gateBtn').disabled = false; $('gateBtn').textContent = 'Ver las fotos'; }
  });
  const saved = localStorage.getItem(LS.pw);
  if (saved) unlock(saved).catch(() => localStorage.removeItem(LS.pw));

  // ---------- answers ----------
  async function loadAnswers() {
    if (!ENDPOINT) { showOffline('Todavía no se pueden guardar respuestas. Vuelve a intentarlo más tarde.'); return; }
    try {
      const res = await fetch(`${ENDPOINT}?p=${encodeURIComponent(password)}`);
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
      answers = {};
      for (const r of data.rows) (answers[r.foto] ||= []).push(r);
      addQueuedToAnswers();
      $('offline').hidden = true;
      render();
      if (current >= 0) fillViewer();
    } catch {
      showOffline('No pudimos cargar lo que ha escrito la familia. Revisa tu conexión y recarga la página.');
    }
  }
  function showOffline(msg) { $('offline').textContent = msg; $('offline').hidden = false; }

  function queue() { try { return JSON.parse(localStorage.getItem(LS.queue)) || []; } catch { return []; } }
  function setQueue(q) { localStorage.setItem(LS.queue, JSON.stringify(q)); }
  function addQueuedToAnswers() {
    for (const q of queue()) (answers[q.foto] ||= []).push({ ...q, pending: true });
  }
  async function send(entry) {
    const res = await fetch(ENDPOINT, { method: 'POST', body: JSON.stringify({ ...entry, p: password }) });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'error');
  }
  async function flushQueue() {
    if (!ENDPOINT) return;
    let q = queue();
    for (const entry of [...q]) {
      try { await send(entry); q = q.filter(x => x !== entry); setQueue(q); } catch { break; }
    }
  }

  // ---------- derived state ----------
  function yearOf(it) {
    if (it.knownYear) return { year: it.knownYear, sure: true };
    const list = (answers[it.id] || []).filter(a => a.anio);
    if (!list.length) return null;
    const last = list[list.length - 1];
    return { year: last.anio, sure: !last.aprox };
  }

  // ---------- grid ----------
  const ICON_CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';
  const ICON_BUBBLE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>';
  let observer;
  function render() {
    const withYear = items.filter(yearOf).length;
    $('progress').textContent = `${withYear} de ${items.length} fotos ya tienen año`;
    $('meterFill').style.width = `${Math.round(100 * withYear / items.length)}%`;
    const av = items.find(i => i.id === 'IMG_7141') || items[0];
    if (!$('avatar').src) imageUrl(av.code + 't').then(u => { $('avatar').src = u; });
    visible = items.filter(it => filter === 'all' || (filter === 'done') === !!yearOf(it));
    const grid = $('grid');
    grid.textContent = '';
    observer?.disconnect();
    observer = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        observer.unobserve(en.target);
        const img = en.target;
        imageUrl(img.dataset.code).then(u => { img.src = u; img.onload = () => img.classList.add('loaded'); });
      }
    }, { rootMargin: '400px' });

    visible.forEach((it, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tile';
      b.style.setProperty('--tilt', `${[-1.6, 1.1, -0.6, 1.5, -1.1, 0.7][it.n % 6]}deg`);
      const y = yearOf(it);
      const n = (answers[it.id] || []).length;
      b.setAttribute('aria-label', `Foto ${it.n}${y ? `, año ${y.year}` : ', sin año'}${n ? `, ${n} comentarios` : ''}`);
      b.innerHTML =
        `<span class="pic"><img alt="" data-code="${it.code}t">` +
        `<span class="num">${it.n}</span>` +
        (n ? `<span class="count">${ICON_BUBBLE}${n}</span>` : '') + `</span>` +
        (y ? `<span class="cap done">${y.sure ? '' : 'por ahí de '}${y.year}</span>`
           : `<span class="cap missing">¿de qué año?</span>`);
      b.addEventListener('click', () => openViewer(i));
      grid.appendChild(b);
      observer.observe(b.querySelector('img'));
    });
    $('empty').hidden = visible.length > 0;
  }
  document.querySelectorAll('.seg button').forEach(btn => btn.addEventListener('click', () => {
    filter = btn.dataset.filter;
    document.querySelectorAll('.seg button').forEach(x => x.setAttribute('aria-checked', String(x === btn)));
    render();
  }));

  // ---------- viewer ----------
  const viewer = $('viewer');
  function openViewer(i) {
    current = i;
    fillViewer();
    if (!viewer.open) viewer.showModal();
    $('vClose').focus();
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  async function fillViewer() {
    const it = visible[current];
    $('vTitle').textContent = `Foto ${it.n} de ${items.length}`;
    $('vPrev').disabled = current === 0;
    $('vNext').disabled = current === visible.length - 1;
    const img = $('vImg');
    img.removeAttribute('src');
    img.alt = `Foto ${it.n}`;
    imageUrl(it.code).then(u => { if (visible[current] === it) img.src = u; });
    // preload neighbours
    if (visible[current + 1]) imageUrl(visible[current + 1].code);

    const k = [];
    if (it.knownDate) k.push(`<div><dt>Fecha</dt><dd class="big sure">${esc(it.knownDate)}</dd></div>`);
    if (it.caption) k.push(`<div><dt>Mensaje en WhatsApp</dt><dd>“${esc(it.caption)}”</dd></div>`);
    if (it.note) k.push(`<div><dt>Nota</dt><dd>${esc(it.note)}</dd></div>`);
    k.push(`<div><dt>De dónde viene</dt><dd>${esc(it.origin)}</dd></div>`);
    if (!it.knownDate) k.unshift(`<div><dt>Fecha</dt><dd class="big">Todavía no sabemos</dd></div>`);
    $('vKnown').innerHTML = k.join('');

    const list = answers[it.id] || [];
    $('vContrib').innerHTML = list.length ? list.map(a => {
      const parts = [];
      if (a.anio || a.fecha) parts.push(`<p class="yr">${esc([a.aprox ? `Por ahí de ${a.anio}` : a.anio, a.fecha].filter(Boolean).join(' · '))}</p>`);
      if (a.descripcion) parts.push(`<p>${esc(a.descripcion)}</p>`);
      if (a.personas) parts.push(`<p><span class="lbl">Salen: </span>${esc(a.personas)}</p>`);
      if (a.lugar) parts.push(`<p><span class="lbl">Lugar: </span>${esc(a.lugar)}</p>`);
      return `<li><span class="who">${esc(a.nombre || 'Sin nombre')}${a.pending ? ' · pendiente de enviar' : ''}</span>${parts.join('')}</li>`;
    }).join('') : '<li><p class="muted">Nadie ha escrito nada todavía. ¡Sé la primera persona!</p></li>';

    // reset form
    for (const id of ['fAnio', 'fFecha', 'fDesc', 'fPersonas', 'fLugar']) $(id).value = '';
    $('fAprox').checked = false;
    $('fNombre').value = localStorage.getItem(LS.name) || '';
    $('fError').hidden = true;
    $('fOk').hidden = true;
    $('fSave').disabled = !ENDPOINT;
    $('viewer').querySelector('.v-body').scrollTop = 0;
    $('viewer').querySelector('.v-side').scrollTop = 0;
  }
  function move(d) {
    const n = current + d;
    if (n >= 0 && n < visible.length) { current = n; fillViewer(); }
  }
  $('vPrev').addEventListener('click', () => move(-1));
  $('vNext').addEventListener('click', () => move(1));
  $('vClose').addEventListener('click', () => viewer.close());
  viewer.addEventListener('close', () => { current = -1; render(); });
  viewer.addEventListener('keydown', (e) => {
    if (/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) return;
    if (e.key === 'ArrowLeft') move(-1);
    if (e.key === 'ArrowRight') move(1);
  });
  // swipe on the photo
  let sx = null;
  $('vImg').addEventListener('touchstart', e => { sx = e.touches[0].clientX; }, { passive: true });
  $('vImg').addEventListener('touchend', e => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx; sx = null;
    if (Math.abs(dx) > 50) move(dx < 0 ? 1 : -1);
  });

  $('vForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const it = visible[current];
    const entry = {
      foto: it.id,
      nombre: $('fNombre').value.trim(),
      anio: $('fAnio').value.trim(),
      aprox: $('fAprox').checked,
      fecha: $('fFecha').value.trim(),
      descripcion: $('fDesc').value.trim(),
      personas: $('fPersonas').value.trim(),
      lugar: $('fLugar').value.trim(),
    };
    const err = (m) => { $('fError').textContent = m; $('fError').hidden = false; };
    $('fError').hidden = true;
    if (!entry.anio && !entry.fecha && !entry.descripcion && !entry.personas && !entry.lugar) return err('Escribe al menos el año, la historia, quién sale o el lugar.');
    if (entry.anio && !/^(19|20)\d\d$/.test(entry.anio)) return err('Escribe el año con 4 números, por ejemplo 1975.');
    if (!entry.nombre) { $('fNombre').focus(); return err('Escribe tu nombre para saber quién lo escribió.'); }
    localStorage.setItem(LS.name, entry.nombre);

    $('fSave').disabled = true;
    $('fSave').textContent = 'Guardando…';
    try {
      await send(entry);
      (answers[it.id] ||= []).push(entry);
      $('fOk').textContent = '¡Gracias! Ya quedó guardado.';
    } catch {
      setQueue([...queue(), entry]);
      (answers[it.id] ||= []).push({ ...entry, pending: true });
      $('fOk').textContent = 'Sin conexión: lo guardamos en tu teléfono y se enviará la próxima vez que abras la página.';
    } finally {
      $('fSave').textContent = 'Guardar mi recuerdo 💛';
    }
    const ok = $('fOk').textContent;
    fillViewer();
    $('fOk').textContent = ok;
    $('fOk').hidden = false;
    $('vForm').scrollIntoView({ block: 'end' });
  });
})();
