import { assertProductionConfig, loadConfig } from './config.js';
import { createPool } from './db.js';
import { migrate } from './migrate.js';
import { createApp } from './app.js';

const config = loadConfig();
try {
  assertProductionConfig(config);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

const pool = createPool(config);
await migrate(pool);
const app = createApp(pool, config);
const server = app.listen(config.port, () => {
  console.log(`barber-app listening on :${config.port} (${config.nodeEnv}, alerts: ${config.alertProvider})`);
});

async function shutdown() {
  app.locals.ctx.events.close();
  server.close(async () => {
    await pool.end().catch(() => {});
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
