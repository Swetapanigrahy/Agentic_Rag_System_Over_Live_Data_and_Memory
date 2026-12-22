import { Router } from 'express';
import {
  ForgotPasswordInputSchema,
  LoginInputSchema,
  RegisterInputSchema,
  ResetPasswordInputSchema,
} from '../../../shared/schemas.ts';
import { getDatabaseStatus } from '../db/connect.ts';
import { UserModel } from '../db/models.ts';
import {
  generateResetToken,
  hashPassword,
  hashToken,
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyPassword,
  verifyRefreshToken,
} from '../security/jwt.ts';
import {
  ACCESS_COOKIE_NAME,
  getAuthCookieOptions,
  REFRESH_COOKIE_NAME,
  requireAuth,
} from '../middleware/auth.ts';
import { recordAuditLog } from '../middleware/security.ts';

export const authRouter = Router();

function serializeUser(user: {
  _id: unknown;
  name: string;
  email: string;
  timezone: string;
  piiRedactionEnabled: boolean;
  onboardingCompleted: boolean;
  createdAt: Date;
}) {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    timezone: user.timezone,
    piiRedactionEnabled: user.piiRedactionEnabled,
    onboardingCompleted: user.onboardingCompleted,
    createdAt: user.createdAt.toISOString(),
  };
}

authRouter.post('/register', async (req, res, next) => {
  try {
    const parsed = RegisterInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid registration details',
        issues: parsed.error.issues,
      });
      return;
    }

    const existing = await UserModel.findOne({ email: parsed.data.email });
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists' });
      return;
    }

    const passwordHash = await hashPassword(parsed.data.password);
    const user = await UserModel.create({
      name: parsed.data.name,
      email: parsed.data.email,
      passwordHash,
      timezone: parsed.data.timezone,
      piiRedactionEnabled: true,
      onboardingCompleted: false,
      refreshTokens: [],
    });

    const accessToken = signAccessToken({
      id: String(user._id),
      email: user.email,
      name: user.name,
    });
    const refresh = signRefreshToken(String(user._id));
    user.refreshTokens.push({
      tokenHash: refresh.tokenHash,
      family: refresh.family,
      expiresAt: refresh.expiresAt,
      createdAt: new Date(),
    });
    await user.save();

    res.cookie(ACCESS_COOKIE_NAME, accessToken, getAuthCookieOptions(15 * 60 * 1000, req));
    res.cookie(REFRESH_COOKIE_NAME, refresh.token, getAuthCookieOptions(7 * 24 * 60 * 60 * 1000, req));

    await recordAuditLog({
      userId: String(user._id),
      action: 'auth.register',
      req,
    });

    res.status(201).json({
      user: serializeUser(user),
      accessToken,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', async (req, res, next) => {
  try {
    const parsed = LoginInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide a valid email and password' });
      return;
    }

    const user = await UserModel.findOne({ email: parsed.data.email });
    if (!user || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
      await recordAuditLog({
        action: 'auth.login',
        req,
        status: 'failure',
        details: { email: parsed.data.email },
      });
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    // Prune expired refresh tokens
    const now = new Date();
    user.refreshTokens = user.refreshTokens.filter((t) => t.expiresAt > now).slice(-8);

    const accessToken = signAccessToken({
      id: String(user._id),
      email: user.email,
      name: user.name,
    });
    const refresh = signRefreshToken(String(user._id));
    user.refreshTokens.push({
      tokenHash: refresh.tokenHash,
      family: refresh.family,
      expiresAt: refresh.expiresAt,
      createdAt: now,
    });
    await user.save();

    res.cookie(ACCESS_COOKIE_NAME, accessToken, getAuthCookieOptions(15 * 60 * 1000, req));
    res.cookie(REFRESH_COOKIE_NAME, refresh.token, getAuthCookieOptions(7 * 24 * 60 * 60 * 1000, req));

    await recordAuditLog({ userId: String(user._id), action: 'auth.login', req });

    res.json({
      user: serializeUser(user),
      accessToken,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/refresh', async (req, res, next) => {
  try {
    const incomingToken =
      (req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined) ||
      (typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : undefined);

    if (!incomingToken) {
      res.status(401).json({ error: 'Refresh token missing' });
      return;
    }

    let claims;
    try {
      claims = verifyRefreshToken(incomingToken);
    } catch {
      res.status(401).json({ error: 'Invalid or expired refresh token' });
      return;
    }

    const user = await UserModel.findById(claims.sub);
    if (!user) {
      res.status(401).json({ error: 'User not found' });
      return;
    }

    const incomingHash = hashToken(incomingToken);
    const matchingIdx = user.refreshTokens.findIndex((t) => t.tokenHash === incomingHash);

    if (matchingIdx === -1) {
      // Possible token reuse attack -> revoke entire family
      user.refreshTokens = user.refreshTokens.filter((t) => t.family !== claims.family);
      await user.save();
      await recordAuditLog({
        userId: String(user._id),
        action: 'auth.refresh_reuse_detected',
        req,
        status: 'failure',
      });
      res.status(401).json({ error: 'Refresh token revoked due to reuse detection' });
      return;
    }

    // Rotate refresh token
    user.refreshTokens.splice(matchingIdx, 1);
    const nextRefresh = signRefreshToken(String(user._id), claims.family);
    user.refreshTokens.push({
      tokenHash: nextRefresh.tokenHash,
      family: nextRefresh.family,
      expiresAt: nextRefresh.expiresAt,
      createdAt: new Date(),
    });
    await user.save();

    const accessToken = signAccessToken({
      id: String(user._id),
      email: user.email,
      name: user.name,
    });

    res.cookie(ACCESS_COOKIE_NAME, accessToken, getAuthCookieOptions(15 * 60 * 1000, req));
    res.cookie(
      REFRESH_COOKIE_NAME,
      nextRefresh.token,
      getAuthCookieOptions(7 * 24 * 60 * 60 * 1000, req),
    );

    res.json({
      user: serializeUser(user),
      accessToken,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', async (req, res, next) => {
  try {
    const incomingToken = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
    if (incomingToken) {
      try {
        const claims = verifyRefreshToken(incomingToken);
        await UserModel.updateOne(
          { _id: claims.sub },
          { $pull: { refreshTokens: { family: claims.family } } },
        );
      } catch {
        // ignore invalid token during logout
      }
    }

    res.clearCookie(ACCESS_COOKIE_NAME, getAuthCookieOptions(0, req));
    res.clearCookie(REFRESH_COOKIE_NAME, getAuthCookieOptions(0, req));
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/forgot', async (req, res, next) => {
  try {
    const parsed = ForgotPasswordInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid email is required' });
      return;
    }

    const user = await UserModel.findOne({ email: parsed.data.email });
    let devResetToken: string | undefined;

    if (user) {
      const { rawToken, tokenHash, expiresAt } = generateResetToken();
      user.resetPasswordTokenHash = tokenHash;
      user.resetPasswordExpiresAt = expiresAt;
      await user.save();
      await recordAuditLog({ userId: String(user._id), action: 'auth.forgot_password', req });
      // Expose token only in non-production when SMTP is not configured
      if (process.env.NODE_ENV !== 'production') {
        devResetToken = rawToken;
      }
    }

    res.json({
      message: 'If an account matches that email, a password reset link has been issued.',
      ...(devResetToken ? { devResetToken } : {}),
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/reset', async (req, res, next) => {
  try {
    const parsed = ResetPasswordInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid reset input' });
      return;
    }

    const tokenHash = hashToken(parsed.data.token);
    const user = await UserModel.findOne({
      resetPasswordTokenHash: tokenHash,
      resetPasswordExpiresAt: { $gt: new Date() },
    });

    if (!user) {
      res.status(400).json({ error: 'Reset token is invalid or has expired' });
      return;
    }

    user.passwordHash = await hashPassword(parsed.data.password);
    user.resetPasswordTokenHash = undefined;
    user.resetPasswordExpiresAt = undefined;
    user.refreshTokens = [];
    await user.save();

    await recordAuditLog({ userId: String(user._id), action: 'auth.reset_password', req });
    res.json({ ok: true, message: 'Password updated successfully. Please sign in.' });
  } catch (err) {
    next(err);
  }
});

// Non-erroring session bootstrap for public pages (returns 200 { authenticated: false, user: null } when signed out)
authRouter.get('/session', async (req, res, next) => {
  try {
    const dbStatus = getDatabaseStatus();
    if (!dbStatus.connected) {
      res.json({
        authenticated: false,
        user: null,
        dbReady: false,
        ...(dbStatus.error ? { dbError: dbStatus.error } : {}),
      });
      return;
    }

    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
    const cookieToken = req.cookies?.[ACCESS_COOKIE_NAME] as string | undefined;
    const token = bearerToken || cookieToken;

    if (token) {
      try {
        const claims = verifyAccessToken(token);
        const user = await UserModel.findById(claims.sub);
        if (user) {
          res.json({ authenticated: true, user: serializeUser(user) });
          return;
        }
      } catch {
        // Fall through to refresh cookie check
      }
    }

    const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
    if (refreshToken) {
      try {
        const claims = verifyRefreshToken(refreshToken);
        const user = await UserModel.findById(claims.sub);
        const incomingHash = hashToken(refreshToken);
        const matchingIdx = user?.refreshTokens.findIndex((t) => t.tokenHash === incomingHash) ?? -1;

        if (user && matchingIdx !== -1) {
          user.refreshTokens.splice(matchingIdx, 1);
          const nextRefresh = signRefreshToken(String(user._id), claims.family);
          user.refreshTokens.push({
            tokenHash: nextRefresh.tokenHash,
            family: nextRefresh.family,
            expiresAt: nextRefresh.expiresAt,
            createdAt: new Date(),
          });
          await user.save();

          const accessToken = signAccessToken({
            id: String(user._id),
            email: user.email,
            name: user.name,
          });
          res.cookie(ACCESS_COOKIE_NAME, accessToken, getAuthCookieOptions(15 * 60 * 1000, req));
          res.cookie(REFRESH_COOKIE_NAME, nextRefresh.token, getAuthCookieOptions(7 * 24 * 60 * 60 * 1000, req));
          res.json({ authenticated: true, user: serializeUser(user), accessToken });
          return;
        }
      } catch {
        // Ignore invalid refresh cookie on passive session check
      }
    }

    res.json({ authenticated: false, user: null });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, async (req, res, next) => {
  try {
    const user = await UserModel.findById(req.user!.id);
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    res.json({ user: serializeUser(user) });
  } catch (err) {
    next(err);
  }
});
