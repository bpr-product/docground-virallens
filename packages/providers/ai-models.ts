/** Embedding identity is persisted with each index. Model changes require re-indexing. */
export const aiModels = {
    openai: { embedding: 'text-embedding-3-small', dimensions: 1536, generation: 'gpt-4.1-mini' },
    cloudflare: { embedding: '@cf/baai/bge-m3', dimensions: 1024, generation: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' },
} as const;
export type AiProvider = keyof typeof aiModels;

/** Independent generation transport; embedding identity is unchanged. */
export const groqGenerationModel = 'openai/gpt-oss-20b';
export type CallProvider = AiProvider | 'groq';

/** Resolve generation and embedding identities independently. An embedding
 * model is a vector space, not merely a transport; never silently mix them. */
export function selectedModels(primary:AiProvider,embedding:AiProvider=primary){
    return {embedding:aiModels[embedding].embedding,dimensions:aiModels[embedding].dimensions,generation:aiModels[primary].generation};
}
