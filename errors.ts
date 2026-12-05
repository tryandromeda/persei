// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * An error with an HTTP status, turned into a response by `App`.
 * Set `expose` to false to log the message but send a generic one.
 */
// Fields are declared on a merged interface: Nova breaks `this` in a ctor that extends Error and declares fields
export interface HttpError {
  // Marker checked instead of `instanceof`, which fails when a class is reached via both import and re-export
  readonly isHttpError: true;
  readonly status: number;
  readonly expose: boolean;
}

export class HttpError extends Error {
  constructor(status: number, message?: string, expose = true) {
    super(message ?? defaultMessageForStatus(status));
    this.name = "HttpError";
    Object.defineProperties(this, {
      isHttpError: { value: true, enumerable: true },
      status: { value: status, enumerable: true },
      expose: { value: expose, enumerable: true },
    });
  }
}

export function isHttpError(err: unknown): err is HttpError {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { isHttpError?: unknown }).isHttpError === true
  );
}

function defaultMessageForStatus(status: number): string {
  return STATUS_TEXT[status] ?? "Error";
}

const STATUS_TEXT: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  409: "Conflict",
  410: "Gone",
  413: "Payload Too Large",
  415: "Unsupported Media Type",
  422: "Unprocessable Entity",
  429: "Too Many Requests",
  500: "Internal Server Error",
  501: "Not Implemented",
  503: "Service Unavailable",
};

export function badRequest(message?: string): HttpError {
  return new HttpError(400, message);
}
export function unauthorized(message?: string): HttpError {
  return new HttpError(401, message);
}
export function forbidden(message?: string): HttpError {
  return new HttpError(403, message);
}
export function notFound(message?: string): HttpError {
  return new HttpError(404, message);
}
export function conflict(message?: string): HttpError {
  return new HttpError(409, message);
}
export function unprocessable(message?: string): HttpError {
  return new HttpError(422, message);
}
export function tooManyRequests(message?: string): HttpError {
  return new HttpError(429, message);
}
export function internalError(message?: string): HttpError {
  return new HttpError(500, message, false);
}
