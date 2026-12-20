import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView, ActivityIndicator, Alert } from 'react-native';
import { useLocalSearchParams, router } from 'expo-router';
import { safeRouter } from '@/shared/utils/navigation';
import { SafeAreaView } from 'react-native-safe-area-context';
import Toast from 'react-native-toast-message';

import { Button } from '@/components/ui/Button';
import { ScreenFooter } from '@/components/ui/ScreenFooter';
import { spacing, typography, palette, useTheme } from '@/core/theme';
import { useAssignment } from '@/features/assignment/hooks/useAssignments';
import { getChecklist, saveChecklist } from '@/features/assignment/api/assignmentService';
import { toApiError } from '@/shared/utils/apiError';
import { ChecklistItem, ChecklistTemplateItem } from '@/features/assignment/types/Assignment';
import { DynamicField } from '@/features/assignment/components/DynamicField';
import { JobHeader } from '@/features/assignment/components/JobHeader';
import { validateChecklistItem } from '@/features/assignment/utils/validation';
import { useAppDispatch } from '@/store/hooks';

export function ChecklistScreen() {
  const { colors } = useTheme();
  const styles = React.useMemo(() => useStyles(colors), [colors]);
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: assignment, isLoading: isAssignmentLoading } = useAssignment(id as string);

  const [templates, setTemplates] = useState<ChecklistTemplateItem[]>([]);
  const [items, setItems] = useState<Record<string, ChecklistItem>>({});
  const dispatch = useAppDispatch();

  useEffect(() => {
    if (!assignment || Object.keys(items).length === 0) return;
    const timeout = setTimeout(() => {
      dispatch({
        type: 'assignment/addAssignment',
        payload: {
          ...assignment,
          checklist: Object.values(items)
        }
      });
    }, 500);
    return () => clearTimeout(timeout);
  }, [items]);

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);

  // The form is built from this order's own checklist (GET /orders/{id}/checklist, open to the
  // assigned driver). Checklist templates are staff-only and their ids are not order item ids.
  const fetchTemplates = async () => {
    if (!assignment) return;

    setIsLoading(true);
    setError(null);

    try {
      let orderItems: ChecklistItem[];
      try {
        orderItems = await getChecklist(id as string);
      } catch (loadErr) {
        // Offline: fall back to the checklist that came with the order, if we have it.
        if (assignment.checklist && assignment.checklist.length > 0) {
          orderItems = assignment.checklist;
        } else {
          throw loadErr;
        }
      }

      // Nothing to fill in for this order: go straight to proof.
      if (orderItems.length === 0) {
        router.replace(`/assignment/${id}/proof`);
        return;
      }

      const data: ChecklistTemplateItem[] = orderItems.map((item) => ({
        id: item.id,
        orderType: assignment.type,
        label: item.label,
        isRequired: item.isRequired,
        isActive: true,
        sortOrder: item.sortOrder,
        itemType: item.itemType || 'Checkbox',
        options: item.options || [],
      }));
      setTemplates(data);

      // Answers the driver gave before leaving this screen (kept on the order as a draft) win over
      // the server's still-empty items, so going back doesn't wipe the form.
      const draftById = new Map((assignment.checklist ?? []).map((d) => [d.id, d]));
      const initialItems: Record<string, ChecklistItem> = {};
      orderItems.forEach((serverItem) => {
        const draft = draftById.get(serverItem.id);
        const serverAnswered = serverItem.isChecked || (serverItem.value !== undefined && serverItem.value !== null && serverItem.value !== '');
        const item = !serverAnswered && draft
          ? { ...serverItem, isChecked: draft.isChecked, value: draft.value, notes: draft.notes ?? serverItem.notes, checkedAt: draft.checkedAt }
          : serverItem;
        initialItems[item.id] = {
          ...item,
          isChecked: item.isChecked || false,
          value: item.value !== undefined && item.value !== null ? item.value : (item.isChecked ? 'true' : null),
          notes: item.notes || null,
          checkedAt: item.checkedAt || null,
          itemType: item.itemType || 'Checkbox',
          options: item.options || [],
        };
      });
      setItems(initialItems);
    } catch (err: any) {
      setError(toApiError(err, 'Failed to load checklist.').message);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!isAssignmentLoading && assignment && Object.keys(items).length === 0) {
      fetchTemplates();
    }
  }, [isAssignmentLoading, assignment?.id]);

  const updateItemValue = (templateId: string, val: any) => {
    setItems((prev) => ({
      ...prev,
      [templateId]: {
        ...prev[templateId],
        value: val,
        isChecked: typeof val === 'boolean' ? val : !!val, // fallback for legacy
        checkedAt: (val !== null && val !== undefined && val !== '') ? new Date().toISOString() : null,
      }
    }));
  };

  const updateNotes = (templateId: string, val: string) => {
    setItems((prev) => ({
      ...prev,
      [templateId]: {
        ...prev[templateId],
        notes: val,
      }
    }));
  };

  const handleContinue = async () => {
    setHasAttemptedSubmit(true);
    // Validate all items before continuing
    let allValid = true;
    for (const t of templates) {
      const item = items[t.id];
      const result = validateChecklistItem(t, item);
      if (!result.isValid) {
        allValid = false;
        break;
      }
    }

    if (!allValid) {
      Toast.show({ type: 'error', text1: 'Please complete all required fields correctly.' });
      return;
    }

    if (templates.length === 0) {
      safeRouter.push(`/assignment/${id}/proof`);
      return;
    }

    setIsSubmitting(true);
    try {
      const itemsArray = Object.values(items);
      await saveChecklist(id as string, itemsArray);

      Toast.show({ type: 'success', text1: 'Checklist saved successfully' });

      // Navigate to the next logical step based on assignment type
      safeRouter.push(`/assignment/${id}/proof`);

    } catch (err: any) {
      Alert.alert('Checklist not saved', toApiError(err, 'Failed to save checklist. Please try again.').message);
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isAssignmentLoading || isLoading) {
    return (
      <View style={[styles.container, styles.center]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={styles.loadingText}>Loading checklist...</Text>
      </View>
    );
  }

  if (error) {
    return (
      <SafeAreaView style={[styles.container, styles.center]} edges={['top', 'bottom']}>
        <Text style={styles.errorText}>{error}</Text>
        <Button label="Try Again" onPress={fetchTemplates} variant="outline" />
      </SafeAreaView>
    );
  }

  const required = templates.filter((t) => t.isRequired);
  const requiredDone = required.filter((t) => items[t.id] && validateChecklistItem(t, items[t.id]).isValid).length;

  return (
    <SafeAreaView style={styles.container} edges={['bottom']}>
      <JobHeader title="Checklist" assignment={assignment} step="checklist" />
      <ScrollView contentContainerStyle={styles.content}>
        {required.length > 0 && (
          <View style={styles.progressRow}>
            <Text style={styles.progressText}>Answer each question. Required ones are marked *.</Text>
            <Text style={[styles.progressCount, requiredDone === required.length && { color: colors.primary }]}>
              {requiredDone}/{required.length}
            </Text>
          </View>
        )}

        {templates.length === 0 ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyStateText}>No checklist required for this assignment.</Text>
          </View>
        ) : (
          templates
            .sort((a, b) => a.sortOrder - b.sortOrder)
            .map((template) => (
              <DynamicField
                key={template.id}
                template={template}
                item={items[template.id]}
                onChange={(val) => updateItemValue(template.id, val)}
                onNotesChange={(val) => updateNotes(template.id, val)}
                showErrors={hasAttemptedSubmit}
              />
            ))
        )}
      </ScrollView>

      <ScreenFooter>
        <Button
          label={templates.length === 0 ? "Continue" : "Submit Checklist"}
          onPress={handleContinue}
          loading={isSubmitting}
          disabled={isSubmitting}
        />
      </ScreenFooter>
    </SafeAreaView>
  );
}

const useStyles = (colors: any) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.pageBackground,
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  progressText: {
    ...typography.caption,
    flex: 1,
    color: colors.textSecondary,
  },
  progressCount: {
    ...typography.bodyMedium,
    fontWeight: '700',
    color: colors.textSecondary,
  },
  center: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
  },
  content: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xxl
  },
  title: {
    ...typography.h3,
    fontSize: 16,
    fontWeight: '700',
    color: colors.textPrimary,
    marginBottom: spacing.xs
  },
  subtitle: {
    ...typography.body,
    color: colors.primary,
    fontWeight: 'bold',
    marginBottom: spacing.md
  },

  loadingText: {
    ...typography.body,
    color: colors.textSecondary,
    marginTop: spacing.md,
  },
  errorText: {
    ...typography.body,
    color: palette.red,
    textAlign: 'center',
    marginBottom: spacing.lg,
  },
  emptyState: {
    padding: spacing.xl,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
  },
  emptyStateText: {
    ...typography.body,
    color: colors.textSecondary,
  }
});
