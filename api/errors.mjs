export class ApiError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertUuid(value, fieldName = 'id') {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new ApiError(400, 'invalid_uuid', `${fieldName} must be a valid UUID.`);
  }
  return value.toLowerCase();
}
