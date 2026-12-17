import type { Request as ExpressRequest, RequestHandler } from 'express';

/**
 * Express 5 types route parameters as `string | string[]` because wildcard segments (`*name`) give
 * arrays. War Room has no wildcard routes, so its handlers use this type: every parameter is a string.
 */
export type Request = ExpressRequest<Record<string, string>>;

/** Express 5 leaves `req.body` undefined when a request has no body; handlers expect an object. */
export const defaultBody: RequestHandler = (req, _res, next) => {
  req.body ??= {};
  next();
};
