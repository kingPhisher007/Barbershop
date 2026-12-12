// In-process SSE hub with per-user filtering.
//
//   const hub = new EventHub();
//   hub.connect(req, res, req.user);                  // in GET /api/events (after auth)
//   hub.publish('booking_requested', {booking_id: 5}, {barberId: 2});
//
// Recipients: clerk/admin receive everything; a barber receives only events whose
// `barberId` equals their own (user.barberId). Events without a barberId go to clerk/admin only.
// Event types in use: booking_requested, booking_updated, queue_changed.

export class EventHub {
  constructor({ heartbeatMs = 25000 } = {}) {
    this.heartbeatMs = heartbeatMs;
    this.clients = new Set(); // {res, user}
    this.timer = null;
  }

  get size() {
    return this.clients.size;
  }

  static canReceive(user, barberId) {
    if (!user) return false;
    if (user.role === 'clerk' || user.role === 'admin') return true;
    if (user.role === 'barber') return barberId != null && user.barberId === barberId;
    return false;
  }

  connect(req, res, user) {
    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    res.write('retry: 3000\n: connected\n\n');
    const client = { res, user };
    this.clients.add(client);
    this._startTimer();
    const drop = () => {
      this.clients.delete(client);
      if (this.clients.size === 0) this._stopTimer();
    };
    req.on('close', drop);
    res.on('error', drop);
  }

  publish(type, data = {}, { barberId = null } = {}) {
    const frame = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    let delivered = 0;
    for (const c of this.clients) {
      if (!EventHub.canReceive(c.user, barberId)) continue;
      try {
        c.res.write(frame);
        delivered++;
      } catch {
        this.clients.delete(c);
      }
    }
    return delivered;
  }

  _startTimer() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      for (const c of this.clients) {
        try {
          c.res.write(': ping\n\n');
        } catch {
          this.clients.delete(c);
        }
      }
    }, this.heartbeatMs);
    this.timer.unref?.();
  }

  _stopTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** End all streams (server shutdown / tests). */
  close() {
    this._stopTimer();
    for (const c of this.clients) {
      try {
        c.res.end();
      } catch {
        /* ignore */
      }
    }
    this.clients.clear();
  }
}
