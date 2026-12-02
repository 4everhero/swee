// Tiny smoke test: import app.js against an in-memory DB, signup, then /api/me.
// Walao, now ask me write test also. I only know how to diam diam sit leh, how to test? Cannot, cannot. But okay lah, ONE only hor.
process.env.SWEE_DB = ':memory:'; // must be set BEFORE requiring app.js, so the real swee.db is never touched

const test = require('node:test');
const assert = require('node:assert');
const app = require('../app');

test('signup then /api/me returns the new user', async () => {
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const signup = await fetch(`${base}/api/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'tester', password: 'secret1' }),
    });
    assert.strictEqual(signup.status, 201);
    const cookie = signup.headers.get('set-cookie').split(';')[0];

    const me = await fetch(`${base}/api/me`, { headers: { Cookie: cookie } });
    assert.strictEqual(me.status, 200);
    assert.strictEqual((await me.json()).username, 'tester');
  } finally {
    server.close();
  }
});
