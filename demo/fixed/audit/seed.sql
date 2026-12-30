insert into auth.users (id, email) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'alice@example.com'),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'bob@example.com');
insert into public.profiles (id, full_name, phone, credits) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'Alice', '555-0100', 10),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'Bob', '555-0101', 10);
insert into public.invoices (user_id, customer_email, amount_cents) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'client-a@example.com', 12000),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'client-b@example.com', 4500);
insert into public.notes (user_id, body) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'alice private note'),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'bob private note');
insert into public.orders (user_id, total_cents) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 9900),
  ('bbbbbbbb-0000-4000-8000-000000000002', 1900);
insert into public.plans values ('pro', 'Pro', 1900);
insert into storage.objects (bucket_id, name) values
  ('passports', 'aaaaaaaa-0000-4000-8000-000000000001/passport.jpg'),
  ('avatars', 'aaaaaaaa-0000-4000-8000-000000000001/me.png');
