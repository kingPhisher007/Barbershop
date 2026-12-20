import { assertProductionConfig, loadConfig } from './config.js';
import { createPool } from './db.js';
import { createPlatform } from './platform/app.js';
import { migrateAll } from './platform/shops.js';

const config = loadConfig();
try {
  assertProductionConfig(config);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

const pool = createPool(config);
const count = await migrateAll(pool);
const app = createPlatform(pool, config);
const server = app.listen(config.port, () => {
  console.log(`barber-app listening on :${config.port} (${config.nodeEnv}, ${count} shop(s), messages: ${config.messagesOn ? config.alertProvider : 'off'})`);
});

async function shutdown() {
  app.locals.shops.close();
  server.close(async () => {
    await pool.end().catch(() => {});
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
