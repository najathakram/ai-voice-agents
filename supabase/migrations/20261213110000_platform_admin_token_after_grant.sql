-- Launch I fix round 1 | A token issued before an admin was (re)granted is not an admin token.
-- `private.is_platform_admin()` (newest body: 20261213030000_platform_admin.sql) gains ONE rule and nothing else changes:
-- the jwt's `iat` must be at or after the second the admin row was written (`created_at`, compared as epoch seconds).
-- Why: when a lost phone is handled, the old device's session may still refresh and get a fresh aal2 totp token, and that
-- token would become admin again the moment the person is granted a second time. A grant after a delete writes a new
-- `created_at` (`platform_admin_grant_service` inserts; it only keeps the old time when the row was never deleted, a no-op
-- grant), so every token issued before the grant is refused. A missing, non-integer or junk `iat` fails closed, as `amr` does.
-- A token issued in the same second as the grant passes (the whole-second compare), which is the sign-in right after a grant.

create or replace function private.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
      select 1 from public.platform_admins a
      where a.user_id = (select auth.uid())
        and case when ((select auth.jwt()) ->> 'iat') ~ '^[0-9]{1,12}$'
                 then ((select auth.jwt()) ->> 'iat')::bigint >= floor(extract(epoch from a.created_at))
            end
    )
    and coalesce((select auth.jwt()) ->> 'aal', '') = 'aal2'
    and exists (
      select 1
      from jsonb_array_elements(
        case when jsonb_typeof((select auth.jwt()) -> 'amr') = 'array' then (select auth.jwt()) -> 'amr' else '[]'::jsonb end
      ) as e
      where jsonb_typeof(e) = 'object'
        and e ->> 'method' = 'totp'
        and (case when (e ->> 'timestamp') ~ '^[0-9]{1,12}$' then to_timestamp((e ->> 'timestamp')::bigint) end)
            between now() - interval '8 hours' and now() + interval '5 minutes'
    );
$$;
