import React from 'react';
import { MaterialIcons } from '@expo/vector-icons';
import { useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Toast from 'react-native-toast-message';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { ScreenLoader } from '@/components/ui/ScreenLoader';
import { ScreenFooter } from '@/components/ui/ScreenFooter';
import { radius, spacing, typography, useTheme } from '@/core/theme';

import { PaymentMode } from '@/domain/entities/Assignment';
import { useAssignment, useConfirmPayment } from '@/hooks/useAssignments';
import { safeRouter } from '@/shared/utils/navigation';
import { addOrderNote } from '@/features/assignment/api/assignmentService';
import { toApiError } from '@/shared/utils/apiError';
import { keyForPayload, KeptKey } from '@/shared/utils/idempotency';
import { JobHeader } from '@/features/assignment/components/JobHeader';

/**
 * Reads the amount the driver typed. Allows "1,500" and "1500.50"; returns null for anything
 * that isn't a plain amount with at most 2 decimals (e.g. "abc", "1.234", "-5").
 */
function parseAmount(text: string): number | null {
  const cleaned = text.replace(/[,\s₹]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  return Number(cleaned);
}

const PAYMENT_MODES: { key: PaymentMode; label: string; icon: keyof typeof MaterialIcons.glyphMap }[] = [
  { key: 'cash', label: 'Cash', icon: 'payments' },
  { key: 'upi', label: 'UPI', icon: 'qr-code' },
  { key: 'card', label: 'Card', icon: 'credit-card' },
];

export function PaymentScreen() {
  const { colors } = useTheme();
  const styles = React.useMemo(() => useStyles(colors), [colors]);
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: assignment, isLoading } = useAssignment(id);
  const confirmPayment = useConfirmPayment();

  const [paymentMode, setPaymentMode] = useState<PaymentMode>('cash');
  const [receivedAmount, setReceivedAmount] = useState<string | null>(null);
  const [referenceNumber, setReferenceNumber] = useState('');
  const [notes, setNotes] = useState('');
  // One key per payment submit, reused on retry so a lost response can't record the payment twice.
  // Reused only for the exact same mode, amount and reference.
  const paymentKeyRef = useRef<KeptKey>(null);

  if (isLoading || !assignment) {
    return <ScreenLoader />;
  }

  const amountValue = receivedAmount ?? String(assignment.codAmount);
  const parsedAmount = parseAmount(amountValue);
  const numericAmount = parsedAmount ?? 0;
  const isPartial = parsedAmount !== null && numericAmount < assignment.codAmount;

  const submitPayment = async () => {
    if (confirmPayment.isPending) return;
    try {
      const reference = paymentMode !== 'cash' ? referenceNumber.trim() : undefined;
      paymentKeyRef.current = keyForPayload(paymentKeyRef.current, JSON.stringify([assignment.id, paymentMode, numericAmount, reference ?? '']));
      await confirmPayment.mutateAsync({
        id: assignment.id,
        paymentMode,
        receivedAmount: numericAmount,
        referenceNumber: reference,
        idempotencyKey: paymentKeyRef.current.key,
      });
      paymentKeyRef.current = null;
    } catch (error) {
      const err = toApiError(error, 'Failed to record the payment.');
      if (!err.isNetworkError) paymentKeyRef.current = null;
      Toast.show({ type: 'error', text1: 'Payment not saved', text2: err.message });
      return;
    }

    // Customer notes go on the order as a note. The payment is already saved, so a failed
    // note only warns the driver.
    if (notes.trim()) {
      try {
        await addOrderNote(assignment.id, notes.trim());
      } catch (error) {
        Toast.show({ type: 'info', text1: 'Payment saved, note not saved', text2: toApiError(error).message });
      }
    }

    safeRouter.push({ pathname: '/assignment/[id]/summary', params: { id: assignment.id } });
  };

  const onConfirmPayment = () => {
    // 0 is valid only when nothing is due (prepaid order).
    if (parsedAmount === null || (parsedAmount <= 0 && assignment.codAmount > 0)) {
      Toast.show({ type: 'error', text1: 'Check the amount', text2: 'Enter the amount collected, e.g. 1500 or 1500.50.' });
      return;
    }
    if (assignment.codAmount > 0 && parsedAmount > assignment.codAmount) {
      Toast.show({ type: 'error', text1: 'Amount too high', text2: `The amount due is ₹${assignment.codAmount}.` });
      return;
    }
    if (isPartial) {
      Alert.alert(
        'Partial payment',
        `Collected ₹${parsedAmount} of ₹${assignment.codAmount}. Record this as a partial payment?`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Record', onPress: () => { void submitPayment(); } },
        ],
      );
      return;
    }
    void submitPayment();
  };

  return (
    <View style={styles.container}>
      <JobHeader title="Collect payment" assignment={assignment} step="payment" />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.dueCard}>
          <View style={styles.dueIcon}>
            <MaterialIcons name="payments" size={24} color={colors.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.dueLabel}>Amount due</Text>
            <Text style={styles.codAmount}>₹{(assignment.codAmount ?? 0).toLocaleString('en-IN')}</Text>
          </View>
        </View>

        <Card style={styles.formCard}>
          <Text style={styles.cardTitle}>How was it paid?</Text>
          <View style={styles.modeRow}>
            {PAYMENT_MODES.map((mode) => {
              const selected = paymentMode === mode.key;
              return (
                <Pressable
                  key={mode.key}
                  style={[styles.modeOption, selected && styles.modeOptionSelected]}
                  onPress={() => setPaymentMode(mode.key)}
                >
                  <MaterialIcons name={mode.icon} size={20} color={selected ? colors.primary : colors.textSecondary} />
                  <Text style={[styles.modeLabel, selected && styles.modeLabelSelected]}>{mode.label}</Text>
                </Pressable>
              );
            })}
          </View>

          <Input
            label="Amount collected (₹)"
            keyboardType="numeric"
            value={amountValue}
            onChangeText={setReceivedAmount}
          />
          {isPartial && (
            <View style={styles.partialRow}>
              <MaterialIcons name="info-outline" size={16} color={colors.warning} />
              <Text style={styles.partialText}>
                Less than the amount due — it will be recorded as a part payment.
              </Text>
            </View>
          )}

          {paymentMode !== 'cash' && (
            <Input
              label="Transaction ID / reference"
              placeholder="e.g. UPI reference number"
              value={referenceNumber}
              onChangeText={setReferenceNumber}
            />
          )}
        </Card>

        <Card style={styles.formCard}>
          <Text style={styles.cardTitle}>Notes <Text style={styles.optional}>(optional)</Text></Text>
          <Input
            placeholder="Anything about this payment"
            multiline
            style={styles.notesInput}
            value={notes}
            onChangeText={setNotes}
          />
        </Card>
      </ScrollView>

      <ScreenFooter>
        <Button
          label={isPartial ? `Mark as Partially Collected (₹${numericAmount})` : 'Mark as Collected'}
          onPress={onConfirmPayment}
          loading={confirmPayment.isPending}
          disabled={confirmPayment.isPending}
        />
      </ScreenFooter>
    </View>
  );
}

const useStyles = (colors: any) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.pageBackground,
  },
  content: {
    padding: spacing.lg,
    gap: spacing.md,
  },
  dueCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.lg,
    borderRadius: radius.lg,
    backgroundColor: colors.primaryLight,
    borderWidth: 1,
    borderColor: colors.primary + '33',
  },
  dueIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dueLabel: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  codAmount: {
    ...typography.h1,
    color: colors.primary,
  },
  formCard: {
    gap: spacing.md,
  },
  cardTitle: {
    ...typography.bodyMedium,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  optional: {
    fontWeight: '400',
    color: colors.textSecondary,
  },
  partialRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    marginTop: -spacing.xs,
  },
  partialText: {
    ...typography.caption,
    flex: 1,
    color: colors.warning,
  },
  modeRow: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  modeOption: {
    flex: 1,
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  modeOptionSelected: {
    borderColor: colors.primary,
    backgroundColor: colors.primary + '20',
  },
  modeLabel: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  modeLabelSelected: {
    color: colors.primary,
    fontWeight: '700',
  },
  notesInput: {
    minHeight: 80,
    height: 'auto',
    textAlignVertical: 'top',
  },
});
