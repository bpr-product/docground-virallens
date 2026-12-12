-- Preserve every existing vector. Dimension is defined by the version's model identity.
-- Existing 1536-dimensional OpenAI vectors remain valid. BGE-M3 uses 1024.
-- No approximate vector index exists yet; future indexes must be model-specific.
ALTER TABLE docground.chunks ALTER COLUMN embedding TYPE vector USING embedding::vector;
