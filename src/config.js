import path from 'node:path';

export const DEFAULT_JWT_SECRET = 'dev-insecure-secret-change-me';

function int(v, d) {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : d;
}

/** Build the config object from env. Pure: pass any env-like object (tests do). */
export function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || 'development';
  const alertProvider = (env.ALERT_PROVIDER || 'console').toLowerCase();
  if (!['console', 'hubtel', 'whatsapp'].includes(alertProvider)) {
    throw new Error(`ALERT_PROVIDER must be console, hubtel or whatsapp (got "${alertProvider}")`);
  }
  const hubtelReady = Boolean(env.HUBTEL_CLIENT_ID && env.HUBTEL_CLIENT_SECRET && env.HUBTEL_SENDER_ID);
  const whatsappReady = Boolean(env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID && env.WHATSAPP_TEMPLATE_NAME);
  return {
    nodeEnv,
    basePath: '', // the hosted site gives each shop its own, e.g. /kojo-cuts
    publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || (nodeEnv === 'production' ? '' : `http://localhost:${env.PORT || 3000}`)).replace(/\/+$/, ''),
    ownerPassword: env.OWNER_PASSWORD || '',
    // True only when customers really get messages. The screens promise a message only then.
    messagesOn: (alertProvider === 'hubtel' && hubtelReady) || (alertProvider === 'whatsapp' && whatsappReady),
    isProd: nodeEnv === 'production',
    port: int(env.PORT, 3000),
    databaseUrl: env.DATABASE_URL || 'postgres://localhost:5432/barber',
    databaseSsl: env.DATABASE_SSL === 'true',
    pgPoolMax: int(env.PG_POOL_MAX, 10),
    jwtSecret: env.JWT_SECRET || DEFAULT_JWT_SECRET,
    jwtTtlHours: int(env.JWT_TTL_HOURS, 12),
    bcryptRounds: int(env.BCRYPT_ROUNDS, 10),
    shopName: env.SHOP_NAME || 'The Barber Shop',
    publicDir: path.resolve(env.PUBLIC_DIR || new URL('../public', import.meta.url).pathname),
    alertProvider,
    hubtel: {
      clientId: env.HUBTEL_CLIENT_ID || '',
      clientSecret: env.HUBTEL_CLIENT_SECRET || '',
      from: env.HUBTEL_SENDER_ID || '',
      baseUrl: env.HUBTEL_BASE_URL || 'https://sms.hubtel.com',
    },
    whatsapp: {
      token: env.WHATSAPP_TOKEN || '',
      phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID || '',
      templateName: env.WHATSAPP_TEMPLATE_NAME || '',
      languageCode: env.WHATSAPP_TEMPLATE_LANG || 'en',
      apiVersion: env.WHATSAPP_API_VERSION || 'v20.0',
      baseUrl: env.WHATSAPP_BASE_URL || 'https://graph.facebook.com',
    },
    // Rate limits (public booking creation, staff login)
    bookingRateMax: int(env.BOOKING_RATE_MAX, 20),
    bookingRateWindowMs: int(env.BOOKING_RATE_WINDOW_MS, 15 * 60 * 1000),
    loginRateMax: int(env.LOGIN_RATE_MAX, 10),
    loginRateWindowMs: int(env.LOGIN_RATE_WINDOW_MS, 15 * 60 * 1000),
    trustProxy: env.TRUST_PROXY ? int(env.TRUST_PROXY, 1) : nodeEnv === 'production' ? 1 : false,
  };
}

/** Throws if the config is unsafe for production. Called by server.js. */
export function assertProductionConfig(config) {
  if (!config.isProd) return;
  if (!config.jwtSecret || config.jwtSecret === DEFAULT_JWT_SECRET || config.jwtSecret.length < 32) {
    throw new Error('Refusing to start in production: set JWT_SECRET to a random string of at least 32 characters.');
  }
  if (config.ownerPassword.length < 12) throw new Error('Refusing to start in production: set OWNER_PASSWORD to at least 12 characters.');
  if (!config.publicUrl.startsWith('https://')) throw new Error('Refusing to start in production: set PUBLIC_URL to the https address of the site.');
}
