-- Fair rolling 5-hour and weekly AI usage quota functions backed by ai_request_events.
-- Retention is 7 days so both windows compute exact oldest-event reset timestamps.

create or replace function public.get_ai_quota(
    p_user_id uuid,
    p_limit_5h integer default 40,
    p_limit_weekly integer default 200
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    now_ts timestamptz := now();
    used_5h integer;
    oldest_5h timestamptz;
    used_weekly integer;
    oldest_weekly timestamptz;
begin
    select count(*)::integer, min(created_at)
    into used_5h, oldest_5h
    from public.ai_request_events
    where user_id = p_user_id
      and created_at > now_ts - interval '5 hours';

    select count(*)::integer, min(created_at)
    into used_weekly, oldest_weekly
    from public.ai_request_events
    where user_id = p_user_id
      and created_at > now_ts - interval '7 days';

    return jsonb_build_object(
        'allowed', (used_5h < p_limit_5h and used_weekly < p_limit_weekly),
        'window5hUsed', used_5h,
        'window5hLimit', p_limit_5h,
        'window5hResetAt', case when oldest_5h is not null then oldest_5h + interval '5 hours' else null end,
        'weeklyUsed', used_weekly,
        'weeklyLimit', p_limit_weekly,
        'weeklyResetAt', case when oldest_weekly is not null then oldest_weekly + interval '7 days' else null end
    );
end;
$$;

create or replace function public.consume_ai_quota(
    p_user_id uuid,
    p_limit_5h integer default 40,
    p_limit_weekly integer default 200
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    now_ts timestamptz := now();
    used_5h integer;
    oldest_5h timestamptz;
    used_weekly integer;
    oldest_weekly timestamptz;
begin
    -- Serialize per-user quota checks without blocking unrelated users.
    perform pg_advisory_xact_lock(819205, hashtext(p_user_id::text));

    delete from public.ai_request_events
    where user_id = p_user_id
      and created_at < now_ts - interval '7 days';

    select count(*)::integer, min(created_at)
    into used_5h, oldest_5h
    from public.ai_request_events
    where user_id = p_user_id
      and created_at > now_ts - interval '5 hours';

    select count(*)::integer, min(created_at)
    into used_weekly, oldest_weekly
    from public.ai_request_events
    where user_id = p_user_id
      and created_at > now_ts - interval '7 days';

    if used_5h >= p_limit_5h or used_weekly >= p_limit_weekly then
        return jsonb_build_object(
            'allowed', false,
            'window5hUsed', used_5h,
            'window5hLimit', p_limit_5h,
            'window5hResetAt', case when oldest_5h is not null then oldest_5h + interval '5 hours' else null end,
            'weeklyUsed', used_weekly,
            'weeklyLimit', p_limit_weekly,
            'weeklyResetAt', case when oldest_weekly is not null then oldest_weekly + interval '7 days' else null end
        );
    end if;

    insert into public.ai_request_events (user_id, created_at)
    values (p_user_id, now_ts);

    used_5h := used_5h + 1;
    used_weekly := used_weekly + 1;
    oldest_5h := coalesce(oldest_5h, now_ts);
    oldest_weekly := coalesce(oldest_weekly, now_ts);

    return jsonb_build_object(
        'allowed', true,
        'window5hUsed', used_5h,
        'window5hLimit', p_limit_5h,
        'window5hResetAt', oldest_5h + interval '5 hours',
        'weeklyUsed', used_weekly,
        'weeklyLimit', p_limit_weekly,
        'weeklyResetAt', oldest_weekly + interval '7 days'
    );
end;
$$;

revoke all on function public.get_ai_quota(uuid, integer, integer) from public, anon, authenticated;
revoke all on function public.consume_ai_quota(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.get_ai_quota(uuid, integer, integer) to service_role;
grant execute on function public.consume_ai_quota(uuid, integer, integer) to service_role;
