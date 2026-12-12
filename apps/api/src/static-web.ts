import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Express } from 'express';
import helmet from 'helmet';

/** Next exports only build assets. No request-time rendering or client-side secrets. */
export function inlineScriptHashes(html: string): string[] {
    return [...new Set(Array.from(html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi))
        .filter(m => !/\bsrc\s*=/i.test(m[1]!) && m[2]!.trim())
        .map(m => `'sha256-${createHash('sha256').update(m[2]!).digest('base64')}'`))];
}
export function mountStaticWeb(app: Express) {
    const dir = fileURLToPath(new URL('../../web/out/', import.meta.url));
    const hashes = inlineScriptHashes(readFileSync(`${dir}/index.html`, 'utf8'));
    const headers = helmet({ crossOriginResourcePolicy: { policy: 'same-origin' }, frameguard: { action: 'sameorigin' },
        contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'", ...hashes], scriptSrcAttr: ["'none'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:'], fontSrc: ["'self'", 'data:'], connectSrc: ["'self'"], frameSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'self'"], baseUri: ["'none'"], formAction: ["'self'"] } } });
    const assets = express.static(dir, { dotfiles: 'deny', redirect: false, setHeaders(res, path) {
        res.setHeader('Cache-Control', path.includes('/_next/static/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    } });
    app.use((req, res, next) => {
        // API and source files always go through existing authentication and API security middleware.
        if (req.path === '/api' || req.path.startsWith('/api/') || !['GET', 'HEAD'].includes(req.method)) return next();
        headers(req, res, () => assets(req, res, next));
    });
}
