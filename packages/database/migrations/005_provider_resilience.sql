-- Expand the provider allowlist without changing document data.
ALTER TABLE docground.ai_control DROP CONSTRAINT ai_control_provider_check;
ALTER TABLE docground.ai_control ADD CONSTRAINT ai_control_provider_check CHECK(provider IN ('cloudflare','openai','groq'));
-- Shared rolling-minute reservations contain counters only.
CREATE TABLE docground.ai_rate_events (
 provider text NOT NULL REFERENCES docground.ai_control(provider) ON DELETE CASCADE,
 id uuid PRIMARY KEY,
 started_at timestamptz NOT NULL,
 token_milli bigint NOT NULL CHECK(token_milli>=0)
);
CREATE INDEX ai_rate_events_window ON docground.ai_rate_events(provider,started_at);
ALTER TABLE docground.ai_rate_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE docground.ai_rate_events FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_operations ON docground.ai_rate_events TO docground_queue USING(true) WITH CHECK(true);
GRANT SELECT,INSERT,UPDATE,DELETE ON docground.ai_rate_events TO docground_queue;
