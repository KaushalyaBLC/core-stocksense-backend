const ApiError = require('../utils/ApiError');

/**
 * Returns middleware that validates `req.body` against a Zod schema.
 * On success, replaces req.body with the parsed (and coerced) data.
 */
function validateBody(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      const details = result.error.issues.map((i) => ({
        field: i.path.join('.'),
        message: i.message,
      }));
      return next(ApiError.badRequest('validation_error', 'Invalid request body', details));
    }
    req.body = result.data;
    next();
  };
}

module.exports = { validateBody };
