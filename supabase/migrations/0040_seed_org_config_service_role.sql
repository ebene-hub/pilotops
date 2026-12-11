-- 0040_seed_org_config_service_role.sql
-- The stream-gateway (service_role) calls seed_org_config when provisioning
-- orgs via /platform/create-org and /platform/create-demo-pilot. 0009 only
-- granted EXECUTE to authenticated — mirror platform_set_pilot_code (0037).

grant execute on function seed_org_config(uuid) to service_role;
