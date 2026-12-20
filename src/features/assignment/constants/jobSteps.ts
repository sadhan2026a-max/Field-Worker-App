/**
 * The steps a driver goes through after "Start Job", per job type — the same order the screens
 * navigate in (AssignmentDetailScreen → first step → proof → remarks/payment → review). Used by
 * JobHeader's step indicator, so the driver always sees where they are and what is left.
 */
export type JobStepKey = 'items' | 'checklist' | 'service' | 'sales' | 'return' | 'proof' | 'remarks' | 'payment' | 'review';

export interface JobStep {
  key: JobStepKey;
  label: string;
}

const FIRST_STEP: Record<string, JobStep> = {
  delivery: { key: 'items', label: 'Items' },
  pickup: { key: 'items', label: 'Items' },
  return: { key: 'return', label: 'Return' },
  installation: { key: 'checklist', label: 'Checklist' },
  inspection: { key: 'checklist', label: 'Checklist' },
  exchange: { key: 'checklist', label: 'Checklist' },
  payment_collection: { key: 'checklist', label: 'Checklist' },
  document_collection: { key: 'checklist', label: 'Checklist' },
  site_survey: { key: 'checklist', label: 'Checklist' },
  sample_collection: { key: 'checklist', label: 'Checklist' },
  service_visit: { key: 'service', label: 'Service' },
  sales_visit: { key: 'sales', label: 'Visit' },
};

/** The steps for a job. `withPayment`: the job collects money (COD with an amount the type asks for). */
export function jobSteps(type: string | undefined, withPayment: boolean): JobStep[] {
  const t = (type ?? '').toLowerCase();
  const steps: JobStep[] = [];
  const first = FIRST_STEP[t];
  if (first) steps.push(first);
  // A sales visit goes straight from its details to the review.
  if (t !== 'sales_visit') steps.push({ key: 'proof', label: 'Proof' });
  if (t === 'inspection') steps.push({ key: 'remarks', label: 'Remarks' });
  else if (withPayment && t !== 'sales_visit') steps.push({ key: 'payment', label: 'Payment' });
  steps.push({ key: 'review', label: 'Review' });
  return steps;
}
