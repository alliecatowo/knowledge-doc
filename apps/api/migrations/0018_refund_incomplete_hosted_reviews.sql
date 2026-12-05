-- Preserve provider-attempt receipts while returning included credits for undelivered reviews.
UPDATE usage_reservation AS u SET status='released',actual_cost=NULL
WHERE u.billing_kind='hosted' AND u.status!='released' AND EXISTS (
  SELECT 1 FROM hosted_review h WHERE h.workspace_id=u.workspace_id AND h.id=u.effect_id
    AND h.provider='cloudflare' AND h.state IN ('uncertain','failed')
);
