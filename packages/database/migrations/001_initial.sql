-- Run as the owner on an isolated DocGround database. Runtime tenant queries SET LOCAL ROLE.
CREATE EXTENSION IF NOT EXISTS vector;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='docground_app') THEN CREATE ROLE docground_app NOLOGIN NOBYPASSRLS; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='docground_queue') THEN CREATE ROLE docground_queue NOLOGIN NOBYPASSRLS; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS docground;
GRANT USAGE ON SCHEMA docground TO docground_app, docground_queue;
CREATE OR REPLACE FUNCTION docground.workspace_context() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('docground.workspace_id', true),'')::uuid $$;
CREATE OR REPLACE FUNCTION docground.user_context() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('docground.user_id', true),'') $$;
CREATE TABLE docground.workspaces (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id text NOT NULL UNIQUE,
 revision bigint NOT NULL DEFAULT 0 CHECK(revision>=0), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE docground.documents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES docground.workspaces(id) ON DELETE CASCADE,
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 255),
 status text NOT NULL CHECK(status IN ('uploading','processing','ready','partial','updating','failed','deleting')),
 active_version_id uuid, pending_version_id uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,id), CHECK(active_version_id IS NULL OR pending_version_id IS NULL OR active_version_id<>pending_version_id)
);
CREATE TABLE docground.versions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, document_id uuid NOT NULL,
 number int NOT NULL CHECK(number>0), storage_key text NOT NULL UNIQUE, checksum text NOT NULL,
 byte_size bigint NOT NULL CHECK(byte_size>0), page_count int CHECK(page_count>0), parser text, embedding_model text,
 status text NOT NULL CHECK(status IN ('uploading','queued','extracting','embedding','indexing','ready','partial','failed','superseded','suspended')),
 warnings jsonb NOT NULL DEFAULT '[]', error_code text, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,document_id) REFERENCES docground.documents(workspace_id,id) ON DELETE CASCADE,
 UNIQUE(workspace_id,id), UNIQUE(workspace_id,document_id,id), UNIQUE(document_id,number)
);
ALTER TABLE docground.documents ADD CONSTRAINT active_version_fk FOREIGN KEY(workspace_id,id,active_version_id) REFERENCES docground.versions(workspace_id,document_id,id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE docground.documents ADD CONSTRAINT pending_version_fk FOREIGN KEY(workspace_id,id,pending_version_id) REFERENCES docground.versions(workspace_id,document_id,id) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE docground.chunks (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, version_id uuid NOT NULL,
 ordinal int NOT NULL CHECK(ordinal>=0), page_number int NOT NULL CHECK(page_number>0), kind text NOT NULL CHECK(kind IN ('text','table')),
 content text NOT NULL CHECK(length(content)>0), source jsonb NOT NULL DEFAULT '{}', embedding vector(1536),
 search_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple',content)) STORED,
 FOREIGN KEY(workspace_id,version_id) REFERENCES docground.versions(workspace_id,id) ON DELETE CASCADE,
 UNIQUE(workspace_id,id), UNIQUE(version_id,ordinal)
);
CREATE TABLE docground.conversations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES docground.workspaces(id) ON DELETE CASCADE,
 title text NOT NULL DEFAULT 'New conversation', document_ids uuid[], created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(workspace_id,id)
);
CREATE TABLE docground.messages (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, conversation_id uuid NOT NULL,
 request_id uuid NOT NULL, question text NOT NULL, answer jsonb NOT NULL, knowledge_revision bigint NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,conversation_id) REFERENCES docground.conversations(workspace_id,id) ON DELETE CASCADE,
 UNIQUE(workspace_id,id), UNIQUE(conversation_id,request_id)
);
CREATE TABLE docground.message_dependencies (
 workspace_id uuid NOT NULL, message_id uuid NOT NULL, version_id uuid NOT NULL,
 PRIMARY KEY(message_id,version_id),
 FOREIGN KEY(workspace_id,message_id) REFERENCES docground.messages(workspace_id,id) ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,version_id) REFERENCES docground.versions(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE docground.jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES docground.workspaces(id) ON DELETE CASCADE,
 document_id uuid NOT NULL, version_id uuid, kind text NOT NULL CHECK(kind IN ('ingest','purge','expire_upload')),
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','completed','failed','cancelled')),
 attempts int NOT NULL DEFAULT 0, available_at timestamptz NOT NULL DEFAULT now(), lease_until timestamptz,
 lease_token uuid, last_error text, created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((kind='purge' AND version_id IS NULL) OR (kind<>'purge' AND version_id IS NOT NULL))
);
CREATE TABLE docground.usage_buckets (
 workspace_id uuid NOT NULL REFERENCES docground.workspaces(id) ON DELETE CASCADE, kind text NOT NULL, bucket timestamptz NOT NULL, count int NOT NULL DEFAULT 0,
 PRIMARY KEY(workspace_id,kind,bucket)
);
CREATE INDEX documents_workspace_status ON docground.documents(workspace_id,status,created_at DESC);
CREATE INDEX versions_document ON docground.versions(document_id,number DESC);
CREATE INDEX chunks_workspace_version ON docground.chunks(workspace_id,version_id);
CREATE INDEX chunks_fts ON docground.chunks USING gin(search_vector);
CREATE INDEX messages_conversation ON docground.messages(conversation_id,created_at,id);
CREATE INDEX dependency_version ON docground.message_dependencies(workspace_id,version_id);
CREATE INDEX jobs_claim ON docground.jobs(available_at,lease_until) WHERE status IN ('queued','running');
CREATE UNIQUE INDEX one_live_ingest ON docground.jobs(version_id) WHERE kind='ingest' AND status IN ('queued','running');
CREATE UNIQUE INDEX one_live_purge ON docground.jobs(document_id) WHERE kind='purge' AND status IN ('queued','running');
ALTER TABLE docground.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE docground.workspaces FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_access ON docground.workspaces TO docground_app USING (id=docground.workspace_context() OR owner_id=docground.user_context()) WITH CHECK (id=docground.workspace_context() OR owner_id=docground.user_context());
GRANT SELECT, INSERT, UPDATE ON docground.workspaces TO docground_app;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['documents','versions','chunks','conversations','messages','message_dependencies','jobs','usage_buckets'] LOOP
  EXECUTE format('ALTER TABLE docground.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE docground.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_access ON docground.%I TO docground_app USING (workspace_id=docground.workspace_context()) WITH CHECK (workspace_id=docground.workspace_context())',t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON docground.%I TO docground_app',t);
 END LOOP;
END $$;
-- Global queue role can only see job metadata, never documents or answer contents.
CREATE POLICY queue_access ON docground.jobs TO docground_queue USING(true) WITH CHECK(true);
GRANT SELECT, UPDATE ON docground.jobs TO docground_queue;
-- Scoped roles must be available to the login used by the API/worker.
GRANT docground_app, docground_queue TO CURRENT_USER;
