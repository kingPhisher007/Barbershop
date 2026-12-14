// History log. `db` is a pool or a transaction client: pass the client when the change itself runs in a transaction,
// so the change and its history line commit together.

/** actor: {id: number|null, name: string}. */
export async function recordAudit(db, actor, { action, barberId = null, bookingId = null, summary }) {
  await db.query(
    'INSERT INTO audit_log (actor_staff_id, actor_name, action, barber_id, booking_id, summary) VALUES ($1,$2,$3,$4,$5,$6)',
    [actor.id ?? null, actor.name, action, barberId, bookingId, summary],
  );
}

/** Newest first. */
export async function listAudit(db, { limit = 200 } = {}) {
  const r = await db.query(
    'SELECT id, at, actor_name, action, barber_id, booking_id, summary FROM audit_log ORDER BY at DESC, id DESC LIMIT $1',
    [limit],
  );
  return r.rows.map((x) => ({ ...x, at: x.at.toISOString() }));
}

/** The acting staff member from req.user, for recordAudit. */
export const actorOf = (user) => ({ id: user.id, name: user.name });
