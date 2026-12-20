import { createAsyncThunk, createSlice, PayloadAction } from '@reduxjs/toolkit';
import { Assignment, PaymentMode } from '@/domain/entities/Assignment';
import { DriverWorkspaceSummary } from '@/domain/entities/Driver';
import * as assignmentService from '@/services/assignmentService';
import { logger } from '@/core/utils/logger';
import { OrderCompletionRequirementDto } from '@/features/assignment/types/Assignment';
import * as notificationService from '@/features/notification/api/notificationService';
import { toApiError, ApiErrorInfo } from '@/shared/utils/apiError';
import { getPositionForUpload } from '@/shared/utils/location';

// ─── State ────────────────────────────────────────────────────────────────────

type LoadStatus = 'idle' | 'loading' | 'succeeded' | 'failed';

interface AssignmentState {
  items: Assignment[];
  workspaceSummary: DriverWorkspaceSummary | null;
  listStatus: LoadStatus;
  summaryStatus: LoadStatus;
  detailStatus: LoadStatus;
  isMutating: boolean;
  error: string | null;
  completionRequirements: Record<string, OrderCompletionRequirementDto> | null;
  isHydrated: boolean;
  cancelledAlert: { visible: boolean; orderCode: string | null };
  dismissedCancelledAlerts: string[];
}

const initialState: AssignmentState = {
  items: [],
  workspaceSummary: null,
  listStatus: 'idle',
  summaryStatus: 'idle',
  detailStatus: 'idle',
  isMutating: false,
  error: null,
  completionRequirements: null,
  isHydrated: false,
  cancelledAlert: { visible: false, orderCode: null },
  dismissedCancelledAlerts: [],
};

function upsertAssignment(state: AssignmentState, assignment: Assignment) {
  // If incoming assignment is a dummy object from a 403 response, ignore it completely
  if (assignment.code === 'N/A') {
    return;
  }

  const index = state.items.findIndex(
    (item) => item.id === assignment.id || (item.offerId && item.offerId === assignment.id) || (assignment.offerId && item.id === assignment.offerId)
  );

  if (index >= 0) {
    const currentItem = state.items[index];
    const currentStatus = currentItem.status;
    const incomingStatus = assignment.status;

    // ── RULE 1: If we locally already know this order is cancelled,
    //   only allow reviving it when the server returns a fresh live offer/assignment
    //   (e.g., an order was re-broadcasted and accepted after an earlier 10s expiry).
    if (currentStatus === 'cancelled') {
      const isLiveIncoming = ['pending', 'accepted', 'en_route', 'arrived', 'in_progress'].includes(incomingStatus);
      if (isLiveIncoming) {
        state.items[index] = { ...currentItem, ...assignment, status: incomingStatus };
        const revivedCodes = [assignment.code, assignment.id, currentItem.code];
        if (state.cancelledAlert.visible && revivedCodes.includes(state.cancelledAlert.orderCode || '')) {
          state.cancelledAlert = { visible: false, orderCode: null };
        }
        if (state.dismissedCancelledAlerts?.length) {
          state.dismissedCancelledAlerts = state.dismissedCancelledAlerts.filter(
            (c) => c !== assignment.code && c !== assignment.id && c !== currentItem.code
          );
        }
      }
      return;
    }

    // ── RULE 2: If the API says the order is cancelled/completed,
    //   always honour that (ground truth from server).
    if (incomingStatus === 'cancelled' || incomingStatus === 'completed') {
      // A detail/history response without an offer id can be stale after this
      // same order was re-offered. Keep the live offer until cancellation is
      // confirmed by a cancellation event or by a current offer-aware refresh.
      const currentIsLive = ['pending', 'accepted', 'en_route', 'arrived', 'in_progress'].includes(currentStatus);
      if (incomingStatus === 'cancelled' && currentIsLive && currentItem.offerId && !assignment.offerId) {
        return;
      }
      state.items[index] = { ...currentItem, ...assignment, status: incomingStatus };
      return;
    }

    // ── RULE 3: Prevent downgrading an active status to 'pending'
    //   (stale offer data from bulk API endpoint).
    let newStatus: Assignment['status'] = incomingStatus;
    if (newStatus === 'pending' && currentStatus !== 'pending') {
      newStatus = currentStatus;
    }

    // Normal merge (not replace) — keep more-specific type and real customer details
    // (never overwrite real customer info with unaccepted-offer placeholder text).
    let newType = assignment.type;
    const isSpecificType = (t?: string) => Boolean(t && !['delivery', 'other'].includes(t.toLowerCase()));
    if (isSpecificType(currentItem.type) && !isSpecificType(assignment.type)) {
      newType = currentItem.type;
    }

    const isPlaceholderCustomer =
      assignment.customer?.name === 'Customer' &&
      assignment.customer?.address === 'order details available after acceptance';
    const hasRealCurrentCustomer =
      Boolean(currentItem.customer?.name) &&
      currentItem.customer?.name !== 'Customer';

    const mergedCustomer =
      isPlaceholderCustomer && hasRealCurrentCustomer ? currentItem.customer : assignment.customer;

    state.items[index] = {
      ...currentItem,
      ...assignment,
      offerId: assignment.offerId === assignment.id && currentItem.offerId ? currentItem.offerId : (assignment.offerId ?? currentItem.offerId),
      totalAmount: isPlaceholderCustomer && currentItem.totalAmount ? currentItem.totalAmount : assignment.totalAmount,
      codAmount: isPlaceholderCustomer && currentItem.codAmount ? currentItem.codAmount : assignment.codAmount,
      isCod: isPlaceholderCustomer && currentItem.isCod !== undefined ? currentItem.isCod : assignment.isCod,
      customer: mergedCustomer,
      status: newStatus,
      type: newType,
    };
  } else {
    // ── RULE 4: Don't add a new item if it's already cancelled — no point showing it.
    if (assignment.status === 'cancelled') {
      return;
    }
    if (state.dismissedCancelledAlerts?.length) {
      state.dismissedCancelledAlerts = state.dismissedCancelledAlerts.filter(
        (c) => c !== assignment.code && c !== assignment.id
      );
    }
    if (
      ['pending', 'accepted', 'en_route', 'arrived', 'in_progress'].includes(assignment.status) &&
      state.cancelledAlert.visible &&
      [assignment.code, assignment.id].includes(state.cancelledAlert.orderCode || '')
    ) {
      state.cancelledAlert = { visible: false, orderCode: null };
    }
    state.items.push(assignment);
  }
}

/**
 * After accept/decline fails: drop the offer only when the server says it is gone
 * (409 expired/taken, 404 not found). Network errors and 5xx keep it, and an order
 * that is already accepted/active is never removed (protects against a double tap).
 */
function removeGoneOffer(state: AssignmentState, offerId: string, status?: number) {
  if (status !== 409 && status !== 404) return;
  state.items = state.items.filter(
    (i) => !((i.offerId === offerId || i.id === offerId) && i.status === 'pending')
  );
}

// ─── Thunks ───────────────────────────────────────────────────────────────────

export const fetchWorkspaceSummary = createAsyncThunk<DriverWorkspaceSummary, string>(
  'assignment/fetchWorkspaceSummary',
  (driverId) => assignmentService.getWorkspaceSummary(driverId),
);

export const fetchAssignments = createAsyncThunk<Assignment[], string | undefined>(
  'assignment/fetchAssignments',
  async (status, { getState }) => {
    const apiAssignments = await assignmentService.getAssignments(status);

    // Attempt to merge with lifetime local history if driver is logged in
    const state = getState() as any;
    const driverId = state.auth.driver?.id;

    if (driverId) {
      // Save only terminal-state (completed/cancelled) orders to device lifetime storage
      // NEVER save pending/active orders to lifetime — they can change status at any time
      await assignmentService.saveLifetimeHistory(driverId, apiAssignments);

      // Load lifetime history (only completed/cancelled are stored here)
      const lifetime = await assignmentService.getLifetimeHistory(driverId);

      // Build a set of IDs that the API returned with ACTIVE/PENDING status
      // These must NOT be overridden by stale lifetime data
      const activeApiIds = new Set(
        apiAssignments
          .filter(a => ['pending', 'accepted', 'en_route', 'arrived', 'in_progress'].includes(a.status))
          .map(a => a.id)
      );
      // Also build a set of all API-returned IDs
      const allApiIds = new Set(apiAssignments.map(a => a.id));

      // Merge: start with lifetime (completed/cancelled history)
      const map = new Map<string, Assignment>();
      lifetime.forEach(a => {
        // Only add lifetime entry if it's NOT currently active in the live API
        if (!activeApiIds.has(a.id)) {
          map.set(a.id, a);
        }
      });
      // API data always wins — it's the freshest truth
      apiAssignments.forEach(a => map.set(a.id, a));

      let merged = Array.from(map.values());
      // Apply status filter locally if requested
      if (status) {
        merged = merged.filter(a => a.status === status);
      }
      return merged;
    }

    return apiAssignments;
  },
);

export const syncHistoryFromNotificationsThunk = createAsyncThunk<void, { onlyToday?: boolean } | void>(
  'assignment/syncHistoryFromNotifications',
  async (args, { getState, dispatch }) => {
    const onlyToday = (args as any)?.onlyToday ?? false;
    try {
      const state = getState() as any;
      const driverId = state.auth.driver?.id;
      if (!driverId) return;

      // Fetch all notifications directly
      const notifications = await notificationService.getNotifications();

      // Filter notifications to today only if onlyToday flag is set
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);

      const filteredNotifications = onlyToday
        ? notifications.filter(n => new Date(n.createdAt) >= todayStart)
        : notifications;

      // Extract unique related order IDs and detect cancellations
      const orderTypeByNotification = new Map<string, any>();
      const uniqueOrderIds = new Set<string>();
      const cancelledOrderIds = new Set<string>();

      filteredNotifications.forEach(n => {
        const orderId = n.relatedOrderId || (n as any).orderId || (n as any).assignmentId;
        const msg = `${n.title || ''} ${n.message || ''}`.toLowerCase();
        // Notification text is not a reliable status source: old/stale messages
        // can mention cancellation after an order has since been assigned.
        const notificationType = String(n.type || '').toLowerCase();
        const isCancel = /(^|[._-])cancel(?:led|ed|lation)?($|[._-])/.test(notificationType);

        if (isCancel) {
          if (orderId) cancelledOrderIds.add(String(orderId));
          const match = (n.message || '').match(/ORD-[\w-]+/i);
          if (match && match[0]) cancelledOrderIds.add(match[0]);
        }

        let detected: string | null = null;
        if (msg.includes('exchange order') || msg.includes('exchange job')) detected = 'exchange';
        else if (msg.includes('payment collection')) detected = 'payment_collection';
        else if (msg.includes('document collection')) detected = 'document_collection';
        else if (msg.includes('site survey')) detected = 'site_survey';
        else if (msg.includes('sample collection')) detected = 'sample_collection';
        else if (msg.includes('inspect')) detected = 'inspection';
        else if (msg.includes('install')) detected = 'installation';
        else if (msg.includes('pickup')) detected = 'pickup';
        else if (msg.includes('return')) detected = 'return';
        else if (msg.includes('service')) detected = 'service_visit';
        else if (msg.includes('sales')) detected = 'sales_visit';

        if (detected) {
          if (orderId) orderTypeByNotification.set(orderId, detected);
          const match = (n.message || '').match(/ORD-[\w-]+/i);
          if (match && match[0]) orderTypeByNotification.set(match[0], detected);
        }
      });

      filteredNotifications.forEach(n => {
        const orderId = n.relatedOrderId || (n as any).orderId || (n as any).assignmentId;
        if (orderId && typeof orderId === 'string') {
          uniqueOrderIds.add(orderId);
        }
      });

      if (uniqueOrderIds.size === 0) return;

      // Read current local lifetime history to avoid fetching what we already have
      const existingHistory = await assignmentService.getLifetimeHistory(driverId);
      const existingIds = new Set(existingHistory.map(a => a.id));

      // The active assignment list is refreshed separately on foreground.
      // History sync should only enrich orders we have never saved; fetching
      // every notification-linked order on each resume creates a request storm.
      const idsToFetch = Array.from(uniqueOrderIds).filter(id => !existingIds.has(id));

      if (idsToFetch.length === 0) return;

      logger.info('assignment', `Syncing ${idsToFetch.length} ${onlyToday ? "today's" : 'missing'} orders from notification history`);

      // Fetch orders directly by ID
      const fetchedAssignments: Assignment[] = [];
      const results = await Promise.allSettled(
        idsToFetch.map(id => assignmentService.getAssignmentById(id))
      );

      results.forEach(result => {
        if (result.status === 'fulfilled' && result.value) {
          let a = result.value;
          const notifType = orderTypeByNotification.get(a.id) || (a.code ? orderTypeByNotification.get(a.code) : undefined);
          // The server's order type is the truth; the notification text only fills in a missing one.
          if (notifType && !a.type) {
            a = { ...a, type: notifType };
          }
          fetchedAssignments.push(a);
        }
      });

      if (fetchedAssignments.length > 0) {
        // Save completed/cancelled to local lifetime history
        await assignmentService.saveLifetimeHistory(driverId, fetchedAssignments);

        // ── CRITICAL FIX ─────────────────────────────────────────────────────
        // Upsert every fetched order (including pending/active ones) directly
        // into Redux state via fetchAssignmentById — the same individual-order
        // API that the foreground notification handler uses. This is safe even
        // for pending offers and does NOT race with the bulk list endpoint.
        // Without this, pending orders fetched by ID were silently discarded
        // (saveLifetimeHistory only persists terminal states), so logging out
        // and back in would show an empty "Active Orders" card.
        const activeOrNonTerminal = fetchedAssignments.filter(a =>
          !cancelledOrderIds.has(a.id) &&
          !cancelledOrderIds.has(a.code ?? '') &&
          a.status !== 'cancelled' &&
          ['pending', 'accepted', 'en_route', 'arrived', 'in_progress'].includes(a.status)
        );
        for (const order of activeOrNonTerminal) {
          await dispatch(fetchAssignmentById(order.id));
        }
      }
    } catch (e) {
      logger.error('assignment', 'Failed to sync history from notifications', e);
    }
  }
);

// Auto-sync only today's orders — called on login and app boot
export const autoSyncTodayOrdersThunk = createAsyncThunk<void, string>(
  'assignment/autoSyncTodayOrders',
  async (driverId, { dispatch }) => {
    logger.info('assignment', 'Auto-syncing today\'s orders for driver', { driverId });
    dispatch(syncHistoryFromNotificationsThunk({ onlyToday: true }));

    // Refresh today's finished orders from the server. The phone's cached copies may lack data
    // recorded elsewhere or before an update (e.g. the payment), which left cash in hand at ₹0.
    // Runs in the background so it doesn't delay login or start-up.
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    void assignmentService.getOrderHistory({ from: todayStart.toISOString() })
      .then(async (todaysHistory) => {
        if (!todaysHistory.length) return;
        await assignmentService.saveLifetimeHistory(driverId, todaysHistory);
        dispatch(fetchAssignments());
      })
      .catch((error) => logger.warn('assignment', "Could not refresh today's order history", error));
  }
);

export const fetchAssignmentById = createAsyncThunk<Assignment | undefined, string>(
  'assignment/fetchAssignmentById',
  (id) => assignmentService.getAssignmentById(id),
);

export const addOrderNoteThunk = createAsyncThunk<void, { id: string; notes: string }>(
  'assignment/addOrderNote',
  (params) => assignmentService.addOrderNote(params.id, params.notes),
);

// Every order action below rejects with an ApiErrorInfo (see shared/utils/apiError), so a
// screen's `.unwrap()` gets { status, message, missingRequirements, attemptsRemaining, ... }.
type Rejected = { rejectValue: ApiErrorInfo };

export const startAssignment = createAsyncThunk<Assignment, string, Rejected>(
  'assignment/startAssignment',
  async (id, { rejectWithValue }) => {
    try {
      return await assignmentService.startAssignment(id);
    } catch (error) {
      return rejectWithValue(toApiError(error, 'Failed to start the job'));
    }
  },
);

export const saveDeliveryProof = createAsyncThunk<
  Assignment,
  { id: string; proofPhotoUris?: string[]; signatureUri?: string; deliveryNotes?: string; idempotencyKey?: string },
  Rejected
>('assignment/saveDeliveryProof', async (params, { rejectWithValue }) => {
  try {
    const position = await getPositionForUpload();
    const result = await assignmentService.saveDeliveryProof(params.id, { ...params, position }, params.idempotencyKey);
    return {
      ...result,
      proofPhotoUris: params.proofPhotoUris,
      signatureUri: params.signatureUri,
      deliveryNotes: params.deliveryNotes,
    };
  } catch (error) {
    return rejectWithValue(toApiError(error, 'Failed to save proof'));
  }
});

export const confirmPayment = createAsyncThunk<
  Assignment,
  { id: string; paymentMode: PaymentMode; receivedAmount: number; referenceNumber?: string; idempotencyKey?: string },
  Rejected
>('assignment/confirmPayment', async (params, { rejectWithValue }) => {
  try {
    const assignment = await assignmentService.confirmPayment(params.id, params, params.idempotencyKey);
    // OrderDto has no payment block, so keep what the driver entered for the summary screen.
    return {
      ...assignment,
      paymentMode: params.paymentMode,
      receivedAmount: params.receivedAmount,
      paymentReferenceNumber: params.referenceNumber,
    } as Assignment;
  } catch (error) {
    return rejectWithValue(toApiError(error, 'Failed to confirm payment'));
  }
});

export const completeAssignment = createAsyncThunk<Assignment, { id: string; idempotencyKey?: string }, Rejected>(
  'assignment/completeAssignment',
  async ({ id, idempotencyKey }, { rejectWithValue }) => {
    try {
      return await assignmentService.completeAssignment(id, idempotencyKey);
    } catch (error) {
      return rejectWithValue(toApiError(error, 'Failed to complete the job'));
    }
  },
);

export const verifyOrderOtp = createAsyncThunk<Assignment, { id: string; otp: string }, Rejected>(
  'assignment/verifyOrderOtp',
  async (params, { rejectWithValue }) => {
    try {
      return await assignmentService.verifyOrderOtp(params.id, params.otp);
    } catch (error) {
      return rejectWithValue(toApiError(error, 'Failed to verify OTP'));
    }
  },
);

export const acceptOffer = createAsyncThunk<Assignment, string, Rejected>(
  'assignment/acceptOffer',
  async (offerId, { rejectWithValue }) => {
    try {
      return await assignmentService.acceptOffer(offerId);
    } catch (error) {
      return rejectWithValue(toApiError(error, 'Failed to accept offer'));
    }
  },
);

export const declineOffer = createAsyncThunk<string, string, Rejected>(
  'assignment/declineOffer',
  async (id, { rejectWithValue }) => {
    try {
      await assignmentService.declineOffer(id);
      return id;
    } catch (error) {
      return rejectWithValue(toApiError(error, 'Failed to decline offer'));
    }
  }
);

export const startNavigation = createAsyncThunk<Assignment, string, Rejected>(
  'assignment/startNavigation',
  async (id, { rejectWithValue }) => {
    try {
      return await assignmentService.startNavigation(id, await getPositionForUpload());
    } catch (error) {
      return rejectWithValue(toApiError(error, 'Failed to start navigation'));
    }
  }
);

export const markArrived = createAsyncThunk<Assignment, string, Rejected>(
  'assignment/markArrived',
  async (id, { rejectWithValue }) => {
    try {
      return await assignmentService.markArrived(id, await getPositionForUpload());
    } catch (error) {
      return rejectWithValue(toApiError(error, 'Failed to mark as arrived'));
    }
  }
);

export const releaseAssignment = createAsyncThunk<Assignment, { id: string; reason?: string }, Rejected>(
  'assignment/releaseAssignment',
  async (params, { rejectWithValue }) => {
    try {
      return await assignmentService.releaseAssignment(params.id, params.reason);
    } catch (error) {
      return rejectWithValue(toApiError(error, 'Failed to release the order'));
    }
  }
);

export const fetchOrderCompletionRequirements = createAsyncThunk<OrderCompletionRequirementDto[]>(
  'assignment/fetchOrderCompletionRequirements',
  async () => {
    return await assignmentService.fetchOrderCompletionRequirements();
  }
);

// ─── Slice ────────────────────────────────────────────────────────────────────

const assignmentSlice = createSlice({
  name: 'assignment',
  initialState,
  reducers: {
    addAssignment: (state, action: PayloadAction<Assignment>) => {
      upsertAssignment(state, action.payload);
    },
    clearError: (state) => {
      state.error = null;
    },
    restoreAssignments: (state, action: PayloadAction<Assignment[]>) => {
      // Restore assignments from AsyncStorage, merging with existing
      action.payload.forEach((a) => upsertAssignment(state, a));
    },
    restoreWorkspaceSummary: (state, action: PayloadAction<DriverWorkspaceSummary>) => {
      // Only restore if we don't have a fresh summary loaded already
      if (!state.workspaceSummary) {
        state.workspaceSummary = action.payload;
        state.summaryStatus = 'succeeded';
      }
    },
    setHydrated: (state) => {
      state.isHydrated = true;
    },
    clearAssignments: (state) => {
      state.items = [];
      state.workspaceSummary = null;
    },
    showCancelledAlert: (state, action: PayloadAction<string>) => {
      const code = action.payload;
      if (!code) return;
      if (state.dismissedCancelledAlerts?.includes(code)) {
        return;
      }
      if (state.cancelledAlert.visible && state.cancelledAlert.orderCode === code) {
        return;
      }
      state.cancelledAlert = { visible: true, orderCode: code };
    },
    hideCancelledAlert: (state) => {
      const currentCode = state.cancelledAlert.orderCode;
      if (currentCode) {
        if (!state.dismissedCancelledAlerts) {
          state.dismissedCancelledAlerts = [];
        }
        if (!state.dismissedCancelledAlerts.includes(currentCode)) {
          state.dismissedCancelledAlerts.push(currentCode);
        }
      }
      state.cancelledAlert = { visible: false, orderCode: null };
    },
    // Immediately remove a cancelled order from the active/cache list. Its history
    // remains available from the orders API, and persistenceMiddleware purges local copies.
    markOrderCancelled: (state, action: PayloadAction<string>) => {
      const idOrCode = action.payload;
      state.items = state.items.filter(
        (item) => item.id !== idOrCode && item.offerId !== idOrCode && item.code !== idOrCode
      );
    },
    // Remove an assignment locally when its offer expires, is declined, released, or reassigned.
    removeAssignment: (
      state,
      action: PayloadAction<{ orderId: string; offerId?: string | null; orderNumber?: string; ignoreOfferGuard?: boolean }>
    ) => {
      const { orderId, offerId, orderNumber, ignoreOfferGuard } = action.payload;
      state.items = state.items.filter((item) => {
        const matches =
          item.id === orderId ||
          (Boolean(orderNumber) && item.code === orderNumber) ||
          (Boolean(offerId) && item.offerId === offerId);
        if (!matches) return true;

        // Avoid deleting a newer re-offered assignment because of an older offer expiry/decline
        if (!ignoreOfferGuard && offerId && item.offerId && item.offerId !== offerId) {
          return true;
        }
        return false;
      });
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchWorkspaceSummary.pending, (state) => {
        state.summaryStatus = 'loading';
      })
      .addCase(fetchWorkspaceSummary.fulfilled, (state, action) => {
        const fresh = action.payload;
        const existing = state.workspaceSummary;
        // Merge: always take the higher count between API and local
        // This prevents 403 errors from wiping out locally tracked completions
        state.workspaceSummary = {
          ...fresh,
          completedCount: Math.max(fresh.completedCount ?? 0, existing?.completedCount ?? 0),
          codCollection: Math.max(fresh.codCollection ?? 0, existing?.codCollection ?? 0),
          totalEarnings: Math.max(fresh.totalEarnings ?? 0, existing?.totalEarnings ?? 0),
        };
        state.summaryStatus = 'succeeded';
      })
      .addCase(fetchWorkspaceSummary.rejected, (state) => {
        // Don't wipe existing data on API failure (e.g. 403 from earnings API)
        // Just mark status and keep whatever data we have
        state.summaryStatus = state.workspaceSummary ? 'succeeded' : 'failed';
      })
      .addCase(startNavigation.pending, (state) => {
        state.isMutating = true;
        state.error = null;
      })
      .addCase(startNavigation.fulfilled, (state, action) => {
        state.isMutating = false;
        upsertAssignment(state, action.payload);
      })
      .addCase(startNavigation.rejected, (state, action) => {
        state.isMutating = false;
        // Permission/action errors do not prove that the order was cancelled.
        // AssignmentDetailScreen refreshes the server state before showing a
        // cancellation message.
        state.error = action.payload?.message ?? action.error.message ?? 'Failed to start navigation';
      })
      .addCase(markArrived.pending, (state) => {
        state.isMutating = true;
        state.error = null;
      })
      .addCase(markArrived.fulfilled, (state, action) => {
        state.isMutating = false;
        upsertAssignment(state, action.payload);
      })
      .addCase(markArrived.rejected, (state, action) => {
        state.isMutating = false;
        state.error = action.payload?.message ?? action.error.message ?? 'Failed to mark as arrived';
      })
      // releaseAssignment
      .addCase(releaseAssignment.pending, (state) => {
        state.isMutating = true;
        state.error = null;
      })
      .addCase(releaseAssignment.fulfilled, (state, action) => {
        state.isMutating = false;
        state.items = state.items.filter((i) => i.id !== action.payload.id);
      })
      .addCase(releaseAssignment.rejected, (state, action) => {
        state.isMutating = false;
        // Only drop the order when the server says it is no longer ours (403/404).
        // A network error must keep it: the release may never have reached the server.
        const status = action.payload?.status;
        const targetId = action.meta.arg?.id;
        if (targetId && (status === 403 || status === 404)) {
          state.items = state.items.filter((i) => i.id !== targetId && i.offerId !== targetId);
        }
        state.error = action.payload?.message ?? action.error.message ?? 'Failed to release assignment';
      });

    builder
      .addCase(fetchAssignments.pending, (state) => {
        state.listStatus = 'loading';
      })
      .addCase(fetchAssignments.fulfilled, (state, action) => {
        // Upsert all assignments returned by API (upsertAssignment now has
        // cancellation-protection built in, so cancelled items won't re-appear).
        for (const item of action.payload) {
          upsertAssignment(state, item);
        }

        // ── STALE PENDING OFFER CLEANUP ────────────────────────────────────────
        // Only prune 'pending' offers when missing from the server offers response.
        // Do NOT delete accepted/en_route/arrived/in_progress orders here because
        // /api/v1/driver/assignments primarily returns offers; active orders are
        // verified individually via fetchAssignmentById (GET /api/v1/orders/{id}),
        // which reconciles forbidden detail reads with the current offer list.
        if (!action.meta.arg) {
          const apiIds = new Set(action.payload.map((a) => a.id));
          state.items = state.items.filter((item) => {
            if (item.status === 'pending') {
              return apiIds.has(item.id) || (item.offerId ? apiIds.has(item.offerId) : false);
            }
            return true;
          });
        }

        state.listStatus = 'succeeded';
      })
      .addCase(fetchAssignments.rejected, (state, action) => {
        state.listStatus = 'failed';
        state.error = action.error.message ?? 'Failed to load assignments';
      });

    builder
      .addCase(fetchAssignmentById.pending, (state) => {
        state.detailStatus = 'loading';
      })
      .addCase(fetchAssignmentById.fulfilled, (state, action) => {
        if (action.payload) {
          upsertAssignment(state, action.payload);
        } else {
          logger.warn('assignment', `fetchAssignmentById: not found ${action.meta.arg}`);
        }
        state.detailStatus = 'succeeded';
      })
      .addCase(fetchAssignmentById.rejected, (state, action) => {
        state.detailStatus = 'failed';
        // A network/permission error is not proof that the order was cancelled.
        state.error = action.error.message ?? 'Failed to load assignment';
      });

    for (const thunk of [startAssignment, saveDeliveryProof, confirmPayment, completeAssignment, verifyOrderOtp]) {
      builder
        .addCase(thunk.pending, (state) => {
          state.isMutating = true;
          state.error = null;
        })
        .addCase(thunk.fulfilled, (state, action) => {
          if (action.payload) {
            let payload = action.payload as Assignment;
            // Force status to completed if this was the completeAssignment thunk
            // in case the backend hasn't updated its status or returns "Delivered"
            if (thunk.typePrefix === completeAssignment.typePrefix) {
              payload = { ...payload, status: 'completed' };
            }

            upsertAssignment(state, payload);

            // Immediately reflect completion in the dashboard summary
            if (thunk.typePrefix === completeAssignment.typePrefix && state.workspaceSummary) {
              state.workspaceSummary.completedCount = (state.workspaceSummary.completedCount || 0) + 1;
            }
          }
          state.isMutating = false;
        })
        .addCase(thunk.rejected, (state, action) => {
          state.isMutating = false;
          state.error = (action.payload as any)?.message ?? action.error.message ?? 'Failed to update assignment';
        });
    }

    // acceptOffer/declineOffer update state locally from their own result instead of
    // refetching the offers list — that endpoint only returns pending offers, so a
    // refetch right after accepting would wipe the now-accepted item out of state.
    builder
      .addCase(acceptOffer.pending, (state) => {
        state.isMutating = true;
        state.error = null;
      })
      .addCase(acceptOffer.fulfilled, (state, action) => {
        state.isMutating = false;
        // Full enriched assignment (real customer/address/type), keyed by order id.
        upsertAssignment(state, action.payload);
      })
      .addCase(acceptOffer.rejected, (state, action) => {
        state.isMutating = false;
        state.error = action.payload?.message ?? action.error.message ?? 'Failed to accept offer';
        removeGoneOffer(state, action.meta.arg, action.payload?.status);
      })
      .addCase(declineOffer.pending, (state) => {
        state.isMutating = true;
        state.error = null;
      })
      .addCase(declineOffer.fulfilled, (state, action) => {
        state.isMutating = false;
        const targetId = action.payload;
        state.items = state.items.filter((i) => i.offerId !== targetId && i.id !== targetId);
      })
      .addCase(declineOffer.rejected, (state, action) => {
        state.isMutating = false;
        state.error = action.payload?.message ?? action.error.message ?? 'Failed to decline offer';
        removeGoneOffer(state, action.meta.arg, action.payload?.status);
      })
      .addCase(fetchOrderCompletionRequirements.fulfilled, (state, action) => {
        const reqMap: Record<string, OrderCompletionRequirementDto> = {};
        action.payload.forEach((req) => {
          // Key by the app's type name ('ServiceVisit' -> 'service_visit') so screens can
          // look it up with assignment.type.
          const key = assignmentService.normalizeOrderType(req.orderType) ?? req.orderType.toLowerCase();
          reqMap[key] = req;
        });
        state.completionRequirements = reqMap;
      });
  },
});

export const assignmentReducer = assignmentSlice.reducer;
export const { addAssignment, clearError, restoreAssignments, restoreWorkspaceSummary, setHydrated, clearAssignments, showCancelledAlert, hideCancelledAlert, markOrderCancelled, removeAssignment } = assignmentSlice.actions;

// ─── Selectors ────────────────────────────────────────────────────────────────

type StateWithAssignment = { assignment: AssignmentState };

export const selectAssignments = (state: StateWithAssignment) => state.assignment.items;
export const selectCompletionRequirements = (state: StateWithAssignment) => state.assignment.completionRequirements;
export const selectWorkspaceSummary = (state: StateWithAssignment) => state.assignment.workspaceSummary;
export const selectCancelledAlert = (state: StateWithAssignment) => state.assignment.cancelledAlert;
export const selectListStatus = (state: StateWithAssignment) => state.assignment.listStatus;
export const selectSummaryStatus = (state: StateWithAssignment) => state.assignment.summaryStatus;
export const selectDetailStatus = (state: StateWithAssignment) => state.assignment.detailStatus;
export const selectIsMutating = (state: StateWithAssignment) => state.assignment.isMutating;
export const selectAssignmentById = (id: string) => (state: StateWithAssignment) =>
  state.assignment.items.find((item) => item.id === id);
