-- =====================================================================
-- Ma Compta : installation de la base Supabase (à lancer UNE seule fois)
-- Supabase › SQL Editor › New query › coller tout ce fichier › Run
-- =====================================================================

-- 1) Qui a accès : une ligne par personne (même email que son compte Supabase)
--    role = 'editeur' (peut saisir) ou 'lecteur' (consultation seule)
create table if not exists public.membres (
  email text primary key,
  role  text not null default 'lecteur' check (role in ('editeur', 'lecteur'))
);

-- 2) Les données de la compta : une seule ligne (id = 1) qui contient tout
create table if not exists public.compta (
  id         int primary key default 1 check (id = 1),
  data       jsonb not null,
  version    int not null default 1,
  updated_at timestamptz not null default now(),
  updated_by text
);

-- 3) Sécurité : personne ne voit ni ne modifie rien sans être dans « membres »
alter table public.membres enable row level security;
alter table public.compta  enable row level security;

create or replace function public.mon_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.membres where lower(email) = lower(auth.jwt() ->> 'email')
$$;

drop policy if exists "voir son propre role" on public.membres;
create policy "voir son propre role" on public.membres
  for select to authenticated using (lower(email) = lower(auth.jwt() ->> 'email'));

drop policy if exists "lecture par les membres" on public.compta;
create policy "lecture par les membres" on public.compta
  for select to authenticated using (public.mon_role() is not null);

drop policy if exists "modification par les editeurs" on public.compta;
create policy "modification par les editeurs" on public.compta
  for update to authenticated using (public.mon_role() = 'editeur') with check (public.mon_role() = 'editeur');

-- (les visiteurs non connectés gardent seulement le droit de « lire » compta, qui leur renvoie
--  toujours une liste vide grâce aux règles ci-dessus : cela sert au réveil automatique de la base)
revoke all on public.membres from anon;
revoke insert, update, delete on public.compta from anon;
grant select on public.membres to authenticated;
grant select, update on public.compta to authenticated;

-- 4) Données de départ (vides) : on importera ensuite la sauvegarde depuis l'application
insert into public.compta (id, data) values (1,
  '{"app":"ma-compta","format":1,"nextId":1,"operations":[],"settings":{"opening":null,"locks":{},"report":{"asso":"","tresorier":"","president":"","notes":{}}}}'
) on conflict (id) do nothing;

-- 5) Le trésorier : REMPLACER l'adresse ci-dessous par la vôtre avant de cliquer sur Run
insert into public.membres (email, role) values ('VOTRE_EMAIL@exemple.fr', 'editeur')
  on conflict (email) do update set role = excluded.role;

-- ---------------------------------------------------------------------
-- Plus tard, pour donner accès à quelqu'un (nouvelle requête, puis Run) :
--   insert into public.membres (email, role) values ('president@exemple.fr', 'lecteur');
-- Pour retirer un accès :
--   delete from public.membres where email = 'president@exemple.fr';
-- ---------------------------------------------------------------------
