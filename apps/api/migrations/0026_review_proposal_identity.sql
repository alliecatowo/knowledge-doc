-- Reader findings identify a pair of passages. Different reviews of those
-- passages may propose different edits, including within the same assessment.
DROP INDEX one_run_per_head_proposal;
CREATE UNIQUE INDEX one_deterministic_proposal_per_run_finding ON proposal(run_id,engine_id)
  WHERE hosted_review_id IS NULL;
CREATE UNIQUE INDEX one_reader_proposal_per_review_finding ON proposal(run_id,hosted_review_id,engine_id)
  WHERE hosted_review_id IS NOT NULL;
