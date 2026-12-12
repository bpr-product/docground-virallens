import { z } from 'zod';
const schema = z.object({
    DATABASE_URL: z.string().url(), MIGRATION_DATABASE_URL: z.string().url().optional(),
    BETTER_AUTH_SECRET: z.string().min(32), APP_URL: z.string().url().default('http://localhost:3000'),
    AI_PROVIDER: z.enum(['openai', 'cloudflare']).default('openai'),
    DOCGROUND_EMBEDDING_PROVIDER: z.enum(['openai','cloudflare']).optional(),
    DOCGROUND_GENERATION_PREFERENCE: z.enum(['primary','groq']).optional(),
    DOCGROUND_ALLOW_PAID_EMBEDDINGS: z.enum(['0','1']).default('0'),
    OPENAI_API_KEY: z.string().min(1).optional(),
    CLOUDFLARE_ACCOUNT_ID: z.string().regex(/^[a-f0-9]{32}$/i).optional(),
    CLOUDFLARE_API_TOKEN: z.string().min(1).optional(),
    GROQ_API_KEY: z.string().min(1).optional(),
    GROQ_FREE_ZDR_CONFIRMED: z.enum(['0','1']).default('0'),
    AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT: z.string().url().optional(),
    AZURE_DOCUMENT_INTELLIGENCE_KEY: z.string().min(1).optional(),
    STORAGE_PROVIDER: z.enum(['azure', 'supabase']).default('azure'),
    SUPABASE_URL: z.string().url().optional(),
    SUPABASE_SECRET_KEY: z.string().min(1).optional(),
    SUPABASE_BUCKET: z.string().regex(/^[a-zA-Z0-9_-]+$/).default('documents'),
    BLOB_CONNECTION_STRING: z.string().min(1).optional(),
    PORT: z.coerce.number().int().positive().default(4000),
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
}).refine(v => Boolean(v.AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT) === Boolean(v.AZURE_DOCUMENT_INTELLIGENCE_KEY), 'Configure both Azure document intelligence values or neither.');
const clean = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== ''));
const parsed = schema.parse(clean);
// The matching Compose development override exposes only the local emulator.
// This documented emulator credential is not an Azure or production secret.
const localStorageKey = process.env.DOCGROUND_LOCAL_STORAGE_KEY;
const localBlob = localStorageKey ? `DefaultEndpointsProtocol=http;AccountName=docgroundlocal;AccountKey=${localStorageKey};BlobEndpoint=http://127.0.0.1:10000/docgroundlocal;` : undefined;
export const config = {
    ...parsed,
    BLOB_CONNECTION_STRING: parsed.BLOB_CONNECTION_STRING ?? (parsed.NODE_ENV === 'development' ? localBlob : undefined),
};
/** Optional backup requires operator confirmation of Free plan and ZDR. */
export const groqBackupEnabled = config.AI_PROVIDER==='cloudflare' && config.GROQ_FREE_ZDR_CONFIRMED==='1' && !!config.GROQ_API_KEY;
export const embeddingProvider=config.DOCGROUND_EMBEDDING_PROVIDER??config.AI_PROVIDER;
// Keep generation and embedding capacity independent by default when the existing
// approved Groq configuration is present. An operator can retain the old ordering.
export const generationPreference=config.DOCGROUND_GENERATION_PREFERENCE??(groqBackupEnabled?'groq':'primary');
export function requireServices() {
    if(generationPreference==='groq'&&!groqBackupEnabled)throw new Error('Groq preference requires the approved Groq configuration.');
    if(embeddingProvider==='openai'&&config.AI_PROVIDER!=='openai'&&config.DOCGROUND_ALLOW_PAID_EMBEDDINGS!=='1')throw new Error('An independent paid embedding provider requires explicit operator approval.');
    if(embeddingProvider==='openai'&&!config.OPENAI_API_KEY)throw new Error('OPENAI_API_KEY is required for OpenAI embeddings.');
    if(embeddingProvider==='cloudflare'&&(!config.CLOUDFLARE_ACCOUNT_ID||!config.CLOUDFLARE_API_TOKEN))throw new Error('Cloudflare credentials are required for Cloudflare embeddings.');
    if(config.GROQ_FREE_ZDR_CONFIRMED==='1'&&!groqBackupEnabled)throw new Error('Groq backup requires Cloudflare primary and a server-side GROQ_API_KEY.');
    if (process.env.DOCGROUND_FREE_HOSTING === '1' && (config.AI_PROVIDER !== 'cloudflare' || config.STORAGE_PROVIDER !== 'supabase' || config.AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT))
        throw new Error('Free hosting requires Cloudflare AI, Supabase storage and local PDF parsing.');
    if (config.AI_PROVIDER === 'openai' && !config.OPENAI_API_KEY)
        throw new Error('OPENAI_API_KEY is required when AI_PROVIDER=openai.');
    if (config.AI_PROVIDER === 'cloudflare' && (!config.CLOUDFLARE_ACCOUNT_ID || !config.CLOUDFLARE_API_TOKEN))
        throw new Error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required when AI_PROVIDER=cloudflare.');
    if (config.STORAGE_PROVIDER === 'azure' && !config.BLOB_CONNECTION_STRING)
        throw new Error('BLOB_CONNECTION_STRING is required for Azure storage.');
    if (config.STORAGE_PROVIDER === 'supabase' && (!config.SUPABASE_URL || !config.SUPABASE_SECRET_KEY))
        throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY are required for Supabase storage.');
    if (config.NODE_ENV === 'production' && !config.APP_URL.startsWith('https://') && !config.APP_URL.startsWith('http://localhost:'))
        throw new Error('Public production deployments require HTTPS.');
}
