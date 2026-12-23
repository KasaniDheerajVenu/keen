SET search_path TO keen, public;

ALTER TABLE conversation_sessions
  ADD COLUMN external_user_scope varchar(255) NOT NULL DEFAULT '',
  ADD COLUMN ordered_by_client boolean,
  ADD COLUMN last_turn_sequence integer NOT NULL DEFAULT 0,
  ADD COLUMN history_version integer NOT NULL DEFAULT 0;
ALTER TABLE conversation_sessions DROP CONSTRAINT conversation_sessions_tenant_id_assistant_id_external_sessi_key;
ALTER TABLE conversation_sessions ADD CONSTRAINT conversation_sessions_external_identity
  UNIQUE (tenant_id, assistant_id, external_session_id, external_user_scope);

ALTER TABLE interactions
  ADD COLUMN turn_sequence integer CHECK (turn_sequence > 0),
  ADD COLUMN delivery_status text CHECK (delivery_status IN ('ASSUMED','CONFIRMED')),
  ADD COLUMN delivered_answer text;
CREATE UNIQUE INDEX interactions_turn ON interactions (tenant_id, assistant_id, session_id, turn_sequence DESC)
  WHERE turn_sequence IS NOT NULL;
CREATE INDEX interactions_visible_turn ON interactions (tenant_id, assistant_id, session_id, turn_sequence DESC)
  WHERE turn_sequence IS NOT NULL AND delivery_status IS NOT NULL AND content_purged_at IS NULL;
ALTER TABLE evaluations ADD COLUMN conversation_summary text;

GRANT SELECT (id, tenant_id, history_version), UPDATE (history_version) ON conversation_sessions TO keen_worker;
GRANT UPDATE (delivery_status, delivered_answer) ON interactions TO keen_worker;
GRANT UPDATE (conversation_summary) ON evaluations TO keen_worker;
