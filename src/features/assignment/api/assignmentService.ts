import {
  Assignment,
  AssignmentType,
  PaymentMode,
  ReturnDetail,
  ServiceDetail,
  SalesDetail,
  ChecklistItem,
  ReturnReasonOption,
  OrderDto,
  OrderStatus,
  ProofOfDeliveryDto,
  ChecklistItemDto,
  QrOrderSummaryDto,
  QrAcceptResponse,
  OrderCompletionRequirementDto,
} from '@/features/assignment/types/Assignment';
import { DriverWorkspaceSummary } from '@/domain/entities/Driver';
import { logger } from '@/core/utils/logger';
import { api } from '@/shared/services/axios';
import * as FileSystem from 'expo-file-system';
import AsyncStorage from '@react-native-async-storage/async-storage';

export const getLocalHistoryKey = (driverId: string) => `lifetime_history_${driverId}`;

export async function getLifetimeHistory(driverId: string): Promise<Assignment[]> {
  try {
    const data = await AsyncStorage.getItem(getLocalHistoryKey(driverId));
    return data ? JSON.parse(data) : [];
  } catch {
    return [];
  }
}

// History writes run one at a time (each one reads, merges and rewrites the whole list, so two at
// once would drop each other's orders). A logout bumps the epoch: writes queued before it are dropped.
let historyQueue: Promise<unknown> = Promise.resolve();
let historyEpoch = 0;
function queueHistoryWrite(write: () => Promise<void>): Promise<void> {
  const epoch = historyEpoch;
  const run = historyQueue.then(() => (epoch === historyEpoch ? write() : undefined));
  historyQueue = run.catch(() => undefined);
  return run;
}

/** On logout: drop pending history writes and delete every driver's cached history on this phone. */
export async function clearAllLifetimeHistory() {
  historyEpoch += 1;
  try {
    const keys = await AsyncStorage.getAllKeys();
    const historyKeys = keys.filter((k) => k.startsWith('lifetime_history_'));
    if (historyKeys.length > 0) await AsyncStorage.multiRemove(historyKeys);
  } catch (e) {
    logger.warn('assignment', 'Failed to clear lifetime history', e);
  }
}

export function saveLifetimeHistory(driverId: string, assignments: Assignment[]) {
  return queueHistoryWrite(() => saveLifetimeHistoryNow(driverId, assignments));
}

async function saveLifetimeHistoryNow(driverId: string, assignments: Assignment[]) {
  try {
    // Only save terminal states to lifetime history
    const toSave = assignments.filter(a => a.status === 'completed' || a.status === 'cancelled');
    const existing = await getLifetimeHistory(driverId);
    const activeIds = new Set(
      assignments
        .filter(a => ['pending', 'accepted', 'en_route', 'arrived', 'in_progress'].includes(a.status))
        .map(a => a.id)
    );
    const map = new Map<string, Assignment>();
    existing.filter(a => !activeIds.has(a.id)).forEach(a => map.set(a.id, a));
    toSave.forEach(a => map.set(a.id, a));

    await AsyncStorage.setItem(getLocalHistoryKey(driverId), JSON.stringify(Array.from(map.values())));
  } catch (e) {
    logger.warn('assignment', 'Failed to save lifetime history', e);
  }
}

/**
 * Overwrites the entire lifetime history with the given set of terminal orders.
 * Use this when a complete, authoritative history has been loaded from the API
 * so stale/incorrect cached entries are dropped rather than merged in.
 */
export function replaceLifetimeHistory(driverId: string, assignments: Assignment[]) {
  return queueHistoryWrite(() => replaceLifetimeHistoryNow(driverId, assignments));
}

async function replaceLifetimeHistoryNow(driverId: string, assignments: Assignment[]) {
  try {
    const terminal = assignments.filter(a => a.status === 'completed' || a.status === 'cancelled');
    await AsyncStorage.setItem(getLocalHistoryKey(driverId), JSON.stringify(terminal));
  } catch (e) {
    logger.warn('assignment', 'Failed to replace lifetime history', e);
  }
}

const ORDER_TYPE_MAP: Record<string, AssignmentType> = {
  Delivery: 'delivery',
  Pickup: 'pickup',
  Return: 'return',
  Installation: 'installation',
  Inspection: 'inspection',
  SalesVisit: 'sales_visit',
  ServiceVisit: 'service_visit',
  Exchange: 'exchange',
  PaymentCollection: 'payment_collection',
  DocumentCollection: 'document_collection',
  SiteSurvey: 'site_survey',
  SampleCollection: 'sample_collection',
  Other: 'other',
};

export function normalizeOrderType(rawType?: any): AssignmentType | null {
  if (!rawType || typeof rawType !== 'string') return null;
  const s = rawType.toLowerCase().trim();
  // An exact type name first, in any spelling ("PaymentCollection", "payment_collection", "Payment Collection").
  const compact = s.replace(/[^a-z]/g, '');
  const exact = Object.entries(ORDER_TYPE_MAP).find(([name]) => name.toLowerCase() === compact);
  if (exact) return exact[1];
  // Then free text (offer titles, notes). The newer types match only their full names, so a delivery
  // whose note says "collect payment" or "exchange not allowed" stays a delivery.
  if (s.includes('payment collection')) return 'payment_collection';
  if (s.includes('document collection')) return 'document_collection';
  if (s.includes('sample collection')) return 'sample_collection';
  if (s.includes('site survey')) return 'site_survey';
  if (s.includes('exchange order') || s.includes('exchange job')) return 'exchange';
  if (s.includes('inspect')) return 'inspection';
  if (s.includes('install')) return 'installation';
  if (s.includes('pickup')) return 'pickup';
  if (s.includes('return')) return 'return';
  if (s.includes('service')) return 'service_visit';
  if (s.includes('sales')) return 'sales_visit';
  if (s.includes('deliver')) return 'delivery';
  return (ORDER_TYPE_MAP as any)[rawType] || null;
};

const PAYMENT_MODE_MAP: Record<PaymentMode, 'Cash' | 'Upi' | 'Card'> = {
  cash: 'Cash',
  upi: 'Upi',
  card: 'Card',
};

function mapOrderStatus(status: string): Assignment['status'] {
  const s = status?.toLowerCase();
  switch (s) {
    case 'assigned': return 'accepted';
    case 'enroute':
    case 'en_route': return 'en_route';
    case 'arrived': return 'arrived';
    case 'inprogress':
    case 'in_progress': return 'in_progress';
    case 'completed':
    case 'delivered': return 'completed';
    case 'cancelled':
    case 'failed': return 'cancelled';
    default: return 'pending'; // Pending / Offered
  }
}

function mapOfferStatus(status?: string): Assignment['status'] | undefined {
  switch (status?.toLowerCase()) {
    case 'offered':
    case 'pending': return 'pending';
    case 'accepted':
    case 'assigned': return 'accepted';
    case 'enroute':
    case 'en_route': return 'en_route';
    case 'arrived': return 'arrived';
    case 'inprogress':
    case 'in_progress': return 'in_progress';
    case 'completed':
    case 'delivered': return 'completed';
    default: return undefined;
  }
}

function extractCustomerName(order: OrderDto): string {
  let name = order.customerNameSnapshot || 'Unknown customer';
  const address = order.deliveryAddress || order.pickupAddress || '';

  // If the backend returned a generic walk-in name, try to parse it from the address string
  if (name === 'Walk-in Customer' && address) {
    const match = address.match(/Name:\s*(.+?)Address Line 1:/i);
    if (match && match[1]) {
      return match[1].trim();
    }
  }
  return name;
}

function mapOrderDtoToAssignment(order: OrderDto, offerId?: string): Assignment {
  return {
    id: order.id,
    offerId,
    code: order.orderNumber,
    type: normalizeOrderType(order.orderType) ?? 'other',
    status: mapOrderStatus(order.status),
    customer: {
      name: extractCustomerName(order),
      phone: order.customerPhoneSnapshot || 'N/A',
      address: order.deliveryAddress || order.pickupAddress || 'Address not available',
      // Same point as the address above: the drop point when there is one, else the pickup point.
      // 0,0 means "unknown" to the rest of the app (it then geocodes the address).
      location: order.deliveryAddress
        ? { latitude: order.deliveryLat ?? 0, longitude: order.deliveryLng ?? 0 }
        : { latitude: order.pickupLat ?? 0, longitude: order.pickupLng ?? 0 },
    },
    distanceKm: order.deliveryChargeDistanceKm || 0,
    etaMinutes: 0,
    itemCount: order.items?.length || 0,

    totalAmount: Number(order.totalAmount ?? (order as any).total_amount ?? (order as any).codAmount ?? (order as any).amount ?? 0),
    codAmount: Number(
      (order as any).codAmount ??
      (order as any).cod_amount ??
      (order.isCod || (order as any).is_cod ? (order.totalAmount || (order as any).amount || 0) : 0)
    ),
    isCod: Boolean(
      order.isCod ||
      (order as any).is_cod ||
      (order as any).codAmount > 0 ||
      (order as any).cod_amount > 0 ||
      String((order as any).paymentMode || (order as any).paymentMethod || (order as any).paymentType || '').toLowerCase().includes('cash') ||
      String((order as any).paymentMode || (order as any).paymentMethod || (order as any).paymentType || '').toLowerCase().includes('cod')
    ),
    deliveryInstructions: order.instructions || undefined,
    createdAt: order.createdAt,
    completedAt: order.completedAt || undefined,
    cancelledAt: order.cancelledAt || undefined,
    assignedDriverId: order.assignedDriverId,
    assignedDriverName: order.assignedDriverName,
    checklist: order.checklist?.map((item) => ({
      id: item.id,
      label: item.label,
      isRequired: item.isRequired,
      isChecked: item.isChecked,
      notes: item.notes,
      sortOrder: item.sortOrder,
      checkedAt: item.checkedAt,
      value: item.value,
      itemType: item.itemType,
      options: item.options,
    })),
    items: order.items?.map((item) => ({
      id: item.id,
      description: item.description,
      quantity: item.quantity,
      unitName: item.unitName,
      unitPrice: item.unitPrice,
    })),
    returnDetail: order.returnDetail
      ? {
        returnReasonOptionId: order.returnDetail.returnReasonOptionId,
        conditionNotes: order.returnDetail.conditionNotes,
        originalInvoiceNumber: order.returnDetail.originalInvoiceNumber
      }
      : undefined,
    serviceDetail: order.serviceVisitDetail
      ? {
        complaintDescription: order.serviceVisitDetail.complaintDescription,
        productRef: order.serviceVisitDetail.productRef,
        diagnosisNotes: order.serviceVisitDetail.diagnosisNotes,
        resolutionNotes: order.serviceVisitDetail.resolutionNotes,
        partsUsed: order.serviceVisitDetail.partsUsed?.map((p) => ({
          partName: p.partName,
          quantity: p.quantity,
          unitPrice: p.unitPrice,
        })),
      }
      : undefined,
    salesDetail: order.salesVisitDetail
      ? {
        meetingNotes: order.salesVisitDetail.meetingNotes,
        outcome: order.salesVisitDetail.outcome,
        followUpDate: order.salesVisitDetail.followUpDate,
      }
      : undefined,
    requiresDeliveryOtp: order.requiresDeliveryOtp,
    deliveryOtpVerifiedAt: order.deliveryOtpVerifiedAt,
    proofOfDelivery: order.proofOfDelivery ?? null,
    // From the server's payment record, so cash in hand is right after a fresh login too.
    ...(order.payment && order.payment.collectedAmount != null
      ? {
          paymentMode: order.payment.mode.toLowerCase() as PaymentMode,
          receivedAmount: Number(order.payment.collectedAmount),
        }
      : {}),
    pickupWarehouseName: order.pickupWarehouseName,
    externalReferenceId: order.externalReferenceId,
  };
}

async function fetchOrderAsAssignment(id: string, offerId?: string): Promise<Assignment> {
  const [orderResponse, historyResponse] = await Promise.all([
    api.get<OrderDto>(`/api/v1/orders/${id}`, { _suppressLog: true } as any),
    api.get<any[]>(`/api/v1/orders/${id}/history`).catch((e) => {
      logger.warn('assignment', `Failed to fetch history for order ${id}`, e);
      return { data: [] };
    })
  ]);

  const assignment = mapOrderDtoToAssignment(orderResponse.data, offerId);

  assignment.timeline = (historyResponse.data || []).map((h) => ({
    status: h.toStatus || h.fromStatus || 'Pending',
    timestamp: h.createdAt,
    notes: h.notes,
  }));

  return assignment;
}

export async function getWorkspaceSummary(driverId: string): Promise<DriverWorkspaceSummary> {
  logger.debug('assignment', 'Fetching workspace summary via API');

  let earnings = {
    completedOrderCount: 0,
    totalOrderValue: 0,
    totalEarnings: 0,
    commissionEarned: 0
  };

  try {
    const earningsRes = await api.get(`/api/v1/dashboard/driver-earnings?driverId=${driverId}`);
    // earningsRes.data is an array, we take the first one or default
    if (earningsRes.data?.[0]) {
      earnings = earningsRes.data[0];
    }
  } catch (e) {
    logger.warn('assignment', 'Failed to fetch driver earnings', e);
  }

  const summary: DriverWorkspaceSummary = {
    pendingCount: 0, // Calculated dynamically in the UI
    completedCount: earnings.completedOrderCount || 0,
    codCollection: earnings.totalOrderValue || 0, // Mapped from totalOrderValue
    totalEarnings: earnings.totalEarnings || 0,
    commissionEarned: earnings.commissionEarned || 0,
  };

  logger.debug('assignment', 'Workspace summary loaded', summary);
  return summary;
}

export async function getAssignments(status?: Assignment['status'] | string): Promise<Assignment[]> {
  logger.debug('assignment', 'Fetching assignments via API', { status });

  let offers: any[] = [];

  try {
    let backendStatus: string | undefined;
    if (status === 'accepted') backendStatus = 'Assigned';
    else if (status === 'in_progress') backendStatus = 'InProgress';
    else if (status === 'en_route') backendStatus = 'EnRoute';
    else if (status === 'completed') backendStatus = 'Completed';
    else if (status === 'cancelled') backendStatus = 'Cancelled';
    else if (status === 'pending') backendStatus = 'Offered'; // Or 'Pending' depending on backend
    else if (status) backendStatus = status.charAt(0).toUpperCase() + status.slice(1);

    // Always fetch all driver assignments and filter locally to avoid URL query parameter mismatch
    let url = '/api/v1/driver/assignments';

    const [assignmentsRes, driverOrdersRes] = await Promise.allSettled([
      api.get(url),
      api.get('/api/v1/driver/orders?PageSize=100', { _suppressLog: true } as any),
    ]);

    if (assignmentsRes.status === 'rejected') {
      throw assignmentsRes.reason;
    }
    const response = assignmentsRes.value;
    const driverOrders: OrderDto[] = driverOrdersRes.status === 'fulfilled' && Array.isArray((driverOrdersRes.value.data as any)?.items || driverOrdersRes.value.data)
      ? ((driverOrdersRes.value.data as any)?.items || driverOrdersRes.value.data)
      : [];
    (offers as any)._driverOrders = driverOrders;
    offers = Array.isArray(response.data)
      ? response.data
      : (response.data?.items || response.data?.assignments || response.data?.data || []);
    logger.debug('assignment', `RAW OFFERS FROM API:`, JSON.stringify(offers.slice(0, 2)));
  } catch (e: any) {
    logger.warn('assignment', `Failed to fetch driver assignments. Status code: ${e?.response?.status}`, e);
    throw e;
  }

  const validOffers = Array.isArray(offers) ? offers.filter((i) => {
    if (!i || !(i.id || i.orderId)) return false;
    // A declined offer means the driver declined this offer, not that the order
    // itself was cancelled. Ignore stale terminal offers; a later re-offer for
    // the same order will still be included here.
    const offerStatus = String(i.status || '').toLowerCase();
    return !['declined', 'expired', 'rejected', 'cancelled', 'canceled'].includes(offerStatus);
  }) : [];

  // Dedupe by orderId — the same order can have more than one offer in its history
  // (e.g. re-offered after expiry), and only the underlying order is what we display.
  const offerPriority = (o: any): number => {
    const s = String(o?.status || '').toLowerCase();
    if (['accepted', 'assigned', 'inprogress', 'in_progress', 'enroute', 'en_route', 'arrived', 'completed', 'delivered'].includes(s)) return 2;
    if (['offered', 'pending'].includes(s)) return 1;
    return 0;
  };
  const uniqueOffersMap = new Map<string, any>();
  for (const o of validOffers) {
    const underlyingOrderId = o.orderId || o.id;
    const existing = uniqueOffersMap.get(underlyingOrderId);
    if (!existing) { uniqueOffersMap.set(underlyingOrderId, o); continue; }
    const ep = offerPriority(existing);
    const np = offerPriority(o);
    if (np > ep) { uniqueOffersMap.set(underlyingOrderId, o); }
    else if (np === ep) {
      const et = new Date(existing.offeredAt || existing.createdAt || 0).getTime() || 0;
      const nt = new Date(o.offeredAt || o.createdAt || 0).getTime() || 0;
      if (nt >= et) uniqueOffersMap.set(underlyingOrderId, o);
    }
  }
  const uniqueOffers = Array.from(uniqueOffersMap.values());

  let cachedAssignmentsMap = new Map<string, Assignment>();
  try {
    const cachedData = await AsyncStorage.getItem('persisted_assignments');
    if (cachedData) {
      const parsed = JSON.parse(cachedData);
      if (Array.isArray(parsed)) {
        parsed.forEach((a) => {
          if (a?.id) cachedAssignmentsMap.set(a.id, a);
          if (a?.offerId) cachedAssignmentsMap.set(a.offerId, a);
          if (a?.code) cachedAssignmentsMap.set(a.code, a);
        });
      }
    }
  } catch {}

  // GET /api/v1/orders (bulk list) is admin/dispatcher-only and 403s for a driver, so
  // each order is enriched individually via GET /api/v1/orders/{id} (self-service read),
  // which carries the real customer/type/checklist data the offers endpoint doesn't have.
  const enriched = await Promise.allSettled(
    uniqueOffers.map((offer) => {
      const orderId = offer.orderId || offer.id;
      return api.get<OrderDto>(`/api/v1/orders/${orderId}`, { _suppressLog: true } as any);
    })
  );

  const mapped = uniqueOffers.map((offer, index) => {
    const result = enriched[index];
    const orderId = offer.orderId || offer.id;

    const driverOrdersList: OrderDto[] = (offers as any)._driverOrders || [];
    const matchingDriverOrder = driverOrdersList.find(
      (o) => o.id === orderId || (offer.orderNumber && o.orderNumber === offer.orderNumber)
    );

    if (result.status === 'fulfilled' || matchingDriverOrder) {
      const orderData = result.status === 'fulfilled' ? result.value.data : matchingDriverOrder!;
      const assignment = mapOrderDtoToAssignment(orderData, offer.orderId ? offer.id : undefined);






      // A live driver offer is the current assignment state. The underlying order
      // endpoint can briefly return its previous terminal status after a release
      // and reassignment, so don't let that stale status hide the new offer.
      const offerStatus = mapOfferStatus(offer.status);
      if (
        offerStatus &&
        ['pending', 'accepted', 'en_route', 'arrived', 'in_progress'].includes(offerStatus) &&
        (assignment.status === 'cancelled' ||
          (assignment.status === 'pending' && offerStatus !== 'pending'))
      ) {
        assignment.status = offerStatus;
      }
      if (assignment.status === 'pending' && offer.expiresAt) {
        assignment.offerExpiresAt = offer.expiresAt;
      }
      return assignment;
    }

    // Check if it's a 403 (Forbidden) or 404 (Not Found). If so, the driver lost access or order is cancelled.
    const isForbidden = result.reason?.response?.status === 403 || result.reason?.response?.status === 404;

    // Only log warning if it was a real network error, not our deliberate skip or a 403 reassignment
    if (result.reason?.message !== 'Skip fetch for pending offer to avoid 403' && !isForbidden) {
      logger.warn('assignment', `Failed to enrich order ${orderId} from offer`, result.reason);
    }

    // Fallback: bare offer data only (no customer/type detail available)
    let mappedStatus: Assignment['status'] = 'pending';
    const os = offer.status?.toLowerCase() || '';

    const isCompletedStatus = ['completed', 'delivered', 'finished', 'done', 'closed'].includes(os);
    const isCancelledStatus = ['cancelled', 'canceled'].includes(os);

    if (os === 'accepted' || os === 'assigned') mappedStatus = 'accepted';
    if (isCancelledStatus) mappedStatus = 'cancelled';
    if (isCompletedStatus) mappedStatus = 'completed';
    if (os === 'inprogress' || os === 'in_progress') mappedStatus = 'in_progress';
    if (os === 'enroute' || os === 'en_route') mappedStatus = 'en_route';
    if (os === 'arrived') mappedStatus = 'arrived';

    if (isForbidden) {
      const liveOfferStatus = mapOfferStatus(offer.status);
      if (liveOfferStatus && ['pending', 'accepted', 'en_route', 'arrived', 'in_progress'].includes(liveOfferStatus)) {
        // A 403 from the order-details endpoint is expected before the driver
        // accepts an offer. The active offer still proves that the order belongs
        // in this driver's list.
        mappedStatus = liveOfferStatus;
      } else if (isCompletedStatus) {
        mappedStatus = 'completed';
      } else {
        mappedStatus = 'cancelled';
      }
    }

    const cachedItem = cachedAssignmentsMap.get(orderId) || (offer.orderNumber ? cachedAssignmentsMap.get(offer.orderNumber) : undefined);
    const cachedType = cachedItem?.type;
    const isSpecificType = (t?: string) => Boolean(t && !['delivery', 'other'].includes(t.toLowerCase()));

    const rawOrderType =
      normalizeOrderType(offer.orderType) ||
      normalizeOrderType((offer as any).order_type) ||
      normalizeOrderType((offer as any).order?.orderType) ||
      normalizeOrderType((offer as any).order?.type) ||
      normalizeOrderType(offer.type) ||
      normalizeOrderType((offer as any).category) ||
      normalizeOrderType((offer as any).orderTitle || (offer as any).title || (offer as any).notes || (offer as any).message) ||
      (isSpecificType(cachedType) ? cachedType : 'Delivery');
    const mappedType = (((rawOrderType ? ORDER_TYPE_MAP[rawOrderType] : undefined)) || normalizeOrderType(rawOrderType)) ?? 'delivery';

    return {
      id: orderId,
      offerId: offer.orderId ? offer.id : undefined,
      code: offer.orderNumber,
      type: mappedType,
      status: mappedStatus,
      assignedDriverId: (isForbidden && mappedStatus === 'cancelled') ? 'another-driver' : undefined,
      customer: {
        name: (isForbidden && mappedStatus === 'cancelled') ? 'N/A' : 'Customer',
        phone: 'N/A',
        address: (isForbidden && mappedStatus === 'cancelled') ? 'Order reassigned to another driver' : 'order details available after acceptance',
        location: { latitude: 0, longitude: 0 }
      },
      distanceKm: 0,
      etaMinutes: 0,
      itemCount: 1,
      // Offer function total unique line 379
      totalAmount: Number((offer as any).totalAmount ?? (offer as any).amount ?? 0),
      codAmount: Number(
        (offer as any).codAmount ??
        (offer as any).cod_amount ??
        (offer as any).order?.codAmount ??
        ((offer as any).isCod || (offer as any).order?.isCod || String((offer as any).paymentMode || (offer as any).paymentMethod || '').toLowerCase().includes('cash') || String((offer as any).paymentMode || (offer as any).paymentMethod || '').toLowerCase().includes('cod')
          ? ((offer as any).totalAmount ?? (offer as any).amount ?? (offer as any).order?.totalAmount ?? 0)
          : 0)
      ),
      isCod: Boolean(
        (offer as any).isCod ||
        (offer as any).is_cod ||
        (offer as any).codAmount > 0 ||
        (offer as any).order?.isCod ||
        String((offer as any).paymentMode || (offer as any).paymentMethod || (offer as any).order?.paymentMode || '').toLowerCase().includes('cash') ||
        String((offer as any).paymentMode || (offer as any).paymentMethod || (offer as any).order?.paymentMode || '').toLowerCase().includes('cod')
      ),
      createdAt: offer.offeredAt,
      offerExpiresAt: mappedStatus === 'pending' ? offer.expiresAt : undefined,
    };
  });

  // Include active/assigned orders from /api/v1/driver/orders that are not
  // present in /api/v1/driver/assignments (offers), so accepted orders are
  // never dropped by stale-cleanup during background refreshes.
  const allDriverOrders: OrderDto[] = (offers as any)._driverOrders || [];
  const mappedIds = new Set(mapped.map((a) => a.id));
  const mappedCodes = new Set(mapped.map((a) => a.code).filter(Boolean));
  for (const driverOrder of allDriverOrders) {
    if (!driverOrder?.id) continue;
    if (mappedIds.has(driverOrder.id) || (driverOrder.orderNumber && mappedCodes.has(driverOrder.orderNumber))) {
      continue;
    }
    mapped.push(mapOrderDtoToAssignment(driverOrder));
  }

  const result = status ? mapped.filter((a) => a.status === status) : mapped;
  logger.debug('assignment', `Loaded ${result.length} assignment(s)`, {
    status,
    items: result.map(a => ({ id: a.id, status: a.status }))
  });
  return result;
}

export interface DriverOrdersQuery {
  status?: string;
  orderType?: string;
  from?: string;
  to?: string;
}

function buildDriverOrdersParams(query: DriverOrdersQuery, page: number, pageSize: number) {
  const params: Record<string, any> = { Page: page, PageSize: pageSize };
  if (query.status) params.Status = query.status;
  if (query.orderType) params.OrderType = query.orderType;
  if (query.from) params.From = query.from;
  if (query.to) params.To = query.to;
  return params;
}

async function fetchDriverOrdersPage(
  query: DriverOrdersQuery,
  page: number,
  pageSize: number,
): Promise<{ items: OrderDto[]; totalCount: number | null }> {
  const response = await api.get('/api/v1/driver/orders', {
    params: buildDriverOrdersParams(query, page, pageSize),
    _suppressLog: true,
  } as any);
  const data: any = response.data;
  const items: OrderDto[] = Array.isArray(data) ? data : (data?.items || []);
  const totalCount = typeof data?.totalCount === 'number' ? data.totalCount : null;
  return { items, totalCount };
}

/**
 * Fetches every page of /api/v1/driver/orders for the given filter (following
 * Pagination up to `maxPages`). The bulk /orders list is admin-only (403), but
 * the self-service /driver/orders endpoint is paged and status-filterable, so
 * this is the authoritative source for a driver's own order history.
 */
export async function fetchAllDriverOrders(
  query: DriverOrdersQuery = {},
  maxPages = 20,
): Promise<OrderDto[]> {
  const pageSize = 100;
  const byId = new Map<string, OrderDto>();
  let total: number | null = null;
  let page = 1;

  for (let i = 0; i < maxPages; i++) {
    const { items, totalCount } = await fetchDriverOrdersPage(query, page, pageSize);
    if (totalCount !== null) total = totalCount;
    if (items.length === 0) break;
    for (const order of items) if (order?.id) byId.set(order.id, order);
    page += 1;
  }

  // Some backends page from 0, others from 1. If we came up short of the
  // reported total, grab page 0 as well and dedupe.
  if (total !== null && byId.size < total) {
    try {
      const { items } = await fetchDriverOrdersPage(query, 0, pageSize);
      for (const order of items) if (order?.id) byId.set(order.id, order);
    } catch {}
  }

  return Array.from(byId.values());
}

/**
 * Returns the driver's completed + cancelled order history as structured data
 * straight from the API — no reliance on notification text or lifetime cache.
 * Pass `from` (ISO) to scope to a date range, e.g. today's orders.
 */
export async function getOrderHistory(
  opts: { from?: string; to?: string; statuses?: string[] } = {},
): Promise<Assignment[]> {
  const statuses = opts.statuses ?? ['Completed', 'Cancelled'];
  const results = await Promise.all(
    statuses.map((status) =>
      fetchAllDriverOrders({ status, from: opts.from, to: opts.to }).catch((e) => {
        logger.warn('assignment', `Failed to fetch ${status} order history`, e);
        return [] as OrderDto[];
      }),
    ),
  );

  const byId = new Map<string, Assignment>();
  for (const list of results) {
    for (const order of list) {
      byId.set(order.id, mapOrderDtoToAssignment(order));
    }
  }
  return Array.from(byId.values());
}

export async function acceptOffer(offerId: string): Promise<Assignment> {
  logger.info('assignment', 'Accepting assignment offer', { offerId });

  const targetOfferId = offerId;

  // No pre-flight check: the accept endpoint itself answers 409 when the offer has expired or
  // was taken. The axios error is passed on unchanged so callers can read its HTTP status
  // (see shared/utils/apiError); the backend's message ("This offer has expired.") is shown.
  const response = await api.post(`/api/v1/assignment-offers/${targetOfferId}/accept`, {});
  const orderId: string | undefined = response.data?.orderId || response.data?.id;

  if (!orderId) {
    throw new Error('Accept response did not include an order id');
  }

  try {
    // Fetch the full order right away so the UI has real customer/address data
    // immediately, instead of the offer's placeholder text until the next refresh.
    const assignment = await fetchOrderAsAssignment(orderId, targetOfferId);
    if (assignment.status === 'cancelled') {
      // Accept succeeded, but the order endpoint can lag behind the offer state
      // after reassignment. Recheck the driver's current offers before rejecting
      // the accepted order as cancelled.
      const liveAssignment = (await getAssignments()).find(
        (item) =>
          (item.id === orderId || item.offerId === targetOfferId) &&
          ['pending', 'accepted', 'en_route', 'arrived', 'in_progress'].includes(item.status)
      );
      if (liveAssignment) return liveAssignment;

      logger.warn('assignment', `Accepted order ${orderId} but backend returned Cancelled status`);
      throw new Error('This order has been cancelled by the admin.');
    }
    return assignment;
  } catch (e: any) {
    if (e.message?.includes('cancelled by the admin')) {
      throw e;
    }
    logger.warn('assignment', `Accepted order ${orderId} but failed to enrich it immediately`, e);

    const rawOrderType = response.data?.orderType || response.data?.type || 'Delivery';
    const mappedType = (ORDER_TYPE_MAP[rawOrderType] || normalizeOrderType(rawOrderType)) ?? 'delivery';

    const resData = (response.data as any) || {};
    return {
      id: orderId,
      offerId: targetOfferId,
      code: response.data.orderNumber,
      type: mappedType,
      status: 'accepted',
      customer: {
        name: 'Customer',
        phone: 'N/A',
        address: 'Address will be available shortly',
        location: { latitude: 0, longitude: 0 },
      },
      distanceKm: 0,
      etaMinutes: 0,
      itemCount: 1,
      totalAmount: Number(resData.totalAmount ?? resData.amount ?? 0),
      codAmount: Number(resData.codAmount ?? resData.cod_amount ?? 0),
      isCod: Boolean(resData.isCod || resData.is_cod || (resData.codAmount > 0)),
      createdAt: response.data.offeredAt || new Date().toISOString(),
    };
  }
}

export async function addOrderNote(orderId: string, notes: string): Promise<void> {
  logger.info('assignment', 'Adding global note', { orderId });
  await api.post(`/api/v1/orders/${orderId}/notes`, { text: notes });
}

export async function declineOffer(offerId: string): Promise<void> {
  logger.info('assignment', 'Declining assignment offer', { offerId });
  // Errors pass through unchanged so callers can read the HTTP status (409 = already gone).
  await api.post(`/api/v1/assignment-offers/${offerId}/decline`, {});
}

export async function getAssignmentById(id: string): Promise<Assignment | undefined> {
  logger.debug('assignment', 'Fetching assignment by id', { id });
  try {
    const assignment = await fetchOrderAsAssignment(id);
    if (assignment.status !== 'cancelled') return assignment;

    // An order may have been released and re-offered while its order details
    // endpoint still carries the old terminal status. A current driver offer
    // takes precedence so notification taps and refreshes reopen the live order.
    try {
      const liveAssignment = (await getAssignments()).find(
        (item) =>
          (item.id === id || item.offerId === id) &&
          ['pending', 'accepted', 'en_route', 'arrived', 'in_progress'].includes(item.status)
      );
      if (liveAssignment) return liveAssignment;
    } catch (refreshError) {
      logger.warn('assignment', `Could not check current offers for cancelled order ${id}`, refreshError);
      // Keep the current Redux assignment during an offer-list outage. A stale
      // order response alone should not trigger a cancellation popup.
      return undefined;
    }

    return assignment;
  } catch (e: any) {
    logger.warn('assignment', `Failed to fetch order ${id} (may be unaccepted offer), falling back to offers list`, e);
    try {
      const allAssignments = await getAssignments();
      const found = allAssignments.find((a) => a.id === id || a.offerId === id);
      if (found) return found;

      const status = e?.response?.status;
      const errorMsg = String(e?.response?.data?.error || e?.response?.data?.message || e?.message || '');
      if (status === 403 || status === 404 || errorMsg.includes('not assigned')) {
        // Lack of access is not evidence that the order itself was cancelled.
        // Preserve current local state and let a fresh offer/assignment update it.
        logger.info('assignment', `Order ${id} is not directly accessible; no current driver offer was found`);
        return undefined;
      }

      return undefined;
    } catch (fallbackError) {
      logger.warn('assignment', `Fallback to getAssignments failed`, fallbackError);
      return undefined;
    }
  }
}

/** Driver position sent with en-route / arrived / proof. Omitted when the phone has no fix. */
export interface GeoPoint { lat: number; lng: number }

export async function startNavigation(id: string, position?: GeoPoint | null): Promise<Assignment> {
  logger.info('assignment', 'Starting navigation', { id });
  const response = await api.post<OrderDto>(`/api/v1/orders/${id}/en-route`, position ?? {});
  logger.info('assignment', 'Navigation started', { id, status: response.data.status });
  return mapOrderDtoToAssignment(response.data);
}

export async function markArrived(id: string, position?: GeoPoint | null): Promise<Assignment> {
  logger.info('assignment', 'Marking as arrived', { id });
  const response = await api.post<OrderDto>(`/api/v1/orders/${id}/arrived`, position ?? {});
  logger.info('assignment', 'Arrived at destination', { id, status: response.data.status });
  return mapOrderDtoToAssignment(response.data);
}

export async function startAssignment(id: string): Promise<Assignment> {
  logger.info('assignment', 'Starting assignment', { id });
  const response = await api.post<OrderDto>(`/api/v1/orders/${id}/start`, {});
  logger.info('assignment', 'Assignment started', { id, status: response.data.status });
  return mapOrderDtoToAssignment(response.data);
}

export async function saveDeliveryProof(
  id: string,
  proof: { proofPhotoUris?: string[]; signatureUri?: string; deliveryNotes?: string; position?: GeoPoint | null },
  idempotencyKey?: string,
): Promise<Assignment> {
  logger.info('assignment', 'Saving delivery proof', { id, hasPhotos: !!(proof.proofPhotoUris && proof.proofPhotoUris.length > 0), hasSignature: !!proof.signatureUri });

  const formData = new FormData();
  if (proof.proofPhotoUris && proof.proofPhotoUris.length > 0) {
    proof.proofPhotoUris.forEach((uri, index) => {
      formData.append('Photos', { uri, name: `photo_${index}.jpg`, type: 'image/jpeg' } as any);
    });
  }

  if (proof.signatureUri) {
    // proof.signatureUri contains raw SVG path data. We must save it to a file first.
    const svgContent = `<svg width="300" height="150" xmlns="http://www.w3.org/2000/svg"><path d="${proof.signatureUri}" stroke="black" stroke-width="2.5" fill="none" /></svg>`;
    const signatureFileUri = FileSystem.cacheDirectory + `signature_${id}.svg`;
    await FileSystem.writeAsStringAsync(signatureFileUri, svgContent, { encoding: FileSystem.EncodingType.UTF8 });

    formData.append('Signature', { uri: signatureFileUri, name: 'signature.svg', type: 'image/svg+xml' } as any);
  }

  if (proof.deliveryNotes) {
    formData.append('Notes', proof.deliveryNotes);
  }
  // Only send a position we really have; 0,0 would be stored as the capture point.
  if (proof.position) {
    formData.append('Lat', String(proof.position.lat));
    formData.append('Lng', String(proof.position.lng));
  }

  await api.post<ProofOfDeliveryDto>(`/api/v1/orders/${id}/proof`, formData, {
    headers: {
      'Accept': 'application/json',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      // DO NOT manually set Content-Type to multipart/form-data here, 
      // as it overrides the boundary generated by React Native.
    },
  });

  logger.info('assignment', 'Delivery proof saved', { id });
  return fetchOrderAsAssignment(id);
}

export async function confirmPayment(
  id: string,
  payment: { paymentMode: PaymentMode; receivedAmount: number; referenceNumber?: string },
  idempotencyKey?: string,
): Promise<Assignment> {
  logger.info('assignment', 'Confirming payment', { id, mode: payment.paymentMode, amount: payment.receivedAmount });
  // Body matches the backend's RecordPaymentRequest(Mode, CollectedAmount, ReferenceNo, TipAmount).
  await api.post(
    `/api/v1/orders/${id}/payment`,
    {
      mode: PAYMENT_MODE_MAP[payment.paymentMode],
      collectedAmount: payment.receivedAmount,
      tipAmount: 0,
      referenceNo: payment.referenceNumber || null,
    },
    idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : undefined,
  );
  logger.info('assignment', 'Payment confirmed', { id, mode: payment.paymentMode, amount: payment.receivedAmount });
  return fetchOrderAsAssignment(id);
}

export async function saveReturnDetail(
  id: string,
  detail: ReturnDetail
): Promise<Assignment> {
  logger.info('assignment', 'Saving return detail', { id, ...detail });
  await api.put(`/api/v1/orders/${id}/return-detail`, {
    returnReasonOptionId: detail.returnReasonOptionId,
    conditionNotes: detail.conditionNotes,
  });
  return fetchOrderAsAssignment(id);
}

export async function saveServiceDetail(
  id: string,
  detail: ServiceDetail
): Promise<Assignment> {
  logger.info('assignment', 'Saving service detail', { id, ...detail });
  await api.put(`/api/v1/orders/${id}/service-detail`, {
    complaintDescription: detail.complaintDescription,
    productRef: detail.productRef,
    diagnosisNotes: detail.diagnosisNotes,
    resolutionNotes: detail.resolutionNotes,
    partsUsed: detail.partsUsed,
  });
  return fetchOrderAsAssignment(id);
}

export async function saveSalesDetail(
  id: string,
  detail: SalesDetail
): Promise<Assignment> {
  logger.info('assignment', 'Saving sales detail', { id, ...detail });
  await api.put(`/api/v1/orders/${id}/sales-detail`, {
    meetingNotes: detail.meetingNotes,
    outcome: detail.outcome || null,
    followUpDate: detail.followUpDate,
  });
  return fetchOrderAsAssignment(id);
}

export async function getChecklist(id: string): Promise<ChecklistItem[]> {
  logger.info('assignment', 'Fetching checklist', { id });
  const response = await api.get<ChecklistItemDto[]>(`/api/v1/orders/${id}/checklist`);
  return (response.data || []).map((item) => ({
    id: item.id,
    label: item.label,
    isRequired: item.isRequired,
    isChecked: item.isChecked,
    notes: item.notes,
    sortOrder: item.sortOrder,
    checkedAt: item.checkedAt,
    itemType: item.itemType,
    options: item.options,
    value: item.value,
  }));
}

export async function saveChecklist(
  id: string,
  items: ChecklistItem[]
): Promise<Assignment> {
  logger.info('assignment', 'Saving checklist', { id });
  await api.put(`/api/v1/orders/${id}/checklist`, {
    items: items.map((item) => ({
      id: item.id,
      isChecked: Boolean(item.isChecked),
      notes: item.notes || null,
      value: (item.value !== undefined && item.value !== null && typeof item.value !== 'boolean') ? String(item.value) : null
    })),
  });
  return fetchOrderAsAssignment(id);
}

export async function getReturnReasons(): Promise<ReturnReasonOption[]> {
  logger.info('assignment', 'Fetching return reasons');
  const response = await api.get<{ id: string; label: string }[]>('/api/v1/return-reasons?activeOnly=true');
  return (response.data || []).map((r) => ({ id: r.id, label: r.label }));
}

export async function completeAssignment(id: string, idempotencyKey?: string): Promise<Assignment> {
  logger.info('assignment', 'Completing assignment', { id });
  const response = await api.post<OrderDto>(
    `/api/v1/orders/${id}/complete`,
    {},
    idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : undefined,
  );
  logger.info('assignment', 'Assignment completed', { id, completedAt: response.data.completedAt });
  return mapOrderDtoToAssignment(response.data);
}

export async function previewOrderByQrToken(token: string): Promise<QrOrderSummaryDto> {
  logger.info('assignment', 'Previewing order by QR token');
  const response = await api.get<QrOrderSummaryDto>(`/api/v1/qr/${encodeURIComponent(token)}`);
  return response.data;
}

export async function acceptOrderByQrToken(token: string): Promise<QrAcceptResponse> {
  logger.info('assignment', 'Accepting order by QR token');
  const response = await api.post<QrAcceptResponse>(`/api/v1/qr/${encodeURIComponent(token)}/accept`, {});
  return response.data;
}

/**
 * Records the quantities the driver actually picked up.
 * Drivers cannot edit order items (PATCH /orders/{id} is staff-only), so any line whose
 * quantity differs from the order is written as one order note that staff can see.
 * Returns false when nothing changed (no request is sent).
 */
/**
 * Persist driver-confirmed pickup item quantities via PUT /api/v1/orders/{id}/pickup-items.
 * Returns the updated Assignment when changed, or null when nothing changed.
 */
export async function recordPickupQuantities(
  id: string,
  lines: { id: string; description: string; ordered: number; pickedUp: number }[],
): Promise<Assignment | null> {
  const changed = lines.filter((l) => l.pickedUp !== l.ordered);
  if (changed.length === 0) return null;
  logger.info('assignment', 'Updating pickup item quantities', { id, changed: changed.length });
  const response = await api.put<OrderDto>(`/api/v1/orders/${id}/pickup-items`, {
    items: lines.map((l) => ({ id: l.id, quantity: l.pickedUp })),
  });
  return response.data?.id ? mapOrderDtoToAssignment(response.data) : fetchOrderAsAssignment(id);
}

export async function verifyOrderOtp(id: string, otp: string): Promise<Assignment> {
  logger.info('assignment', 'Verifying OTP', { id });
  const response = await api.post<OrderDto>(`/api/v1/orders/${id}/verify-otp`, { otp });
  logger.info('assignment', 'OTP verified', { id });
  return mapOrderDtoToAssignment(response.data);
}

export async function releaseAssignment(id: string, reason?: string): Promise<Assignment> {
  logger.info('assignment', 'Releasing assignment', { id, reason });
  try {
    const payload = reason ? { reason } : {};
    const response = await api.post<OrderDto>(`/api/v1/orders/${id}/release`, payload);
    logger.info('assignment', 'Assignment released', { id });
    return mapOrderDtoToAssignment(response.data);
  } catch (error: any) {
    const status = error.response?.status;
    const errorMsg = String(error.response?.data?.error || error.response?.data?.message || error.message || '');
    if (status === 403 && (errorMsg.includes('not assigned') || errorMsg.includes('calling driver'))) {
      logger.info('assignment', 'Order already not assigned to calling driver, treating as released', { id });
      return { id, status: 'cancelled' } as any;
    }
    if (error.response?.status === 409) {
      throw new Error('You cannot release this order anymore as it has already progressed.');
    }
    throw error;
  }
}

export async function fetchOrderCompletionRequirements(): Promise<OrderCompletionRequirementDto[]> {
  logger.info('assignment', 'Fetching order completion requirements');
  try {
    const response = await api.get<OrderCompletionRequirementDto[]>('/api/v1/order-completion-requirements');
    return response.data || [];
  } catch (e) {
    logger.warn('assignment', `API fetch failed for order-completion-requirements: ${e}`);
    throw e;
  }
}
