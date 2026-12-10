/** Production traffic is routed by the reverse proxy; local dev uses this rewrite. */
export default {poweredByHeader:false,async rewrites(){return process.env.NODE_ENV==='development'?[{source:'/api/:path*',destination:'http://127.0.0.1:4000/api/:path*'}]:[];}};
