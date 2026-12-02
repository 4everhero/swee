// Swee frontend (vanilla JS, no build step).
// Alamak... frontend JavaScript. I really cannot one leh, every time touch DOM something break. Diam diam liao.
// Okay okay, I try only. Don't scold me ah.

const $ = (id) => document.getElementById(id);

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
  if (res.status === 401 && state.me) { state.me = null; showAuth(); }
  if (!res.ok) {
    // Aiyo, need attach status leh, otherwise how to know is 404 or not. Siao liao.
    const err = new Error(data.error || 'Something went wrong.');
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- Small helpers ----------
const COLORS = ['#ff4f6d', '#ff9f1c', '#2ec4b6', '#7b5cff', '#6c47ff', '#e84a9d', '#3bb273'];
const colorFor = (name) => COLORS[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];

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

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

// ---------- Auth ----------
function showAuth() {
  $('app').classList.add('hidden');
  $('auth').classList.remove('hidden');
  closeViewer();
  $('upload-modal').classList.add('hidden');
  closeAccount();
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
  $('account-modal').classList.remove('hidden');
  $('delete-password').focus();
}
// Aiyo, another modal to open and close. Why everything so troublesome one? I only want to sit diam diam leh.
function closeAccount() {
  $('account-modal').classList.add('hidden');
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
  $('auth').classList.add('hidden');
  $('app').classList.remove('hidden');
  paintAvatar($('me-avatar'), state.me.username);
  state.tab = 'all';
  state.filterUser = null;
  syncTabs();
  await loadPhotos();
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
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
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
    const card = document.createElement('div');
    card.className = 'card';
    card.style.animationDelay = `${Math.min(i, 12) * 25}ms`;

    const img = document.createElement('img');
    img.src = p.url; img.loading = 'lazy'; img.alt = p.caption || `Snap by ${p.username}`;

    const meta = document.createElement('div');
    meta.className = 'meta';
    const who = document.createElement('b'); who.textContent = p.mine ? 'You' : p.username;
    const sub = document.createElement('span'); sub.textContent = p.caption || timeAgo(p.createdAt);
    meta.append(who, sub);

    card.append(img);
    if (p.mine && state.tab === 'all') {
      const badge = document.createElement('div'); badge.className = 'badge'; badge.textContent = 'YOURS';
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
    const ring = document.createElement('div');
    ring.className = 'ring' + (state.filterUser === name ? ' active' : '');
    const av = document.createElement('div'); av.className = 'avatar';
    if (name) paintAvatar(av, name); else { av.textContent = '★'; av.style.background = '#2a1840'; }
    ring.append(av);
    const sm = document.createElement('small'); sm.textContent = label;
    s.append(ring, sm);
    s.onclick = () => { state.filterUser = state.filterUser === name ? null : name; render(); };
    return s;
  };
  box.append(make('Everyone', null));
  names.forEach((n) => box.append(make(n === state.me.username ? 'You' : n, n)));
}

// ---------- Upload (Create) ----------
const fileInput = $('file');

function resetUpload() {
  $('upload-form').reset();
  $('preview').classList.add('hidden');
  $('preview').removeAttribute('src');
  $('drop-hint').classList.remove('hidden');
  $('drop').classList.remove('has');
  $('upload-error').textContent = '';
}

$('open-upload').onclick = () => { resetUpload(); $('upload-modal').classList.remove('hidden'); };
$('upload-cancel').onclick = () => $('upload-modal').classList.add('hidden');
$('upload-modal').onclick = (e) => { if (e.target === $('upload-modal')) $('upload-modal').classList.add('hidden'); };

function clearPreview() {
  $('preview').classList.add('hidden');
  $('preview').removeAttribute('src');
  $('drop-hint').classList.remove('hidden');
  $('drop').classList.remove('has');
}

fileInput.onchange = () => {
  const f = fileInput.files[0];
  $('upload-error').textContent = '';
  if (!f) return clearPreview(); // chooser cancelled: input is empty, so don't keep showing the old photo
  if (f.size > 8 * 1024 * 1024) {
    $('upload-error').textContent = 'Photo too big lah, max 8 MB.';
    fileInput.value = '';
    return clearPreview();
  }
  const url = URL.createObjectURL(f);
  $('preview').src = url;
  $('preview').onload = () => URL.revokeObjectURL(url);
  $('preview').classList.remove('hidden');
  $('drop-hint').classList.add('hidden');
  $('drop').classList.add('has');
};

$('upload-form').onsubmit = async (e) => {
  e.preventDefault();
  if (!fileInput.files[0]) { $('upload-error').textContent = 'Choose a photo first.'; return; }
  const fd = new FormData();
  fd.append('caption', $('caption').value);
  fd.append('photo', fileInput.files[0]); // file last so multer sees caption already
  $('upload-send').disabled = true;
  try {
    await api('/api/photos', { method: 'POST', body: fd });
    $('upload-modal').classList.add('hidden');
    toast('Snap sent! ✨');
    // Aiyo, why must I do this one... story filter still on, new snap got filtered out, user think upload failed lah.
    // Walao, clear the filter first can or not? Cannot tahan this kind of bug sia.
    state.filterUser = null;
    render(); // Aiyo, loadPhotos can fail one leh, so repaint now lah, don't let state and DOM kena out of sync sia.
    await loadPhotos({ clear: false }); // refresh only, don't blank feed lah
    // Aduh, new snap on top but feed scrolled down, user cannot see leh. Scroll up la, how many times must I say...
    $('feed').scrollTop = 0;
  } catch (err) {
    $('upload-error').textContent = err.message;
  } finally {
    $('upload-send').disabled = false;
  }
};

// ---------- Viewer (Read / Update / Delete) ----------
function openViewer(i) {
  state.viewing = i;
  paintViewer();
  $('viewer').classList.remove('hidden');
}

function closeViewer() {
  $('viewer').classList.add('hidden');
  $('edit-form').classList.add('hidden');
  state.viewing = -1;
}

function paintViewer() {
  const list = visiblePhotos();
  const p = list[state.viewing];
  if (!p) return closeViewer();
  $('viewer-img').src = p.url;
  $('viewer-user').textContent = p.mine ? 'You' : p.username;
  $('viewer-time').textContent = timeAgo(p.createdAt);
  paintAvatar($('viewer-avatar'), p.username);
  $('viewer-caption').textContent = p.caption;
  $('owner-actions').classList.toggle('hidden', !p.mine);
  $('edit-form').classList.add('hidden');
  $('prev').classList.toggle('hidden', state.viewing <= 0);
  $('next').classList.toggle('hidden', state.viewing >= list.length - 1);
}

const step = (d) => {
  const n = state.viewing + d;
  if (n >= 0 && n < visiblePhotos().length) { state.viewing = n; paintViewer(); }
};
$('prev').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('viewer-close').onclick = closeViewer;

// Esc closes the sheets, even while typing in their inputs
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('account-modal').classList.contains('hidden')) closeAccount();
  if (!$('upload-modal').classList.contains('hidden')) $('upload-modal').classList.add('hidden');
});

document.addEventListener('keydown', (e) => {
  if ($('viewer').classList.contains('hidden')) return;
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
  const p = visiblePhotos()[state.viewing];
  $('edit-input').value = p.caption;
  $('edit-form').classList.remove('hidden');
  $('owner-actions').classList.add('hidden');
  $('edit-input').focus();
};

$('edit-form').onsubmit = async (e) => {
  e.preventDefault();
  const p = visiblePhotos()[state.viewing];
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
  const p = visiblePhotos()[state.viewing];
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
