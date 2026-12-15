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

-- =====================================================================
-- 7) Les opérations : une ligne par opération
--    « id » est le numéro de l'opération (N° de pièce) : un entier attribué par la base,
--    1, 2, 3… dans chaque compta, jamais réutilisé (même après une suppression).
--    C'est lui qui apparaît partout : liste, compte rendu AG, exports CSV.
-- =====================================================================
alter table public.comptas add column if not exists prochain_numero int not null default 1;

create table if not exists public.operations (
  compta_id         bigint not null references public.comptas (id) on delete cascade,
  id                int not null check (id > 0),
  date              date not null,
  type              text not null check (type in ('recette', 'depense', 'transfert')),
  montant           bigint not null check (montant > 0),           -- en centimes
  compte            text not null check (compte in ('banque', 'caisse')),
  libelle           text not null default '' check (length(libelle) <= 200),
  categorie         text not null default '' check (length(categorie) <= 80),
  moyen             text not null default '' check (length(moyen) <= 40),
  note              text not null default '' check (length(note) <= 1000),
  encaisse          boolean not null default true,
  date_encaissement date,
  version           int not null default 1,                         -- anti-écrasement
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  updated_by        text,
  primary key (compta_id, id)
);
create index if not exists operations_date on public.operations (compta_id, date);

-- numéro attribué par la base à chaque nouvelle opération (sauf import, qui garde les numéros)
create or replace function public.numeroter_operation() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.id is null then
    update comptas set prochain_numero = prochain_numero + 1
      where id = new.compta_id returning prochain_numero - 1 into new.id;
  else
    update comptas set prochain_numero = greatest(prochain_numero, new.id + 1) where id = new.compta_id;
  end if;
  if new.id is null then raise exception 'compta inconnue'; end if;
  return new;
end $$;
drop trigger if exists numeroter_operation on public.operations;
create trigger numeroter_operation before insert on public.operations
  for each row execute function public.numeroter_operation();

alter table public.operations enable row level security;

drop policy if exists "voir les operations" on public.operations;
create policy "voir les operations" on public.operations
  for select to authenticated using (public.mon_role(compta_id) is not null);

drop policy if exists "saisir des operations" on public.operations;
create policy "saisir des operations" on public.operations
  for all to authenticated
  using (public.mon_role(compta_id) in ('proprietaire', 'editeur'))
  with check (public.mon_role(compta_id) in ('proprietaire', 'editeur'));

revoke all on public.operations from anon, authenticated;
grant select, delete on public.operations to authenticated;
grant insert (compta_id, date, type, montant, compte, libelle, categorie, moyen, note, encaisse,
              date_encaissement, updated_by) on public.operations to authenticated;
grant update (date, type, montant, compte, libelle, categorie, moyen, note, encaisse,
              date_encaissement, version, updated_at, updated_by) on public.operations to authenticated;
revoke execute on function public.numeroter_operation() from anon, authenticated, public;

-- Import (sauvegarde ou export de la version PC) : remplace toutes les opérations d'une compta
-- en gardant leurs numéros, en une seule fois (tout ou rien).
create or replace function public.importer_operations(cid bigint, ops jsonb, prochain int default 1)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if public.mon_role(cid) not in ('proprietaire', 'editeur') or public.mon_role(cid) is null then
    raise exception 'Vous n''avez pas le droit de modifier cette compta.';
  end if;
  delete from operations where compta_id = cid;
  update comptas set prochain_numero = 1 where id = cid;
  insert into operations (compta_id, id, date, type, montant, compte, libelle, categorie, moyen, note,
                          encaisse, date_encaissement, created_at, updated_at, updated_by)
  select cid, (o->>'id')::int, (o->>'date')::date, o->>'type', (o->>'montant')::bigint, o->>'compte',
         coalesce(o->>'libelle', ''), coalesce(o->>'categorie', ''), coalesce(o->>'moyen', ''),
         coalesce(o->>'note', ''), coalesce(o->>'encaisse', '1') in ('1', 'true'),
         nullif(o->>'date_encaissement', '')::date,
         coalesce(nullif(o->>'created_at', '')::timestamptz, now()),
         coalesce(nullif(o->>'updated_at', '')::timestamptz, now()),
         auth.jwt() ->> 'email'
  from jsonb_array_elements(ops) o;
  get diagnostics n = row_count;
  update comptas set prochain_numero = greatest(prochain_numero, coalesce(prochain, 1)) where id = cid;
  return n;
end $$;
revoke execute on function public.importer_operations(bigint, jsonb, int) from anon, public;
grant execute on function public.importer_operations(bigint, jsonb, int) to authenticated;

-- Reprise des comptas créées avant cette version (opérations rangées dans « data ») :
-- elles passent dans la table, avec leurs numéros, puis sont retirées de « data ».
do $$
declare c record;
begin
  for c in select id, data from public.comptas where data ? 'operations' loop
    insert into public.operations (compta_id, id, date, type, montant, compte, libelle, categorie, moyen,
                                   note, encaisse, date_encaissement, created_at, updated_at)
    select c.id, (o->>'id')::int, (o->>'date')::date, o->>'type', (o->>'montant')::bigint,
           coalesce(o->>'compte', 'banque'), coalesce(o->>'libelle', ''), coalesce(o->>'categorie', ''),
           coalesce(o->>'moyen', ''), coalesce(o->>'note', ''), coalesce(o->>'encaisse', '1') in ('1', 'true'),
           nullif(o->>'date_encaissement', '')::date,
           coalesce(nullif(o->>'created_at', '')::timestamptz, now()),
           coalesce(nullif(o->>'updated_at', '')::timestamptz, now())
    from jsonb_array_elements(c.data->'operations') o
    on conflict do nothing;
    update public.comptas
       set prochain_numero = greatest(prochain_numero, coalesce((c.data->>'nextId')::int, 1)),
           data = (c.data - 'operations' - 'nextId') || '{"format": 2}',
           version = version + 1
     where id = c.id;
  end loop;
end $$;

-- =====================================================================
-- 8) Comptes libres (banque, caisse, livret d'épargne…) : chaque compta crée, nomme, renomme
--    et supprime ses propres comptes (liste rangée dans comptas.data → settings.comptes).
--    Une opération indique son compte ; un transfert indique aussi le compte d'arrivée (« vers »).
-- =====================================================================
alter table public.operations add column if not exists vers text;
alter table public.operations drop constraint if exists operations_compte_check;
alter table public.operations drop constraint if exists operations_vers_check;
alter table public.operations drop constraint if exists operations_compte_format;
alter table public.operations add constraint operations_compte_format
  check (length(compte) between 1 and 40 and (vers is null or length(vers) between 1 and 40));
-- anciens transferts : l'autre compte était implicite (banque ↔ caisse)
update public.operations set vers = case compte when 'banque' then 'caisse' else 'banque' end
  where type = 'transfert' and vers is null;
alter table public.operations drop constraint if exists operations_transfert_vers;
alter table public.operations add constraint operations_transfert_vers
  check ((type = 'transfert') = (vers is not null) and (vers is null or vers <> compte));

grant insert (vers) on public.operations to authenticated;
grant update (vers) on public.operations to authenticated;

create or replace function public.importer_operations(cid bigint, ops jsonb, prochain int default 1)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if public.mon_role(cid) is null or public.mon_role(cid) not in ('proprietaire', 'editeur') then
    raise exception 'Vous n''avez pas le droit de modifier cette compta.';
  end if;
  delete from operations where compta_id = cid;
  update comptas set prochain_numero = 1 where id = cid;
  insert into operations (compta_id, id, date, type, montant, compte, vers, libelle, categorie, moyen, note,
                          encaisse, date_encaissement, created_at, updated_at, updated_by)
  select cid, (o->>'id')::int, (o->>'date')::date, o->>'type', (o->>'montant')::bigint, o->>'compte',
         case when o->>'type' = 'transfert'
              then coalesce(nullif(o->>'vers', ''), case o->>'compte' when 'banque' then 'caisse' else 'banque' end)
         end,
         coalesce(o->>'libelle', ''), coalesce(o->>'categorie', ''), coalesce(o->>'moyen', ''),
         coalesce(o->>'note', ''), coalesce(o->>'encaisse', '1') in ('1', 'true'),
         nullif(o->>'date_encaissement', '')::date,
         coalesce(nullif(o->>'created_at', '')::timestamptz, now()),
         coalesce(nullif(o->>'updated_at', '')::timestamptz, now()),
         auth.jwt() ->> 'email'
  from jsonb_array_elements(ops) o;
  get diagnostics n = row_count;
  update comptas set prochain_numero = greatest(prochain_numero, coalesce(prochain, 1)) where id = cid;
  return n;
end $$;
revoke execute on function public.importer_operations(bigint, jsonb, int) from anon, public;
grant execute on function public.importer_operations(bigint, jsonb, int) to authenticated;
