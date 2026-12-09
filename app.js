(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const ENDPOINT = window.RULIS_ENDPOINT || '';
  const LS = { pw: 'rulis.pw', name: 'rulis.name', queue: 'rulis.queue' };

  let key = null;           // AES key derived from the password
  let password = '';
  let base = [];            // photos from the encrypted manifest
  let uploads = [];         // photos the family uploaded (from the sheet)
  let removed = new Map();  // photo id -> {nombre, t}
  let answers = {};         // photo id -> [answers]
  let filter = 'all';       // all | missing | done | removed
  let visible = [];
  let current = -1;
  const urlCache = new Map();

  // ---------- crypto + images ----------
  async function deriveKey(pw) {
    const meta = await (await fetch('d/k.json', { cache: 'no-cache' })).json();
    const salt = Uint8Array.from(atob(meta.salt), c => c.charCodeAt(0));
    const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: meta.iter, hash: 'SHA-256' },
      raw, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  }
  async function decrypt(path) {
    const buf = new Uint8Array(await (await fetch(path)).arrayBuffer());
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12));
  }
  function b64ToBlob(b64) {
    const bin = atob(b64); const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new Blob([u], { type: 'image/jpeg' });
  }
  // size: 't' thumbnail or 'f' full
  function imageUrl(it, size) {
    const k = it.id + size;
    if (!urlCache.has(k)) {
      const p = it.code
        ? decrypt(`d/${it.code}${size === 't' ? 't' : ''}.bin`).then(b => URL.createObjectURL(new Blob([b], { type: 'image/jpeg' })))
        : fetch(`${ENDPOINT}?p=${encodeURIComponent(password)}&img=${encodeURIComponent(it.id)}&s=${size}`)
            .then(r => r.json()).then(d => { if (!d.ok) throw new Error(d.error); return URL.createObjectURL(b64ToBlob(d.data)); });
      p.catch(() => urlCache.delete(k));
      urlCache.set(k, p);
    }
    return urlCache.get(k);
  }

  // ---------- gate ----------
  async function unlock(pw) {
    key = await deriveKey(pw);
    const manifest = JSON.parse(new TextDecoder().decode(await decrypt('d/m.bin'))); // throws on wrong password
    password = pw;
    base = manifest.items;
    localStorage.setItem(LS.pw, pw);
    $('gate').hidden = true;
    $('app').hidden = false;
    render();
    loadRemote();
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
  const savedPw = localStorage.getItem(LS.pw);
  if (savedPw) unlock(savedPw).catch(() => localStorage.removeItem(LS.pw));

  // ---------- remote data ----------
  const fmtDate = (t) => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleDateString('es-MX', { day: 'numeric', month: 'long' }); };
  async function loadRemote() {
    if (!ENDPOINT) { showNotice('Todavía no se pueden guardar respuestas ni subir fotos. Vuelve a intentarlo más tarde.'); return; }
    try {
      const data = await (await fetch(`${ENDPOINT}?p=${encodeURIComponent(password)}`)).json();
      if (!data.ok) throw new Error(data.error);
      answers = {};
      for (const r of data.rows) (answers[r.foto] ||= []).push(r);
      for (const q of queue()) (answers[q.foto] ||= []).push({ ...q, pending: true });
      uploads = (data.uploads || []).map((u, i) => ({
        id: u.id, n: base.length + i + 1, code: null, uploaded: true,
        origin: `Subida por ${u.nombre || 'alguien de la familia'}${fmtDate(u.t) ? ' el ' + fmtDate(u.t) : ''}`,
        knownYear: null, knownDate: '', caption: '', note: '',
      }));
      removed = new Map((data.removed || []).map(r => [r.id, r]));
      $('offline').hidden = true;
      render();
      if (current >= 0) fillViewer();
    } catch {
      showNotice('No pudimos cargar lo que ha escrito la familia. Revisa tu conexión y recarga la página.');
    }
  }
  function showNotice(msg) { $('offline').textContent = msg; $('offline').hidden = false; }
  async function post(body) {
    const res = await fetch(ENDPOINT, { method: 'POST', body: JSON.stringify({ ...body, p: password }) });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'error');
    return data;
  }
  function queue() { try { return JSON.parse(localStorage.getItem(LS.queue)) || []; } catch { return []; } }
  function setQueue(q) { localStorage.setItem(LS.queue, JSON.stringify(q)); }
  async function flushQueue() {
    if (!ENDPOINT) return;
    let q = queue();
    for (const entry of [...q]) {
      try { await post({ ...entry, action: 'answer' }); q = q.filter(x => x !== entry); setQueue(q); } catch { break; }
    }
  }

  // ---------- names ----------
  const getName = () => localStorage.getItem(LS.name) || '';
  const setName = (n) => { localStorage.setItem(LS.name, n); document.querySelectorAll('.nameInput').forEach(i => { if (!i.value) i.value = n; }); };

  // ---------- derived ----------
  const all = () => [...base, ...uploads];
  function yearOf(it) {
    if (it.knownYear) return { year: it.knownYear, sure: true };
    const list = (answers[it.id] || []).filter(a => a.anio);
    if (!list.length) return null;
    const last = list[list.length - 1];
    return { year: last.anio, sure: !last.aprox };
  }

  // ---------- grid ----------
  const ICON_BUBBLE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>';
  let observer;
  function render() {
    const active = all().filter(it => !removed.has(it.id));
    const withYear = active.filter(yearOf).length;
    $('progress').textContent = `${withYear} de ${active.length} fotos ya tienen año`;
    $('meterFill').style.width = active.length ? `${Math.round(100 * withYear / active.length)}%` : '0';

    visible = filter === 'removed'
      ? all().filter(it => removed.has(it.id))
      : active.filter(it => filter === 'all' || (filter === 'done') === !!yearOf(it));

    $('removedHead').hidden = filter !== 'removed';
    document.querySelector('.seg').hidden = filter === 'removed';
    const nRemoved = removed.size;
    $('showRemoved').hidden = filter === 'removed' || nRemoved === 0;
    $('showRemoved').textContent = `Ver fotos quitadas (${nRemoved})`;

    const grid = $('grid');
    grid.textContent = '';
    observer?.disconnect();
    observer = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        observer.unobserve(en.target);
        const img = en.target;
        const it = all().find(x => x.id === img.dataset.id);
        if (it) imageUrl(it, 't').then(u => { img.onload = () => img.classList.add('loaded'); img.src = u; }).catch(() => {});
      }
    }, { rootMargin: '500px' });

    visible.forEach((it, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tile';
      const y = yearOf(it);
      const n = (answers[it.id] || []).length;
      b.setAttribute('aria-label', `Foto ${it.n}${y ? `, año ${y.year}` : ', sin año'}${n ? `, ${n} comentarios` : ''}`);
      b.innerHTML =
        `<img alt="" data-id="${it.id}">` +
        (it.uploaded ? '<span class="new">Nueva</span>' : '') +
        (n ? `<span class="count">${ICON_BUBBLE}${n}</span>` : '') +
        (y ? `<span class="chip done"><i></i>${y.sure ? '' : '≈ '}${y.year}</span>`
           : `<span class="chip"><i></i>Sin año</span>`);
      b.addEventListener('click', () => openViewer(i));
      grid.appendChild(b);
      observer.observe(b.querySelector('img'));
    });

    const empty = $('empty');
    empty.hidden = visible.length > 0;
    empty.textContent = filter === 'missing' ? '¡Todas las fotos ya tienen año! 🎉'
      : filter === 'done' ? 'Todavía ninguna foto tiene año. Elige “Sin año” para empezar.'
      : filter === 'removed' ? 'No hay fotos quitadas.' : 'Todavía no hay fotos.';
  }
  function setFilter(f) {
    filter = f;
    document.querySelectorAll('.seg button').forEach(x => x.setAttribute('aria-checked', String(x.dataset.filter === f)));
    render();
    window.scrollTo({ top: 0 });
  }
  document.querySelectorAll('.seg button').forEach(btn => btn.addEventListener('click', () => setFilter(btn.dataset.filter)));
  $('showRemoved').addEventListener('click', () => setFilter('removed'));
  $('backAll').addEventListener('click', () => setFilter('all'));

  // ---------- viewer ----------
  const viewer = $('viewer');
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function openViewer(i) {
    current = i;
    fillViewer();
    if (!viewer.open) viewer.showModal();
    $('vClose').focus();
  }
  function fillViewer() {
    const it = visible[current];
    if (!it) { viewer.close(); return; }
    const isRemoved = removed.has(it.id);
    $('vTitle').textContent = `Foto ${it.n}`;
    $('vPrev').disabled = current === 0;
    $('vNext').disabled = current === visible.length - 1;
    const img = $('vImg');
    img.removeAttribute('src');
    img.alt = `Foto ${it.n}`;
    imageUrl(it, 'f').then(u => { if (visible[current] === it) img.src = u; }).catch(() => {});
    if (visible[current + 1]) imageUrl(visible[current + 1], 'f').catch(() => {});

    const r = removed.get(it.id);
    $('vRemovedNote').hidden = !isRemoved;
    if (isRemoved) $('vRemovedNote').textContent = `${r?.nombre || 'Alguien'} quitó esta foto${fmtDate(r?.t) ? ' el ' + fmtDate(r.t) : ''}. No saldrá en el video a menos que la recuperes.`;

    const k = [];
    k.push(it.knownDate
      ? `<div><dt>Fecha</dt><dd class="big sure">${esc(it.knownDate)}</dd></div>`
      : `<div><dt>Fecha</dt><dd class="big">Todavía no sabemos</dd></div>`);
    if (it.caption) k.push(`<div><dt>Mensaje en WhatsApp</dt><dd>“${esc(it.caption)}”</dd></div>`);
    if (it.note) k.push(`<div><dt>Nota</dt><dd>${esc(it.note)}</dd></div>`);
    k.push(`<div><dt>De dónde viene</dt><dd>${esc(it.origin)}</dd></div>`);
    $('vKnown').innerHTML = k.join('');

    const list = answers[it.id] || [];
    $('vContrib').innerHTML = list.length ? list.map(a => {
      const parts = [];
      if (a.anio || a.fecha) parts.push(`<p class="yr">${esc([a.anio ? (a.aprox ? `Por ahí de ${a.anio}` : a.anio) : '', a.fecha].filter(Boolean).join(' · '))}</p>`);
      if (a.descripcion) parts.push(`<p>${esc(a.descripcion)}</p>`);
      if (a.personas) parts.push(`<p><span class="lbl">Salen: </span>${esc(a.personas)}</p>`);
      if (a.lugar) parts.push(`<p><span class="lbl">Lugar: </span>${esc(a.lugar)}</p>`);
      return `<li><span class="who">${esc(a.nombre || 'Sin nombre')}${a.pending ? ' · pendiente de enviar' : ''}</span>${parts.join('')}</li>`;
    }).join('') : '<li><p class="muted">Nadie ha escrito nada todavía. ¡Sé la primera persona!</p></li>';

    for (const id of ['fAnio', 'fFecha', 'fDesc', 'fPersonas', 'fLugar']) $(id).value = '';
    $('fAprox').checked = false;
    $('fNombre').value = getName();
    $('fError').hidden = true;
    $('fOk').hidden = true;
    $('fSave').disabled = !ENDPOINT;
    $('vForm').hidden = isRemoved;
    $('vRemove').hidden = isRemoved || !ENDPOINT;
    $('vRestore').hidden = !isRemoved;
    viewer.querySelector('.v-body').scrollTop = 0;
    viewer.querySelector('.v-side').scrollTop = 0;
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
    if (/INPUT|TEXTAREA/.test(document.activeElement?.tagName) || $('confirm').open) return;
    if (e.key === 'ArrowLeft') move(-1);
    if (e.key === 'ArrowRight') move(1);
  });
  let sx = null;
  $('vImg').addEventListener('touchstart', e => { sx = e.touches[0].clientX; }, { passive: true });
  $('vImg').addEventListener('touchend', e => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx; sx = null;
    if (Math.abs(dx) > 50) move(dx < 0 ? 1 : -1);
  });

  // save an answer
  $('vForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const it = visible[current];
    const entry = {
      foto: it.id, nombre: $('fNombre').value.trim(), anio: $('fAnio').value.trim(), aprox: $('fAprox').checked,
      fecha: $('fFecha').value.trim(), descripcion: $('fDesc').value.trim(), personas: $('fPersonas').value.trim(), lugar: $('fLugar').value.trim(),
    };
    const err = (m) => { $('fError').textContent = m; $('fError').hidden = false; };
    $('fError').hidden = true;
    if (!entry.anio && !entry.fecha && !entry.descripcion && !entry.personas && !entry.lugar) return err('Escribe al menos el año, la historia, quién sale o el lugar.');
    if (entry.anio && !/^(19|20)\d\d$/.test(entry.anio)) return err('Escribe el año con 4 números, por ejemplo 1975.');
    if (!entry.nombre) { $('fNombre').focus(); return err('Escribe tu nombre para saber quién lo escribió.'); }
    setName(entry.nombre);

    $('fSave').disabled = true;
    $('fSave').textContent = 'Guardando…';
    let msg;
    try {
      await post({ ...entry, action: 'answer' });
      (answers[it.id] ||= []).push(entry);
      msg = '¡Gracias! Ya quedó guardado.';
    } catch {
      setQueue([...queue(), entry]);
      (answers[it.id] ||= []).push({ ...entry, pending: true });
      msg = 'Sin conexión: lo guardamos en tu teléfono y se enviará la próxima vez que abras la página.';
    } finally { $('fSave').textContent = 'Guardar'; }
    fillViewer();
    $('fOk').textContent = msg;
    $('fOk').hidden = false;
    $('fOk').scrollIntoView({ block: 'nearest' });
  });

  // ---------- remove / restore ----------
  const confirmDlg = $('confirm');
  $('vRemove').addEventListener('click', () => {
    const it = visible[current];
    $('cImg').removeAttribute('src');
    imageUrl(it, 't').then(u => { $('cImg').src = u; }).catch(() => {});
    $('cNombre').value = getName();
    $('cError').hidden = true;
    $('cOk').disabled = false;
    $('cOk').textContent = 'Sí, quitarla';
    confirmDlg.showModal();
    $('cCancel').focus();
  });
  $('cCancel').addEventListener('click', () => confirmDlg.close());
  $('cForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const it = visible[current];
    const nombre = $('cNombre').value.trim();
    if (!nombre) { $('cError').textContent = 'Escribe tu nombre para saber quién la quitó.'; $('cError').hidden = false; $('cNombre').focus(); return; }
    setName(nombre);
    $('cOk').disabled = true;
    $('cOk').textContent = 'Quitando…';
    try {
      await post({ action: 'quitar', foto: it.id, nombre });
      removed.set(it.id, { id: it.id, nombre, t: new Date().toISOString() });
      confirmDlg.close();
      viewer.close();
    } catch {
      $('cError').textContent = 'No se pudo quitar. Revisa tu conexión e inténtalo otra vez.';
      $('cError').hidden = false;
      $('cOk').disabled = false;
      $('cOk').textContent = 'Sí, quitarla';
    }
  });
  $('vRestore').addEventListener('click', async () => {
    const it = visible[current];
    const btn = $('vRestore');
    btn.disabled = true; btn.textContent = 'Recuperando…';
    try {
      await post({ action: 'recuperar', foto: it.id, nombre: getName() });
      removed.delete(it.id);
      viewer.close();
      if (removed.size === 0) setFilter('all');
    } catch {
      $('vRemovedNote').textContent = 'No se pudo recuperar. Revisa tu conexión e inténtalo otra vez.';
    } finally { btn.disabled = false; btn.textContent = 'Recuperar esta foto'; }
  });

  // ---------- upload ----------
  const uploader = $('uploader');
  let files = [];
  $('addBtn').addEventListener('click', () => {
    if (!ENDPOINT) { showNotice('Todavía no se pueden subir fotos. Vuelve a intentarlo más tarde.'); return; }
    files = [];
    $('uForm').reset();
    $('uPreview').textContent = '';
    $('uNombre').value = getName();
    $('uError').hidden = true;
    $('uProgress').hidden = true;
    $('uSubmit').disabled = true;
    $('uSubmit').textContent = 'Subir fotos';
    uploader.showModal();
  });
  $('uCancel').addEventListener('click', () => uploader.close());
  $('uFiles').addEventListener('change', () => {
    files = [...$('uFiles').files].filter(f => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name));
    $('uPreview').textContent = '';
    for (const f of files.slice(0, 12)) {
      const im = document.createElement('img');
      im.alt = '';
      im.src = URL.createObjectURL(f);
      $('uPreview').appendChild(im);
    }
    $('uSubmit').disabled = files.length === 0;
    $('uSubmit').textContent = files.length > 1 ? `Subir ${files.length} fotos` : 'Subir foto';
  });

  async function toJpegBase64(file, maxSide, quality) {
    let src;
    try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch {
      src = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = URL.createObjectURL(file); });
    }
    const w = src.width, h = src.height, s = Math.min(1, maxSide / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.round(w * s); c.height = Math.round(h * s);
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', quality));
    const dataUrl = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
    return dataUrl.split(',')[1];
  }

  $('uForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nombre = $('uNombre').value.trim();
    const anio = $('uAnio').value.trim();
    const err = (m) => { $('uError').textContent = m; $('uError').hidden = false; };
    $('uError').hidden = true;
    if (!files.length) return err('Elige al menos una foto.');
    if (!nombre) { $('uNombre').focus(); return err('Escribe tu nombre para saber quién subió las fotos.'); }
    if (anio && !/^(19|20)\d\d$/.test(anio)) return err('Escribe el año con 4 números, por ejemplo 1980.');
    setName(nombre);

    $('uSubmit').disabled = true;
    $('uCancel').disabled = true;
    const failed = [];
    for (let i = 0; i < files.length; i++) {
      $('uProgress').hidden = false;
      $('uProgress').textContent = `Subiendo ${i + 1} de ${files.length}…`;
      try {
        const full = await toJpegBase64(files[i], 1600, 0.85);
        const thumb = await toJpegBase64(files[i], 480, 0.75);
        await post({ action: 'upload', nombre, anio, aprox: $('uAprox').checked, descripcion: $('uDesc').value.trim(), full, thumb });
      } catch { failed.push(files[i].name); }
    }
    $('uCancel').disabled = false;
    await loadRemote();
    if (failed.length) {
      $('uProgress').hidden = true;
      $('uSubmit').disabled = false;
      err(`No se pudieron subir ${failed.length} de ${files.length} fotos (${failed.slice(0, 3).join(', ')}). Revisa tu conexión o prueba con otra foto.`);
      return;
    }
    uploader.close();
    setFilter('all');
    window.scrollTo({ top: document.body.scrollHeight });
  });
})();
