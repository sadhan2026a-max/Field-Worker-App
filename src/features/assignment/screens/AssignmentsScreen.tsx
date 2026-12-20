import React, { useState, useEffect, useCallback } from 'react';
import { router, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { FlatList, Pressable, StyleSheet, Text, View, ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MaterialIcons } from '@expo/vector-icons';
import { AppStatusBar } from '@/shared/components/ui/AppStatusBar';
import { Card } from '@/components/ui/Card';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { Skeleton } from '@/shared/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { spacing, typography, palette, FontFamily, FontSize, useTheme } from '@/core/theme';
import { useAssignments, useWorkspaceSummary } from '@/hooks/useAssignments';
import { useAppSelector, useAppDispatch } from '@/store/hooks';
import { selectDriver } from '@/features/auth/redux/authSlice';
import { addAssignment } from '@/features/assignment/redux/assignmentSlice';
import * as assignmentService from '@/features/assignment/api/assignmentService';
import { useCurrentLocation, calculateDistanceKm } from '@/shared/utils/location';
import { DistanceDisplay } from '@/features/assignment/components';
import { useSecondsUntil, formatCountdown } from '@/features/assignment/hooks/useSecondsUntil';

function getCardIcon(type: string, colors: any) {
  switch (type) {
    case 'delivery':
      return { icon: 'local-shipping' as const, bg: colors.info };
    case 'pickup':
      return { icon: 'archive' as const, bg: colors.warning };
    case 'return':
      return { icon: 'assignment-return' as const, bg: colors.danger };
    case 'installation':
      return { icon: 'build' as const, bg: colors.primary };
    case 'inspection':
      return { icon: 'fact-check' as const, bg: colors.accent };
    case 'sales_visit':
      return { icon: 'handshake' as const, bg: colors.info };
    case 'service_visit':
      return { icon: 'engineering' as const, bg: colors.primary };
    case 'exchange':
      return { icon: 'swap-horiz' as const, bg: colors.warning };
    case 'payment_collection':
      return { icon: 'payments' as const, bg: colors.info };
    case 'document_collection':
      return { icon: 'description' as const, bg: colors.accent };
    case 'site_survey':
      return { icon: 'map' as const, bg: colors.primary };
    case 'sample_collection':
      return { icon: 'science' as const, bg: colors.danger };
    default:
      return { icon: 'list-alt' as const, bg: colors.textSecondary };
  }
}

function formatAssignmentType(type: string) {
  return type
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** Offer line for the Tasks list: details stay hidden until accepted, so show the time left to accept. */
function OfferRowDetails({ expiresAt, styles, colors }: { expiresAt?: string | null; styles: any; colors: any }) {
  const secondsLeft = useSecondsUntil(expiresAt);
  const urgent = secondsLeft !== null && secondsLeft < 60;
  return (
    <View style={styles.offerRow}>
      <Text style={styles.offerRowTitle}>New offer · tap to view</Text>
      <View style={styles.offerRowMeta}>
        <MaterialIcons name="lock-outline" size={13} color={colors.textSecondary} />
        <Text style={styles.offerRowText}>Customer and address shown after you accept</Text>
      </View>
      {secondsLeft !== null && (
        <View style={styles.offerRowMeta}>
          <MaterialIcons name="timer" size={13} color={urgent ? colors.danger : colors.warning} />
          <Text style={[styles.offerRowText, { color: urgent ? colors.danger : colors.warning }]}>
            {secondsLeft <= 0 ? 'Offer time is up' : `Accept within ${formatCountdown(secondsLeft)}`}
          </Text>
        </View>
      )}
    </View>
  );
}

// How many days back to load history from (the API filters by creation date).
const HISTORY_LOOKBACK_DAYS = 7;

/** When the order finished: completedAt / cancelledAt, else createdAt for old cached rows. */
function finishedAt(a: { completedAt?: string; cancelledAt?: string | null; createdAt: string }): string {
  return a.completedAt || a.cancelledAt || a.createdAt;
}

/** True when the ISO time falls on today's date on this phone. */
function isToday(iso: string): boolean {
  const d = new Date(iso);
  const now = new Date();
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

export function AssignmentsScreen() {
  const { colors, isDark } = useTheme();
  const styles = React.useMemo(() => useStyles(colors, isDark), [colors, isDark]);
  const driver = useAppSelector(selectDriver);
  const dispatch = useAppDispatch();
  const { data: assignments, isLoading, refetch } = useAssignments();
  const { refetch: refetchSummary } = useWorkspaceSummary();
  const currentLocation = useCurrentLocation();
  const params = useLocalSearchParams<{ tab?: 'pending' | 'completed' | 'cancelled' }>();
  const [activeTab, setActiveTab] = useState<'pending' | 'completed' | 'cancelled'>(params.tab || 'pending');
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Separate local state for history tabs (completed/cancelled) — NOT mixed with Redux active store
  const [historyAssignments, setHistoryAssignments] = useState<typeof assignments>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);

  const handleSync = async () => {
    setIsSyncing(true);
    await loadHistory(false);
    setIsSyncing(false);
  };

  const loadHistory = useCallback(async (showShimmer = true) => {
    try {
      // The API's date filter is on the order's creation date, but an order created earlier
      // can be completed today. Load the last 7 days and keep what finished today (below).
      const historyFrom = new Date();
      historyFrom.setHours(0, 0, 0, 0);
      historyFrom.setDate(historyFrom.getDate() - HISTORY_LOOKBACK_DAYS);

      if (showShimmer) setHistoryLoading(true);

      // Authoritative: completed + cancelled straight from the orders API (paged)
      const apiHistory = await assignmentService.getOrderHistory({ from: historyFrom.toISOString() });
      setHistoryAssignments(apiHistory);

      // Cache for instant/offline display (merge — never drop older history)
      if (driver?.id && apiHistory.length > 0) {
        await assignmentService.saveLifetimeHistory(driver.id, apiHistory);
      }
    } catch (e) {
      // Offline / API failure: fall back to cached terminal history (filtered to today below)
      if (driver?.id) {
        const cached = await assignmentService.getLifetimeHistory(driver.id);
        if (cached.length > 0) setHistoryAssignments(cached);
      }
    } finally {
      if (showShimmer) setHistoryLoading(false);
    }
  }, [driver?.id]);

  useEffect(() => {
    loadHistory(true);
  }, [loadHistory]);

  useEffect(() => {
    if (params.tab && params.tab !== activeTab) {
      setActiveTab(params.tab);
    }
  }, [params.tab]);

  const onRefresh = async () => {
    setIsRefreshing(true);
    await refetch();
    await refetchSummary();
    await loadHistory(false);
    setIsRefreshing(false);
  };

  // Active orders: every live order, whatever day it was created (an order from yesterday
  // that is in progress today must show). Ghost placeholder rows are dropped.
  const validAssignments = (assignments ?? []).filter((a) => a.code !== 'N/A');
  // History: orders that were completed / cancelled today (by when they finished, not when created).
  const validHistoryAssignments = (historyAssignments ?? []).filter((a) =>
    a.code !== 'N/A' && isToday(finishedAt(a))
  );

  const activeStatuses = ['pending', 'accepted', 'en_route', 'arrived', 'in_progress'];

  // Active orders come from the live Redux store…
  const pendingAssignments = validAssignments
    .filter((a) => activeStatuses.includes(a.status))
    .filter((a, index, self) => self.findIndex((t) => t.id === a.id) === index)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  // …while Completed / Cancelled come purely from today's API history, so the
  // counts don't flicker between a stale cache and the API.
  const completedAssignments = validHistoryAssignments
    .filter((a) => a.status === 'completed')
    .sort((a, b) => new Date(finishedAt(b)).getTime() - new Date(finishedAt(a)).getTime());

  const cancelledAssignments = validHistoryAssignments
    .filter((a) => a.status === 'cancelled')
    .sort((a, b) => new Date(finishedAt(b)).getTime() - new Date(finishedAt(a)).getTime());

  const displayCompletedCount = completedAssignments.length;
  const displayCancelledCount = cancelledAssignments.length;

  const displayedAssignments =
    activeTab === 'pending'
      ? pendingAssignments
      : activeTab === 'completed'
        ? completedAssignments
        : cancelledAssignments;

  // driver status already extracted above

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppStatusBar />
      {/* Title Header */}
      <View style={[styles.header, { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }]}>
        <Text style={styles.title}>Today's Orders</Text>
        <Pressable
          onPress={() => router.push('/all-assignments')}
          style={({ pressed }) => [
            {
              flexDirection: 'row',
              alignItems: 'center',
              backgroundColor: colors.primary,
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderRadius: 20,
              gap: 6
            },
            pressed && { opacity: 0.8 }
          ]}
        >
          <MaterialIcons name="history" size={16} color="#FFFFFF" />
          <Text style={{
            color: '#FFFFFF',
            fontFamily: FontFamily.bold,
            fontSize: 12
          }}>
            Get All Orders
          </Text>
        </Pressable>
      </View>

      {/* Tabs list */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, marginBottom: spacing.md }} contentContainerStyle={styles.tabBar}>


        <Pressable
          style={[styles.tab, activeTab === 'pending' && styles.activeTab]}
          onPress={() => setActiveTab('pending')}
        >
          <View style={styles.tabLabelRow}>
            <Text style={[styles.tabLabel, activeTab === 'pending' && styles.activeTabLabel]}>Pending</Text>
            <Text style={[[styles.tabLabel, activeTab === 'pending' && styles.activeTabLabel], styles.tabCount]}>{pendingAssignments.length}</Text>
          </View>
        </Pressable>

        <Pressable
          style={[styles.tab, activeTab === 'completed' && styles.activeTab]}
          onPress={() => setActiveTab('completed')}
        >
          <View style={styles.tabLabelRow}>
            <Text style={[styles.tabLabel, activeTab === 'completed' && styles.activeTabLabel]}>Completed</Text>
            <Text style={[[styles.tabLabel, activeTab === 'completed' && styles.activeTabLabel], styles.tabCount]}>{displayCompletedCount}</Text>
          </View>
        </Pressable>

        <Pressable
          style={[
            styles.tab,
            activeTab === 'cancelled' && [
              styles.activeTab,
              {
                backgroundColor: isDark ? 'rgba(239, 68, 68, 0.18)' : '#FEF2F2',
                borderColor: isDark ? '#EF4444' : '#FECACA',
              }
            ]
          ]}
          onPress={() => setActiveTab('cancelled')}
        >
          <View style={styles.tabLabelRow}>
            <Text style={[
            styles.tabLabel,
            activeTab === 'cancelled' && [styles.activeTabLabel, { color: isDark ? '#FCA5A5' : '#DC2626' }]
          ]}>Cancelled</Text>
            <Text style={[[
            styles.tabLabel,
            activeTab === 'cancelled' && [styles.activeTabLabel, { color: isDark ? '#FCA5A5' : '#DC2626' }]
          ], styles.tabCount]}>{displayCancelledCount}</Text>
          </View>
        </Pressable>
      </ScrollView>

      {/* Assignments List */}
      {(isLoading || historyLoading) ? (
        <ScrollView contentContainerStyle={styles.list}>
          {[1, 2, 3, 4].map((i) => (
            <Card key={i} style={styles.card}>
              <View style={styles.cardIconContainer}>
                <Skeleton width={36} height={36} borderRadius={18} />
              </View>
              <View style={styles.cardContent}>
                <Skeleton width={80} height={12} borderRadius={4} style={{ marginBottom: 4 }} />
                <View style={styles.cardTopRow}>
                  <Skeleton width={120} height={16} borderRadius={4} />
                  <Skeleton width={70} height={16} borderRadius={999} />
                  <View style={{ flex: 1 }} />
                  <Skeleton width={70} height={20} borderRadius={999} />
                </View>
                <Skeleton width={140} height={16} borderRadius={4} style={{ marginTop: 4 }} />
                <Skeleton width={200} height={12} borderRadius={4} style={{ marginTop: 8 }} />
                <Skeleton width={160} height={12} borderRadius={4} style={{ marginTop: 4 }} />

                <View style={[styles.cardBottomRow, { marginTop: 12 }]}>
                  <Skeleton width={80} height={12} borderRadius={4} />
                  <Skeleton width={70} height={20} borderRadius={6} />
                </View>
              </View>
            </Card>
          ))}
        </ScrollView>
      ) : (
        <FlatList
          data={displayedAssignments}
          keyExtractor={(item) => item.id}
          contentContainerStyle={[styles.list, displayedAssignments.length === 0 && { flexGrow: 1, justifyContent: 'center' }]}
          onRefresh={onRefresh}
          refreshing={isRefreshing}
          ListEmptyComponent={
            <EmptyState
              icon={activeTab === 'completed' ? 'done-all' : activeTab === 'cancelled' ? 'cancel' : 'assignment'}
              title={activeTab === 'completed' ? 'No Recent Completions' : activeTab === 'cancelled' ? 'No Cancelled Orders' : 'No Assignments'}
              description={activeTab === 'completed'
                ? 'Your completed orders for today will appear here. Note: Historical orders are only visible in the web dashboard.'
                : activeTab === 'cancelled'
                  ? 'There are no cancelled orders for today.'
                  : 'You have no assignments in this category right now.'}
            />
          }
          renderItem={({ item, index }) => {
            const currentItemDate = new Date(item.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
            const prevItemDate = index > 0 ? new Date(displayedAssignments[index - 1].createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : null;
            const showDateHeader = currentItemDate !== prevItemDate;

            return (
              <View>
                {showDateHeader && (
                  <View style={styles.dateHeaderContainer}>
                    <Text style={styles.dateHeaderText}>{currentItemDate}</Text>
                  </View>
                )}
                <Pressable onPress={() => {
                  dispatch(addAssignment(item));
                  router.push({ pathname: '/assignment/[id]', params: { id: item.id } });
                }}>
                  <Card style={styles.card}>
                    {/* Left Side: Icon Circle */}
                    <View style={styles.cardIconContainer}>
                      <View style={[styles.iconCircle, { backgroundColor: getCardIcon(item.type, colors).bg }]}>
                        <MaterialIcons
                          name={getCardIcon(item.type, colors).icon}
                          size={20}
                          color={palette.white}
                        />
                      </View>
                    </View>

                    {/* Content */}
                    <View style={styles.cardContent}>
                      {/* Top Row */}
                      <View style={styles.cardTopRow}>
                        {item.code !== 'N/A' ? (
                          <Text style={styles.code} numberOfLines={1} ellipsizeMode="tail">{item.code}</Text>
                        ) : (
                          <Text style={styles.code} numberOfLines={1} ellipsizeMode="tail">Cancelled Order</Text>
                        )}
                        {item.code !== 'N/A' && (
                          <View style={styles.typeBadge}>
                            <Text style={styles.typeBadgeText}>{formatAssignmentType(item.type)}</Text>
                          </View>
                        )}
                        <View style={{ flex: 1 }} />
                        <StatusBadge status={item.status} />
                      </View>

                      {/* An offer has no customer or address until it is accepted: say so once, with the time left. */}
                      {item.status === 'pending' ? (
                        <OfferRowDetails expiresAt={item.offerExpiresAt} styles={styles} colors={colors} />
                      ) : (
                      <>
                      {item.customer.name !== 'N/A' && (
                        <Text style={styles.customerName}>{item.customer.name}</Text>
                      )}
                      {item.status !== 'completed' && item.status !== 'cancelled' && (
                        <DistanceDisplay
                          style={styles.distance}
                          currentLocation={currentLocation}
                          targetLocation={item.customer.location}
                          targetAddress={item.customer.address}
                          backendDistanceKm={item.distanceKm}
                        />
                      )}
                      <Text style={styles.address} numberOfLines={2}>
                        {item.customer.address}
                      </Text>
                      </>
                      )}

                      {/* Bottom Row (COD & Hint) */}
                      <View style={styles.cardBottomRow}>
                        {(() => {
                          let hint = null;
                          if (item.status === 'accepted') hint = 'Start Navigation';
                          else if (item.status === 'en_route') hint = "I've Arrived";
                          else if (item.status === 'arrived') hint = 'Start Job';
                          else if (item.status === 'in_progress') hint = item.type === 'other' ? 'Complete Job' : 'Continue Job';

                          if (!hint) return <View style={{ flex: 1 }} />;
                          return (
                            <Text style={styles.actionHint}>
                              {hint} →
                            </Text>
                          );
                        })()}

                        {/* Only cash orders: "COD: ₹0" on every prepaid or visit job is noise. */}
                        {item.code !== 'N/A' && (item.codAmount ?? 0) > 0 && (
                          <View style={styles.codContainer}>
                            <Text style={styles.codLabel}>
                              COD: ₹{(item.codAmount ?? 0).toLocaleString()}
                            </Text>
                          </View>
                        )}
                      </View>
                    </View>
                  </Card>
                </Pressable>
              </View>
            )
          }}
        />
      )}
    </SafeAreaView>
  );
}

const useStyles = (colors: any, isDark: boolean) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    marginBottom: spacing.md,
  },
  title: {
    ...typography.h2,
    color: colors.textPrimary,
  },
  onlineBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: isDark ? 'rgba(31, 168, 85, 0.2)' : colors.primary + '18',
    borderColor: isDark ? '#1FA855' : colors.primary,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: 999,
  },
  onlineBadgeOffline: {
    backgroundColor: isDark ? '#1E1E24' : '#F1F5F9',
    borderWidth: 1,
    borderColor: isDark ? '#333338' : '#E2E8F0',
  },
  onlineDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.primary,
  },
  onlineDotOffline: {
    backgroundColor: colors.textSecondary,
  },
  onlineText: {
    color: isDark ? '#4ADE80' : colors.primary,
    fontSize: FontSize.extraSmall,
    fontFamily: FontFamily.bold,
  },
  onlineTextOffline: {
    color: isDark ? '#94A3B8' : colors.textSecondary,
  },
  tabBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.md,
  },
  tab: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: 20,
    backgroundColor: isDark ? '#1E1E24' : '#F1F5F9',
    borderWidth: 1,
    borderColor: isDark ? '#333338' : '#E2E8F0',
  },
  activeTab: {
    backgroundColor: isDark ? 'rgba(31, 168, 85, 0.2)' : colors.primary + '18',
    borderColor: isDark ? '#1FA855' : colors.primary,
  },
  tabLabel: {
    ...typography.bodyMedium,
    color: isDark ? '#94A3B8' : colors.textSecondary,
    fontSize: FontSize.regular,
    // Explicit line height: the smaller nested count text otherwise cut off the label's bottom on Android.
    lineHeight: Math.round(FontSize.regular * 1.45),
    includeFontPadding: false,
  },
  activeTabLabel: {
    color: isDark ? '#4ADE80' : colors.primary,
    fontFamily: FontFamily.bold,
  },
  // Label and count side by side (not nested: nested text of two sizes was cut off on Android).
  tabLabelRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
  },
  tabCount: {
    fontSize: FontSize.extraSmall,
    lineHeight: Math.round(FontSize.regular * 1.45),
    opacity: 0.7,
  },
  dateHeaderContainer: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.xs,
    marginTop: spacing.xs,
    marginBottom: spacing.xs,
  },
  dateHeaderText: {
    ...typography.bodyMedium,
    fontFamily: FontFamily.bold,
    color: colors.textPrimary,
  },
  list: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.lg,
    gap: spacing.sm,
  },
  card: {
    flexDirection: 'row',
    padding: 10,
  },
  cardIconContainer: {
    justifyContent: 'center',
    marginRight: 10,
  },
  iconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardContent: {
    flex: 1,
    gap: 2,
    justifyContent: 'center',
  },
  code: {
    ...typography.caption,
    fontFamily: FontFamily.bold,
    color: colors.textPrimary,
    flexShrink: 1,
  },
  typeBadge: {
    backgroundColor: isDark ? '#1E1E24' : '#F1F5F9',
    borderWidth: 1,
    borderColor: isDark ? '#333338' : '#E2E8F0',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  typeBadgeText: {
    fontSize: FontSize.extraSmall,
    fontFamily: FontFamily.bold,
    letterSpacing: 0.3,
    color: isDark ? '#94A3B8' : colors.textSecondary,
  },
  offerRow: {
    gap: 3,
  },
  offerRowTitle: {
    ...typography.bodyMedium,
    fontSize: FontSize.small,
    fontFamily: FontFamily.semiBold,
    color: colors.textPrimary,
    marginBottom: 1,
  },
  offerRowMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  offerRowText: {
    ...typography.caption,
    fontSize: FontSize.extraSmall,
    color: colors.textSecondary,
  },
  customerName: {
    ...typography.bodyMedium,
    fontSize: FontSize.small,
    fontFamily: FontFamily.semiBold,
    color: colors.textPrimary,
  },
  distance: {
    ...typography.caption,
    fontSize: FontSize.extraSmall,
    color: colors.warning,
  },
  address: {
    ...typography.caption,
    lineHeight: 14,
    marginTop: 2,
    color: isDark ? '#94A3B8' : colors.textSecondary,
  },
  cardTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginBottom: 0,
  },
  cardBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  actionHint: {
    fontSize: 10,
    color: isDark ? '#4ADE80' : colors.primary,
    fontFamily: FontFamily.semiBold,
    flex: 1,
  },
  codContainer: {
    backgroundColor: isDark ? '#1E1E24' : '#F1F5F9',
    borderWidth: 1,
    borderColor: isDark ? '#333338' : '#E2E8F0',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  codLabel: {
    ...typography.body,
    fontSize: 10,
    fontFamily: FontFamily.bold,
    color: colors.textPrimary,
  },
});
