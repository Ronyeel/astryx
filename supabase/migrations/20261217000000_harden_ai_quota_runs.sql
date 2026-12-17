-- Harden rolling AI quota enforcement by binding continuation turns (runId)
-- to server-issued ai_agent_runs rows, and drop superseded daily quota tables.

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
    new_run_id uuid;
begin
    -- Serialize per-user quota checks without blocking unrelated users.
    perform pg_advisory_xact_lock(819205, hashtext(p_user_id::text));

    delete from public.ai_request_events
    where user_id = p_user_id
      and created_at < now_ts - interval '7 days';

    delete from public.ai_agent_runs
    where user_id = p_user_id
      and created_at < now_ts - interval '15 minutes';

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
            'runId', null,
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

    insert into public.ai_agent_runs (user_id, step_count, created_at)
    values (p_user_id, 0, now_ts)
    returning id into new_run_id;

    used_5h := used_5h + 1;
    used_weekly := used_weekly + 1;
    oldest_5h := coalesce(oldest_5h, now_ts);
    oldest_weekly := coalesce(oldest_weekly, now_ts);

    return jsonb_build_object(
        'allowed', true,
        'runId', new_run_id,
        'window5hUsed', used_5h,
        'window5hLimit', p_limit_5h,
        'window5hResetAt', oldest_5h + interval '5 hours',
        'weeklyUsed', used_weekly,
        'weeklyLimit', p_limit_weekly,
        'weeklyResetAt', oldest_weekly + interval '7 days'
    );
end;
$$;

revoke all on function public.consume_ai_quota(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_ai_quota(uuid, integer, integer) to service_role;

-- Remove superseded daily-limit functions and tables replaced by rolling 5h/weekly quotas.
drop function if exists public.consume_ai_request(uuid);
drop function if exists public.start_ai_run(uuid);
drop table if exists public.ai_user_usage_daily;
drop table if exists public.ai_global_usage_daily;
