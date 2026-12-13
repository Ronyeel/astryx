create table public.ai_user_usage_daily (
    usage_day date not null,
    user_id uuid not null references auth.users (id) on delete cascade,
    request_count integer not null default 0 check (request_count >= 0),
    primary key (usage_day, user_id)
);

create table public.ai_global_usage_daily (
    usage_day date primary key,
    request_count integer not null default 0 check (request_count >= 0)
);

alter table public.ai_user_usage_daily enable row level security;
alter table public.ai_global_usage_daily enable row level security;

revoke all on table public.ai_user_usage_daily from anon, authenticated;
revoke all on table public.ai_global_usage_daily from anon, authenticated;

create or replace function public.consume_ai_request(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    current_day date := timezone('utc', now())::date;
    global_count integer;
    user_count integer;
begin
    insert into public.ai_global_usage_daily (usage_day, request_count)
    values (current_day, 1)
    on conflict (usage_day) do update
        set request_count = public.ai_global_usage_daily.request_count + 1
        where public.ai_global_usage_daily.request_count < 200
    returning request_count into global_count;

    if global_count is null then
        return false;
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
        return false;
    end if;

    return true;
end;
$$;

revoke all on function public.consume_ai_request(uuid) from public, anon, authenticated;
grant execute on function public.consume_ai_request(uuid) to service_role;
