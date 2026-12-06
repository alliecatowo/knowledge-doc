-- Kept only with a completed review's expiring, source-bearing detail.
ALTER TABLE hosted_review ADD COLUMN page_path TEXT CHECK (
  page_path IS NULL OR (state='completed' AND length(page_path) BETWEEN 1 AND 190)
);
ALTER TABLE hosted_review ADD COLUMN page_patch_allowed INTEGER CHECK (
  (page_path IS NULL AND page_patch_allowed IS NULL)
  OR (page_path IS NOT NULL AND page_patch_allowed IS NOT NULL AND page_patch_allowed IN (0,1))
);

-- An older Worker's retention update may only know how to erase findings_json.
CREATE TRIGGER erase_review_page_with_findings
AFTER UPDATE OF findings_json, page_path ON hosted_review
WHEN NEW.findings_json IS NULL AND NEW.page_path IS NOT NULL
BEGIN
  UPDATE hosted_review SET page_path=NULL,page_patch_allowed=NULL WHERE id=NEW.id;
END;
