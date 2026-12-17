import "server-only";
import sql from "@/db";
import { withAgencyStaffAccess } from "./agency-staff-access";
import { encryptSSNWithMetadata, ssnToLast4 } from "@/lib/ssn-crypto";
import type { PersonnelDetails } from "@/lib/schemas/personnel-details";
import type {
  PersonnelDetailsResult,
  PersonnelDetailsView,
} from "./personnel-details";

type ContactDetails = Omit<PersonnelDetailsView, "can_edit_sensitive"> & {
  id: string;
};
class ContactPersonnelError extends Error {}
const view = (row: ContactDetails): PersonnelDetailsView => ({
  birth_date: row.birth_date ?? "",
  hire_date: row.hire_date ?? "",
  ssn_last4: row.ssn_last4,
  job_title: row.job_title ?? "",
  department: row.department ?? "",
  work_location: row.work_location ?? "",
  home_address_street: row.home_address_street ?? "",
  home_address_city: row.home_address_city ?? "",
  home_address_state: row.home_address_state ?? "",
  home_address_zip: row.home_address_zip ?? "",
  can_edit_sensitive: true,
});
const failure = (error: unknown): PersonnelDetailsResult => ({
  success: false,
  error:
    error instanceof ContactPersonnelError
      ? error.message
      : "Unable to access contact personnel details. Check your access and try again.",
});

/** Contact fields remain on the canonical contact until a login is provisioned. */
export async function readContactPersonnelDetails(
  agencyId: string,
  staffId: string,
): Promise<PersonnelDetailsResult> {
  try {
    return await withAgencyStaffAccess(agencyId, async (actor) => {
      if (actor.role !== "company_owner")
        throw new ContactPersonnelError(
          "Only agency administrators can access contact personnel details.",
        );
      const [row] = await sql<
        ContactDetails[]
      >`SELECT id,date_of_birth::text AS birth_date,date_of_hire::text AS hire_date,
        ssn_last4,job_title,department,work_location,home_address_street,home_address_city,home_address_state,home_address_zip
        FROM public.agency_key_staff WHERE id=${staffId}::uuid AND agency_id=${agencyId}::uuid
        AND user_profile_id IS NULL LIMIT 1`;
      if (!row)
        throw new ContactPersonnelError(
          "This contact changed. Refresh before editing private details.",
        );
      await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
        VALUES(${agencyId}::uuid,'agency_key_staff',${staffId}::uuid,'READ',${actor.id}::uuid,
          ${JSON.stringify({ operation: "read_private_contact_personnel" })}::jsonb)`;
      return { success: true, data: view(row) };
    });
  } catch (error) {
    return failure(error);
  }
}

/** Caller validates with the same schema as credentialed personnel; no login is created. */
export async function saveContactPersonnelDetails(
  agencyId: string,
  staffId: string,
  data: PersonnelDetails,
): Promise<PersonnelDetailsResult> {
  try {
    return await withAgencyStaffAccess(agencyId, async (actor) => {
      if (actor.role !== "company_owner")
        throw new ContactPersonnelError(
          "Only agency administrators can access contact personnel details.",
        );
      const [contact] = await sql`SELECT id FROM public.agency_key_staff
        WHERE id=${staffId}::uuid AND agency_id=${agencyId}::uuid AND user_profile_id IS NULL FOR UPDATE`;
      if (!contact)
        throw new ContactPersonnelError(
          "This contact changed. Refresh before editing private details.",
        );
      const encrypted =
        data.ssn_action === "replace"
          ? await encryptSSNWithMetadata(data.ssn.replace(/\D/g, ""), {
              agencyId,
              recordId: staffId,
              field: "key_staff_ssn",
            })
          : null;
      const [saved] = await sql<
        ContactDetails[]
      >`UPDATE public.agency_key_staff SET
        date_of_birth=${data.birth_date || null}::date,date_of_hire=${data.hire_date || null}::date,
        job_title=CASE WHEN ${data.job_title !== undefined} THEN ${data.job_title || null} ELSE job_title END,
        department=CASE WHEN ${data.department !== undefined} THEN ${data.department || null} ELSE department END,
        work_location=CASE WHEN ${data.work_location !== undefined} THEN ${data.work_location || null} ELSE work_location END,
        ssn_encrypted=CASE WHEN ${data.ssn_action === "keep"} THEN ssn_encrypted ELSE ${encrypted?.ciphertext ?? null} END,
        ssn_key_id=CASE WHEN ${data.ssn_action === "keep"} THEN ssn_key_id ELSE ${encrypted?.keyId ?? null} END,
        ssn_last4=CASE WHEN ${data.ssn_action === "keep"} THEN ssn_last4 ELSE ${data.ssn_action === "replace" ? ssnToLast4(data.ssn.replace(/\D/g, "")) : null} END,
        home_address_street=${data.home_address_street || null},home_address_city=${data.home_address_city || null},
        home_address_state=${data.home_address_state || null},home_address_zip=${data.home_address_zip || null},updated_at=now()
        WHERE id=${staffId}::uuid AND agency_id=${agencyId}::uuid AND user_profile_id IS NULL
        RETURNING id,date_of_birth::text AS birth_date,date_of_hire::text AS hire_date,ssn_last4,
          job_title,department,work_location,home_address_street,home_address_city,home_address_state,home_address_zip`;
      if (!saved)
        throw new ContactPersonnelError(
          "Contact changes were not saved. Refresh before retrying.",
        );
      await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
        VALUES(${agencyId}::uuid,'agency_key_staff',${staffId}::uuid,'UPDATE_PRIVATE_PERSONNEL',${actor.id}::uuid,
          ${JSON.stringify({
            operation: "edit_private_contact_personnel",
            changed_fields: [
              "date_of_birth",
              "date_of_hire",
              "home_address_street",
              "home_address_city",
              "home_address_state",
              "home_address_zip",
              ...(["job_title", "department", "work_location"] as const).filter(
                (key) => data[key] !== undefined,
              ),
              ...(data.ssn_action === "keep" ? [] : ["ssn"]),
            ],
            ssn_action: data.ssn_action,
          })}::jsonb)`;
      return { success: true, data: view(saved) };
    });
  } catch (error) {
    return failure(error);
  }
}
