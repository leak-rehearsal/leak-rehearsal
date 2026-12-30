drop policy "profiles readable" on public.profiles;
create policy "read own profile" on public.profiles for select to authenticated using (auth.uid() = id);
revoke update on public.profiles from anon, authenticated;
grant update (full_name, phone) on public.profiles to authenticated;

alter table public.invoices enable row level security;
create policy "own invoices" on public.invoices for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy "insert notes" on public.notes;
create policy "insert own notes" on public.notes for insert to authenticated with check (auth.uid() = user_id);

alter view public.order_summary set (security_invoker = true);

revoke execute on function public.export_customers() from public, anon, authenticated;

update storage.buckets set public = false where id = 'passports';
