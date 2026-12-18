SELECT
  (SELECT NOT prosecdef FROM pg_proc
    WHERE oid='public.resolve_recurring_care_tasks(uuid,uuid,text,date,time,time,integer,text,uuid,uuid[])'::regprocedure)
    AS grouped_resolver_invoker,
  (SELECT NOT prosecdef AND prosrc LIKE '%ARRAY[]::uuid[]%' FROM pg_proc
    WHERE oid='public.resolve_recurring_care_tasks(uuid,uuid,text,date,time,time,integer,text,uuid)'::regprocedure)
    AS legacy_signature_retained,
  has_function_privilege('mycaresight_app','public.resolve_recurring_care_tasks(uuid,uuid,text,date,time,time,integer,text,uuid,uuid[])','EXECUTE')
    AND NOT has_function_privilege('mycaresight_jobs','public.resolve_recurring_care_tasks(uuid,uuid,text,date,time,time,integer,text,uuid,uuid[])','EXECUTE')
    AS scoped_manager_access;
