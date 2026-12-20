import React, { useState } from 'react';
import { View, Text, StyleSheet, TextInput } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { safeRouter } from '@/shared/utils/navigation';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button } from '@/components/ui/Button';
import { ScreenFooter } from '@/components/ui/ScreenFooter';
import { JobHeader } from '@/features/assignment/components/JobHeader';
import { spacing, typography, useTheme } from '@/core/theme';

import { useAssignment } from '@/features/assignment/hooks/useAssignments';
import { addOrderNote } from '@/features/assignment/api/assignmentService';

// Last remarks sent per order, so going back and pressing Complete again adds no second note.
const lastSentRemarks = new Map<string, string>();
import Toast from 'react-native-toast-message';
import { toApiError } from '@/shared/utils/apiError';

export function InspectionRemarksScreen() {
  const { colors } = useTheme();
  const styles = React.useMemo(() => useStyles(colors), [colors]);
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: assignment } = useAssignment(id as string);
  const [remarks, setRemarks] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  // Remarks are saved as an order note (POST /orders/{id}/notes) so staff can read them.
  const handleComplete = async () => {
    if (isSaving) return;
    const text = remarks.trim();
    if (text && lastSentRemarks.get(id as string) !== text) {
      setIsSaving(true);
      try {
        await addOrderNote(id as string, `Inspection remarks: ${text}`);
        lastSentRemarks.set(id as string, text);
      } catch (error) {
        Toast.show({ type: 'error', text1: 'Remarks not saved', text2: toApiError(error).message });
        return;
      } finally {
        setIsSaving(false);
      }
    }
    safeRouter.push({ pathname: '/assignment/[id]/summary', params: { id: id as string } });
  };

  return (
    <SafeAreaView style={styles.container} edges={['bottom']}>
      <JobHeader title="Final remarks" assignment={assignment} step="remarks" />
      <View style={styles.content}>
        <Text style={styles.subtitle}>Add any remarks for the office (optional).</Text>

        <TextInput
          style={styles.textArea}
          multiline
          numberOfLines={6}
          placeholder="Enter remarks here..."
          placeholderTextColor={colors.textSecondary}
          value={remarks}
          onChangeText={setRemarks}
          textAlignVertical="top"
        />
      </View>

      <ScreenFooter>
        <Button label="Continue to Complete" onPress={handleComplete} loading={isSaving} disabled={isSaving} />
      </ScreenFooter>
    </SafeAreaView>
  );
}

const useStyles = (colors: any) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.pageBackground },
  content: { flex: 1, padding: spacing.lg },
  title: {
    ...typography.h2,
    color: colors.textPrimary, marginBottom: spacing.sm
  },
  subtitle: {
    ...typography.body,
    color: colors.textSecondary, marginBottom: spacing.xl
  },
  textArea: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    padding: spacing.md,
    ...typography.body,
    color: colors.textPrimary,
    minHeight: 120,
  }
});
