"use client";
import { useId, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import Modal from "@/components/Modal";
import Tabs from "@/components/ui/Tabs";
import Button from "@/components/ui/PrimaryButton";
import Badge from "@/components/ui/Badge";
import PhoneInput from "@/components/ui/PhoneInput";
import EmailInput from "@/components/ui/EmailInput";
import EmailChangeForm from "@/components/EmailChangeForm";
import ResetPasswordModal from "@/components/ResetPasswordModal";
import ChangePasswordModal from "@/components/ChangePasswordModal";
import PersonnelDetailsEditor, {
  type PersonnelDetailsEditorHandle,
} from "@/components/PersonnelDetailsEditor";
import {
  agencyPersonValuesSchema,
  type AgencyPersonValues,
} from "@/lib/schemas/agency-person";
import { OFFICER_ROLES } from "@/lib/constants/agency-people";
import { saveAgencyPersonAction } from "@/app/actions/agency-person-editor";

type Person = {
  keyStaffId: string | null;
  userProfileId: string | null;
  firstName: string;
  lastName: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  officerRoles: string[];
  credential: "company_owner" | "care_coordinator" | null;
};
interface Props {
  isOpen: boolean;
  onClose: () => void;
  agencyId: string;
  person: Person;
  onSuccess: () => void;
  viewer?: {
    id: string;
    role: string;
    canReadPersonnel: boolean;
    canManageAccess: boolean;
  };
}
const inputClass =
  "w-full rounded-ui-control border border-ui-border-strong bg-surface px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-focus";

export default function AgencyPersonEditor({
  isOpen,
  onClose,
  agencyId,
  person,
  onSuccess,
  viewer,
}: Props) {
  const [tab, setTab] = useState("general"),
    [detailsOpened, setDetailsOpened] = useState(false),
    [securityOpened, setSecurityOpened] = useState(false),
    [serverError, setServerError] = useState<string | null>(null),
    [passwordOpen, setPasswordOpen] = useState(false),
    [emailOpen, setEmailOpen] = useState(false),
    [emailBusy, setEmailBusy] = useState(false);
  const details = useRef<PersonnelDetailsEditorHandle>(null);
  const formId = useId();
  const {
    register,
    handleSubmit,
    setError,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<AgencyPersonValues>({
    resolver: zodResolver(agencyPersonValuesSchema),
    mode: "onBlur",
    defaultValues: {
      firstName: person.firstName,
      lastName: person.lastName,
      phone: person.phone ?? "",
      contactEmail: person.email ?? "",
      officerRoles: person.officerRoles,
      credential: person.credential ?? "",
    },
  });
  const canReadPersonnel = !!viewer?.canReadPersonnel &&
    (!!person.userProfileId || (!!person.keyStaffId && viewer.role === "company_owner"));
  const canManageAccess =
    !!viewer?.canManageAccess && viewer.id !== person.userProfileId;
  const isSelf = viewer?.id === person.userProfileId;
  const busy = isSubmitting || emailBusy;
  const credential = watch("credential");
  const officerRoleOptions = [
    ...OFFICER_ROLES,
    ...person.officerRoles
      .filter((key) => !OFFICER_ROLES.some((role) => role.key === key))
      .map((key) => ({ key, label: key })),
  ];
  const submit = handleSubmit(
    async (values) => {
      setServerError(null);
      let personnel;
      if (details.current?.isDirty()) {
        personnel = await details.current.validate();
        if (!personnel) {
          setTab("details");
          return;
        }
      }
      try {
        const result = await saveAgencyPersonAction({
          agencyId,
          userProfileId: person.userProfileId,
          keyStaffId: person.keyStaffId,
          values,
          ...(personnel ? { personnel } : {}),
        });
        if (!result.success) {
          setServerError(result.error ?? "Unable to save this person.");
          const privateErrors: Record<string, string[]> = {};
          for (const [key, messages] of Object.entries(
            result.fieldErrors ?? {},
          )) {
            if (key.startsWith("personnel."))
              privateErrors[key.slice(10)] = messages;
            else if (key.startsWith("values."))
              setError(key.slice(7) as keyof AgencyPersonValues, {
                message: messages[0],
              });
          }
          if (Object.keys(privateErrors).length) {
            details.current?.setServerErrors(privateErrors);
            setTab("details");
          } else if (result.fieldErrors?.["values.credential"]) {
            setTab("access");
            setSecurityOpened(true);
          } else if (
            Object.keys(result.fieldErrors ?? {}).some((key) =>
              key.startsWith("values."),
            )
          ) {
            setTab("general");
          }
          return;
        }
        onSuccess();
        onClose();
      } catch {
        setServerError(
          "Unable to confirm the save. Refresh before retrying. Backend changes must be checked before a retry.",
        );
      }
    },
    (validationErrors) => {
      const next = validationErrors.credential ? "access" : "general";
      setTab(next);
      if (next === "access") setSecurityOpened(true);
    },
  );
  const close = () => {
    if (!busy && !passwordOpen && !emailOpen) onClose();
  };
  const fieldError = (field: keyof AgencyPersonValues) =>
    errors[field] && (
      <p
        id={"person-error-" + field}
        role="alert"
        className="text-sm text-danger"
      >
        {errors[field]?.message}
      </p>
    );
  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={close}
        title="Edit Person"
        size="lg"
        closeOnBackdropClick={false}
        closeOnEscape={!passwordOpen && !emailOpen}
        headerAccessory={
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <div
                aria-hidden="true"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary-subtle text-sm font-semibold text-primary"
              >
                {person.firstName.slice(0, 1)}
                {person.lastName.slice(0, 1)}
              </div>
              <div className="min-w-0 flex-1">
                <p className="break-words text-sm font-semibold">
                  {person.fullName}
                </p>
                {person.email && (
                  <p className="break-all text-xs text-foreground-muted">
                    {person.email}
                  </p>
                )}
              </div>
              <Badge
                size="sm"
                color={person.credential ? "blue" : "gray"}
                label={
                  person.credential === "company_owner"
                    ? "Agency Admin"
                    : person.credential === "care_coordinator"
                      ? "Care Coordinator"
                      : "No portal credential"
                }
              />
            </div>
            <Tabs
              items={[
                { key: "general", label: "General" },
                ...(canReadPersonnel
                  ? [{ key: "details", label: "Employment & Private Details" }]
                  : []),
                ...(person.userProfileId || person.credential
                  ? [{ key: "access", label: "Access & Security" }]
                  : []),
              ]}
              active={tab}
              onChange={(next) => {
                if (busy || emailOpen || passwordOpen) return;
                setTab(next);
                if (next === "details") setDetailsOpened(true);
                if (next === "access") setSecurityOpened(true);
              }}
            />
          </div>
        }
      >
        <div className="space-y-4">
          <form
            id={formId}
            noValidate
            onSubmit={submit}
            className="space-y-4"
            aria-label="Edit person details"
          >
            <fieldset
              disabled={busy || emailOpen}
              hidden={tab !== "general"}
              className="space-y-4"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {(["firstName", "lastName"] as const).map((field) => (
                  <div key={field}>
                    <label
                      htmlFor={"person-" + field}
                      className="block text-sm font-medium mb-1"
                    >
                      {field === "firstName" ? "First Name" : "Last Name"}{" "}
                      <span className="text-danger">*</span>
                    </label>
                    <input
                      id={"person-" + field}
                      {...register(field)}
                      aria-invalid={!!errors[field]}
                      aria-describedby={
                        errors[field] ? "person-error-" + field : undefined
                      }
                      className={inputClass}
                    />
                    {fieldError(field)}
                  </div>
                ))}
                <div>
                  <label
                    htmlFor="person-phone"
                    className="block text-sm font-medium mb-1"
                  >
                    Phone
                  </label>
                  <PhoneInput
                    id="person-phone"
                    {...register("phone")}
                    aria-invalid={!!errors.phone}
                    aria-describedby={
                      errors.phone ? "person-error-phone" : undefined
                    }
                    className={inputClass}
                  />
                  {fieldError("phone")}
                </div>
                {!person.userProfileId && (
                  <div>
                    <label
                      htmlFor="person-contact-email"
                      className="block text-sm font-medium mb-1"
                    >
                      Email
                    </label>
                    <EmailInput
                      id="person-contact-email"
                      {...register("contactEmail")}
                      aria-invalid={!!errors.contactEmail}
                      aria-describedby={
                        errors.contactEmail
                          ? "person-error-contactEmail"
                          : undefined
                      }
                      className={inputClass}
                    />
                    {fieldError("contactEmail")}
                  </div>
                )}
              </div>
              <fieldset>
                <legend className="text-sm font-medium mb-2">
                  Officer roles
                </legend>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {officerRoleOptions.map((role) => (
                    <label
                      key={role.key}
                      className="flex items-start gap-2 py-1.5 text-sm"
                    >
                      <input
                        type="checkbox"
                        className="mt-0.5 h-4 w-4 shrink-0 accent-primary focus-visible:ring-2 focus-visible:ring-focus"
                        value={role.key}
                        {...register("officerRoles")}
                      />
                      {role.label}
                    </label>
                  ))}
                </div>
                {fieldError("officerRoles")}
                <p className="mt-1 text-xs text-foreground-muted">
                  Officer roles describe agency responsibilities. Portal access
                  is managed separately
                  {person.userProfileId || person.credential
                    ? " under Access & Security"
                    : ""}
                  .
                </p>
              </fieldset>
            </fieldset>
            <fieldset
              disabled={busy || emailOpen || !canManageAccess}
              hidden={tab !== "access"}
              className="space-y-3"
            >
              {person.credential && (
                <div>
                  <h3
                    id={formId + "-access-heading"}
                    className="text-sm font-semibold"
                  >
                    System access
                  </h3>
                  <p className="mt-1 text-xs text-foreground-muted">
                    Choose the portal access for this person.
                  </p>
                  <div
                    role="radiogroup"
                    aria-labelledby={formId + "-access-heading"}
                    className="mt-3 space-y-3"
                  >
                    {(
                      [
                        [
                          "company_owner",
                          "Agency Admin",
                          "Full agency administration.",
                        ],
                        [
                          "care_coordinator",
                          "Care Coordinator",
                          "Client and care coordination within granted permissions.",
                        ],
                      ] as const
                    ).map(([value, label, description]) => (
                      <label
                        key={value}
                        className="flex items-start gap-3 text-sm"
                      >
                        <input
                          type="radio"
                          value={value}
                          {...register("credential")}
                          checked={credential === value}
                          aria-label={label}
                          aria-describedby={formId + "-access-" + value}
                          className="mt-0.5 h-4 w-4 shrink-0 accent-primary focus-visible:ring-2 focus-visible:ring-focus"
                        />
                        <span>
                          <span className="block font-medium">{label}</span>
                          <span
                            id={formId + "-access-" + value}
                            className="block text-xs text-foreground-muted"
                          >
                            {description}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                  {isSelf && (
                    <p className="text-xs text-foreground-muted mt-1">
                      You cannot change your own system credential.
                    </p>
                  )}
                  {fieldError("credential")}
                </div>
              )}
            </fieldset>
            {detailsOpened && canReadPersonnel && (
              <div hidden={tab !== "details"}>
                <PersonnelDetailsEditor
                  ref={details}
                  target={person.userProfileId
                    ? { agencyId, userProfileId: person.userProfileId }
                    : { agencyId, keyStaffId: person.keyStaffId! }}
                  personName={person.fullName}
                  busy={busy || emailOpen}
                />
              </div>
            )}
          </form>
          {securityOpened && person.userProfileId && (
            <section
              hidden={tab !== "access"}
              aria-label="Account security"
              className="space-y-4"
            >
              {viewer?.canManageAccess || isSelf ? (
                <EmailChangeForm
                  userId={person.userProfileId}
                  currentEmail={person.email ?? ""}
                  disabled={isSubmitting}
                  onBusyChange={setEmailBusy}
                  stackedModal
                  onOpenChange={setEmailOpen}
                />
              ) : (
                <div className="border-t border-ui-border pt-3">
                  <p className="text-sm font-medium">Login email</p>
                  <p className="break-all text-sm">{person.email}</p>
                  <p className="text-xs text-foreground-muted">
                    The user or an authorized administrator can request a
                    verified email change.
                  </p>
                </div>
              )}
              {(canManageAccess || isSelf) && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ui-border pt-4">
                  <div>
                    <h3 className="text-sm font-semibold">Password</h3>
                    <p className="text-xs text-foreground-muted">
                      {isSelf
                        ? "Change your account password."
                        : "Set a new password for this account."}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={busy || emailOpen}
                    onClick={() => setPasswordOpen(true)}
                  >
                    {isSelf ? "Change Password" : "Change Password >> "}
                  </Button>
                </div>
              )}
            </section>
          )}
          <div
            className="sticky bottom-0 z-10 space-y-3 border-t border-ui-border bg-surface py-4"
            aria-label="Person editor actions"
          >
            {serverError && (
              <p role="alert" className="text-sm text-danger">
                {serverError}
              </p>
            )}
            <div className="flex justify-end gap-3">
              <Button
                type="button"
                variant="secondary"
                onClick={close}
                disabled={busy || emailOpen}
              >
                Cancel
              </Button>
              <Button
                form={formId}
                type="submit"
                loading={isSubmitting}
                disabled={emailBusy || emailOpen}
              >
                Save Changes
              </Button>
            </div>
          </div>
        </div>
      </Modal>
      {passwordOpen &&
        person.userProfileId &&
        (isSelf ? (
          <ChangePasswordModal isOpen onClose={() => setPasswordOpen(false)} />
        ) : (
          <ResetPasswordModal
            isOpen
            onClose={() => setPasswordOpen(false)}
            userName={person.fullName}
            userEmail={person.email ?? ""}
            userId={person.userProfileId}
            agencyId={agencyId}
          />
        ))}
    </>
  );
}
