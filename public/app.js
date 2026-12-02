// Swee frontend (vanilla JS, no build step).
// Alamak... frontend JavaScript. I really cannot one leh, every time touch DOM something break. Diam diam liao.
// Okay okay, I try only. Don't scold me ah.

const $ = (id) => document.getElementById(id);
// Wah, now must write show/hide helpers also. Open-code classList everywhere never complain, dedupe then I kena. Aiyo.
const show = (id) => $(id).classList.remove('hidden');
const hide = (id) => $(id).classList.add('hidden');
const isHidden = (id) => $(id).classList.contains('hidden');

const state = {
  me: null,
  tab: 'all',        // 'all' | 'mine'
  filterUser: null,  // username chosen from stories row
  photos: [],        // everything loaded for current tab
  viewing: -1,       // index in visiblePhotos()
  signup: false,
};

// ---------- API ----------
async function api(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...opts,
    headers: opts.body && !(opts.body instanceof FormData)
      ? { 'Content-Type': 'application/json', ...opts.headers } : opts.headers,
    body: opts.body && !(opts.body instanceof FormData) ? JSON.stringify(opts.body) : opts.body,
  });
  const data = await res.json().catch(() => ({}));
  return checkApi(res.status, data);
}

// One place for the 401 + error handling, shared by api() and the XHR upload.
// Aiyo, copy-paste twice then later fix one forget the other... must share lah, sian.
function checkApi(status, data) {
  if (status === 401 && state.me) { state.me = null; showAuth(); }
  if (status < 200 || status >= 300) {
    // Aiyo, need attach status leh, otherwise how to know is 404 or not. Siao liao.
    const err = new Error(data.error || 'Something went wrong.');
    err.status = status;
    throw err;
  }
  return data;
}

// ---------- Small helpers ----------
const COLORS = ['#ff4f6d', '#ff9f1c', '#2ec4b6', '#7b5cff', '#6c47ff', '#e84a9d', '#3bb273'];
const ALL_AVATAR_COLOR = '#2a1840'; // the "Everyone" star avatar. Was a loose colour literal sia, aiyo.
// Same as MAX_UPLOAD_BYTES in config.js. Cannot share with server leh, no build step, so copy lor. Sian.
// At least the "max 8 MB" message is built from this one, no more 3rd copy of the number. Aiyo, so much work for one number.
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const colorFor =(name) => COLORS[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];

function paintAvatar(el, name) {
  el.textContent = name[0];
  el.style.background = colorFor(name);
}

function timeAgo(sqlDate) {
  const t = new Date(sqlDate.replace(' ', 'T') + 'Z').getTime();
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

let toastTimer, toastTextTimer;
function toast(msg) {
  const t = $('toast');
  clearTimeout(toastTimer);
  clearTimeout(toastTextTimer);
  // Wah, screen reader only announce when text CHANGE leh. So clear first, then set the text a bit later,
  // otherwise same message twice got no announcement. Then clear again after fade so no stale text stay. Troublesome sia.
  t.textContent = '';
  t.classList.add('show');
  toastTextTimer = setTimeout(() => { t.textContent = msg; }, 60);
  toastTimer = setTimeout(() => {
    t.classList.remove('show');
    toastTextTimer = setTimeout(() => { t.textContent = ''; }, 300);
  }, 2200);
}

// ---------- Dialog focus management ----------
// Aiyo, focus trap and focus return... this one really not my thing leh, cannot one. But okay lor, I try, don't scold.
// Stack of open dialogs so each remembers who opened it and gives focus back on close.
const dialogs = [];
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea, select, [tabindex]:not([tabindex="-1"])';

function focusables(root) {
  return [...root.querySelectorAll(FOCUSABLE)].filter((el) => el.getClientRects().length);
}

function dialogOpened(root, initialFocus) {
  if (!dialogs.some((d) => d.root === root)) dialogs.push({ root, opener: document.activeElement });
  $('app').inert = true; // background not reachable while a modal is open
  $('auth').inert = true;
  const dlg = root.matches('[role=dialog]') ? root : root.querySelector('[role=dialog]');
  (initialFocus || focusables(dlg)[0] || dlg).focus();
}

// 'target' lets caller say where focus should go if the opener is not the right place anymore
function dialogClosed(root, target) {
  const i = dialogs.findIndex((d) => d.root === root);
  if (i < 0) return;
  const [{ opener }] = dialogs.splice(i, 1);
  if (!dialogs.length) { $('app').inert = false; $('auth').inert = false; }
  if (target && target.isConnected && target.getClientRects().length) target.focus();
  else if (opener && opener.isConnected && opener.getClientRects().length) opener.focus();
  else if (dialogs.length === 0 && $('open-upload').getClientRects().length) $('open-upload').focus();
}

// Keep Tab / Shift+Tab inside the top-most open dialog
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || !dialogs.length) return;
  const root = dialogs[dialogs.length - 1].root;
  const items = focusables(root);
  if (!items.length) { e.preventDefault(); return; }
  const first = items[0], last = items[items.length - 1];
  if (!root.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
  else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});

function openUpload() {
  // Reset sending state too, in case previous try left button/bar half-way. Sian, so many things to reset.
  $('upload-send').textContent = 'Send ➤';
  $('upload-send').disabled = false;
  $('upload-cancel').disabled = false;
  hide('upload-progress');
  resetUpload();
  show('upload-modal');
  dialogOpened($('upload-modal'), $('file'));
}

// Aiyo, closing the sheet also must kill the upload in flight, if not the snap
// still get posted after user thought already cancel. Why I always must think of this one... sian.
let uploadXhr = null;
function closeUpload() {
  if (uploadXhr) uploadXhr.abort(); // onabort handler resets the Send button
  hide('upload-modal');
  dialogClosed($('upload-modal'));
}

// ---------- Auth ----------
function showAuth() {
  hide('app');
  show('auth');
  closeViewer();
  closeUpload();
  closeAccount();
  $('username').focus(); // otherwise focus just disappear into <body> when screen switch. Aiyo
}

function setSignup(on) {
  state.signup = on;
  $('auth-submit').textContent = on ? 'Sign Up' : 'Log In';
  $('auth-toggle').textContent = on ? 'Already have an account? Log In' : 'New here? Sign Up';
  $('auth-sub').textContent = on ? 'Make an account and start snapping' : 'Log in to see what your friends snapped';
  $('password').autocomplete = on ? 'new-password' : 'current-password';
  $('auth-error').textContent = '';
}

$('auth-toggle').onclick = () => setSignup(!state.signup);

$('auth-form').onsubmit = async (e) => {
  e.preventDefault();
  $('auth-error').textContent = '';
  $('auth-submit').disabled = true;
  try {
    state.me = await api(state.signup ? '/api/signup' : '/api/login', {
      method: 'POST',
      body: { username: $('username').value, password: $('password').value },
    });
    $('password').value = '';
    await enterApp();
  } catch (err) {
    $('auth-error').textContent = err.message;
  } finally {
    $('auth-submit').disabled = false;
  }
};

$('logout').onclick = async () => {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  state.me = null;
  state.photos = [];
  showAuth();
};

// ---------- Account (delete account) ----------
function openAccount() {
  $('account-name').textContent = state.me.username;
  $('delete-password').value = '';
  $('account-error').textContent = '';
  show('account-modal');
  dialogOpened($('account-modal'), $('delete-password'));
}
// Aiyo, another modal to open and close. Why everything so troublesome one? I only want to sit diam diam leh.
function closeAccount() {
  hide('account-modal');
  dialogClosed($('account-modal'));
  $('delete-password').value = ''; // don't leave the typed password sitting in the page
  $('account-error').textContent = '';
}

$('me-avatar').onclick = openAccount;
$('me-avatar').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAccount(); } };
$('account-cancel').onclick = closeAccount;
$('account-modal').onclick = (e) => { if (e.target === $('account-modal')) closeAccount(); };

$('account-form').onsubmit = async (e) => {
  e.preventDefault();
  const password = $('delete-password').value;
  if (!password) { $('account-error').textContent = 'Enter your password to confirm.'; return; }
  if (!confirm('Delete your account and all your photos forever? Cannot undo one ah.')) return;
  $('account-delete').disabled = true;
  try {
    await api('/api/account', { method: 'DELETE', body: { password } });
    state.me = null;
    state.photos = [];
    $('delete-password').value = '';
    showAuth();
    toast('Your account was deleted');
  } catch (err) {
    $('account-error').textContent = err.message;
  } finally {
    $('account-delete').disabled = false;
  }
};

async function enterApp() {
  hide('auth');
  show('app');
  paintAvatar($('me-avatar'), state.me.username);
  state.tab = 'all';
  state.filterUser = null;
  syncTabs();
  await loadPhotos();
  $('title').focus(); // tabindex=-1 heading: screen reader hear "Snaps", Tab then continue from there
}

// ---------- Feed ----------
function visiblePhotos() {
  return state.filterUser ? state.photos.filter((p) => p.username === state.filterUser) : state.photos;
}

// Wah lan, previous tab photos stay there under new title, confirm confuse people one.
// So I clear the feed and show loading first. Why must I do this kind of thing, I only know how to eat kopi only.
function showFeedStatus(msg, retry) {
  $('feed').replaceChildren();
  $('stories').replaceChildren();
  const empty = $('empty');
  empty.classList.remove('hidden');
  empty.textContent = msg;
  if (retry) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'retry-btn';
    btn.className = 'btn btn-blue retry-btn';
    btn.textContent = 'Retry';
    btn.onclick = () => loadPhotos();
    empty.append(btn);
  }
}

let loadSeq = 0;
// clear = true when switching tab: drop the old photos so nothing stale is shown
async function loadPhotos({ clear = true } = {}) {
  const seq = ++loadSeq; // ignore responses that arrive after a newer request was sent
  if (clear) {
    state.photos = [];
    closeViewer();
    showFeedStatus('Loading snaps...');
  }
  $('feed').classList.add('loading');
  let photos;
  try {
    photos = await api(state.tab === 'mine' ? '/api/photos?mine=1' : '/api/photos');
  } catch (err) {
    // Fail already, can only show error + Retry button lor. Cannot blame me hor.
    if (state.me && seq === loadSeq) {
      $('feed').classList.remove('loading');
      if (clear) {
        state.photos = [];
        showFeedStatus(`Couldn't load snaps: ${err.message}`, true);
      } else {
        // Background refresh only, photos on screen still okay lah. Toast can already, don't wipe leh.
        toast(err.message);
      }
    }
    return;
  }
  if (seq !== loadSeq) return;
  $('feed').classList.remove('loading');
  // Aiyo, list shift when new photo come in, then viewer index point to wrong photo, Delete hit wrong one. Dangerous sia.
  // So remember which photo viewer is showing, then find it again after swap. Why I must think so much, I just a simple boy.
  const viewedId = state.viewing >= 0 ? visiblePhotos()[state.viewing]?.id : undefined;
  state.photos = photos;
  render();
  if (viewedId !== undefined) {
    state.viewing = visiblePhotos().findIndex((x) => x.id === viewedId);
    paintViewer(); // index -1 = photo gone, paintViewer will close the viewer
  }
}

// Photo kena delete somewhere else already (404), so remove ghost card from the list.
// Honestly I blur like sotong, but at least reload the list from server to be safe.
function dropMissingPhoto(id) {
  state.photos = state.photos.filter((x) => x.id !== id);
  if (state.filterUser && !visiblePhotos().length) state.filterUser = null;
  render();
  if (!visiblePhotos().length) closeViewer();
  else { state.viewing = Math.min(state.viewing, visiblePhotos().length - 1); paintViewer(); }
  loadPhotos({ clear: false });
}

function syncTabs() {
  document.querySelectorAll('.tab').forEach((b) => {
    const on = b.dataset.tab === state.tab;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  $('title').textContent = state.tab === 'mine' ? 'My Snaps' : 'Snaps';
}

document.querySelectorAll('.tab').forEach((b) => {
  b.onclick = () => {
    state.tab = b.dataset.tab;
    state.filterUser = null;
    syncTabs();
    loadPhotos();
  };
});

function render() {
  renderStories();
  const list = visiblePhotos();
  const feed = $('feed');
  feed.replaceChildren();

  list.forEach((p, i) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'card';
    card.dataset.id = p.id;
    card.setAttribute('aria-label', `Snap by ${p.mine ? 'you' : p.username}${p.caption ? `: ${p.caption}` : ''}, ${timeAgo(p.createdAt)}`);
    card.style.animationDelay = `${Math.min(i, 12) * 25}ms`;

    const img = document.createElement('img');
    img.src = p.url; img.loading = 'lazy'; img.alt = p.caption || `Snap by ${p.username}`;

    // spans not divs: a button may only hold phrasing content
    const meta = document.createElement('span');
    meta.className = 'meta';
    const who = document.createElement('b'); who.textContent = p.mine ? 'You' : p.username;
    const sub = document.createElement('span'); sub.textContent = p.caption || timeAgo(p.createdAt);
    meta.append(who, sub);

    card.append(img);
    if (p.mine && state.tab === 'all') {
      const badge = document.createElement('span'); badge.className = 'badge'; badge.textContent = 'YOURS';
      card.append(badge);
    }
    card.append(meta);
    card.onclick = () => openViewer(i);
    feed.append(card);
  });

  const empty = $('empty');
  empty.classList.toggle('hidden', list.length > 0);
  if (!list.length) {
    empty.textContent = state.tab === 'mine'
      ? 'You haven\'t posted anything yet. Tap the pink button to snap your first photo!'
      : 'No snaps yet. Be the first one — tap the pink button!';
  }
}

function renderStories() {
  const box = $('stories');
  box.replaceChildren();
  if (state.tab === 'mine') return;
  const names = [...new Set(state.photos.map((p) => p.username))];
  if (!names.length) return;

  const make = (label, name) => {
    const s = document.createElement('button');
    s.className = 'story';
    s.type = 'button';
    s.dataset.name = name || '';
    s.setAttribute('aria-label', label); // star glyph / initial letter should not be read out
    s.setAttribute('aria-pressed', String(state.filterUser === name));
    const ring = document.createElement('div');
    ring.className = 'ring' + (state.filterUser === name ? ' active' : '');
    const av = document.createElement('div'); av.className = 'avatar';
    if (name) paintAvatar(av, name); else { av.textContent = '★'; av.style.background = ALL_AVATAR_COLOR; }
    ring.append(av);
    const sm = document.createElement('small'); sm.textContent = label;
    s.append(ring, sm);
    s.onclick = () => {
      state.filterUser = state.filterUser === name ? null : name;
      render();
      // render() destroy the button we just clicked, so find the new one and give focus back. Why like that one...
      [...$('stories').children].find((b) => b.dataset.name === (name || ''))?.focus();
    };
    return s;
  };
  box.append(make('Everyone', null));
  names.forEach((n) => box.append(make(n === state.me.username ? 'You' : n, n)));
}

// ---------- Upload (Create) ----------
const fileInput = $('file');

function clearPreview() {
  hide('preview');
  $('preview').removeAttribute('src');
  show('drop-hint');
  $('drop').classList.remove('has');
}

// resetUpload was copy-pasting clearPreview inside. Walao, now call it lah.
function resetUpload() {
  $('upload-form').reset();
  clearPreview();
  $('upload-error').textContent = '';
}

$('open-upload').onclick = openUpload;
// Only the Cancel button aborts. Backdrop tap and Esc cannot abort one by accident leh,
// they just do nothing while sending. (Cancel is disabled once server is processing.)
$('upload-cancel').onclick = closeUpload;
$('upload-modal').onclick = (e) => { if (e.target === $('upload-modal') && !uploadXhr) closeUpload(); };

// fetch cannot report upload progress, so XHR lah. Walao, so old school, but cannot help it.
function sendPhoto(fd, onProgress, onSent) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    uploadXhr = xhr;
    xhr.open('POST', '/api/photos');
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    // All bytes reached the server, but it still must strip EXIF and save. Too late to cancel already.
    xhr.upload.onload = onSent;
    xhr.onload = () => {
      const status = xhr.status; // read first, abort() below (via showAuth) would reset it to 0
      const data = xhr.response || {};
      uploadXhr = null; // so showAuth -> closeUpload does not abort a finished request
      try { resolve(checkApi(status, data)); } catch (err) { reject(err); }
    };
    xhr.onerror = () => reject(new Error('Network problem, please try again.'));
    xhr.onabort = () => reject(Object.assign(new Error('Cancelled'), { aborted: true }));
    xhr.send(fd);
  });
}

fileInput.onchange = () => {
  const f = fileInput.files[0];
  $('upload-error').textContent = '';
  if (!f) return clearPreview(); // chooser cancelled: input is empty, so don't keep showing the old photo
  if (f.size > MAX_UPLOAD_BYTES) {
    $('upload-error').textContent = `Photo too big lah, max ${MAX_UPLOAD_BYTES / 1048576} MB.`;
    fileInput.value = '';
    return clearPreview();
  }
  const url = URL.createObjectURL(f);
  $('preview').src = url;
  $('preview').onload = () => URL.revokeObjectURL(url);
  show('preview');
  hide('drop-hint');
  $('drop').classList.add('has');
};

$('upload-form').onsubmit = async (e) => {
  e.preventDefault();
  if (!fileInput.files[0]) { $('upload-error').textContent = 'Choose a photo first.'; return; }
  const fd = new FormData();
  fd.append('caption', $('caption').value);
  fd.append('photo', fileInput.files[0]); // file last so multer sees caption already
  $('upload-send').disabled = true;
  $('upload-send').textContent = 'Sending… 0%';
  const bar = $('upload-progress');
  bar.value = 0;
  bar.classList.remove('hidden');
  try {
    await sendPhoto(fd, (f) => {
      const pct = Math.round(f * 100);
      bar.value = pct; // <progress> already is a progressbar for screen readers, no extra aria needed
      $('upload-send').textContent = `Sending… ${pct}%`;
    }, () => {
      bar.removeAttribute('value'); // indeterminate: server busy, nothing to measure
      $('upload-send').textContent = 'Processing…';
      $('upload-cancel').disabled = true;
    });
    closeUpload();
    toast('Snap sent! ✨');
    // Aiyo, why must I do this one... story filter still on, new snap got filtered out, user think upload failed lah.
    // Walao, clear the filter first can or not? Cannot tahan this kind of bug sia.
    state.filterUser = null;
    render(); // Aiyo, loadPhotos can fail one leh, so repaint now lah, don't let state and DOM kena out of sync sia.
    await loadPhotos({ clear: false }); // refresh only, don't blank feed lah
    // Aduh, new snap on top but feed scrolled down, user cannot see leh. Scroll up la, how many times must I say...
    $('feed').scrollTop = 0;
  } catch (err) {
    uploadXhr = null;
    // Cancelled on purpose: modal already closed, don't write errors into it
    if (!err.aborted) $('upload-error').textContent = err.message;
  } finally {
    $('upload-send').disabled = false;
    $('upload-send').textContent = 'Send ➤';
    $('upload-cancel').disabled = false;
    hide('upload-progress');
  }
};

// ---------- Viewer (Read / Update / Delete) ----------
function openViewer(i) {
  state.viewing = i;
  paintViewer();
  show('viewer');
  dialogOpened($('viewer'), $('viewer-close'));
}

// `visiblePhotos()[state.viewing]` was repeated 3 times. Aiyo, one helper lor.
const currentPhoto = () => visiblePhotos()[state.viewing];

function closeViewer() {
  // render() after edit/delete rebuild every card, so the old opener is dead already.
  // Remember which photo we were on, then focus the matching new card (or nearest one). Walao, so much work for one focus.
  const idx = state.viewing;
  const id = visiblePhotos()[idx]?.id;
  hide('viewer');
  hide('edit-form');
  state.viewing = -1;
  const cards = [...$('feed').querySelectorAll('.card')];
  const card = cards.find((c) => c.dataset.id === String(id)) || cards[Math.min(Math.max(idx, 0), cards.length - 1)];
  dialogClosed($('viewer'), card);
}

function paintViewer() {
  const list = visiblePhotos();
  const p = currentPhoto();
  if (!p) return closeViewer();
  const had = document.activeElement;
  $('viewer-img').src = p.url;
  $('viewer-img').alt = p.caption || `Snap by ${p.username}`;
  $('viewer-user').textContent = p.mine ? 'You' : p.username;
  $('viewer-time').textContent = timeAgo(p.createdAt);
  paintAvatar($('viewer-avatar'), p.username);
  $('viewer-caption').textContent = p.caption;
  $('owner-actions').classList.toggle('hidden', !p.mine);
  hide('edit-form');
  $('prev').classList.toggle('hidden', state.viewing <= 0);
  $('next').classList.toggle('hidden', state.viewing >= list.length - 1);
  // a button we were focused on may have just been hidden (prev/next/edit form), so don't let focus fall to <body>
  if (!had || had === document.body || !had.getClientRects().length) {
    // prev/next hidden at the ends: go to the other arrow, not Edit (else next Enter open the editor by accident)
    const other = had === $('prev') ? $('next') : had === $('next') ? $('prev') : null;
    let to = $('viewer-close');
    if (other) { if (other.getClientRects().length) to = other; }
    else if (!isHidden('owner-actions')) to = $('edit-btn');
    to.focus();
  }
}

const step = (d) => {
  const n = state.viewing + d;
  if (n >= 0 && n < visiblePhotos().length) { state.viewing = n; paintViewer(); }
};
$('prev').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('viewer-close').onclick = closeViewer;

// Two Escape keydown listeners merged into one lah. Wah, same behaviour, cannot change anything, so stress.
document.addEventListener('keydown', (e) => {
  // Esc closes the sheets, even while typing in their inputs
  if (e.key === 'Escape') {
    if (!isHidden('account-modal')) closeAccount();
    if (!isHidden('upload-modal') && !uploadXhr) closeUpload();
  }

  if (isHidden('viewer')) return;
  if (e.target.tagName === 'INPUT') return;
  if (e.key === 'Escape') closeViewer();
  if (e.key === 'ArrowLeft') step(-1);
  if (e.key === 'ArrowRight') step(1);
});

// Tap sides of the photo to move, just like stories
$('viewer-img').onclick = (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  step(e.clientX - r.left < r.width / 2 ? -1 : 1);
};

$('edit-btn').onclick = () => {
  const p = currentPhoto();
  $('edit-input').value = p.caption;
  show('edit-form');
  hide('owner-actions');
  $('edit-input').focus();
};

// Esc in the caption box: cancel the edit only, don't close the whole viewer. Siao, one key two meanings.
$('edit-input').onkeydown = (e) => {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  hide('edit-form');
  show('owner-actions');
  $('edit-btn').focus();
};

$('edit-form').onsubmit = async (e) => {
  e.preventDefault();
  const p = currentPhoto();
  try {
    const updated = await api(`/api/photos/${p.id}`, { method: 'PATCH', body: { caption: $('edit-input').value } });
    p.caption = updated.caption;
    paintViewer();
    render();
    toast('Caption updated');
  } catch (err) {
    if (err.status === 404) { dropMissingPhoto(p.id); toast('This snap was already deleted'); }
    else toast(err.message);
  }
};

$('delete-btn').onclick = async () => {
  const p = currentPhoto();
  if (!confirm('Delete this snap? Cannot undo one ah.')) return;
  try {
    await api(`/api/photos/${p.id}`, { method: 'DELETE' });
    state.photos = state.photos.filter((x) => x.id !== p.id);
    const left = visiblePhotos().length;
    if (state.filterUser && !left) state.filterUser = null;
    render();
    if (!visiblePhotos().length) closeViewer();
    else { state.viewing = Math.min(state.viewing, visiblePhotos().length - 1); paintViewer(); }
    toast('Snap deleted');
  } catch (err) {
    // Already deleted elsewhere = same result what, just clean up the UI lah
    if (err.status === 404) { dropMissingPhoto(p.id); toast('This snap was already deleted'); }
    else toast(err.message);
  }
};

// ---------- Boot ----------
(async function init() {
  try {
    state.me = await api('/api/me');
    await enterApp();
  } catch {
    showAuth();
  }
})();
