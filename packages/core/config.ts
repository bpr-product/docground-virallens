import { z } from 'zod';
const schema = z.object({
    DATABASE_URL: z.string().url(), MIGRATION_DATABASE_URL: z.string().url().optional(),
    BETTER_AUTH_SECRET: z.string().min(32), APP_URL: z.string().url().default('http://localhost:3000'),
    OPENAI_API_KEY: z.string().min(1).optional(),
    AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT: z.string().url().optional(),
    AZURE_DOCUMENT_INTELLIGENCE_KEY: z.string().min(1).optional(),
    BLOB_CONNECTION_STRING: z.string().min(1).optional(),
    PORT: z.coerce.number().int().positive().default(4000),
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
}).refine(v => Boolean(v.AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT) === Boolean(v.AZURE_DOCUMENT_INTELLIGENCE_KEY), 'Configure both Azure document intelligence values or neither.');
const clean = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== ''));
export const config = schema.parse(clean);
export function requireServices() {
    if (!config.OPENAI_API_KEY)
        throw new Error('OPENAI_API_KEY is required for live RAG.');
    if (!config.BLOB_CONNECTION_STRING)
        throw new Error('BLOB_CONNECTION_STRING is required. Docker Compose supplies local Azurite by default.');
    if (config.NODE_ENV === 'production' && !config.APP_URL.startsWith('https://') && !config.APP_URL.startsWith('http://localhost:'))
        throw new Error('Public production deployments require HTTPS.');
}
