export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const badRequest = (code: string, message: string, extra?: Record<string, unknown>) => new HttpError(400, code, message, extra);
export const forbidden = (code: string, message: string, extra?: Record<string, unknown>) => new HttpError(403, code, message, extra);
export const unavailable = (code: string, message: string) => new HttpError(409, code, message);
