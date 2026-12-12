import { CloudflareAI } from './cloudflare.ts';
import { AppError } from '../core/errors.ts';
import { aiModels } from './ai-models.ts';
// Explicit operator smoke test; sends only synthetic strings, never uploaded files.
async function main() {
    const ai = new CloudflareAI({ accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? '', token: process.env.CLOUDFLARE_API_TOKEN ?? '', timeoutMs: 45000 });
    const vectors = await ai.embed(['DocGround connectivity test.', 'Independent test sentence.']);
    console.log(JSON.stringify({ check: 'embeddings', status: 'passed', model: aiModels.cloudflare.embedding, count: vectors.length, dimensions: vectors[0]?.length }));
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };
    const result = await ai.structured(schema, 'Return only a JSON object with ok set to true.', 'Connectivity test.', 100);
    if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true)
        throw new AppError(503, 'AI_INVALID_RESPONSE', 'The generation smoke test did not return the expected JSON.');
    console.log(JSON.stringify({ check: 'structured_generation', status: 'passed', model: aiModels.cloudflare.generation }));
}
main().catch((error: unknown) => {
    console.error(JSON.stringify({ status: 'failed', code: error instanceof AppError ? error.code : 'AI_CHECK_FAILED', detail: error instanceof AppError ? error.message : 'The AI connectivity check could not complete.' }));
    process.exitCode = 1;
});
