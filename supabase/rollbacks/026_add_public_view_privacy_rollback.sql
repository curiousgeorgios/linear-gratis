ALTER TABLE public_views
  DROP COLUMN IF EXISTS hide_personal_details,
  DROP COLUMN IF EXISTS hidden_names,
  DROP COLUMN IF EXISTS review_issues_after,
  DROP COLUMN IF EXISTS published_label_id;
