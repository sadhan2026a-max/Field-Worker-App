import { MaterialIcons } from '@expo/vector-icons';
import { Stack, useLocalSearchParams, router } from 'expo-router';
import { ScrollView, StyleSheet, Text, View, TouchableOpacity, Alert } from 'react-native';
import Toast from 'react-native-toast-message';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ScreenLoader } from '@/components/ui/ScreenLoader';
import { AppStatusBar } from '@/shared/components/ui/AppStatusBar';
import { ScreenFooter } from '@/components/ui/ScreenFooter';
import { radius, spacing, typography, colors, useTheme, FontFamily, FontSize } from '@/core/theme';

import { useAssignment, useCompleteAssignment, useVerifyOrderOtp } from '@/hooks/useAssignments';
import { safeRouter } from '@/shared/utils/navigation';
import { toApiError } from '@/shared/utils/apiError';
import { newIdempotencyKey } from '@/shared/utils/idempotency';
import { describeMissingRequirement } from '@/features/assignment/constants/missingRequirements';
import React, { useRef, useState } from 'react';
import { orderTypeLabel, proofTitle } from '@/features/assignment/constants/orderTypeLabels';
import { TextInput } from 'react-native';

function getAssignmentTypeIcon(type: string): keyof typeof MaterialIcons.glyphMap {
  switch (type) {
    case 'delivery':
      return 'local-shipping';
    case 'pickup':
      return 'archive';
    case 'return':
      return 'assignment-return';
    case 'installation':
      return 'build';
    case 'inspection':
      return 'fact-check';
    case 'sales_visit':
      return 'handshake';
    case 'service_visit':
      return 'engineering';
    case 'exchange':
      return 'swap-horiz';
    case 'payment_collection':
      return 'payments';
    case 'document_collection':
      return 'description';
    case 'site_survey':
      return 'map';
    case 'sample_collection':
      return 'science';
    default:
      return 'local-shipping';
  }
}

export function SummaryScreen() {
  const { colors } = useTheme();
  const styles = React.useMemo(() => useStyles(colors), [colors]);
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: assignment, isLoading } = useAssignment(id);
  const completeAssignment = useCompleteAssignment();
  const verifyOtp = useVerifyOrderOtp();
  const [otp, setOtp] = useState('');
  // Set after 5 wrong codes (409 from the server): only the dispatcher can issue a new OTP.
  const [otpLocked, setOtpLocked] = useState(false);
  // One key per "complete" attempt, reused on retry so a lost response can't complete twice.
  const completeKeyRef = useRef<string | null>(null);

  if (isLoading || !assignment) {
    return <ScreenLoader />;
  }

  const handleCompleteJob = async () => {
    if (completeAssignment.isPending || verifyOtp.isPending) return;

    if (assignment.requiresDeliveryOtp && !assignment.deliveryOtpVerifiedAt) {
      if (otpLocked) {
        Toast.show({ type: 'error', text1: 'OTP locked', text2: 'Too many wrong codes. Call the dispatcher to issue a new OTP.' });
        return;
      }
      if (!otp || otp.length < 6) {
        Toast.show({ type: 'error', text1: 'OTP Required', text2: 'Please enter the 6-digit OTP provided by the customer.' });
        return;
      }
      try {
        await verifyOtp.mutateAsync({ id: assignment.id, otp });
        Toast.show({ type: 'success', text1: 'OTP Verified' });
      } catch (e: any) {
        const err = toApiError(e, 'Could not verify the OTP.');
        if (err.isNetworkError) {
          Toast.show({ type: 'error', text1: 'No connection', text2: 'The OTP was not checked. Try again when you have signal.' });
        } else if (err.status === 409) {
          // Locked after 5 wrong attempts.
          setOtpLocked(true);
          Toast.show({ type: 'error', text1: 'OTP locked', text2: 'Too many wrong codes. Call the dispatcher to issue a new OTP.' });
        } else if (err.status === 400) {
          const left = err.attemptsRemaining;
          Toast.show({
            type: 'error',
            text1: 'Incorrect OTP',
            text2: left !== undefined ? `${left} attempt${left === 1 ? '' : 's'} left.` : 'Please check the code with the customer.',
          });
        } else {
          Toast.show({ type: 'error', text1: 'OTP not verified', text2: err.message });
        }
        return;
      }
    }

    try {
      if (!completeKeyRef.current) completeKeyRef.current = newIdempotencyKey();
      await completeAssignment.mutateAsync(assignment.id, completeKeyRef.current);
      completeKeyRef.current = null;
      router.replace({ pathname: '/assignment/[id]/complete', params: { id: assignment.id } });
    } catch (error: any) {
      const err = toApiError(error, 'An error occurred while saving.');
      if (!err.isNetworkError) {
        // The server answered, so this attempt is finished; a new tap is a new attempt.
        completeKeyRef.current = null;
      }

      const missing = (err.missingRequirements ?? []).map((code) => describeMissingRequirement(code, assignment.checklist));
      if (missing.length > 0) {
        // Send the driver to the first step that still needs work.
        const first = missing[0];
        Toast.show({ type: 'error', text1: 'Cannot complete yet', text2: missing.map((m) => m.label).join('\n') });
        if (first.screen !== 'summary') {
          safeRouter.push({ pathname: `/assignment/[id]/${first.screen}`, params: { id: assignment.id } } as any);
        }
        return;
      }

      Toast.show({ type: 'error', text1: 'Submission Failed', text2: err.message });
    }
  };

  // Determine recap status
  // Proof row: shown for job types that collect proof; status comes from what the server has on record.
  const showsProof = assignment.type !== 'sales_visit';
  const proofOnServer = assignment.proofOfDelivery;
  const paymentCollected = assignment.receivedAmount !== undefined && assignment.receivedAmount > 0;

  return (
    <View style={styles.container}>
      <AppStatusBar />
      <Stack.Screen options={{ headerShown: true, title: 'Job Summary' }} />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.sectionTitle}>Review Job Completion</Text>

        <Card style={styles.card}>
          <View style={styles.recapRow}>
            <View style={styles.iconContainer}>
              <MaterialIcons name={getAssignmentTypeIcon(assignment.type)} size={24} color={colors.primary} />
            </View>
            <View style={styles.recapTextContainer}>
              <Text style={styles.recapLabel}>Assignment Type</Text>
              <Text style={styles.recapValue}>{orderTypeLabel(assignment.type)}</Text>
            </View>
          </View>

          {assignment.type === 'service_visit' && assignment.serviceDetail && (
            <>
              <View style={styles.divider} />
              <TouchableOpacity
                style={styles.recapRow}
                onPress={() => safeRouter.push({ pathname: '/assignment/[id]/service', params: { id: assignment.id } })}
                activeOpacity={0.7}
              >
                <View style={styles.iconContainer}>
                  <MaterialIcons name="engineering" size={24} color={colors.primary} />
                </View>
                <View style={styles.recapTextContainer}>
                  <Text style={styles.recapLabel}>Service Details</Text>
                  <Text style={styles.recapValue}>
                    {assignment.serviceDetail.partsUsed && assignment.serviceDetail.partsUsed.length > 0
                      ? `${assignment.serviceDetail.partsUsed.length} part(s) used`
                      : 'Completed'}
                  </Text>
                  {assignment.serviceDetail.partsUsed?.map((part: any, idx: number) => (
                    <View key={idx} style={{ flexDirection: 'row', alignItems: 'flex-start', marginTop: 4 }}>
                      <Text style={{ fontSize: 12, color: colors.textSecondary, marginRight: 4 }}>•</Text>
                      <Text style={{ flex: 1, fontSize: 12, color: colors.textSecondary }}>
                        {part.partName} ({part.quantity} x ₹{part.unitPrice})
                      </Text>
                    </View>
                  ))}
                  {assignment.serviceDetail.diagnosisNotes && (
                    <View style={{ flexDirection: 'row', alignItems: 'flex-start', marginTop: 4 }}>
                      <Text style={{ fontSize: 12, color: colors.textSecondary, marginRight: 4 }}>•</Text>
                      <Text style={{ flex: 1, fontSize: 12, color: colors.textSecondary }}>
                        <Text style={{ fontWeight: '500', color: colors.textSecondary }}>Diagnosis:</Text> {assignment.serviceDetail.diagnosisNotes}
                      </Text>
                    </View>
                  )}
                  {assignment.serviceDetail.resolutionNotes && (
                    <View style={{ flexDirection: 'row', alignItems: 'flex-start', marginTop: 4 }}>
                      <Text style={{ fontSize: 12, color: colors.textSecondary, marginRight: 4 }}>•</Text>
                      <Text style={{ flex: 1, fontSize: 12, color: colors.textSecondary }}>
                        <Text style={{ fontWeight: '500', color: colors.textSecondary }}>Resolution:</Text> {assignment.serviceDetail.resolutionNotes}
                      </Text>
                    </View>
                  )}
                </View>
                <View style={styles.chevronContainer}>
                  <MaterialIcons name="chevron-right" size={24} color={colors.textSecondary} />
                </View>
              </TouchableOpacity>
            </>
          )}

          {showsProof && (
            <>
              <View style={styles.divider} />
              <TouchableOpacity
                style={styles.recapRow}
                onPress={() => safeRouter.push({ pathname: '/assignment/[id]/proof', params: { id: assignment.id } })}
                activeOpacity={0.7}
              >
                <View style={styles.iconContainer}>
                  <MaterialIcons name="camera-alt" size={24} color={colors.primary} />
                </View>
                <View style={styles.recapTextContainer}>
                  <Text style={styles.recapLabel}>{proofTitle(assignment.type)}</Text>
                  <Text style={[styles.recapValue, !proofOnServer && { color: colors.danger }]}>
                    {proofOnServer ? 'Saved' : 'Not saved yet'}
                  </Text>
                  {proofOnServer && proofOnServer.photoUrls.length > 0 && (
                    <View style={{ flexDirection: 'row', alignItems: 'flex-start', marginTop: 4 }}>
                      <Text style={{ fontSize: 12, color: colors.textSecondary, marginRight: 4 }}>•</Text>
                      <Text style={{ flex: 1, fontSize: 12, color: colors.textSecondary }}>Photo attached</Text>
                    </View>
                  )}
                  {proofOnServer?.signatureUrl && (
                    <View style={{ flexDirection: 'row', alignItems: 'flex-start', marginTop: 4 }}>
                      <Text style={{ fontSize: 12, color: colors.textSecondary, marginRight: 4 }}>•</Text>
                      <Text style={{ flex: 1, fontSize: 12, color: colors.textSecondary }}>Signature attached</Text>
                    </View>
                  )}
                  {proofOnServer?.notes ? (
                    <View style={{ flexDirection: 'row', alignItems: 'flex-start', marginTop: 4 }}>
                      <Text style={{ fontSize: 12, color: colors.textSecondary, marginRight: 4 }}>•</Text>
                      <Text style={{ flex: 1, fontSize: 12, color: colors.textSecondary }}>Notes: {proofOnServer.notes}</Text>
                    </View>
                  ) : null}
                </View>
                <View style={styles.chevronContainer}>
                  <MaterialIcons name="chevron-right" size={24} color={colors.textSecondary} />
                </View>
              </TouchableOpacity>
            </>
          )}

          {assignment.codAmount > 0 && (
            <>
              <View style={styles.divider} />
              <TouchableOpacity
                style={styles.recapRow}
                onPress={() => safeRouter.push({ pathname: '/assignment/[id]/payment', params: { id: assignment.id } })}
                activeOpacity={0.7}
              >
                <View style={styles.iconContainer}>
                  <MaterialIcons name="payments" size={24} color={colors.primary} />
                </View>
                <View style={styles.recapTextContainer}>
                  <Text style={styles.recapLabel}>Payment Collection</Text>
                  <Text style={styles.recapValue}>
                    {paymentCollected ? `Collected ₹${(assignment.receivedAmount ?? 0).toLocaleString()}` : 'Pending / Not Completed'}
                  </Text>
                  {paymentCollected && assignment.paymentMode && (
                    <View style={{ flexDirection: 'row', alignItems: 'flex-start', marginTop: 4 }}>
                      <Text style={{ fontSize: 12, color: colors.textSecondary, marginRight: 4 }}>•</Text>
                      <Text style={{ flex: 1, fontSize: 12, color: colors.textSecondary }}>Mode: {assignment.paymentMode.toUpperCase()}</Text>
                    </View>
                  )}
                  {paymentCollected && assignment.paymentReferenceNumber && (
                    <View style={{ flexDirection: 'row', alignItems: 'flex-start', marginTop: 4 }}>
                      <Text style={{ fontSize: 12, color: colors.textSecondary, marginRight: 4 }}>•</Text>
                      <Text style={{ flex: 1, fontSize: 12, color: colors.textSecondary }}>Ref: {assignment.paymentReferenceNumber}</Text>
                    </View>
                  )}
                </View>
                <View style={styles.chevronContainer}>
                  <MaterialIcons name="chevron-right" size={24} color={colors.textSecondary} />
                </View>
              </TouchableOpacity>
            </>
          )}

          {assignment.checklist && assignment.checklist.length > 0 && (
            <>
              <View style={styles.divider} />
              <TouchableOpacity
                style={styles.recapRow}
                onPress={() => safeRouter.push({ pathname: '/assignment/[id]/checklist', params: { id: assignment.id } })}
                activeOpacity={0.7}
              >
                <View style={styles.iconContainer}>
                  <MaterialIcons name="checklist" size={24} color={colors.primary} />
                </View>
                <View style={styles.recapTextContainer}>
                  <Text style={styles.recapLabel}>Checklist</Text>
                  <Text style={styles.recapValue}>
                    {assignment.checklist.filter(c => c.isChecked || c.value).length} / {assignment.checklist.length} items filled
                  </Text>
                  {assignment.checklist.filter(c => c.isChecked || c.value).map((item, index) => (
                    <View key={index} style={{ flexDirection: 'row', alignItems: 'flex-start', marginTop: 4 }}>
                      <Text style={{ fontSize: 12, color: colors.textSecondary, marginRight: 4 }}>•</Text>
                      <Text style={{ flex: 1, fontSize: 12, color: colors.textSecondary }}>
                        <Text style={{ fontWeight: '500', color: colors.textSecondary }}>{item.label}:</Text>{' '}
                        {item.value ? (
                          <Text style={{ color: colors.primary }}>{item.value}</Text>
                        ) : item.isChecked ? (
                          <MaterialIcons name="check" size={16} color={colors.primary} />
                        ) : (
                          'No'
                        )}
                      </Text>
                    </View>
                  ))}
                </View>
                <View style={styles.chevronContainer}>
                  <MaterialIcons name="chevron-right" size={24} color={colors.textSecondary} />
                </View>
              </TouchableOpacity>
            </>
          )}
        </Card>

        {assignment.requiresDeliveryOtp && !assignment.deliveryOtpVerifiedAt && (
          <Card style={styles.card}>
            <View style={styles.otpContainer}>
              <View style={styles.iconContainer}>
                <MaterialIcons name="security" size={24} color={colors.primary} />
              </View>
              <View style={styles.otpTextContainer}>
                <Text style={styles.recapLabel}>OTP Verification Required</Text>
                {otpLocked && (
                  <Text style={{ color: colors.danger, marginTop: 4 }}>
                    Too many wrong codes. Call the dispatcher to issue a new OTP.
                  </Text>
                )}
                <TextInput
                  editable={!otpLocked}
                  style={styles.otpInput}
                  placeholder="Enter 6-digit OTP"
                  placeholderTextColor={colors.textSecondary}
                  value={otp}
                  onChangeText={setOtp}
                  keyboardType="number-pad"
                  maxLength={6}
                />
              </View>
            </View>
          </Card>
        )}
      </ScrollView>

      <ScreenFooter>
        <Button
          label={assignment.requiresDeliveryOtp && !assignment.deliveryOtpVerifiedAt ? "Verify OTP & Complete" : "Complete Job"}
          onPress={handleCompleteJob}
          loading={completeAssignment.isPending || verifyOtp.isPending}
          disabled={completeAssignment.isPending || verifyOtp.isPending}
        />
      </ScreenFooter>
    </View>
  );
}

const useStyles = (colors: any) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    padding: spacing.lg,
    gap: spacing.lg,
  },
  sectionTitle: {
    ...typography.h3,
    color: colors.textPrimary,
  },
  card: {
    padding: 0,
    overflow: 'hidden',
  },
  recapRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    padding: spacing.lg,
    gap: spacing.md,
  },
  iconContainer: {
    width: 28,
    height: 24,
    justifyContent: 'center',
    alignItems: 'center',
  },
  chevronContainer: {
    width: 24,
    height: 24,
    justifyContent: 'center',
    alignItems: 'center',
  },
  recapTextContainer: {
    flex: 1,
  },
  recapLabel: {
    fontSize: FontSize.regular + 4,
    fontFamily: FontFamily.semiBold,
    fontWeight: '600',
    color: colors.textPrimary,
    marginBottom: 4,
  },
  recapValue: {
    ...typography.body,
    color: colors.textPrimary,
    fontWeight: '500',
  },
  recapSubText: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: 2,
    fontSize: 12,
  },
  divider: {
    height: 1,
    backgroundColor: colors.border,
  },
  otpContainer: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    padding: spacing.lg,
    gap: spacing.md,
    backgroundColor: colors.warning + '15',
  },
  otpTextContainer: {
    flex: 1,
  },
  otpInput: {
    marginTop: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
    fontSize: 18,
    letterSpacing: 4,
    backgroundColor: colors.surface,
    color: colors.textPrimary,
  },
});
