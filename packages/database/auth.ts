import { betterAuth } from 'better-auth';
import { pool } from './db.ts';
import { config } from '../core/config.ts';
export const authOptions = {
    database: pool, baseURL: config.APP_URL, secret: config.BETTER_AUTH_SECRET,
    trustedOrigins: [config.APP_URL], emailAndPassword: { enabled: true, minPasswordLength: 12, maxPasswordLength: 128 },
    session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },
    advanced: { useSecureCookies: config.APP_URL.startsWith('https://') },
    rateLimit: { enabled: true, window: 60, max: 30 },
};
export const auth = betterAuth(authOptions);
