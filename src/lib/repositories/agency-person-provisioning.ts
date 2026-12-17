import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import sql from "@/db";
import { withAgencyStaffAccess } from "./agency-staff-access";
import { agencyLoginProvisioningSchema } from "@/lib/schemas/agency-login";
import { assertPersonEmailAvailable } from "./agency-person-email";
import { decryptSSN, encryptSSNWithMetadata } from "@/lib/ssn-crypto";

export class ContactProvisioningRequiresAdministratorError extends Error {
  constructor() {
    super(
      "Ask an agency administrator to grant system access to this contact.",
    );
  }
}

/** The account, role, contact link, private copy and audit commit together. */
export async function provisionAgencyPersonLogin(
  agencyId: string,
  staffId: string,
  role: unknown,
  input: unknown,
) {
  const values = agencyLoginProvisioningSchema.parse(input);
  const credential = z.enum(["company_owner", "care_coordinator"]).parse(role);
  z.uuid().parse(staffId);
  return withAgencyStaffAccess(agencyId, async (actor) => {
    if (!["admin", "expert", "company_owner"].includes(actor.role))
      throw new Error("Forbidden");
    await assertPersonEmailAvailable(agencyId, values.email, staffId);
    const sensitive = actor.role === "admin" || actor.role === "company_owner";
    const [staff] = await sql<
      {
        id: string;
        user_profile_id: string | null;
        telephone: string | null;
        date_of_birth: string | null;
        date_of_hire: string | null;
        ssn_encrypted: string | null;
        ssn_last4: string | null;
        home_address_street: string | null;
        home_address_city: string | null;
        home_address_state: string | null;
        home_address_zip: string | null;
        job_title: string | null;
        department: string | null;
        work_location: string | null;
        has_private_details: boolean;
      }[]
    >`
      SELECT id,user_profile_id,telephone,CASE WHEN ${sensitive} THEN date_of_birth ELSE NULL END AS date_of_birth,
        CASE WHEN ${sensitive} THEN date_of_hire ELSE NULL END AS date_of_hire,
        CASE WHEN ${sensitive} THEN ssn_encrypted ELSE NULL END AS ssn_encrypted,
        CASE WHEN ${sensitive} THEN ssn_last4 ELSE NULL END AS ssn_last4,
        CASE WHEN ${sensitive} THEN home_address_street ELSE NULL END AS home_address_street,
        CASE WHEN ${sensitive} THEN home_address_city ELSE NULL END AS home_address_city,
        CASE WHEN ${sensitive} THEN home_address_state ELSE NULL END AS home_address_state,
        CASE WHEN ${sensitive} THEN home_address_zip ELSE NULL END AS home_address_zip,
        CASE WHEN ${sensitive} THEN job_title ELSE NULL END AS job_title,
        CASE WHEN ${sensitive} THEN department ELSE NULL END AS department,
        CASE WHEN ${sensitive} THEN work_location ELSE NULL END AS work_location,
        (date_of_birth IS NOT NULL OR date_of_hire IS NOT NULL OR ssn_encrypted IS NOT NULL
          OR ssn_last4 IS NOT NULL OR ssn_key_id IS NOT NULL OR home_address_street IS NOT NULL
          OR home_address_city IS NOT NULL OR home_address_state IS NOT NULL OR home_address_zip IS NOT NULL
          OR job_title IS NOT NULL OR department IS NOT NULL OR work_location IS NOT NULL) AS has_private_details
      FROM public.agency_key_staff WHERE id=${staffId}::uuid AND agency_id=${agencyId}::uuid AND status='active' FOR UPDATE`;
    if (!staff || staff.user_profile_id)
      throw new Error(
        "Agency contact is unavailable or already has system access.",
      );
    // Experts cannot read/copy private fields. Linking without copying would
    // hide them from the account editor, so require an authorized administrator.
    if (!sensitive && staff.has_private_details)
      throw new ContactProvisioningRequiresAdministratorError();
    const userId = randomUUID(),
      fullName = values.firstName + " " + values.lastName;
    const encrypted = staff.ssn_encrypted
      ? await encryptSSNWithMetadata(
          await decryptSSN(staff.ssn_encrypted, {
            agencyId,
            recordId: staffId,
            field: "key_staff_ssn",
          }),
          { agencyId, recordId: userId, field: "personnel_ssn" },
        )
      : null;
    // Establish the explicit UUID link before account INSERT. The DB email guard
    // permits this same person, while rejecting a second unlinked identity.
    const linked =
      await sql`UPDATE public.agency_key_staff SET user_profile_id=${userId}::uuid,email=${values.email},full_legal_name=${fullName},updated_at=now()
      WHERE id=${staffId}::uuid AND agency_id=${agencyId}::uuid AND user_profile_id IS NULL RETURNING id`;
    if (linked.length !== 1) throw new Error("Contact link was not recorded");
    await sql`INSERT INTO public.user_profiles(id,email,role,full_name,phone,password_hash,is_active,agency_id)
      VALUES(${userId}::uuid,${values.email},${credential},${fullName},${staff.telephone},NULL,true,${agencyId}::uuid)`;
    if (credential === "company_owner") {
      await sql`INSERT INTO public.agency_admins(user_id,company_owner_id,agency_id,contact_name,contact_email,contact_phone,status)
        VALUES(${userId}::uuid,${userId}::uuid,${agencyId}::uuid,${fullName},${values.email},${staff.telephone},'active')`;
      await sql`UPDATE public.agencies SET agency_admin_ids=ARRAY(SELECT DISTINCT u FROM
        unnest(coalesce(agency_admin_ids,'{}'::uuid[])||ARRAY[${userId}::uuid]) u),updated_at=now() WHERE id=${agencyId}::uuid`;
    } else {
      await sql`INSERT INTO public.care_coordinators(user_id,agency_id,first_name,last_name,email,phone,status)
        VALUES(${userId}::uuid,${agencyId}::uuid,${values.firstName},${values.lastName},${values.email},${staff.telephone},'active')`;
    }
    if (sensitive) {
      const privateRows = await sql`INSERT INTO public.agency_personnel_private(
      agency_id,user_id,birth_date,hire_date,ssn_encrypted,ssn_last4,ssn_key_id,
      home_address_street,home_address_city,home_address_state,home_address_zip,created_by_user_id,
      job_title,department,work_location,employment_reviewed_at)
      VALUES(${agencyId}::uuid,${userId}::uuid,${staff.date_of_birth}::date,${staff.date_of_hire}::date,
        ${encrypted?.ciphertext ?? null},${staff.ssn_last4},${encrypted?.keyId ?? null},${staff.home_address_street},
        ${staff.home_address_city},${staff.home_address_state},${staff.home_address_zip},${actor.id}::uuid,
        ${staff.job_title},${staff.department},${staff.work_location},now()) RETURNING id`;
      if (privateRows.length !== 1)
        throw new Error("Private personnel transfer was not recorded");
    }
    await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES(${agencyId}::uuid,'user_profiles',${userId}::uuid,'GRANT_SYSTEM_ACCESS',${actor.id}::uuid,
        ${sql.json({ credential, key_staff_id: staffId, private_details_copied: sensitive })}::jsonb)`;
    return { email: values.email, fullName };
  });
}
