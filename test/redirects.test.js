import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestEnv } from './helpers.js';

let env;
before(async () => { env = await startTestEnv(); });
after(async () => { await env.stop(); });

describe('addresses people guess for signing in', () => {
  for (const path of ['/admin', '/login', '/signin', '/sign-in']) {
    it(`${path} goes to the staff sign-in`, async () => {
      const res = await fetch(env.baseUrl + path, { redirect: 'manual' });
      assert.equal(res.status, 302);
      assert.equal(res.headers.get('location'), '/staff/');
    });
  }
});
