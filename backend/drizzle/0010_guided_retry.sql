SET LOCAL search_path = keen, public;

ALTER TABLE evaluations ADD COLUMN reframed_question text;

-- Preserve historical response metadata and identifiers. Copy the stored original question
-- and correction only while the interaction content is still under retention.
UPDATE evaluations e
SET reframed_question = retry.reframed,
    response = e.response || jsonb_build_object(
      'reframedQuestion', retry.reframed,
      'explanation', e.reason_message,
      'retryCount', e.attempt_number,
      'maxRetries', retry.max_retries,
      'contentExpired', retry.expired
    )
FROM (
  SELECT ev.id, i.max_retries, i.content_purged_at IS NOT NULL AS expired,
    CASE WHEN ev.decision = 'RETRY' AND i.content_purged_at IS NULL
      THEN i.question || E'\n\n' ||
        coalesce(nullif(btrim(ev.retry_instruction), ''), 'Answer every requested part and identify any unavailable information.')
    END AS reframed
  FROM evaluations ev JOIN interactions i ON i.tenant_id = ev.tenant_id AND i.id = ev.interaction_id
  WHERE ev.processing_status = 'COMPLETED'
) retry
WHERE e.id = retry.id;

ALTER TABLE evaluations ADD CONSTRAINT evaluations_retry_reframed_question CHECK (
  (decision IS DISTINCT FROM 'RETRY' AND reframed_question IS NULL)
  OR (decision IS NOT DISTINCT FROM 'RETRY' AND (
    (reframed_question IS NOT NULL AND length(btrim(reframed_question)) > 0
      AND (response->>'reframedQuestion') IS NOT DISTINCT FROM reframed_question)
    OR (reframed_question IS NULL AND (response->>'contentExpired') IS NOT DISTINCT FROM 'true')
  ))
);
