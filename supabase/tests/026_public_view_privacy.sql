-- 026_public_view_privacy.sql
-- Verifies that views show everything by default, that saving "now" uses the
-- database clock, and that visitors cannot read the list of hidden names.

BEGIN;

DO $$
DECLARE
  user_a UUID := gen_random_uuid();
  org_id UUID := gen_random_uuid();
  view_id UUID;
  saved public_views;
  visible INTEGER;
BEGIN
  INSERT INTO auth.users (id, email, instance_id, aud, role)
  VALUES (user_a, 'a@test.local', '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated');
  INSERT INTO profiles (id, email) VALUES (user_a, 'a@test.local') ON CONFLICT (id) DO NOTHING;
  INSERT INTO organisations (id, name, slug, created_by)
    VALUES (org_id, 'T', 't-' || replace(org_id::text, '-', ''), user_a);
  INSERT INTO organisation_members (organisation_id, user_id, role)
    VALUES (org_id, user_a, 'owner');

  INSERT INTO public_views (user_id, organisation_id, name, slug, view_title)
  VALUES (user_a, org_id, 'v', 'privacy-' || substring(gen_random_uuid()::text, 1, 8), 'View')
  RETURNING id INTO view_id;
  SELECT * INTO saved FROM public_views WHERE id = view_id;
  IF saved.hide_personal_details OR saved.hidden_names <> '{}' OR saved.review_issues_after IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL: a new view does not show everything by default';
  END IF;

  -- The REST API reads a JSON body the same way.
  UPDATE public_views SET (hidden_names, review_issues_after) = (
    SELECT body.hidden_names, body.review_issues_after
    FROM json_populate_record(NULL::public_views, '{"hidden_names": ["Ann"], "review_issues_after": "now"}') AS body
  ) WHERE id = view_id;
  SELECT * INTO saved FROM public_views WHERE id = view_id;
  IF saved.review_issues_after IS DISTINCT FROM now() THEN
    RAISE EXCEPTION 'FAIL: "now" was saved as %, not the database time', saved.review_issues_after;
  END IF;

  SET LOCAL ROLE anon;
  BEGIN
    SELECT count(*) INTO visible FROM public_views WHERE id = view_id;
  EXCEPTION WHEN insufficient_privilege THEN
    visible := 0;
  END;
  RESET ROLE;
  IF visible > 0 THEN
    RAISE EXCEPTION 'FAIL: a visitor can read the hidden names of a view';
  END IF;

  RAISE NOTICE 'PASS: view privacy defaults, database clock and visitor access';
END $$;

ROLLBACK;
