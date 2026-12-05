// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { HttpError } from "./errors.ts";

export interface Schema<T> {
  parse(value: unknown): T | Promise<T>;
}

export interface ValidationIssue {
  path: (string | number)[];
  message: string;
}

export interface ValidationError {
  readonly isValidationError: true;
  readonly issues: ValidationIssue[];
}

export class ValidationError extends HttpError {
  constructor(issues: ValidationIssue[]) {
    super(422, "Validation failed");
    this.name = "ValidationError";
    Object.defineProperties(this, {
      isValidationError: { value: true, enumerable: true },
      issues: { value: issues, enumerable: true },
    });
  }
}

export async function validate<T>(schema: Schema<T>, value: unknown): Promise<T> {
  try {
    return await schema.parse(value);
  } catch (error) {
    const raw = (error as { issues?: unknown } | null)?.issues;
    const issues = Array.isArray(raw) ? raw.map((issue) => ({
      path: Array.isArray(issue?.path)
        ? issue.path.filter((part: unknown) => typeof part === "string" || typeof part === "number")
        : [],
      message: typeof issue?.message === "string" ? issue.message : "Invalid value",
    })) : [{ path: [], message: error instanceof Error ? error.message : "Invalid value" }];
    throw new ValidationError(issues);
  }
}

/** Preserve repeated form and query fields as arrays. */
export function fields(entries: Iterable<[string, unknown]>): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null);
  for (const [key, value] of entries) {
    if (!(key in result)) result[key] = value;
    else if (Array.isArray(result[key])) (result[key] as unknown[]).push(value);
    else result[key] = [result[key], value];
  }
  return result;
}
