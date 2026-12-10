"use client";

import { useState, useEffect } from "react";
import Modal from "./Modal";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { leadFormSchema, type LeadFormData } from "@/lib/schemas/lead";
import {
  type LeadContext,
  LEAD_STAGES,
  AGENCY_LEAD_OUTCOME_LABELS,
  type AgencyLeadStage,
} from "@/lib/constants/lead-configs";
import {
  createLead,
  getLeadCollaboratorOptionsAction,
  updateLead,
  fetchLeadEditDetailsAction,
} from "@/app/actions/leads";
import { getActiveAgencyOptionsAction } from "@/app/actions/agencies";
import { getAgencyLeadStagesAction } from "@/app/actions/agency-lead-stages";
import { getPeopleForAgency } from "@/app/actions/agency-people";
import { formatUSPhone } from "@/lib/validation";
import PhoneInput from "@/components/ui/PhoneInput";
import EmailInput from "@/components/ui/EmailInput";
import {
  showValidationToast,
  showSuccessToast,
} from "@/lib/form-validation-toast";
import Button from "@/components/ui/PrimaryButton";
import BranchSelectField from "./BranchSelectField";
import type { PatientLeadDetails } from '@/lib/supabase/query/leads';

const US_STATES = [
  "AL",
  "AK",
  "AZ",
  "AR",
  "CA",
  "CO",
  "CT",
  "DE",
  "FL",
  "GA",
  "HI",
  "ID",
  "IL",
  "IN",
  "IA",
  "KS",
  "KY",
  "LA",
  "ME",
  "MD",
  "MA",
  "MI",
  "MN",
  "MS",
  "MO",
  "MT",
  "NE",
  "NV",
  "NH",
  "NJ",
  "NM",
  "NY",
  "NC",
  "ND",
  "OH",
  "OK",
  "OR",
  "PA",
  "RI",
  "SC",
  "SD",
  "TN",
  "TX",
  "UT",
  "VT",
  "VA",
  "WA",
  "WV",
  "WI",
  "WY",
  "DC",
];

interface Lead {
  id: string;
  branch_id?: string | null;
  branch_name?: string | null;
  contact_first_name: string | null;
  contact_last_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  company_name: string | null;
  service_type: string | null;
  service_states: string[] | null;
  stage: string;
  source: string | null;
  price: number | null;
  retainer_amount: number | null;
  retainer_paid_date: string | null;
  installments: number | null;
  installment_amount: number | null;
  signed_date: string | null;
  notes: string | null;
  converted_agency_id?: string | null;
  lead_owner_id?: string | null;
  lead_owner?: { id: string; full_name: string | null } | { id: string; full_name: string | null }[] | null;
}

interface AddLeadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (leadId?: string) => void;
  context: LeadContext;
  editLead?: Lead | null;
  editDetails?: PatientLeadDetails | null;
  initialStages?: AgencyLeadStage[];
  initialOwners?: { id: string; full_name: string | null }[];
  branchesEnabled?: boolean;
  canEditBranch?: boolean;
}

const PATIENT_SOURCE_OPTIONS = [
  { key: "Other", label: "Other" },
  { key: "Website", label: "Website" },
  { key: "Phone", label: "Phone" },
  { key: "Referral", label: "Referral" },
  { key: "Trade Show", label: "Trade Show" },
  { key: "Event", label: "Event" },
  { key: "Social Media", label: "Social Media" },
];

const AGENCY_SOURCE_OPTIONS = [
  ...PATIENT_SOURCE_OPTIONS,
  { key: "21st Century Client", label: "21st Century Client" },
  { key: "Current Client", label: "Current Client" },
  { key: "Former Client", label: "Former Client" },
];

const defaultValues: LeadFormData = {
  contactFirstName: "",
  contactLastName: "",
  contactEmail: "",
  contactPhone: "",
  companyName: "",
  serviceType: "",
  stage: "new",
  source: "Other",
  price: "",
  retainerAmount: "",
  retainerPaidDate: "",
  installments: "",
  installmentAmount: "",
  signedDate: "",
  notes: "",
  leadOwnerId: "",
  pocName: "",
  pocPhone: "",
  pocRelationship: "",
  pocEmail: "",
  startDate: "",
};

function splitFullName(full: string | null): { first: string; last: string } {
  if (!full?.trim()) return { first: "", last: "" };
  const parts = full.trim().split(" ");
  if (parts.length === 1) return { first: parts[0], last: "" };
  return { first: parts.slice(0, -1).join(" "), last: parts[parts.length - 1] };
}

export default function AddLeadModal({
  isOpen,
  onClose,
  onSuccess,
  context,
  editLead,
  editDetails,
  initialStages,
  initialOwners,
  branchesEnabled = false,
  canEditBranch = false,
}: AddLeadModalProps) {
  const [contactMode, setContactMode] = useState<"new" | "existing">("new");
  const [serviceStates, setServiceStates] = useState<string[]>([]);
  const [linkedAgencyId, setLinkedAgencyId] = useState("");
  const [selectedStaffId, setSelectedStaffId] = useState("");
  const [agencies, setAgencies] = useState<{ id: string; name: string }[]>([]);
  const [loadingAgencies, setLoadingAgencies] = useState(false);
  const [keyStaff, setKeyStaff] = useState<
    {
      id: string;
      full_legal_name: string | null;
      email: string | null;
      telephone: string | null;
      officer_role: string;
    }[]
  >([]);
  const [loadingKeyStaff, setLoadingKeyStaff] = useState(false);
  const [owners, setOwners] = useState<
    { id: string; full_name: string | null }[]
  >(initialOwners ?? []);
  const [patientStages, setPatientStages] = useState<AgencyLeadStage[]>(initialStages ?? []);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [stagesLoading, setStagesLoading] = useState(false);
  const [stagesError, setStagesError] = useState<string | null>(null);
  const [stageRetry, setStageRetry] = useState(0);
  const [ownersLoading, setOwnersLoading] = useState(false);
  const [ownersError, setOwnersError] = useState<string | null>(null);

  const isEdit = !!editLead;

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
    reset,
    setValue,
    getValues,
    setError,
    watch,
  } = useForm<LeadFormData>({
    resolver: zodResolver(leadFormSchema),
    mode: "onBlur",
    defaultValues: { ...defaultValues, stage: editLead?.stage ?? 'new', leadOwnerId: editLead?.lead_owner_id ?? '' },
  });
  const selectedStage = watch('stage');
  const selectedOwner = watch('leadOwnerId') ?? '';
  const storedOwner = Array.isArray(editLead?.lead_owner) ? editLead.lead_owner[0] : editLead?.lead_owner;
  const selectedStageLabel = selectedStage === 'closed_signed' ? AGENCY_LEAD_OUTCOME_LABELS.signed
    : selectedStage === 'closed_not_signed' ? AGENCY_LEAD_OUTCOME_LABELS.notSigned
    : LEAD_STAGES.find(stage => stage.key === selectedStage)?.label ?? 'Current stage (loading choices...)';

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setDetailsError(null);
    setDetailsLoading(false);
    const applyDetails = (details: PatientLeadDetails | null | undefined) => {
      setValue('pocName', details?.poc_name ?? '');
      setValue('pocPhone', details?.poc_phone ?? '');
      setValue('pocRelationship', details?.poc_relationship ?? '');
      setValue('pocEmail', details?.poc_email ?? '');
      setValue('startDate', details?.start_date ?? '');
    };
    if (editLead) {
      const hasExistingAgency = !!editLead.converted_agency_id;
      setContactMode(hasExistingAgency ? "existing" : "new");
      setServiceStates(editLead.service_states ?? []);
      setLinkedAgencyId(editLead.converted_agency_id ?? "");
      setSelectedStaffId("");
      setKeyStaff([]);
      reset({
        contactFirstName: editLead.contact_first_name ?? "",
        contactLastName: editLead.contact_last_name ?? "",
        contactEmail: editLead.contact_email ?? "",
        contactPhone: editLead.contact_phone ?? "",
        companyName: editLead.company_name ?? "",
        serviceType: editLead.service_type ?? "",
        branchId: editLead.branch_id ?? undefined,
        stage: editLead.stage ?? "new",
        source: editLead.source ?? "Other",
        price:
          context.billingVisible && editLead.price != null
            ? String(editLead.price)
            : "",
        retainerAmount:
          editLead.retainer_amount != null
            ? String(editLead.retainer_amount)
            : "",
        retainerPaidDate: editLead.retainer_paid_date ?? "",
        installments:
          editLead.installments != null ? String(editLead.installments) : "",
        installmentAmount:
          editLead.installment_amount != null
            ? String(editLead.installment_amount)
            : "",
        signedDate: editLead.signed_date ?? "",
        notes: editLead.notes ?? "",
        leadOwnerId: editLead.lead_owner_id ?? "",
        pocName: "",
        pocPhone: "",
        pocRelationship: "",
        pocEmail: "",
        startDate: "",
      });
      if (context.leadType === 'patient') {
        if (editDetails !== undefined) applyDetails(editDetails);
        else {
          setDetailsLoading(true);
          fetchLeadEditDetailsAction(editLead.id).then(result => {
            if (cancelled) return;
            if (result.success) applyDetails(result.data as PatientLeadDetails | null);
            else setDetailsError(result.error);
          }).catch(() => {
            if (!cancelled) setDetailsError('Unable to load lead contact details. Close and reopen the editor to retry.');
          }).finally(() => { if (!cancelled) setDetailsLoading(false); });
        }
      }
    } else {
      setContactMode("new");
      setServiceStates([]);
      setLinkedAgencyId("");
      setSelectedStaffId("");
      setKeyStaff([]);
      reset(defaultValues);
    }
    return () => { cancelled = true; };
  }, [isOpen, editLead, editDetails, reset, setValue, context.billingVisible, context.leadType]);

  useEffect(() => {
    if (!isOpen || !context.canAssign) return;
    setOwnersError(null);
    if (initialOwners) {
      setOwners(initialOwners);
      setOwnersLoading(false);
      return;
    }
    let cancelled = false;
    setOwnersLoading(true);
    getLeadCollaboratorOptionsAction().then(({ data, currentUserId, error }) => {
      if (cancelled) return;
      if (error) { setOwnersError('Unable to load lead owners. Close and reopen the editor to retry.'); return; }
      setOwners(data ?? []);
      if (!editLead && currentUserId) setValue("leadOwnerId", currentUserId);
    }).catch(() => {
      if (!cancelled) setOwnersError('Unable to load lead owners. Close and reopen the editor to retry.');
    }).finally(() => { if (!cancelled) setOwnersLoading(false); });
    return () => { cancelled = true; };
  }, [isOpen, context.canAssign, editLead, initialOwners, setValue]);

  useEffect(() => {
    if (!isOpen || context.leadType !== "patient" || !context.agencyId) return;
    if (initialStages?.length) {
      setPatientStages(initialStages);
      setStagesLoading(false); setStagesError(null);
      return;
    }
    let cancelled = false;
    setStagesLoading(true); setStagesError(null);
    getAgencyLeadStagesAction(context.agencyId).then(({ data }) => {
      if (cancelled) return;
      if (!data?.length) { setStagesError('Unable to load stages. Try again.'); return; }
      setPatientStages(data as AgencyLeadStage[]);
      setValue('stage', getValues('stage'));
    }).catch(() => {
      if (!cancelled) setStagesError('Unable to load stages. Try again.');
    }).finally(() => { if (!cancelled) setStagesLoading(false); });
    return () => { cancelled = true; };
  }, [isOpen, context.leadType, context.agencyId, initialStages, getValues, setValue, stageRetry]);

  useEffect(() => {
    if (contactMode !== "existing" || agencies.length > 0) return;
    setLoadingAgencies(true);
    getActiveAgencyOptionsAction().then(({ data }) => {
      setAgencies(data ?? []);
      setLoadingAgencies(false);
    });
  }, [contactMode, agencies.length]);

  useEffect(() => {
    if (contactMode !== "existing" || !linkedAgencyId) {
      setKeyStaff([]);
      return;
    }
    setLoadingKeyStaff(true);
    getPeopleForAgency(linkedAgencyId).then(({ keyStaff: data }) => {
      setKeyStaff(
        (data ?? []).map((staff) => ({
          id: staff.id,
          full_legal_name: staff.full_legal_name,
          email: staff.email,
          telephone: staff.telephone,
          officer_role: staff.officer_role ?? "",
        })),
      );
      setLoadingKeyStaff(false);
    });
  }, [contactMode, linkedAgencyId]);

  const handleAgencyChange = (agencyId: string) => {
    const agency = agencies.find((a) => a.id === agencyId);
    setLinkedAgencyId(agencyId);
    setSelectedStaffId("");
    setKeyStaff([]);
    setValue("contactFirstName", "");
    setValue("contactLastName", "");
    setValue("contactEmail", "");
    setValue("contactPhone", "");
    setValue("companyName", agency?.name ?? "");
  };

  const handleStaffChange = (staffId: string) => {
    const staff = keyStaff.find((s) => s.id === staffId);
    setSelectedStaffId(staffId);
    if (!staffId) {
      setValue("contactFirstName", "");
      setValue("contactLastName", "");
      setValue("contactEmail", "");
      setValue("contactPhone", "");
      return;
    }
    const { first, last } = splitFullName(staff?.full_legal_name ?? null);
    setValue("contactFirstName", first);
    setValue("contactLastName", last);
    setValue("contactEmail", staff?.email ?? "");
    setValue("contactPhone", formatUSPhone(staff?.telephone ?? ""));
  };

  const switchMode = (mode: "new" | "existing") => {
    setContactMode(mode);
    setKeyStaff([]);
    setSelectedStaffId("");
    setValue("contactFirstName", "");
    setValue("contactLastName", "");
    setValue("contactEmail", "");
    setValue("contactPhone", "");
    setValue("companyName", "");
    if (mode === "new") {
      setLinkedAgencyId("");
    }
  };

  const onSubmit = async (data: LeadFormData) => {
    if (detailsLoading || detailsError || stagesLoading || stagesError || ownersLoading || ownersError) return;
    try {
      const numericOrNull = (val: string) => {
        const n = parseFloat(val);
        return isNaN(n) ? null : n;
      };
      const intOrNull = (val: string) => {
        const n = parseInt(val);
        return isNaN(n) ? null : n;
      };
      const dateOrNull = (val: string) => val.trim() || null;

      const convertedAgencyId =
        contactMode === "existing" ? linkedAgencyId || null : null;

      if (isEdit && editLead) {
        const result = await updateLead(editLead.id, {
          contactFirstName: data.contactFirstName,
          contactLastName: data.contactLastName,
          contactEmail: data.contactEmail ?? "",
          contactPhone: data.contactPhone ?? "",
          companyName: data.companyName || undefined,
          serviceType: data.serviceType || undefined,
          stage: data.stage,
          ...(context.leadType === 'patient' ? { patientDetails: {
            pocName: data.pocName, pocPhone: data.pocPhone, pocRelationship: data.pocRelationship,
            pocEmail: data.pocEmail, startDate: data.startDate,
          } } : {}),
          branchId: branchesEnabled && canEditBranch ? data.branchId : undefined,
          ...(context.billingVisible
            ? { price: numericOrNull(data.price ?? "") }
            : {}),
          retainerAmount: context.billingVisible
            ? numericOrNull(data.retainerAmount ?? "")
            : undefined,
          retainerPaidDate: context.billingVisible
            ? dateOrNull(data.retainerPaidDate ?? "")
            : undefined,
          installments: context.billingVisible
            ? intOrNull(data.installments ?? "")
            : undefined,
          installmentAmount: context.billingVisible
            ? numericOrNull(data.installmentAmount ?? "")
            : undefined,
          signedDate: context.billingVisible
            ? dateOrNull(data.signedDate ?? "")
            : undefined,
          notes: data.notes || null,
          source: data.source || null,
          convertedAgencyId,
          leadOwnerId: context.canAssign ? data.leadOwnerId || null : undefined,
          serviceStates: serviceStates.length > 0 ? serviceStates : null,
        });
        if (result.error) {
          if (result.fieldErrors)
            Object.entries(result.fieldErrors).forEach(([key, messages]) =>
              setError(key.replace(/^patientDetails\./, '') as keyof LeadFormData, { message: messages[0] }),
            );
          else showValidationToast({ error: result.error });
          return;
        }
        showSuccessToast("Lead updated successfully");
        onSuccess(editLead.id);
      } else {
        const result = await createLead({
          ...(context.leadType === 'patient' ? { patientDetails: {
            pocName: data.pocName, pocPhone: data.pocPhone, pocRelationship: data.pocRelationship,
            pocEmail: data.pocEmail, startDate: data.startDate,
          } } : {}),
          leadType: context.leadType,
          agencyId: context.agencyId,
          contactFirstName: data.contactFirstName,
          contactLastName: data.contactLastName,
          contactEmail: data.contactEmail || undefined,
          contactPhone: data.contactPhone || undefined,
          companyName: data.companyName || undefined,
          serviceType: data.serviceType || undefined,
          branchId:
            branchesEnabled && context.leadType === "patient"
              ? data.branchId
              : undefined,
          stage: data.stage || "new",
          source: data.source || "Other",
          ...(context.billingVisible
            ? { price: numericOrNull(data.price ?? "") }
            : {}),
          retainerAmount: context.billingVisible
            ? numericOrNull(data.retainerAmount ?? "")
            : null,
          retainerPaidDate: context.billingVisible
            ? dateOrNull(data.retainerPaidDate ?? "")
            : null,
          installments: context.billingVisible
            ? intOrNull(data.installments ?? "")
            : null,
          installmentAmount: context.billingVisible
            ? numericOrNull(data.installmentAmount ?? "")
            : null,
          signedDate: context.billingVisible
            ? dateOrNull(data.signedDate ?? "")
            : null,
          notes: data.notes || undefined,
          convertedAgencyId,
          leadOwnerId: context.canAssign ? data.leadOwnerId || null : null,
          serviceStates: serviceStates.length > 0 ? serviceStates : null,
        });
        if (result.error) {
          if (result.fieldErrors)
            Object.entries(result.fieldErrors).forEach(([key, messages]) =>
              setError(key.replace(/^patientDetails\./, '') as keyof LeadFormData, { message: messages[0] }),
            );
          else showValidationToast({ error: result.error });
          return;
        }

        showSuccessToast("Lead created successfully");
        onSuccess(result.leadId);
      }
    } catch {
      showValidationToast({ error: 'Unable to confirm the save. Refresh the lead before retrying.' });
    }
  };

  const inputCls =
    "w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none";
  const labelCls = "block text-sm font-medium text-gray-700 mb-1";

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={isEdit ? "Edit Lead" : "Add New Lead"}
      size="lg"
    >
      <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-5">
        {detailsLoading && <p role="status">Loading lead contact details...</p>}
        {detailsError && <p role="alert" className="text-sm text-red-600">{detailsError}</p>}
        {stagesLoading && <p role="status">Loading stages...</p>}
        {stagesError && <div role="alert" className="flex items-center gap-3 text-sm text-red-600">{stagesError}
          <Button type="button" variant="secondary" size="sm" onClick={() => setStageRetry(value => value + 1)}>Retry stages</Button>
        </div>}
        {ownersLoading && <p role="status">Loading lead owners...</p>}
        {ownersError && <p role="alert" className="text-sm text-red-600">{ownersError}</p>}
        <fieldset disabled={isSubmitting || detailsLoading || !!detailsError || stagesLoading || !!stagesError || ownersLoading || !!ownersError} className="space-y-5 min-w-0">
        {/* Contact */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
              Contact (Client Information)
            </p>
            {context.leadType === "agency" && (
              <div className="flex items-center bg-gray-100 rounded-lg p-0.5">
                <button
                  type="button"
                  onClick={() => switchMode("new")}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${contactMode === "new" ? "bg-white shadow-sm text-gray-800" : "text-gray-500 hover:text-gray-700"}`}
                >
                  New Contact
                </button>
                <button
                  type="button"
                  onClick={() => switchMode("existing")}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${contactMode === "existing" ? "bg-white shadow-sm text-gray-800" : "text-gray-500 hover:text-gray-700"}`}
                >
                  Existing Agency
                </button>
              </div>
            )}
          </div>

          {contactMode === "existing" && context.leadType === "agency" && (
            <div className="space-y-3 mb-3 p-3 bg-blue-50 rounded-lg border border-blue-100">
              <div>
                <label className={labelCls}>Agency</label>
                <select
                  className={inputCls}
                  value={linkedAgencyId}
                  onChange={(e) => handleAgencyChange(e.target.value)}
                  disabled={loadingAgencies}
                >
                  <option value="">— Select agency —</option>
                  {agencies.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              {linkedAgencyId && (
                <div>
                  <label className={labelCls}>
                    Client Name{" "}
                    <span className="text-gray-400 font-normal">
                      (optional)
                    </span>
                  </label>
                  <select
                    className={inputCls}
                    value={selectedStaffId}
                    onChange={(e) => handleStaffChange(e.target.value)}
                    disabled={loadingKeyStaff}
                  >
                    <option value="">— Select a contact to pre-fill —</option>
                    {keyStaff.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.full_legal_name ?? "(No name)"}
                        {s.officer_role ? ` · ${s.officer_role}` : ""}
                      </option>
                    ))}
                  </select>
                  {!loadingKeyStaff && keyStaff.length === 0 && (
                    <p className="text-xs text-gray-400 mt-1">
                      No key staff on file for this agency.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="lead-first-name" className={labelCls}>
                First Name <span className="text-red-500">*</span>
              </label>
              <input
                id="lead-first-name"
                className={inputCls}
                {...register("contactFirstName")}
              />
              {errors.contactFirstName && (
                <p className="mt-1 text-sm text-red-600">
                  {errors.contactFirstName.message}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="lead-last-name" className={labelCls}>
                Last Name <span className="text-red-500">*</span>
              </label>
              <input
                id="lead-last-name"
                className={inputCls}
                {...register("contactLastName")}
              />
              {errors.contactLastName && (
                <p className="mt-1 text-sm text-red-600">
                  {errors.contactLastName.message}
                </p>
              )}
            </div>
            <div>
              <label className={labelCls}>Email</label>
              <EmailInput
                className={inputCls}
                {...register("contactEmail")}
                error={errors.contactEmail?.message}
              />
            </div>
            <div>
              <label className={labelCls}>Phone</label>
              <PhoneInput
                className={inputCls}
                {...register("contactPhone")}
                error={errors.contactPhone?.message}
              />
            </div>
            {context.leadType === "agency" && (
              <div className="col-span-2">
                <label className={labelCls}>Agency Name</label>
                <input className={inputCls} {...register("companyName")} />
              </div>
            )}
          </div>
        </div>

        {/* Point of Contact — patient context only */}
        {context.leadType === "patient" && (
          <div>
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">
              Point of Contact
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label htmlFor="lead-poc-name" className={labelCls}>Name</label>
                <input
                  id="lead-poc-name"
                  className={inputCls}
                  {...register("pocName")}
                  placeholder="Family member or representative"
                />
              </div>
              <div>
                <label className={labelCls}>Phone</label>
                <PhoneInput
                  className={inputCls}
                  {...register("pocPhone")}
                  error={errors.pocPhone?.message}
                />
              </div>
              <div>
                <label htmlFor="lead-poc-relationship" className={labelCls}>Relationship</label>
                <select id="lead-poc-relationship" className={inputCls} {...register("pocRelationship")}>
                  <option value="">— Select —</option>
                  <option value="spouse">Spouse</option>
                  <option value="child">Child</option>
                  <option value="sibling">Sibling</option>
                  <option value="parent">Parent</option>
                  <option value="friend">Friend</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div className="col-span-2">
                <label htmlFor="lead-poc-email" className={labelCls}>Point of Contact Email</label>
                <EmailInput id="lead-poc-email" className={inputCls} {...register('pocEmail')} error={errors.pocEmail?.message} />
              </div>
            </div>
          </div>
        )}

        {/* Stage & Service Type */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="lead-stage" className={labelCls}>Stage</label>
            <select id="lead-stage" className={inputCls} {...register("stage")} value={selectedStage} aria-invalid={!!errors.stage} aria-describedby={errors.stage ? 'lead-stage-error' : undefined}>
              {context.leadType === 'patient' && !patientStages.some(stage => stage.key === selectedStage) && (
                <option value={selectedStage}>{selectedStageLabel}</option>
              )}
              {context.leadType === "patient"
                ? patientStages.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))
                : LEAD_STAGES.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
            </select>
            {errors.stage && <p id="lead-stage-error" className="mt-1 text-sm text-red-600">{errors.stage.message}</p>}
            {context.leadType === 'patient' && watch('stage') === 'closed_signed' && <p className="mt-1 text-xs text-gray-500">Signed leads stay in Active until you convert them to a client or archive them.</p>}
          </div>
          <div>
            <label className={labelCls}>Service Type</label>
            <select className={inputCls} {...register("serviceType")}>
              <option value="">— Select —</option>
              {[
                ...new Map(
                  context.serviceTypes.map((s) => [s.key, s]),
                ).values(),
              ]
                .sort((a, b) => a.label.localeCompare(b.label))
                .map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
            </select>
          </div>
          {isOpen && branchesEnabled && context.leadType === "patient" && (
            <BranchSelectField
              id="lead-branch"
              value={watch("branchId")}
              currentName={editLead?.branch_name}
              onChange={(value) =>
                setValue("branchId", value || undefined, {
                  shouldDirty: true,
                  shouldValidate: true,
                })
              }
              allowDefault={!isEdit}
              disabled={isSubmitting || (isEdit && !canEditBranch)}
              error={errors.branchId?.message}
            />
          )}
          <div className="col-span-2">
            <label className={labelCls}>Service State(s)</label>
            <div className="border border-gray-300 rounded-lg p-2 max-h-32 overflow-y-auto grid grid-cols-6 gap-1">
              {US_STATES.map((st) => (
                <label
                  key={st}
                  className="flex items-center gap-1 cursor-pointer select-none"
                >
                  <input
                    type="checkbox"
                    checked={serviceStates.includes(st)}
                    onChange={(e) => {
                      setServiceStates((prev) =>
                        e.target.checked
                          ? [...prev, st]
                          : prev.filter((s) => s !== st),
                      );
                    }}
                    className="w-3 h-3 text-blue-600 border-gray-300 rounded"
                  />
                  <span className="text-xs text-gray-700">{st}</span>
                </label>
              ))}
            </div>
            {serviceStates.length > 0 && (
              <p className="text-xs text-gray-500 mt-1">
                Selected: {serviceStates.sort().join(", ")}
              </p>
            )}
          </div>
          <div>
            <label className={labelCls}>Source</label>
            <select className={inputCls} {...register("source")}>
              {(context.leadType === "patient"
                ? PATIENT_SOURCE_OPTIONS
                : AGENCY_SOURCE_OPTIONS
              ).map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
          {context.canAssign && (
            <div>
              <label htmlFor="lead-owner" className={labelCls}>Lead Owner</label>
              <select id="lead-owner" className={inputCls} {...register("leadOwnerId")} value={selectedOwner} aria-invalid={!!errors.leadOwnerId} aria-describedby={errors.leadOwnerId ? 'lead-owner-error' : undefined}>
                <option value="">Unassigned</option>
                {selectedOwner && !owners.some(owner => owner.id === selectedOwner) && (
                  <option value={selectedOwner} disabled>{selectedOwner === editLead?.lead_owner_id ? storedOwner?.full_name || 'Current owner' : 'Selected owner'} (current)</option>
                )}
                {owners.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.full_name ?? ""}
                  </option>
                ))}
              </select>
              {selectedOwner && !ownersLoading && !ownersError && !owners.some(owner => owner.id === selectedOwner) && <p className="mt-1 text-xs text-gray-500">This owner can be retained but is unavailable for new assignments.</p>}
              {errors.leadOwnerId && <p id="lead-owner-error" className="mt-1 text-sm text-red-600">{errors.leadOwnerId.message}</p>}
            </div>
          )}
        </div>

        {/* Desired start date — patient context only */}
        {context.leadType === "patient" && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="md:col-span-1">
              <label htmlFor="lead-desired-start-date" className={labelCls}>Start Date</label>
              <input
                id="lead-desired-start-date"
                type="date"
                className={inputCls}
                {...register("startDate")}
                aria-invalid={!!errors.startDate}
                aria-describedby={errors.startDate ? 'lead-start-date-error' : undefined}
              />
              {errors.startDate && <p id="lead-start-date-error" className="mt-1 text-sm text-red-600">{errors.startDate.message}</p>}
              <p className="mt-1 text-xs text-gray-500">
                Approximate requested start date; confirmed during intake.
              </p>
            </div>
          </div>
        )}

        {/* Billing (admin agency leads only) */}
        {context.billingVisible && (
          <div>
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">
              Billing
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="lead-price" className={labelCls}>
                  Price ($)
                </label>
                <input
                  id="lead-price"
                  type="number"
                  step="0.01"
                  className={inputCls}
                  {...register("price")}
                  aria-invalid={!!errors.price}
                  aria-describedby={
                    errors.price ? "lead-price-error" : undefined
                  }
                  placeholder="0.00"
                />
                {errors.price && (
                  <p
                    id="lead-price-error"
                    role="alert"
                    className="mt-1 text-sm text-red-600"
                  >
                    {errors.price.message}
                  </p>
                )}
              </div>
              <div>
                <label className={labelCls}>Retainer ($)</label>
                <input
                  type="number"
                  step="0.01"
                  className={inputCls}
                  {...register("retainerAmount")}
                  placeholder="0.00"
                />
              </div>
              <div>
                <label className={labelCls}>Retainer Paid Date</label>
                <input
                  type="date"
                  className={inputCls}
                  {...register("retainerPaidDate")}
                />
              </div>
              <div>
                <label className={labelCls}>Installments</label>
                <input
                  type="number"
                  min="0"
                  className={inputCls}
                  {...register("installments")}
                  placeholder="0 = paid in full"
                />
              </div>
              <div>
                <label className={labelCls}>Amount / Installment ($)</label>
                <input
                  type="number"
                  step="0.01"
                  className={inputCls}
                  {...register("installmentAmount")}
                  placeholder="0.00"
                />
              </div>
              <div>
                <label className={labelCls}>Signed Date</label>
                <input
                  type="date"
                  className={inputCls}
                  {...register("signedDate")}
                />
              </div>
            </div>
          </div>
        )}

        {/* Notes */}
        <div>
          <label className={labelCls}>Notes</label>
          <textarea
            className={`${inputCls} resize-none`}
            rows={3}
            {...register("notes")}
            placeholder="Any initial notes…"
          />
        </div>

        </fieldset>
        <div className="flex justify-end gap-3 pt-2 border-t border-gray-100">
          <Button
            variant="secondary"
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            disabled={isSubmitting || detailsLoading || !!detailsError || stagesLoading || !!stagesError || ownersLoading || !!ownersError}
            loading={isSubmitting}
          >
            {isEdit ? "Save Changes" : "Add Lead"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
