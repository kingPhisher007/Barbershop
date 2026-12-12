/** Best-effort insert into alerts_log. Never throws. */
export async function logAlert(pool, { channel, to, template, payload = {}, status, error = null }) {
  try {
    await pool.query(
      'INSERT INTO alerts_log (channel, to_phone, template, payload, status, error) VALUES ($1,$2,$3,$4,$5,$6)',
      [channel, to ?? null, template, JSON.stringify(payload), status, error],
    );
  } catch (e) {
    console.error('[alerts] could not write alerts_log:', e.message);
  }
}
