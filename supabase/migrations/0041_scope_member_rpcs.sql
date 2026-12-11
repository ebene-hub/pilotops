-- 0041_scope_member_rpcs.sql
-- set_member_admin (0003) and set_member_roles (0005) predate multi-tenancy and
-- were never re-scoped. Both are SECURITY DEFINER, so RLS doesn't apply:
--   • an admin of org A could promote / re-role a profile in org B;
--   • set_member_roles matched roles by name across ALL orgs (roles are per-org
--     since 0009), attaching every org's "Pilot" etc. to the member.
-- Re-create both, restricted to the caller's own org (auth_org()).

create or replace function set_member_admin(p_profile uuid, p_is_admin boolean, p_admin_role text default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if not auth_is_admin() then raise exception 'not authorized'; end if;
  if not exists (select 1 from profiles where id = p_profile and org_id = auth_org()) then
    raise exception 'member not found';
  end if;
  update profiles set is_admin = p_is_admin, admin_role = p_admin_role
   where id = p_profile and org_id = auth_org();
end; $$;
grant execute on function set_member_admin(uuid, boolean, text) to authenticated;

create or replace function set_member_roles(p_profile uuid, p_roles text[])
returns void language plpgsql security definer set search_path = public, extensions as $$
declare v_org uuid := auth_org();
begin
  if not auth_is_admin() then raise exception 'not authorized'; end if;
  if not exists (select 1 from profiles where id = p_profile and org_id = v_org) then
    raise exception 'member not found';
  end if;
  delete from member_roles where profile_id = p_profile;
  insert into member_roles(profile_id, role_id, org_id)
    select p_profile, r.id, v_org from roles r
     where r.org_id = v_org and r.name = any(p_roles)
  on conflict do nothing;
end; $$;
grant execute on function set_member_roles(uuid, text[]) to authenticated;

-- Clean up cross-org role links already written by the old set_member_roles.
delete from member_roles mr
 using roles r, profiles p
 where r.id = mr.role_id and p.id = mr.profile_id
   and r.org_id is distinct from p.org_id;
