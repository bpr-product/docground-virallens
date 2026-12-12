-- Additive migration. No change to document contents, embeddings or old migrations.
-- Global AI tables contain operational counters and opaque workspace IDs ONLY.
-- All runtime operations on them use the existing restricted queue role.
CREATE TABLE docground.ai_control (
 provider text PRIMARY KEY CHECK(provider IN ('cloudflare','openai')),
 failures integer NOT NULL DEFAULT 0 CHECK(failures BETWEEN 0 AND 3),
 open_until timestamptz,
 circuit_epoch bigint NOT NULL DEFAULT 0
);
CREATE TABLE docground.ai_meter (
 provider text NOT NULL REFERENCES docground.ai_control(provider),
 day date NOT NULL, subject text NOT NULL,
 spent_milli bigint NOT NULL DEFAULT 0 CHECK(spent_milli>=0),
 calls bigint NOT NULL DEFAULT 0 CHECK(calls>=0),
 reported_input bigint NOT NULL DEFAULT 0 CHECK(reported_input>=0),
 reported_output bigint NOT NULL DEFAULT 0 CHECK(reported_output>=0),
 reported_calls bigint NOT NULL DEFAULT 0 CHECK(reported_calls>=0),
 estimated_input bigint NOT NULL DEFAULT 0 CHECK(estimated_input>=0),
 reserved_output bigint NOT NULL DEFAULT 0 CHECK(reserved_output>=0),
 failures bigint NOT NULL DEFAULT 0 CHECK(failures>=0),
 PRIMARY KEY(provider,day,subject)
);
CREATE TABLE docground.ai_leases (
 id uuid PRIMARY KEY, provider text NOT NULL REFERENCES docground.ai_control(provider),
 workspace_id uuid NOT NULL REFERENCES docground.workspaces(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('chat','generation','embedding')),
 work_kind text NOT NULL CHECK(work_kind IN ('chat','ingest')),
 expires_at timestamptz NOT NULL, day date NOT NULL,
 reserved_milli bigint NOT NULL DEFAULT 0 CHECK(reserved_milli>=0),
 circuit_epoch bigint NOT NULL DEFAULT 0
);
CREATE INDEX ai_leases_provider ON docground.ai_leases(provider,expires_at);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['ai_control','ai_meter','ai_leases'] LOOP
  EXECUTE format('ALTER TABLE docground.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE docground.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY ai_operations ON docground.%I TO docground_queue USING(true) WITH CHECK(true)',t);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON docground.%I TO docground_queue',t);
 END LOOP;
END $$;
-- The answer cache stores only a reference to an existing verified message.
-- Composite foreign keys and RLS prohibit cross-workspace references.
CREATE TABLE docground.answer_cache (
 workspace_id uuid NOT NULL REFERENCES docground.workspaces(id) ON DELETE CASCADE,
 cache_key text NOT NULL CHECK(length(cache_key)=64),
 semantic_key text CHECK(semantic_key IS NULL OR length(semantic_key)=64),
 revision bigint NOT NULL, message_id uuid NOT NULL,
 dependency_count integer NOT NULL CHECK(dependency_count>0),
 expires_at timestamptz NOT NULL,
 PRIMARY KEY(workspace_id,cache_key),
 FOREIGN KEY(workspace_id,message_id) REFERENCES docground.messages(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX answer_cache_semantic ON docground.answer_cache(workspace_id,semantic_key,revision,expires_at);
-- Query vectors are scoped to the originating conversation (including its
-- deletion), exact current workspace revision, model and complete query key.
CREATE TABLE docground.query_embedding_cache (
 workspace_id uuid NOT NULL REFERENCES docground.workspaces(id) ON DELETE CASCADE,
 conversation_id uuid NOT NULL, cache_key text NOT NULL CHECK(length(cache_key)=64),
 revision bigint NOT NULL, model text NOT NULL,
 embedding vector NOT NULL, expires_at timestamptz NOT NULL,
 PRIMARY KEY(workspace_id,conversation_id,cache_key),
 FOREIGN KEY(workspace_id,conversation_id) REFERENCES docground.conversations(workspace_id,id) ON DELETE CASCADE
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['answer_cache','query_embedding_cache'] LOOP
  EXECUTE format('ALTER TABLE docground.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE docground.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_access ON docground.%I TO docground_app USING (workspace_id=docground.workspace_context()) WITH CHECK (workspace_id=docground.workspace_context())',t);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON docground.%I TO docground_app',t);
 END LOOP;
END $$;
-- A background expiry sweep may see ONLY expiry timestamps and delete only
-- expired rows. It cannot select or return source content, keys or vectors.
CREATE INDEX answer_cache_expiry ON docground.answer_cache(expires_at);
CREATE INDEX query_embedding_cache_expiry ON docground.query_embedding_cache(expires_at);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['answer_cache','query_embedding_cache'] LOOP
  EXECUTE format('CREATE POLICY cache_expiry_select ON docground.%I FOR SELECT TO docground_queue USING(expires_at<=now())',t);
  EXECUTE format('CREATE POLICY cache_expiry_delete ON docground.%I FOR DELETE TO docground_queue USING(expires_at<=now())',t);
  EXECUTE format('GRANT SELECT(expires_at), DELETE ON docground.%I TO docground_queue',t);
 END LOOP;
END $$;
-- Deletion/replacement/index publication already bump revision in the same
-- transaction. Invalidate all cached derivations atomically at that boundary.
CREATE FUNCTION docground.clear_revision_cache() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.revision IS DISTINCT FROM OLD.revision THEN
  DELETE FROM docground.answer_cache WHERE workspace_id=NEW.id;
  DELETE FROM docground.query_embedding_cache WHERE workspace_id=NEW.id;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER clear_revision_cache AFTER UPDATE OF revision ON docground.workspaces
 FOR EACH ROW EXECUTE FUNCTION docground.clear_revision_cache();
