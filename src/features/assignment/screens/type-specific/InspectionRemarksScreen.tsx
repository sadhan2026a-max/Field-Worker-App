import React, { useState } from 'react';
import { View, Text, StyleSheet, TextInput, Pressable } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { safeRouter } from '@/shared/utils/navigation';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button } from '@/components/ui/Button';
import { ScreenFooter } from '@/components/ui/ScreenFooter';
import { AppStatusBar } from '@/shared/components/ui/AppStatusBar';
import { Input } from '@/components/ui/Input';
import { spacing, typography, colors, useTheme } from '@/core/theme';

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
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <AppStatusBar />
      <View style={styles.content}>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: spacing.xs }}>
          <Pressable onPress={() => router.back()} style={{ marginRight: spacing.sm, marginLeft: -8, padding: spacing.xs }} accessibilityLabel="Back">
            <MaterialIcons name="arrow-back" size={28} color={colors.textPrimary} />
          </Pressable>
          <Text style={[styles.title, { marginBottom: 0 }]}>Inspection Remarks</Text>
        </View>
        <Text style={styles.subtitle}>Enter any final remarks before completing</Text>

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
  container: { flex: 1, backgroundColor: colors.background },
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
