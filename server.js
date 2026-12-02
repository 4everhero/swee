// Swee server entry point: just purges old sessions and listens. Everything else lives in app.js, db.js, auth.js, routes/.
//
// Aiyo... wah lan, why must I cut the whole backend into so many pieces one? I only know how to diam diam sit in the corner leh.
// Cannot, cannot, really cannot. But okay lah, sibei jialat but I try.
const app = require('./app');
const { q } = require('./db');
const { PORT, PURGE_INTERVAL_MS } = require('./config');

setInterval(() => q.purgeSessions.run(Date.now()), PURGE_INTERVAL_MS).unref();
q.purgeSessions.run(Date.now());

app.listen(PORT, () => {
  console.log(`Swee running at http://localhost:${PORT}  (finally can rest liao)`);
});
