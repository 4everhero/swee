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
  if (res.status === 401 && state.me) { state.me = null; showAuth(); }
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

// ---------- Small helpers ----------
const COLORS = ['#ff4f6d', '#ff9f1c', '#2ec4b6', '#7b5cff', '#6c47ff', '#e84a9d', '#3bb273'];
const ALL_AVATAR_COLOR = '#2a1840'; // the "Everyone" star avatar. Was a loose colour literal sia, aiyo.
// Same as MAX_UPLOAD_BYTES in config.js. Cannot share with server leh, no build step, so copy lor. Sian.
// At least the "max 8 MB" message is built from this one, no more 3rd copy of the number. Aiyo, so much work for one number.
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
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
  hide('app');
  show('auth');
  closeViewer();
  hide('upload-modal');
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
  show('account-modal');
  $('delete-password').focus();
}
// Aiyo, another modal to open and close. Why everything so troublesome one? I only want to sit diam diam leh.
function closeAccount() {
  hide('account-modal');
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
}

// ---------- Feed ----------
function visiblePhotos() {
  return state.filterUser ? state.photos.filter((p) => p.username === state.filterUser) : state.photos;
}

let loadSeq = 0;
async function loadPhotos() {
  const seq = ++loadSeq; // ignore responses that arrive after a newer request was sent
  let photos;
  try {
    photos = await api(state.tab === 'mine' ? '/api/photos?mine=1' : '/api/photos');
  } catch (err) {
    if (state.me && seq === loadSeq) toast(err.message);
    return;
  }
  if (seq !== loadSeq) return;
  state.photos = photos;
  render();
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
    if (name) paintAvatar(av, name); else { av.textContent = '★'; av.style.background = ALL_AVATAR_COLOR; }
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

$('open-upload').onclick = () => { resetUpload(); show('upload-modal'); };
$('upload-cancel').onclick = () => hide('upload-modal');
$('upload-modal').onclick = (e) => { if (e.target === $('upload-modal')) hide('upload-modal'); };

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
  try {
    await api('/api/photos', { method: 'POST', body: fd });
    hide('upload-modal');
    toast('Snap sent! ✨');
    await loadPhotos();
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
  show('viewer');
}

function closeViewer() {
  hide('viewer');
  hide('edit-form');
  state.viewing = -1;
}

// `visiblePhotos()[state.viewing]` was repeated 4 times. Aiyo, one helper lor.
const currentPhoto = () => visiblePhotos()[state.viewing];

function paintViewer() {
  const list = visiblePhotos();
  const p = currentPhoto();
  if (!p) return closeViewer();
  $('viewer-img').src = p.url;
  $('viewer-user').textContent = p.mine ? 'You' : p.username;
  $('viewer-time').textContent = timeAgo(p.createdAt);
  paintAvatar($('viewer-avatar'), p.username);
  $('viewer-caption').textContent = p.caption;
  $('owner-actions').classList.toggle('hidden', !p.mine);
  hide('edit-form');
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

// Two keydown listeners merged into one lah. Wah, same behaviour, cannot change anything, so stress.
document.addEventListener('keydown', (e) => {
  // Esc closes the sheets, even while typing in their inputs
  if (e.key === 'Escape') {
    if (!isHidden('account-modal')) closeAccount();
    if (!isHidden('upload-modal')) hide('upload-modal');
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

$('edit-form').onsubmit = async (e) => {
  e.preventDefault();
  const p = currentPhoto();
  try {
    const updated = await api(`/api/photos/${p.id}`, { method: 'PATCH', body: { caption: $('edit-input').value } });
    p.caption = updated.caption;
    paintViewer();
    render();
    toast('Caption updated');
  } catch (err) { toast(err.message); }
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
  } catch (err) { toast(err.message); }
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
