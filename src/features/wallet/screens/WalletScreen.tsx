import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet, FlatList, ActivityIndicator, RefreshControl, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppStatusBar } from '@/shared/components/ui/AppStatusBar';
import { MaterialIcons } from '@expo/vector-icons';
import { spacing, typography, palette, FontFamily, colors, useTheme } from '@/core/theme';

import { useAppDispatch, useAppSelector } from '@/store/hooks';
import { selectDriver } from '@/features/auth/redux/authSlice';
import { useAssignments } from '@/hooks/useAssignments';
import {
  fetchCashSettlements,
  fetchPayouts,
  selectCashSettlements,
  selectPayouts,
  selectWalletLoading,
  selectWalletError
} from '../redux/walletSlice';
import { LedgerItem } from '../components/LedgerItem';
import { router, useLocalSearchParams } from 'expo-router';
import { safeRouter } from '@/shared/utils/navigation';

type Tab = 'cash' | 'payout' | 'excess';

const isToday = (dateString?: string) => {
  if (!dateString) return false;
  const date = new Date(dateString);
  const today = new Date();
  return (
    date.getDate() === today.getDate() &&
    date.getMonth() === today.getMonth() &&
    date.getFullYear() === today.getFullYear()
  );
};

export default function WalletScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => useStyles(colors), [colors]);
  const dispatch = useAppDispatch();
  const driver = useAppSelector(selectDriver);
  const cashSettlements = useAppSelector(selectCashSettlements);
  const payouts = useAppSelector(selectPayouts);
  const isLoading = useAppSelector(selectWalletLoading);
  const error = useAppSelector(selectWalletError);
  const { data: allAssignments, isLoading: isAssignmentsLoading, refetch: refetchAssignments } = useAssignments();

  const params = useLocalSearchParams<{ tab?: string }>();
  const normalizedParamTab: Tab | undefined =
    params.tab === 'cash' || params.tab === 'payout' || params.tab === 'excess'
      ? params.tab
      : undefined;
  const [activeTab, setActiveTab] = useState<Tab>(normalizedParamTab || 'excess');
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (normalizedParamTab && normalizedParamTab !== activeTab) {
      setActiveTab(normalizedParamTab);
    }
  }, [normalizedParamTab]);

  const loadData = async (showRefreshIndicator = false) => {
    if (driver?.id) {
      if (showRefreshIndicator) setRefreshing(true);
      await Promise.all([
        dispatch(fetchCashSettlements(driver.id)),
        dispatch(fetchPayouts(driver.id)),
        refetchAssignments(),
      ]);
      if (showRefreshIndicator) setRefreshing(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [driver]);

  const onRefresh = () => {
    loadData(true);
  };

  const todayCodOrders = useMemo(() => {
    return (allAssignments || [])
      .filter((a) => a.status === 'completed' && a.paymentMode === 'cash' && isToday(a.createdAt))
      .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
  }, [allAssignments]);

  const cashInHand = useMemo(() => {
    return todayCodOrders.reduce((total, a) => {
      return total + (a.receivedAmount ?? a.codAmount ?? 0);
    }, 0);
  }, [todayCodOrders]);

  const currentData = activeTab === 'cash' ? cashSettlements : payouts;

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppStatusBar />
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backButton}>
          <MaterialIcons name="arrow-back" size={24} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={styles.title}>Earnings & Wallet</Text>
        <View style={{ width: 24 }} />
      </View>

      <View style={styles.tabContainer}>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'excess' && styles.activeTab]}
          onPress={() => setActiveTab('excess')}
        >
          <MaterialIcons
            name="payments"
            size={15}
            color={activeTab === 'excess' ? colors.primary : colors.textSecondary}
          />
          <Text style={[styles.tabText, activeTab === 'excess' && styles.activeTabText]} numberOfLines={1}>
            Excess Cash
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'cash' && styles.activeTab]}
          onPress={() => setActiveTab('cash')}
        >
          <MaterialIcons
            name="account-balance-wallet"
            size={15}
            color={activeTab === 'cash' ? colors.primary : colors.textSecondary}
          />
          <Text style={[styles.tabText, activeTab === 'cash' && styles.activeTabText]} numberOfLines={1}>
            Cash Settled
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'payout' && styles.activeTab]}
          onPress={() => setActiveTab('payout')}
        >
          <MaterialIcons
            name="account-balance"
            size={15}
            color={activeTab === 'payout' ? colors.primary : colors.textSecondary}
          />
          <Text style={[styles.tabText, activeTab === 'payout' && styles.activeTabText]} numberOfLines={1}>
            Payouts
          </Text>
        </TouchableOpacity>
      </View>

      <View style={styles.contentContainer}>
        {activeTab === 'excess' ? (
          <FlatList
            data={todayCodOrders}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.listContent}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={onRefresh}
                colors={[colors.primary]}
                tintColor={colors.primary}
              />
            }
            ListHeaderComponent={
              <View style={styles.excessSummaryCard}>
                <View style={styles.excessSummaryTop}>
                  <View style={styles.excessIconWrap}>
                    <MaterialIcons name="account-balance-wallet" size={24} color={palette.orange} />
                  </View>
                  <View style={styles.excessSummaryInfo}>
                    <Text style={styles.excessLabel}>Cash in Hand</Text>
                    <Text style={styles.excessAmount}>₹{cashInHand.toLocaleString('en-IN')}</Text>
                  </View>
                  <View style={styles.excessCountPill}>
                    <Text style={styles.excessCountText}>
                      {todayCodOrders.length} {todayCodOrders.length === 1 ? 'Order' : 'Orders'}
                    </Text>
                  </View>
                </View>
                <Text style={styles.excessHelperText}>
                  Total COD cash collected from today's completed deliveries.
                </Text>
              </View>
            }
            renderItem={({ item }) => {
              const amount = item.receivedAmount ?? item.codAmount ?? 0;
              const timeStr = item.createdAt
                ? new Date(item.createdAt).toLocaleTimeString('en-US', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                : '';

              return (
                <TouchableOpacity
                  style={styles.codOrderCard}
                  activeOpacity={0.75}
                  onPress={() => safeRouter.push({ pathname: '/assignment/[id]', params: { id: item.id } })}
                >
                  <View style={styles.codOrderLeft}>
                    <View style={styles.codOrderIcon}>
                      <MaterialIcons name="local-shipping" size={18} color={palette.orange} />
                    </View>
                    <View style={styles.codOrderMeta}>
                      <Text style={styles.codOrderCode} numberOfLines={1}>
                        {item.code || item.id}
                      </Text>
                      <Text style={styles.codOrderSub} numberOfLines={1}>
                        {item.customer?.name ? `${item.customer.name}` : 'COD Delivery'}
                        {timeStr ? ` • ${timeStr}` : ''}
                      </Text>
                    </View>
                  </View>
                  <View style={styles.codOrderRight}>
                    <Text style={styles.codOrderAmount}>₹{amount.toLocaleString('en-IN')}</Text>
                    <MaterialIcons name="chevron-right" size={18} color={colors.textSecondary} />
                  </View>
                </TouchableOpacity>
              );
            }}
            ListEmptyComponent={() =>
              !isAssignmentsLoading ? (
                <View style={styles.excessEmptyContainer}>
                  <MaterialIcons name="payments" size={56} color={palette.grey300} />
                  <Text style={styles.emptyTitle}>No COD Cash Collected</Text>
                  <Text style={styles.emptySubtitle}>
                    You have not collected any COD cash today.
                  </Text>
                </View>
              ) : null
            }
            ListFooterComponent={
              isAssignmentsLoading && !refreshing ? (
                <View style={styles.loadingFooter}>
                  <ActivityIndicator size="small" color={colors.primary} />
                </View>
              ) : null
            }
          />
        ) : error ? (
          <View style={styles.centerContainer}>
            <MaterialIcons name="cloud-off" size={64} color={palette.grey300 || colors.textSecondary} />
            <Text style={styles.errorText}>
              Unable to load your earnings data. Please check your connection and try again.
            </Text>
            <TouchableOpacity style={styles.retryButton} onPress={() => loadData(true)}>
              <Text style={styles.retryText}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <FlatList
            data={currentData}
            keyExtractor={(item) => item.id}
            renderItem={({ item }) => <LedgerItem item={item} type={activeTab} />}
            contentContainerStyle={styles.listContent}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={onRefresh}
                colors={[colors.primary]}
                tintColor={colors.primary}
              />
            }
            ListEmptyComponent={() => (
              !isLoading ? (
                <View style={styles.emptyContainer}>
                  <MaterialIcons
                    name={activeTab === 'cash' ? 'account-balance-wallet' : 'account-balance'}
                    size={64}
                    color={palette.grey300}
                  />
                  <Text style={styles.emptyTitle}>No History Found</Text>
                  <Text style={styles.emptySubtitle}>
                    {activeTab === 'cash'
                      ? 'You have not settled any cash yet.'
                      : 'You have not received any payouts yet.'}
                  </Text>
                </View>
              ) : null
            )}
            ListFooterComponent={isLoading && !refreshing ? (
              <View style={styles.loadingFooter}>
                <ActivityIndicator size="small" color={colors.primary} />
              </View>
            ) : null}
          />
        )}
      </View>
    </SafeAreaView>
  );
}

const useStyles = (colors: any) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    backgroundColor: colors.surface,
  },
  backButton: {
    padding: spacing.xs,
  },
  title: {
    ...typography.h2,
    color: colors.textPrimary,
  },
  tabContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: 12,
    padding: 4,
    gap: 4,
    marginVertical: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  tab: {
    flex: 1,
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 6,
    borderRadius: 8,
  },
  activeTab: {
    backgroundColor: colors.primary + '15',
  },
  tabText: {
    ...typography.bodyMedium,
    fontFamily: FontFamily.medium,
    color: colors.textSecondary,
    marginLeft: 5,
    fontSize: 12.5,
    flexShrink: 1,
  },
  activeTabText: {
    color: colors.primary,
    fontFamily: FontFamily.bold,
  },
  contentContainer: {
    flex: 1,
  },
  listContent: {
    padding: spacing.md,
    flexGrow: 1,
  },
  excessSummaryCard: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    padding: spacing.md,
    marginBottom: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 6,
    elevation: 2,
  },
  excessSummaryTop: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  excessIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: palette.orangeLight,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: spacing.sm,
  },
  excessSummaryInfo: {
    flex: 1,
  },
  excessLabel: {
    ...typography.bodyMedium,
    fontSize: 13,
    color: colors.textSecondary,
    fontFamily: FontFamily.medium,
  },
  excessAmount: {
    ...typography.h1,
    fontSize: 26,
    color: colors.textPrimary,
    fontFamily: FontFamily.bold,
    marginTop: 2,
  },
  excessCountPill: {
    backgroundColor: palette.orangeLight,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
  },
  excessCountText: {
    fontSize: 12,
    fontFamily: FontFamily.bold,
    color: palette.orange,
  },
  excessHelperText: {
    ...typography.bodyMedium,
    fontSize: 12,
    color: colors.textSecondary,
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  codOrderCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderRadius: 14,
    padding: spacing.md,
    marginBottom: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
  },
  codOrderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    marginRight: spacing.sm,
  },
  codOrderIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: palette.orangeLight,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: spacing.sm,
  },
  codOrderMeta: {
    flex: 1,
  },
  codOrderCode: {
    ...typography.bodyMedium,
    fontFamily: FontFamily.bold,
    color: colors.textPrimary,
    fontSize: 14,
  },
  codOrderSub: {
    ...typography.bodyMedium,
    color: colors.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  codOrderRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  codOrderAmount: {
    ...typography.bodyMedium,
    fontFamily: FontFamily.bold,
    color: palette.orange,
    fontSize: 16,
  },
  excessEmptyContainer: {
    justifyContent: 'center',
    alignItems: 'center',
    paddingTop: 56,
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
  },
  errorText: {
    ...typography.bodyMedium,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: spacing.md,
    marginBottom: spacing.lg,
  },
  retryButton: {
    backgroundColor: colors.primary,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.sm,
    borderRadius: 8,
  },
  retryText: {
    ...typography.bodyMedium,
    fontFamily: FontFamily.bold,
    color: '#FFFFFF',
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingTop: 100,
  },
  emptyTitle: {
    ...typography.h3,
    color: colors.textPrimary,
    marginTop: spacing.md,
  },
  emptySubtitle: {
    ...typography.bodyMedium,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: spacing.xs,
  },
  loadingFooter: {
    paddingVertical: spacing.lg,
    alignItems: 'center',
  }
});
