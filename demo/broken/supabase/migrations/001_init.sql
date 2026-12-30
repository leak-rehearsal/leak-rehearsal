create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  phone text,
  role text not null default 'member',
  credits int not null default 0
);
alter table public.profiles enable row level security;
create policy "profiles readable" on public.profiles for select using (auth.role() = 'authenticated');
create policy "own profile update" on public.profiles for update using (auth.uid() = id);

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  customer_email text not null,
  amount_cents int not null
);

create table public.notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  body text
);
alter table public.notes enable row level security;
create policy "read own" on public.notes for select using (auth.uid() = user_id);
create policy "insert notes" on public.notes for insert to authenticated with check (true);
create policy "update own" on public.notes for update using (auth.uid() = user_id);
create policy "delete own" on public.notes for delete using (auth.uid() = user_id);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  total_cents int not null,
  status text not null default 'pending'
);
alter table public.orders enable row level security;
create policy "own orders" on public.orders for select using (auth.uid() = user_id);

create view public.order_summary as
  select user_id, count(*) as orders, sum(total_cents) as total_cents from public.orders group by user_id;

create table public.plans (id text primary key, name text, price_cents int);
alter table public.plans enable row level security;
create policy "plans are public" on public.plans for select using (true);

create function public.export_customers() returns table (email text) language sql security definer as
  $$ select email from auth.users $$;

insert into storage.buckets (id, name, public) values ('passports', 'passports', true), ('avatars', 'avatars', true);
create policy "own uploads" on storage.objects for select using (auth.uid()::text = (storage.foldername(name))[1]);
