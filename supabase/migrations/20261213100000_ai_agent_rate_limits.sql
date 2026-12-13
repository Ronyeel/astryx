create table public.ai_request_events (
    id bigint generated always as identity primary key,
    user_id uuid not null references auth.users (id) on delete cascade,
    created_at timestamptz not null default now()
);

create index ai_request_events_user_created_idx
    on public.ai_request_events (user_id, created_at desc);
create index ai_request_events_created_idx
    on public.ai_request_events (created_at desc);

alter table public.ai_request_events enable row level security;
revoke all on table public.ai_request_events from anon, authenticated;

create table public.ai_agent_runs (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    step_count integer not null default 0 check (step_count between 0 and 4),
    created_at timestamptz not null default now(),
    completed_at timestamptz
);

create index ai_agent_runs_user_created_idx
    on public.ai_agent_runs (user_id, created_at desc);

alter table public.ai_agent_runs enable row level security;
revoke all on table public.ai_agent_runs from anon, authenticated;

create or replace function public.start_ai_run(p_user_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    current_day date := timezone('utc', now())::date;
    recent_global_count bigint;
    recent_user_count bigint;
    global_count integer;
    user_count integer;
    run_id uuid;
begin
    perform pg_advisory_xact_lock(819204, 1);

    delete from public.ai_request_events
    where created_at < now() - interval '1 day';
    delete from public.ai_agent_runs
    where created_at < now() - interval '10 minutes';

    select count(*) into recent_global_count
    from public.ai_request_events
    where created_at > now() - interval '1 minute';

    select count(*) into recent_user_count
    from public.ai_request_events
    where user_id = p_user_id
      and created_at > now() - interval '1 minute';

    if recent_global_count >= 30 or recent_user_count >= 4 then
        return null;
    end if;

    insert into public.ai_global_usage_daily (usage_day, request_count)
    values (current_day, 1)
    on conflict (usage_day) do update
        set request_count = public.ai_global_usage_daily.request_count + 1
        where public.ai_global_usage_daily.request_count < 200
    returning request_count into global_count;

    if global_count is null then
        return null;
    end if;

    insert into public.ai_user_usage_daily (usage_day, user_id, request_count)
    values (current_day, p_user_id, 1)
    on conflict (usage_day, user_id) do update
        set request_count = public.ai_user_usage_daily.request_count + 1
        where public.ai_user_usage_daily.request_count < 20
    returning request_count into user_count;

    if user_count is null then
        update public.ai_global_usage_daily
        set request_count = request_count - 1
        where usage_day = current_day;
        return null;
    end if;

    insert into public.ai_request_events (user_id)
    values (p_user_id);

    insert into public.ai_agent_runs (user_id)
    values (p_user_id)
    returning id into run_id;

    return run_id;
end;
$$;

create or replace function public.continue_ai_run(p_user_id uuid, p_run_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    allowed boolean := false;
begin
    update public.ai_agent_runs
    set step_count = step_count + 1
    where id = p_run_id
      and user_id = p_user_id
      and completed_at is null
      and created_at > now() - interval '10 minutes'
      and step_count < 4
    returning true into allowed;

    return coalesce(allowed, false);
end;
$$;

create or replace function public.finish_ai_run(p_user_id uuid, p_run_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
    update public.ai_agent_runs
    set completed_at = now()
    where id = p_run_id
      and user_id = p_user_id
      and completed_at is null;
$$;

revoke all on function public.start_ai_run(uuid) from public, anon, authenticated;
revoke all on function public.continue_ai_run(uuid, uuid) from public, anon, authenticated;
revoke all on function public.finish_ai_run(uuid, uuid) from public, anon, authenticated;
grant execute on function public.start_ai_run(uuid) to service_role;
grant execute on function public.continue_ai_run(uuid, uuid) to service_role;
grant execute on function public.finish_ai_run(uuid, uuid) to service_role;
