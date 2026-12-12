SELECT
  (SELECT count(*)=5 FROM pg_class WHERE oid IN ('public.patient_addresses'::regclass,
    'public.patients_representatives'::regclass,'public.patient_care_plan_tasks'::regclass,
    'public.caregiver_members'::regclass,'public.audit_log'::regclass)
    AND relrowsecurity AND relforcerowsecurity
    AND relowner='mycaresight_schema_owner'::regrole) AS forced_child_rls,
  (SELECT count(*)=18 FROM pg_policy WHERE polrelid IN ('public.patient_addresses'::regclass,
    'public.patients_representatives'::regclass,'public.patient_care_plan_tasks'::regclass,
    'public.caregiver_members'::regclass,'public.audit_log'::regclass)) AS scoped_policy_inventory,
  EXISTS(SELECT 1 FROM pg_proc WHERE oid='public.care_actor_can_read_client(uuid,uuid)'::regprocedure
    AND NOT prosecdef AND proconfig @> ARRAY['search_path=pg_catalog, public']) AS invoker_read_helper,
  NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('mycaresight_app','mycaresight_jobs')
    AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolreplication))
    AND NOT pg_has_role('mycaresight_app','mycaresight_schema_owner','MEMBER')
    AND NOT pg_has_role('mycaresight_jobs','mycaresight_schema_owner','MEMBER') AS runtime_isolation,
  NOT EXISTS(SELECT 1 FROM unnest(ARRAY['mycaresight_app','mycaresight_jobs']) r(role_name)
    CROSS JOIN unnest(ARRAY['public.patient_addresses','public.patients_representatives',
      'public.patient_care_plan_tasks','public.caregiver_members']) t(table_name)
    WHERE has_table_privilege(r.role_name,t.table_name,'TRUNCATE,TRIGGER')) AS runtime_ddl_privileges_removed,
  NOT has_function_privilege('mycaresight_app','public.protect_caregiver_self_update()','EXECUTE')
    AND NOT has_function_privilege('mycaresight_jobs','public.protect_caregiver_self_update()','EXECUTE')
    AND has_function_privilege('mycaresight_app','public.care_actor_can_read_client(uuid,uuid)','EXECUTE')
    AND NOT EXISTS(SELECT 1 FROM pg_proc p,
      LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
      WHERE p.oid='public.care_actor_can_read_client(uuid,uuid)'::regprocedure
        AND acl.grantee=0 AND acl.privilege_type='EXECUTE') AS helper_execute_boundary,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.caregiver_members'::regclass
    AND tgname='care_members_self_fields' AND tgenabled='O' AND tgtype=19
    AND tgfoid='public.protect_caregiver_self_update()'::regprocedure) AS self_fields_guard,
  NOT has_table_privilege('mycaresight_app','public.audit_log','UPDATE,DELETE,TRUNCATE,TRIGGER')
    AND NOT has_any_column_privilege('mycaresight_app','public.audit_log','UPDATE')
    AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.audit_log'::regclass
      AND tgname='audit_history_append_only' AND tgenabled='A') AS append_only_retained,
  -- Whitespace-normalized source fingerprints detect weakened trigger/helper bodies.
  NOT EXISTS(SELECT 1 FROM (VALUES
    ('public.care_actor_can_read_client(uuid,uuid)','823afd875f15dc48d11cfa0ccc6f06d2','s'),
    ('public.protect_caregiver_self_update()','a800ef98176a9d21d34cad72e4c5e7b5','v')
  ) expected(signature,body_hash,volatility) LEFT JOIN pg_proc p ON p.oid=to_regprocedure(expected.signature)
    WHERE p.oid IS NULL OR p.prosecdef OR p.proowner<>'mycaresight_schema_owner'::regrole
      OR p.provolatile::text<>expected.volatility OR NOT coalesce(p.proconfig @> ARRAY['search_path=pg_catalog, public'],false)
      OR md5(regexp_replace(p.prosrc,'[[:space:]]','','g')) IS DISTINCT FROM expected.body_hash) AS actor_function_definitions,
  -- Verify role/command/USING/WITH CHECK, not merely the policy count.
  NOT EXISTS(SELECT 1 FROM (VALUES
    ('audit_log','care_audit_append','a','mycaresight_app,mycaresight_jobs','d41d8cd98f00b204e9800998ecf8427e','b326b5062b2f0e69046810717534cb09'),
    ('audit_log','care_audit_owner_insert','a','mycaresight_schema_owner','d41d8cd98f00b204e9800998ecf8427e','b326b5062b2f0e69046810717534cb09'),
    ('audit_log','care_audit_owner_read','r','mycaresight_schema_owner','b326b5062b2f0e69046810717534cb09','d41d8cd98f00b204e9800998ecf8427e'),
    ('audit_log','care_audit_read','r','mycaresight_app','c5a0a98734ed70effb80ed817c67d6e6','d41d8cd98f00b204e9800998ecf8427e'),
    ('caregiver_members','care_members_manage','*','mycaresight_app','6a7fa2af54be544078e6b80575d054ac','6a7fa2af54be544078e6b80575d054ac'),
    ('caregiver_members','care_members_owner','*','mycaresight_schema_owner','b326b5062b2f0e69046810717534cb09','b326b5062b2f0e69046810717534cb09'),
    ('caregiver_members','care_members_read','r','mycaresight_app','2c6f4463286fc18b07351a0059d2035e','d41d8cd98f00b204e9800998ecf8427e'),
    ('caregiver_members','care_members_self_update','w','mycaresight_app','cb365f5188ed9b96cfaadb0267453cd9','9aa64a51ea161c124f9ce9e87dba20cb'),
    ('caregiver_members','care_members_worker_read','r','mycaresight_jobs','c33282f8b7b14e2bdda91034a7323e0d','d41d8cd98f00b204e9800998ecf8427e'),
    ('patient_addresses','care_addresses_manage','*','mycaresight_app','6a7fa2af54be544078e6b80575d054ac','6a7fa2af54be544078e6b80575d054ac'),
    ('patient_addresses','care_addresses_owner','*','mycaresight_schema_owner','b326b5062b2f0e69046810717534cb09','b326b5062b2f0e69046810717534cb09'),
    ('patient_addresses','care_addresses_read','r','mycaresight_app','a3dd95550eeab8a53e73f6cc0b2dd253','d41d8cd98f00b204e9800998ecf8427e'),
    ('patient_care_plan_tasks','care_plan_manage','*','mycaresight_app','6a7fa2af54be544078e6b80575d054ac','6a7fa2af54be544078e6b80575d054ac'),
    ('patient_care_plan_tasks','care_plan_owner','*','mycaresight_schema_owner','b326b5062b2f0e69046810717534cb09','b326b5062b2f0e69046810717534cb09'),
    ('patient_care_plan_tasks','care_plan_read','r','mycaresight_app','a3dd95550eeab8a53e73f6cc0b2dd253','d41d8cd98f00b204e9800998ecf8427e'),
    ('patients_representatives','care_representatives_manage','*','mycaresight_app','3b3c44329225271344789b903be4a906','3b3c44329225271344789b903be4a906'),
    ('patients_representatives','care_representatives_owner','*','mycaresight_schema_owner','b326b5062b2f0e69046810717534cb09','b326b5062b2f0e69046810717534cb09'),
    ('patients_representatives','care_representatives_read','r','mycaresight_app','79e5de37e1a4ac6603402f93cec1dc46','d41d8cd98f00b204e9800998ecf8427e')
  ) expected(table_name,name,command,roles,using_hash,check_hash)
    LEFT JOIN pg_policy p ON p.polrelid=('public.'||expected.table_name)::regclass AND p.polname=expected.name
    WHERE p.oid IS NULL OR p.polcmd::text<>expected.command OR NOT p.polpermissive
      OR ARRAY(SELECT r.rolname::text FROM pg_roles r WHERE r.oid=ANY(p.polroles) ORDER BY r.rolname)<>string_to_array(expected.roles,',')
      OR md5(regexp_replace(coalesce(pg_get_expr(p.polqual,p.polrelid),''),'[[:space:]]','','g')) IS DISTINCT FROM expected.using_hash
      OR md5(regexp_replace(coalesce(pg_get_expr(p.polwithcheck,p.polrelid),''),'[[:space:]]','','g')) IS DISTINCT FROM expected.check_hash) AS exact_child_policy_definitions;
