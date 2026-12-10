import { verifyAuthToken } from '../utils/crypto.js';

export class HttpError extends Error {
  constructor(status, message, code = 'ERROR', details = undefined, expose = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.expose = expose ?? (status < 500 || code === 'AI_UPSTREAM_ERROR');
  }
}

export function createAuthMiddleware(db) {
  return async function requireAuth(req, _res, next) {
    try {
      const authHeader = req.headers.authorization || '';
      const [scheme, token] = authHeader.split(' ');
      if (scheme !== 'Bearer' || !token) {
        return next(new HttpError(401, 'Authentication required.', 'UNAUTHORIZED'));
      }

      let payload;
      try {
        payload = verifyAuthToken(token);
      } catch {
        return next(new HttpError(401, 'Session expired or invalid token.', 'INVALID_TOKEN'));
      }

      const user = await db.users.findById(payload.sub);
      if (!user) {
        return next(new HttpError(401, 'User account not found.', 'UNAUTHORIZED'));
      }

      req.user = user;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
