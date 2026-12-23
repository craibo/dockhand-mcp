import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

// Hashing gives both sides the same length, so the comparison time reveals nothing about the token.
const digest = (value: string) => createHash('sha256').update(value).digest();

export function requireMcpAuthToken(expectedToken: string): RequestHandler {
  const expected = digest(`Bearer ${expectedToken}`);

  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? '';
    if (!timingSafeEqual(digest(header), expected)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    next();
  };
}
