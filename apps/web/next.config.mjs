/** Production traffic is routed by the reverse proxy; local dev uses this rewrite. */
const staticExport = process.env.DOCGROUND_STATIC_EXPORT === '1';
export default {
    ...(staticExport ? { output: 'export' } : {}),
    poweredByHeader: false,
    // A verified RAG answer can require several sequential provider calls.
    ...(!staticExport ? { experimental: { proxyTimeout: 300_000 }, async rewrites() {
        return process.env.NODE_ENV === 'development'
            ? [{ source: '/api/:path*', destination: 'http://127.0.0.1:4000/api/:path*' }]
            : [];
    } } : {}),
};
