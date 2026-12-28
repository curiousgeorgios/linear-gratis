-- Let a public view hide personal details and hold new issues for review.
--
-- hidden_names: extra names to hide, for people the source does not list.
-- review_issues_after: issues created after this time stay hidden until they
-- carry published_label_id. NULL shows every issue, as before.

ALTER TABLE public_views
  ADD COLUMN IF NOT EXISTS hide_personal_details BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS hidden_names TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS review_issues_after TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS published_label_id TEXT;
