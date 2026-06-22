const authService = require('./auth.service');
const asyncHandler = require('../../utils/asyncHandler');
const { getBearerToken } = require('../../middleware/requireAuth');

const signup = asyncHandler(async (req, res) => {
  const result = await authService.signup(req.body);
  res.status(201).json(result);
});

const login = asyncHandler(async (req, res) => {
  const result = await authService.login(req.body);
  res.status(200).json(result);
});

const refresh = asyncHandler(async (req, res) => {
  const result = await authService.refresh(req.body);
  res.status(200).json(result);
});

const logout = asyncHandler(async (req, res) => {
  // requireAuth has already validated the access token and set req.accessToken.
  await authService.logout({ accessToken: req.accessToken });
  res.status(200).json({ success: true });
});

const me = asyncHandler(async (req, res) => {
  res.status(200).json({ user: authService.toPublicUser(req.user) });
});

module.exports = { signup, login, refresh, logout, me };
