import React from 'react';
import { MaterialIcons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { useLocalSearchParams } from 'expo-router';
import { safeRouter } from '@/shared/utils/navigation';
import { useRef, useState, useEffect } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View, KeyboardAvoidingView, Platform } from 'react-native';
import Toast from 'react-native-toast-message';
import { PAYMENT_TYPES, personLabel, proofTitle } from '@/features/assignment/constants/orderTypeLabels';
import { JobHeader } from '@/features/assignment/components/JobHeader';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { ScreenLoader } from '@/components/ui/ScreenLoader';
import { ScreenFooter } from '@/components/ui/ScreenFooter';
import { SignaturePad, SignaturePadHandle } from '@/components/ui/SignaturePad';
import { radius, spacing, typography, useTheme } from '@/core/theme';

import { useAssignment, useSaveDeliveryProof, useCompleteAssignment } from '@/hooks/useAssignments';
import { useAppSelector, useAppDispatch } from '@/store/hooks';
import { selectCompletionRequirements } from '@/features/assignment/redux/assignmentSlice';
import { toApiError } from '@/shared/utils/apiError';
import { keyForPayload, KeptKey } from '@/shared/utils/idempotency';
import { describeMissingRequirement } from '@/features/assignment/constants/missingRequirements';

// Proof photos: at most this many, each scaled so its longest side is at most PHOTO_MAX_SIDE px.
// Keeps one upload well under the server's 25 MB limit on mobile data.
const MAX_PHOTOS = 5;
const PHOTO_MAX_SIDE = 1280;

export function ProofScreen() {
  const { colors } = useTheme();
  const styles = React.useMemo(() => useStyles(colors), [colors]);
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: assignment, isLoading } = useAssignment(id);
  const saveProof = useSaveDeliveryProof();
  const completeAssignment = useCompleteAssignment();
  const signaturePadRef = useRef<SignaturePadHandle>(null);
  // One key per proof submit, reused on retry so a lost response can't save the proof twice.
  // Reused only for the exact same photos, signature and notes.
  const proofKeyRef = useRef<KeptKey>(null);
  
  const completionRequirements = useAppSelector(selectCompletionRequirements);

  const [photoUris, setPhotoUris] = useState<string[]>(assignment?.proofPhotoUris || []);
  const [hasSignature, setHasSignature] = useState(!!assignment?.signatureUri);
  const [signatureData, setSignatureData] = useState(assignment?.signatureUri || '');
  const [notes, setNotes] = useState(assignment?.deliveryNotes || '');


  const dispatch = useAppDispatch();
  useEffect(() => {
    if (assignment) {
      if (assignment.proofPhotoUris && photoUris.length === 0) setPhotoUris(assignment.proofPhotoUris);
      if (assignment.signatureUri && !signatureData) {
        setSignatureData(assignment.signatureUri);
        setHasSignature(true);
      }
      if (assignment.deliveryNotes && !notes) setNotes(assignment.deliveryNotes);
    }
  }, [assignment]);

  // Sync local state back to Redux so it persists if the user navigates back and forth
  useEffect(() => {
    if (!assignment) return;
    const timeout = setTimeout(() => {
      dispatch({
        type: 'assignment/addAssignment',
        payload: {
          ...assignment,
          proofPhotoUris: photoUris,
          signatureUri: signatureData,
          deliveryNotes: notes,
        }
      });
    }, 500);
    return () => clearTimeout(timeout);
  }, [photoUris, signatureData, notes]);

  if (isLoading || !assignment) {
    return <ScreenLoader />;
  }

  const takePhoto = async () => {
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') {
      Toast.show({ type: 'error', text1: 'Camera permission required' });
      return;
    }
    if (photoUris.length >= MAX_PHOTOS) {
      Toast.show({ type: 'info', text1: `Up to ${MAX_PHOTOS} photos`, text2: 'Remove a photo to add another.' });
      return;
    }
    const result = await ImagePicker.launchCameraAsync({ quality: 0.8 });
    if (result.canceled) return;

    const photo = result.assets[0];
    let uri = photo.uri;
    try {
      // Scale down the longest side only when the photo is larger than PHOTO_MAX_SIDE.
      const longest = Math.max(photo.width || 0, photo.height || 0);
      const resize = longest > PHOTO_MAX_SIDE
        ? [{ resize: (photo.width || 0) >= (photo.height || 0) ? { width: PHOTO_MAX_SIDE } : { height: PHOTO_MAX_SIDE } }]
        : [];
      const small = await manipulateAsync(photo.uri, resize, { compress: 0.7, format: SaveFormat.JPEG });
      uri = small.uri;
    } catch {
      // Keep the original photo if resizing fails; the upload still works, just larger.
    }
    setPhotoUris((prev) => [...prev, uri]);
  };

  const clearSignature = () => {
    signaturePadRef.current?.clear();
    setHasSignature(false);
    setSignatureData('');
  };

  const reqs = assignment ? completionRequirements?.[assignment.type.toLowerCase()] : null;
  const requiresPhoto = reqs ? reqs.requiresPhoto : true; // Fallback to true if unknown
  const requiresSignature = reqs ? reqs.requiresSignature : !['inspection', 'site_survey'].includes(assignment?.type ?? ''); // Fallback until the server rules load

  const onSaveAndContinue = async () => {
    if (requiresPhoto && photoUris.length === 0) {
      Toast.show({ type: 'error', text1: 'Proof photo required', text2: 'Please take a photo before continuing.' });
      return;
    }

    if (requiresSignature && (!hasSignature || !signatureData || signatureData.trim().length < 30)) {
      Toast.show({
        type: 'error',
        text1: 'Customer signature required',
        text2: hasSignature ? 'The signature is too short. Please sign again.' : 'Ask the customer to sign in the box.',
      });
      return;
    }

    if (saveProof.isPending) return;

    try {
      const signatureToSend = requiresSignature ? signatureData : undefined;
      proofKeyRef.current = keyForPayload(proofKeyRef.current, JSON.stringify([assignment.id, photoUris, signatureToSend ?? '', notes]));
      await saveProof.mutateAsync({
        id: assignment.id,
        proofPhotoUris: photoUris,
        signatureUri: signatureToSend,
        deliveryNotes: notes,
        idempotencyKey: proofKeyRef.current.key,
      });
      proofKeyRef.current = null;

      if (assignment.type === 'inspection') {
        safeRouter.push({ pathname: '/assignment/[id]/remarks', params: { id: assignment.id } });
      } else {
        // Payment is taken only for a COD order whose type asks for it (server rules; defaults until they load).
        const needsPayment = reqs ? reqs.requiresPayment : PAYMENT_TYPES.includes(assignment.type);
        if (needsPayment && (assignment.codAmount ?? 0) > 0) {
          safeRouter.push({ pathname: '/assignment/[id]/payment', params: { id: assignment.id } });
        } else {
          safeRouter.push({ pathname: '/assignment/[id]/summary', params: { id: assignment.id } });
        }
      }
    } catch (error: any) {
      const err = toApiError(error, 'An error occurred while saving.');
      // The server answered, so that attempt is over; keep the key only to retry a lost request.
      if (!err.isNetworkError) proofKeyRef.current = null;

      let errorMessage = err.message;
      if (err.status === 413) {
        errorMessage = 'The photos are too large to upload. Remove one and try again.';
      }
      const missing = (err.missingRequirements ?? []).map((code) => describeMissingRequirement(code, assignment.checklist).label);
      if (missing.length > 0) {
        errorMessage += `\n${missing.join('\n')}`;
      }

      Toast.show({ type: 'error', text1: 'Proof not saved', text2: errorMessage });
    }
  };

  const signerLabel = `${personLabel(assignment.type)} signature`;

  return (
    <View style={styles.container}>
      <JobHeader title={proofTitle(assignment.type)} assignment={assignment} step="proof" />
      <KeyboardAvoidingView 
        style={{ flex: 1 }} 
        // Android pans the window for the keyboard (app.json); 'height' here left a gap under the footer after the keyboard closed.
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {requiresPhoto && (
          <Card style={styles.photoCard}>
            <View style={styles.cardHeader}>
              <Text style={styles.cardTitle}>Photos{photoUris.length > 0 ? ` (${photoUris.length}/${MAX_PHOTOS})` : ''}</Text>
              <Text style={styles.requiredTag}>Required</Text>
              {photoUris.length > 0 && photoUris.length < MAX_PHOTOS && (
                <Pressable onPress={takePhoto} style={styles.addMoreButton} hitSlop={8}>
                  <MaterialIcons name="add-a-photo" size={18} color={colors.primary} />
                  <Text style={styles.addMoreText}>Add</Text>
                </Pressable>
              )}
            </View>

            {photoUris.length === 0 ? (
              <Pressable style={styles.photoBox} onPress={takePhoto} accessibilityRole="button" accessibilityLabel="Take a photo">
                <View style={styles.photoIconCircle}>
                  <MaterialIcons name="photo-camera" size={26} color={colors.primary} />
                </View>
                <Text style={styles.photoPrompt}>Take a photo</Text>
                <Text style={styles.photoHint}>Up to {MAX_PHOTOS} photos</Text>
              </Pressable>
            ) : (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.md }}>
                {photoUris.map((uri, index) => (
                  <View key={index} style={styles.photoThumbnailContainer}>
                    <Image source={{ uri }} style={styles.photoThumbnail} />
                    <Pressable 
                      style={styles.removePhotoButton} 
                      onPress={() => setPhotoUris(prev => prev.filter((_, i) => i !== index))}
                    >
                      <MaterialIcons name="close" size={16} color={colors.textInverse} />
                    </Pressable>
                  </View>
                ))}
              </ScrollView>
            )}
          </Card>
        )}

        {requiresSignature && (
          <Card style={styles.signatureCard}>
            <View style={styles.cardHeader}>
              <Text style={styles.cardTitle}>{signerLabel}</Text>
              <Text style={styles.requiredTag}>Required</Text>
              <Pressable onPress={clearSignature} hitSlop={8} style={styles.clearButton}>
                <Text style={styles.clearLabel}>Clear</Text>
              </Pressable>
            </View>
            <Text style={styles.signHint}>Ask the {personLabel(assignment.type).toLowerCase()} to sign inside the box.</Text>
            <SignaturePad
              ref={signaturePadRef}
              initialValue={assignment?.signatureUri || undefined}
              onChange={(has, data) => {
                setHasSignature(has);
                setSignatureData(data);
              }}
            />
          </Card>
        )}

        <Card style={styles.photoCard}>
          <Text style={styles.cardTitle}>Notes <Text style={styles.optional}>(optional)</Text></Text>
          <Input
            placeholder="Anything the office should know"
            multiline
            style={styles.notesInput}
            value={notes}
            onChangeText={setNotes}
          />
        </Card>
      </ScrollView>

        <ScreenFooter>
          <Button
            label="Save & Continue"
            onPress={onSaveAndContinue}
            loading={saveProof.isPending || completeAssignment.isPending}
            disabled={saveProof.isPending || completeAssignment.isPending}
          />
        </ScreenFooter>
      </KeyboardAvoidingView>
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
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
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
  requiredTag: {
    ...typography.caption,
    fontSize: 11,
    fontWeight: '700',
    color: colors.warning,
    backgroundColor: colors.warningLight,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    overflow: 'hidden',
  },
  clearButton: {
    marginLeft: 'auto',
  },
  signHint: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  photoIconCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoPrompt: {
    ...typography.bodyMedium,
    fontWeight: '700',
    color: colors.primary,
    marginTop: spacing.sm,
  },
  photoHint: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: 2,
  },
  label: {
    ...typography.label,
    color: colors.textSecondary,
    marginBottom: spacing.sm,
  },
  photoCard: {
    gap: spacing.sm,
  },
  photoBox: {
    height: 150,
    borderRadius: radius.md,
    backgroundColor: colors.background,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  photo: {
    width: '100%',
    height: '100%',
  },
  cameraButton: {
    position: 'absolute',
    right: spacing.md,
    bottom: spacing.md,
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  signatureCard: {
    gap: spacing.sm,
  },
  signatureHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  clearLabel: {
    ...typography.caption,
    color: colors.primary,
    fontWeight: '600',
  },
  notesInput: {
    minHeight: 80,
    height: 'auto',
    textAlignVertical: 'top',
  },
  addMoreButton: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  addMoreText: {
    ...typography.caption,
    color: colors.primary,
    fontWeight: '600',
  },
  photoThumbnailContainer: {
    width: 120,
    height: 120,
    borderRadius: radius.md,
    overflow: 'hidden',
    position: 'relative',
    borderWidth: 1,
    borderColor: colors.border,
  },
  photoThumbnail: {
    width: '100%',
    height: '100%',
  },
  removePhotoButton: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
