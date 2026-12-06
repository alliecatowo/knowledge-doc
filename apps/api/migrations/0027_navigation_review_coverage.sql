ALTER TABLE hosted_review ADD COLUMN navigation_total INTEGER;
ALTER TABLE hosted_review ADD COLUMN navigation_assessed INTEGER
  CHECK ((navigation_total IS NULL AND navigation_assessed IS NULL) OR
    (typeof(navigation_total) = 'integer' AND typeof(navigation_assessed) = 'integer'
     AND navigation_assessed >= 1 AND navigation_assessed <= navigation_total));
