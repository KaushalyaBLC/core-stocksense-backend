/**
 * Application error carrying an HTTP status code and a stable error `code`.
 * Thrown from services/controllers and handled by the central error middleware.
 */
class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (details) this.details = details;
  }

  static badRequest(code, message, details) {
    return new ApiError(400, code, message, details);
  }

  static unauthorized(message = 'Unauthorized', code = 'unauthorized') {
    return new ApiError(401, code, message);
  }

  static conflict(message, code = 'conflict') {
    return new ApiError(409, code, message);
  }

  static internal(message = 'Internal server error', code = 'internal_error') {
    return new ApiError(500, code, message);
  }
}

module.exports = ApiError;
