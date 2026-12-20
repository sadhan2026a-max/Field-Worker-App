import React from 'react';
import { MaterialIcons } from '@expo/vector-icons';
import { Stack, useLocalSearchParams, useNavigation } from 'expo-router';
import { CommonActions } from '@react-navigation/native';
import { ScrollView, StyleSheet, Text, View, BackHandler } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@/components/ui/Button';
import { ScreenLoader } from '@/components/ui/ScreenLoader';
import { ScreenFooter } from '@/components/ui/ScreenFooter';
import { AppStatusBar } from '@/shared/components/ui/AppStatusBar';
import { radius, spacing, typography, useTheme } from '@/core/theme';

import { orderTypeLabel, personLabel } from '@/features/assignment/constants/orderTypeLabels';
import { useAssignment } from '@/hooks/useAssignments';

const PAYMENT_MODE_LABELS: Record<string, string> = { cash: 'Cash', upi: 'UPI', card: 'Card' };

type ReceiptRow = {
  icon: keyof typeof MaterialIcons.glyphMap;
  label: string;
  value: string;
  strong?: boolean;
};

/**
 * Shown once a job is completed: a green success band, then a receipt-style card of what was done
 * (who, where, what was collected, proof, when). Back always returns to the Workspace.
 */
export function CompleteScreen() {
  const { colors } = useTheme();
  const styles = React.useMemo(() => useStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: assignment, isLoading } = useAssignment(id);
  const navigation = useNavigation();

  const goToWorkspace = React.useCallback(() => {
    navigation.dispatch(
      CommonActions.reset({
        index: 0,
        routes: [{ name: '(tabs)' }],
      })
    );
  }, [navigation]);

  useFocusEffect(
    React.useCallback(() => {
      const onBackPress = () => {
        goToWorkspace();
        return true;
      };
      const subscription = BackHandler.addEventListener('hardwareBackPress', onBackPress);
      return () => subscription.remove();
    }, [goToWorkspace])
  );

  if (isLoading || !assignment) {
    return <ScreenLoader />;
  }

  const completedOn = assignment.completedAt
    ? new Date(assignment.completedAt).toLocaleString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '—';

  const received = assignment.receivedAmount ?? 0;
  const due = assignment.codAmount ?? 0;
  const amountText = `₹${(received > 0 ? received : due).toLocaleString('en-IN')}`;
  const modeText = assignment.paymentMode ? PAYMENT_MODE_LABELS[assignment.paymentMode] : undefined;

  const proof = assignment.proofOfDelivery;
  const photoCount = proof?.photoUrls?.length ?? assignment.proofPhotoUris?.length ?? 0;
  const hasSignature = !!(proof?.signatureUrl || assignment.signatureUri);
  const proofParts: string[] = [];
  if (photoCount > 0) proofParts.push(`${photoCount} photo${photoCount === 1 ? '' : 's'}`);
  if (hasSignature) proofParts.push('signature');

  const checklist = assignment.checklist ?? [];
  const checklistAnswered = checklist.filter(
    (item) => item.isChecked || (item.value != null && String(item.value).trim() !== '')
  ).length;

  const rows: ReceiptRow[] = [
    { icon: 'receipt-long', label: 'Order', value: assignment.code },
    { icon: 'person-outline', label: personLabel(assignment.type), value: assignment.customer?.name || '—' },
  ];
  if (assignment.customer?.address) {
    rows.push({ icon: 'place', label: 'Address', value: assignment.customer.address });
  }
  // Only when cash was due or taken: "Collected ₹0" means nothing on a prepaid or visit job.
  if (received > 0 || due > 0) {
    rows.push({
      icon: 'payments',
      label: 'Collected',
      value: modeText ? `${amountText} · ${modeText}` : amountText,
      strong: true,
    });
    if (assignment.paymentReferenceNumber) {
      rows.push({ icon: 'tag', label: 'Reference', value: assignment.paymentReferenceNumber });
    }
  }
  if (checklist.length > 0) {
    rows.push({ icon: 'checklist', label: 'Checklist', value: `${checklistAnswered} of ${checklist.length} answered` });
  }
  if (proofParts.length > 0) {
    const text = proofParts.join(' and ');
    rows.push({ icon: 'verified', label: 'Proof', value: text.charAt(0).toUpperCase() + text.slice(1) });
  }
  rows.push({ icon: 'schedule', label: 'Completed', value: completedOn });

  return (
    <View style={styles.container}>
      <Stack.Screen options={{ headerShown: false }} />
      <AppStatusBar style="light" backgroundColor={colors.primary} />

      <ScrollView contentContainerStyle={styles.scrollContent} bounces={false}>
        <View style={[styles.hero, { paddingTop: insets.top + spacing.xxl }]}>
          <View style={styles.checkCircle}>
            <MaterialIcons name="check" size={44} color={colors.primary} />
          </View>
          <Text style={styles.heroTitle}>{orderTypeLabel(assignment.type)} completed</Text>
          <Text style={styles.heroSubtitle}>Saved and sent to the office.</Text>
        </View>

        <View style={styles.card}>
          {rows.map((row, i) => (
            <View key={row.label} style={[styles.row, i > 0 && styles.rowDivider]}>
              <MaterialIcons name={row.icon} size={20} color={colors.textSecondary} style={styles.rowIcon} />
              <Text style={styles.rowLabel}>{row.label}</Text>
              <Text style={[styles.rowValue, row.strong && styles.rowValueStrong]} numberOfLines={3}>
                {row.value}
              </Text>
            </View>
          ))}
        </View>
      </ScrollView>

      <ScreenFooter>
        <Button label="Back to Workspace" onPress={goToWorkspace} />
      </ScreenFooter>
    </View>
  );
}

const useStyles = (colors: any) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.pageBackground,
  },
  scrollContent: {
    paddingBottom: spacing.xl,
  },
  hero: {
    backgroundColor: colors.primary,
    alignItems: 'center',
    paddingHorizontal: spacing.xl,
    paddingBottom: 56,
    borderBottomLeftRadius: 28,
    borderBottomRightRadius: 28,
  },
  checkCircle: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.lg,
  },
  heroTitle: {
    ...typography.h2,
    color: '#FFFFFF',
    textAlign: 'center',
  },
  heroSubtitle: {
    ...typography.body,
    color: 'rgba(255,255,255,0.85)',
    textAlign: 'center',
    marginTop: spacing.xs,
  },
  card: {
    marginTop: -36,
    marginHorizontal: spacing.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 3,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: spacing.md,
  },
  rowDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  rowIcon: {
    marginTop: 1,
    marginRight: spacing.md,
  },
  rowLabel: {
    ...typography.body,
    color: colors.textSecondary,
    width: 104,
  },
  rowValue: {
    ...typography.body,
    flex: 1,
    color: colors.textPrimary,
    textAlign: 'right',
  },
  rowValueStrong: {
    fontWeight: '700',
    color: colors.primary,
  },
});
