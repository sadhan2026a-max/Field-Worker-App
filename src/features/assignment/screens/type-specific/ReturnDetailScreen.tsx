import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, TextInput, ScrollView, ActivityIndicator } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import { useLocalSearchParams } from 'expo-router';
import { safeRouter } from '@/shared/utils/navigation';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button } from '@/components/ui/Button';
import { ScreenFooter } from '@/components/ui/ScreenFooter';
import { JobHeader } from '@/features/assignment/components/JobHeader';
import { spacing, typography, useTheme } from '@/core/theme';

import { useAssignment } from '@/features/assignment/hooks/useAssignments';
import { getReturnReasons, saveReturnDetail } from '@/features/assignment/api/assignmentService';
import { ReturnReasonOption } from '@/features/assignment/types/Assignment';
import Toast from 'react-native-toast-message';
import { toApiError } from '@/shared/utils/apiError';
import { useAppSelector, useAppDispatch } from '@/store/hooks';
import { selectCompletionRequirements } from '@/features/assignment/redux/assignmentSlice';

export function ReturnDetailScreen() {
  const { colors } = useTheme();
  const styles = React.useMemo(() => useStyles(colors), [colors]);
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: assignment } = useAssignment(id as string);
  const completionRequirements = useAppSelector(selectCompletionRequirements);
  const reqs = assignment ? completionRequirements?.[assignment.type.toLowerCase()] : null;
  const requiresReturnReason = reqs ? reqs.requiresReturnReason : true; // Fallback

  const [reasons, setReasons] = useState<ReturnReasonOption[]>([]);
  const [selectedReasonId, setSelectedReasonId] = useState<string>(assignment?.returnDetail?.returnReasonOptionId || '');
  const [conditionNotes, setConditionNotes] = useState<string>(assignment?.returnDetail?.conditionNotes || '');
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    getReturnReasons()
      .then((data) => setReasons(data))
      .catch((error) => Toast.show({ type: 'error', text1: 'Return reasons not loaded', text2: toApiError(error).message }))
      .finally(() => setIsLoading(false));
  }, []);

  const dispatch = useAppDispatch();
  useEffect(() => {
    if (!assignment) return;
    const timeout = setTimeout(() => {
      dispatch({
        type: 'assignment/addAssignment',
        payload: {
          ...assignment,
          returnDetail: {
            ...assignment.returnDetail,
            returnReasonOptionId: selectedReasonId,
            conditionNotes,
          }
        }
      });
    }, 500);
    return () => clearTimeout(timeout);
  }, [selectedReasonId, conditionNotes]);

  const handleContinue = async () => {
    if (requiresReturnReason && !selectedReasonId) return;
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await saveReturnDetail(id as string, { returnReasonOptionId: selectedReasonId, conditionNotes });
    } catch (error) {
      Toast.show({ type: 'error', text1: 'Return details not saved', text2: toApiError(error).message });
      return;
    } finally {
      setIsSubmitting(false);
    }
    safeRouter.push({ pathname: '/assignment/[id]/proof', params: { id: id as string } });
  };

  if (isLoading) {
    return <ActivityIndicator style={{ flex: 1 }} />;
  }

  return (
    <SafeAreaView style={styles.container} edges={['bottom']}>
      <JobHeader title="Verify return" assignment={assignment} step="return" />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.subtitle}>Check the returned items and note their condition.</Text>

        {assignment?.returnDetail?.originalInvoiceNumber ? (
          <View style={styles.invoiceContainer}>
            <MaterialIcons name="receipt" size={20} color={colors.primary} />
            <Text style={styles.invoiceText}>
              Original Invoice: <Text style={{ fontFamily: 'Inter-Bold', fontWeight: 'bold' }}>{assignment.returnDetail.originalInvoiceNumber}</Text>
            </Text>
          </View>
        ) : null}

        {requiresReturnReason ? (
          <>
            <Text style={styles.label}>
              Select Return Reason <Text style={{ color: colors.danger }}>*</Text>
            </Text>
            <View style={styles.reasonsContainer}>
              {reasons.map((reason) => (
                <Button
                  key={reason.id}
                  label={reason.label}
                  variant={selectedReasonId === reason.id ? 'primary' : 'outline'}
                  onPress={() => setSelectedReasonId(reason.id)}
                  style={styles.reasonButton}
                />
              ))}
            </View>
          </>
        ) : (
          <Text style={styles.label}>Return reason not required for this order.</Text>
        )}

        <Text style={styles.label}>Condition Notes</Text>
        <TextInput
          style={styles.textArea}
          multiline
          numberOfLines={4}
          placeholder="E.g. Box opened, item unused..."
          placeholderTextColor={colors.textSecondary}
          value={conditionNotes}
          onChangeText={setConditionNotes}
          textAlignVertical="top"
        />
      </ScrollView>

      <ScreenFooter>
        <Button
          label="Continue to Proof"
          onPress={handleContinue}
          loading={isSubmitting}
          disabled={(requiresReturnReason && !selectedReasonId) || isSubmitting}
        />
      </ScreenFooter>
    </SafeAreaView>
  );
}

const useStyles = (colors: any) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.pageBackground },
  content: { padding: spacing.lg },
  title: {
    ...typography.h2,
    color: colors.textPrimary, marginBottom: spacing.xs
  },
  subtitle: {
    ...typography.body,
    color: colors.textSecondary, marginBottom: spacing.xl
  },
  label: {
    ...typography.h3,
    color: colors.textPrimary, marginBottom: spacing.sm, marginTop: spacing.md
  },
  reasonsContainer: { gap: spacing.sm, marginBottom: spacing.lg },
  reasonButton: { alignSelf: 'flex-start' },
  textArea: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    padding: spacing.md,
    ...typography.body,
    color: colors.textPrimary,
    minHeight: 100,
  },
  invoiceContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.primary + '15',
    padding: spacing.md,
    borderRadius: 8,
    marginBottom: spacing.md,
    borderWidth: 1,
    borderColor: colors.primary + '30',
  },
  invoiceText: {
    ...typography.body,
    color: colors.primary,
    marginLeft: spacing.sm,
  }
});
