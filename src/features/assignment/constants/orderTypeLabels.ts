/** Display names for order types, in any spelling the app or API uses ("sales_visit", "SalesVisit", "salesvisit"). */
const LABELS: Record<string, string> = {
  delivery: 'Delivery',
  pickup: 'Pickup',
  return: 'Return',
  installation: 'Installation',
  inspection: 'Inspection',
  salesvisit: 'Sales Visit',
  servicevisit: 'Service Visit',
  service: 'Service Visit',
  exchange: 'Exchange',
  paymentcollection: 'Payment Collection',
  documentcollection: 'Document Collection',
  sitesurvey: 'Site Survey',
  samplecollection: 'Sample Collection',
  other: 'Other',
};

export function orderTypeLabel(type?: string | null, fallback = 'Job'): string {
  if (!type) return fallback;
  return LABELS[type.toLowerCase().replace(/[^a-z]/g, '')] ?? fallback;
}

/** "Proof of Delivery", "Proof of Pickup", … ("Proof of Visit" for visits and other jobs). */
export function proofTitle(type?: string | null): string {
  const label = orderTypeLabel(type, '');
  if (['Delivery', 'Pickup', 'Return', 'Installation', 'Inspection', 'Exchange', 'Site Survey'].includes(label)) return `Proof of ${label}`;
  if (label === 'Payment Collection') return 'Proof of Payment';
  if (label === 'Document Collection') return 'Proof of Collection';
  if (label === 'Sample Collection') return 'Proof of Sample Collection';
  return 'Proof of Visit';
}

/** Types whose default rules ask for payment when the order is COD (used only until the server rules load). */
export const PAYMENT_TYPES = ['delivery', 'exchange', 'payment_collection', 'sample_collection'];

/** Who the job is for: "Patient" on a lab sample collection, otherwise "Customer". */
export function personLabel(type?: string | null): string {
  return orderTypeLabel(type, '') === 'Sample Collection' ? 'Patient' : 'Customer';
}

/** Heading for the job's address: only a delivery has a delivery address. */
export function addressLabel(type?: string | null): string {
  const label = orderTypeLabel(type, '');
  if (label === 'Delivery' || label === 'Exchange') return 'Delivery Address';
  if (label === 'Pickup' || label === 'Return') return 'Pickup Address';
  if (label === 'Sample Collection') return 'Patient Address';
  return 'Visit Address';
}

/** "Cash on Delivery (COD)" only for a delivery; other jobs just "Collect payment". */
export function codLabel(type?: string | null): string {
  return orderTypeLabel(type, '') === 'Delivery' ? 'Cash on Delivery (COD)' : 'Collect payment';
}
