import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import { Stack, router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppStatusBar } from '@/shared/components/ui/AppStatusBar';
import { spacing, useTheme } from '@/core/theme';
import { useAppSelector } from '@/store/hooks';
import { selectCompletionRequirements } from '@/features/assignment/redux/assignmentSlice';
import { PAYMENT_TYPES, personLabel } from '@/features/assignment/constants/orderTypeLabels';
import { jobSteps, JobStepKey } from '@/features/assignment/constants/jobSteps';
import type { Assignment } from '@/domain/entities/Assignment';

interface JobHeaderProps {
  /** What this screen is for, e.g. "Checklist", "Proof of Delivery". */
  title: string;
  assignment?: Assignment | null;
  /** The step this screen is; shows the step indicator. Leave out on screens outside the job flow. */
  step?: JobStepKey;
  onBack?: () => void;
  /** Hide the back arrow (e.g. the "done" screen, where going back makes no sense). */
  hideBack?: boolean;
}

/**
 * The one header every job screen uses: the green bar of the order details screen (title, and the
 * order number with the customer's or patient's name), and below it the steps of this job with the
 * current one highlighted. Draws its own status-bar area, so the screen should not add a top inset.
 */
export function JobHeader({ title, assignment, step, onBack, hideBack }: JobHeaderProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const requirements = useAppSelector(selectCompletionRequirements);

  const type = assignment?.type;
  const reqs = type ? requirements?.[type.toLowerCase()] : null;
  // Same rule as the proof screen uses to decide whether a payment step follows.
  const takesPayment = (reqs ? reqs.requiresPayment : PAYMENT_TYPES.includes(type ?? '')) && (assignment?.codAmount ?? 0) > 0;
  const steps = step && assignment ? jobSteps(type, takesPayment) : [];
  const currentIndex = steps.findIndex((s) => s.key === step);

  const subtitle = assignment
    ? [assignment.code, assignment.customer?.name].filter(Boolean).join(' · ')
    : undefined;

  return (
    <View>
      <Stack.Screen options={{ headerShown: false }} />
      <AppStatusBar style="light" backgroundColor={colors.primary} translucent={false} />
      <View style={[styles.bar, { backgroundColor: colors.primary, paddingTop: insets.top + spacing.md }]}>
        {!hideBack && (
          <Pressable
            onPress={onBack ?? (() => router.back())}
            hitSlop={12}
            style={styles.back}
            accessibilityRole="button"
            accessibilityLabel="Back"
          >
            <MaterialIcons name="arrow-back" size={24} color="#FFFFFF" />
          </Pressable>
        )}
        <View style={styles.titles}>
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          {!!subtitle && (
            <Text style={styles.subtitle} numberOfLines={1} accessibilityLabel={`Order ${assignment?.code}, ${personLabel(type)} ${assignment?.customer?.name ?? ''}`}>
              {subtitle}
            </Text>
          )}
        </View>
      </View>

      {steps.length > 1 && currentIndex >= 0 && (
        <View
          style={[styles.steps, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}
          accessibilityLabel={`Step ${currentIndex + 1} of ${steps.length}: ${steps[currentIndex].label}`}
        >
          {steps.map((s, i) => {
            const done = i < currentIndex;
            const current = i === currentIndex;
            const lineLeft = i === 0 ? 'transparent' : i <= currentIndex ? colors.primary : colors.border;
            const lineRight = i === steps.length - 1 ? 'transparent' : i < currentIndex ? colors.primary : colors.border;
            return (
              <View key={s.key} style={styles.step}>
                <View style={styles.dotRow}>
                  <View style={[styles.line, { backgroundColor: lineLeft }]} />
                  <View
                    style={[
                      styles.dot,
                      done && { backgroundColor: colors.primary, borderColor: colors.primary },
                      current && { borderColor: colors.primary, backgroundColor: colors.primaryLight },
                      !done && !current && { borderColor: colors.border, backgroundColor: colors.surface },
                    ]}
                  >
                    {done ? (
                      <MaterialIcons name="check" size={14} color="#FFFFFF" />
                    ) : (
                      <Text style={[styles.dotText, { color: current ? colors.primary : colors.textSecondary }]}>{i + 1}</Text>
                    )}
                  </View>
                  <View style={[styles.line, { backgroundColor: lineRight }]} />
                </View>
                <Text
                  numberOfLines={1}
                  style={[
                    styles.stepLabel,
                    { color: current ? colors.primary : done ? colors.textPrimary : colors.textSecondary },
                    current && styles.stepLabelCurrent,
                  ]}
                >
                  {s.label}
                </Text>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
  },
  back: {
    marginRight: spacing.md,
    padding: 2,
  },
  titles: {
    flex: 1,
  },
  title: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  subtitle: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: 13,
    marginTop: 2,
  },
  steps: {
    flexDirection: 'row',
    paddingHorizontal: spacing.sm,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  step: {
    flex: 1,
    alignItems: 'center',
  },
  dotRow: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'stretch',
  },
  line: {
    flex: 1,
    height: 2,
  },
  dot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dotText: {
    fontSize: 12,
    fontWeight: '700',
  },
  stepLabel: {
    marginTop: 4,
    fontSize: 11,
  },
  stepLabelCurrent: {
    fontWeight: '700',
  },
});
