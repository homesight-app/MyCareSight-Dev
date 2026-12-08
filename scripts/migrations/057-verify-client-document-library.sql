SELECT current_user='mycaresight_schema_owner' AS isolated_owner,
  (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='public.patient_incidents'::regclass) AS incident_rls,
  (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='public.client_document_files'::regclass) AS forced_rls,
  (SELECT count(*)=6 FROM pg_trigger WHERE NOT tgisinternal AND tgenabled='O' AND tgname IN ('patients_sync_document_files','incidents_sync_document_files','lead_documents_sync_document_files','leads_sync_client_document_files','client_document_files_audit','patient_incidents_document_audit')) AS sync_and_audit,
  has_table_privilege('mycaresight_app','public.client_document_files','SELECT') AND has_table_privilege('mycaresight_app','public.client_document_files','INSERT') AS runtime_access,
  NOT has_table_privilege('mycaresight_app','public.client_document_files','DELETE,UPDATE') AS immutable_metadata,
  has_column_privilege('mycaresight_app','public.client_document_files','removed_at','UPDATE') AS explicit_removal,
  NOT has_table_privilege('public','public.client_document_files','SELECT,INSERT,UPDATE,DELETE') AS private_storage,
  NOT has_function_privilege('mycaresight_app','public.sync_client_document_files()','EXECUTE') AS trigger_only,
  to_regclass('public.client_document_files_patient_page_idx') IS NOT NULL AND to_regclass('public.client_document_files_source_idx') IS NOT NULL
    AND to_regclass('public.lead_documents_file_url_lookup_idx') IS NOT NULL AS bounded_query_indexes;
