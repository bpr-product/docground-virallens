ALTER TABLE docground.versions ADD COLUMN upload_request_id uuid;
CREATE UNIQUE INDEX version_upload_request ON docground.versions(workspace_id,upload_request_id) WHERE upload_request_id IS NOT NULL;
