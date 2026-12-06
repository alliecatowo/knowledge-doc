ALTER TABLE hosted_review ADD COLUMN finding_count INTEGER
  CHECK(finding_count IS NULL OR finding_count BETWEEN 0 AND 3);

-- Older receipts with erased passages have no recoverable count.
UPDATE hosted_review SET finding_count=json_array_length(findings_json)
WHERE state='completed' AND CASE WHEN json_valid(findings_json) THEN
  json_type(findings_json)='array' AND json_array_length(findings_json) BETWEEN 0 AND 3 END;
