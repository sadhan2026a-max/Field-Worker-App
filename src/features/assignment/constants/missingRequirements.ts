import { ChecklistItem } from '@/features/assignment/types/Assignment';

/**
 * Codes the backend returns in details.missingRequirements when
 * POST /api/v1/orders/{id}/complete is refused
 * (OrderService.GetMissingCompletionRequirementsAsync on the API).
 * Keep this list in step with the backend.
 */
type RequirementScreen = 'proof' | 'payment' | 'checklist' | 'return' | 'service' | 'sales' | 'summary';

const REQUIREMENTS: Record<string, { label: string; screen: RequirementScreen }> = {
  otp: { label: 'Delivery OTP is not verified.', screen: 'summary' },
  photo: { label: 'A proof photo is missing.', screen: 'proof' },
  signature: { label: 'The customer signature is missing.', screen: 'proof' },
  payment: { label: 'Payment collection is pending.', screen: 'payment' },
  returnReason: { label: 'The return reason is missing.', screen: 'return' },
  diagnosis: { label: 'Diagnosis notes are missing.', screen: 'service' },
  resolution: { label: 'Resolution notes are missing.', screen: 'service' },
  meetingNotes: { label: 'Meeting notes are missing.', screen: 'sales' },
  outcome: { label: 'The visit outcome is missing.', screen: 'sales' },
  followUpDate: { label: 'The follow-up date is missing.', screen: 'sales' },
};

export interface MissingRequirement {
  code: string;
  label: string;
  screen: RequirementScreen;
}

/** Turns one backend code into a message and the screen where the driver can fix it. */
export function describeMissingRequirement(code: string, checklist?: ChecklistItem[]): MissingRequirement {
  if (code.startsWith('checklist:')) {
    const itemId = code.slice('checklist:'.length);
    const item = checklist?.find((c) => c.id === itemId);
    return { code, label: `Checklist item "${item?.label ?? 'required item'}" is not done.`, screen: 'checklist' };
  }
  const known = REQUIREMENTS[code];
  return known ? { code, ...known } : { code, label: `Missing: ${code}`, screen: 'summary' };
}
