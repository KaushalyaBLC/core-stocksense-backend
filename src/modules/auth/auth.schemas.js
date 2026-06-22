const { z } = require('zod');

const email = z.string().trim().toLowerCase().email('A valid email is required');

// Min 8 chars with at least one letter and one number — a sensible baseline.
const password = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(72, 'Password must be at most 72 characters') // bcrypt/GoTrue limit
  .regex(/[A-Za-z]/, 'Password must contain a letter')
  .regex(/[0-9]/, 'Password must contain a number');

const signupSchema = z.object({
  email,
  password,
  name: z.string().trim().min(1).max(120).optional(),
});

const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Password is required'),
});

const refreshSchema = z.object({
  refresh_token: z.string().min(1, 'refresh_token is required'),
});

const logoutSchema = z.object({
  refresh_token: z.string().min(1).optional(),
});

module.exports = { signupSchema, loginSchema, refreshSchema, logoutSchema };
