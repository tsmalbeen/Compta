-- =====================================================================
-- Ma Compta : installation de la base Supabase (plusieurs comptas, une ou plusieurs par compte)
-- À lancer une fois : Supabase › SQL Editor › New query › coller ce fichier › Run.
-- Peut être relancé sans danger : rien n'est effacé.
--
-- Les comptes utilisateurs (email + mot de passe) sont gérés par Supabase (Authentication) :
-- aucun mot de passe n'est stocké dans ces tables.
-- =====================================================================

-- 1) Les comptas : chacune appartient au compte qui l'a créée
create table if not exists public.comptas (
  id           bigint generated always as identity primary key,
  nom          text not null default 'Ma compta' check (length(nom) between 1 and 100),
  proprietaire uuid not null default auth.uid() references auth.users (id) on delete cascade,
  data         jsonb not null,
  version      int not null default 1,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  updated_by   text
);
create index if not exists comptas_proprietaire on public.comptas (proprietaire);

-- 2) Les partages : le propriétaire donne accès à d'autres personnes, par leur email
create table if not exists public.partages (
  compta_id bigint not null references public.comptas (id) on delete cascade,
  email     text not null check (email = lower(email) and email like '%@%'),
  role      text not null default 'lecteur' check (role in ('editeur', 'lecteur')),
  primary key (compta_id, email)
);

-- 3) Rôle de la personne connectée sur une compta : proprietaire / editeur / lecteur / null
create or replace function public.mon_role(cid bigint) returns text
language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from comptas c where c.id = cid and c.proprietaire = auth.uid()) then 'proprietaire'
    else (select p.role from partages p where p.compta_id = cid and p.email = lower(auth.jwt() ->> 'email'))
  end
$$;

-- 4) Liste des comptas accessibles, avec le rôle (utilisée par l'écran « Choisir une compta »)
create or replace function public.mes_comptas()
returns table (id bigint, nom text, role text, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select c.id, c.nom, public.mon_role(c.id), c.updated_at
  from comptas c
  where c.proprietaire = auth.uid()
     or exists (select 1 from partages p where p.compta_id = c.id and p.email = lower(auth.jwt() ->> 'email'))
  order by c.nom, c.id
$$;

-- 5) Sécurité (Row Level Security) : chacun ne voit que ce à quoi il a droit
alter table public.comptas  enable row level security;
alter table public.partages enable row level security;

drop policy if exists "voir ses comptas" on public.comptas;
create policy "voir ses comptas" on public.comptas
  for select to authenticated using (proprietaire = auth.uid() or public.mon_role(id) is not null);

drop policy if exists "creer une compta" on public.comptas;
create policy "creer une compta" on public.comptas
  for insert to authenticated with check (
    proprietaire = auth.uid()
    and (select count(*) from public.comptas c where c.proprietaire = auth.uid()) < 10  -- 10 comptas max par compte
  );

drop policy if exists "modifier ses comptas" on public.comptas;
create policy "modifier ses comptas" on public.comptas
  for update to authenticated
  using (public.mon_role(id) in ('proprietaire', 'editeur'))
  with check (public.mon_role(id) in ('proprietaire', 'editeur'));

drop policy if exists "supprimer ses comptas" on public.comptas;
create policy "supprimer ses comptas" on public.comptas
  for delete to authenticated using (proprietaire = auth.uid());

drop policy if exists "voir les partages" on public.partages;
create policy "voir les partages" on public.partages
  for select to authenticated using (
    public.mon_role(compta_id) = 'proprietaire' or email = lower(auth.jwt() ->> 'email'));

drop policy if exists "gerer les partages" on public.partages;
create policy "gerer les partages" on public.partages
  for all to authenticated
  using (public.mon_role(compta_id) = 'proprietaire')
  with check (public.mon_role(compta_id) = 'proprietaire');

-- 6) Droits : les visiteurs non connectés n'ont accès à rien (sauf une lecture qui leur renvoie
--    toujours une liste vide : elle sert au réveil automatique de la base) ; personne ne peut
--    changer le propriétaire d'une compta.
revoke all on public.comptas, public.partages from anon;
grant select on public.comptas to anon;
revoke all on public.comptas, public.partages from authenticated;
grant select, insert, delete on public.comptas to authenticated;
grant update (nom, data, version, updated_at, updated_by) on public.comptas to authenticated;
grant select, insert, update, delete on public.partages to authenticated;
revoke execute on function public.mes_comptas() from anon, public;
revoke execute on function public.mon_role(bigint) from anon, public;
grant execute on function public.mes_comptas() to authenticated;
grant execute on function public.mon_role(bigint) to authenticated;
