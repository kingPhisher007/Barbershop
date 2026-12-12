export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const badRequest = (message, field) => new HttpError(400, 'validation_error', message, field ? { field } : {});
export const unauthorized = (message = 'Authentication required') => new HttpError(401, 'unauthorized', message);
export const forbidden = (message = 'Forbidden', code = 'forbidden') => new HttpError(403, code, message);
export const notFound = (message = 'Not found') => new HttpError(404, 'not_found', message);
export const conflict = (code, message) => new HttpError(409, code, message);

/** Wrap an async route handler so rejections reach the error handler (Express 5 does this natively; kept for clarity/portability). */
export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** 404 for unknown /api routes. */
export function apiNotFound(req, res, next) {
  next(new HttpError(404, 'not_found', `No such route: ${req.method} ${req.path}`));
}

/** Final error handler. Always responds {error:{code,message,field?}}. */
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  let status = 500;
  let code = 'internal_error';
  let message = 'Something went wrong';
  let extra = {};

  if (err instanceof HttpError) {
    ({ status, code, message, extra } = err);
  } else if (err?.type === 'entity.parse.failed') {
    status = 400;
    code = 'invalid_json';
    message = 'Request body is not valid JSON';
  } else if (err?.type === 'entity.too.large') {
    status = 413;
    code = 'payload_too_large';
    message = 'Request body too large';
  } else if (err?.code === '23505') {
    status = 409;
    code = 'conflict';
    message = 'That record already exists';
  } else if (err?.name === 'MulterError') {
    status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    code = err.code === 'LIMIT_FILE_SIZE' ? 'file_too_large' : 'upload_error';
    message = err.message;
  } else {
    console.error('[error]', req.method, req.originalUrl, err);
  }
  res.status(status).json({ error: { code, message, ...extra } });
}
