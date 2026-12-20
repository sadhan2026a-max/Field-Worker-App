import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable } from 'react-native';
import { useLocalSearchParams, router, Stack } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button } from '@/components/ui/Button';
import { ScreenFooter } from '@/components/ui/ScreenFooter';
import { AppStatusBar } from '@/shared/components/ui/AppStatusBar';
import { Input } from '@/components/ui/Input';
import { spacing, typography, radius, colors, useTheme } from '@/core/theme';

import { useAssignment } from '@/features/assignment/hooks/useAssignments';
import { recordPickupQuantities } from '@/features/assignment/api/assignmentService';

// Last quantities sent per order, so going back and pressing Continue again adds no second note.
const lastSentQuantities = new Map<string, string>();
// Quantities the driver entered per order, so leaving and coming back keeps them.
const enteredQuantities = new Map<string, Record<string, number>>();
import { toApiError } from '@/shared/utils/apiError';
import { MaterialIcons } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';

export function PickupItemsScreen() {
  const { colors } = useTheme();
  const styles = React.useMemo(() => useStyles(colors), [colors]);
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: assignment } = useAssignment(id as string);
  const [isPending, setIsPending] = useState(false);

  // Store edited quantities keyed by item ID
  const [quantities, setQuantities] = useState<Record<string, number>>({});

  useEffect(() => {
    if (assignment?.items) {
      const saved = enteredQuantities.get(id as string) ?? {};
      const initialQuantities: Record<string, number> = {};
      assignment.items.forEach(item => {
        initialQuantities[item.id] = saved[item.id] ?? item.quantity;
      });
      setQuantities(initialQuantities);
    }
  }, [assignment?.items, id]);

  useEffect(() => {
    if (Object.keys(quantities).length) enteredQuantities.set(id as string, quantities);
  }, [quantities, id]);

  const stepQuantity = (itemId: string, delta: number) => {
    setQuantities(prev => ({ ...prev, [itemId]: Math.max(0, (prev[itemId] ?? 0) + delta) }));
  };

  const handleQuantityChange = (itemId: string, text: string) => {
    const val = parseInt(text, 10);
    setQuantities(prev => ({
      ...prev,
      [itemId]: isNaN(val) ? 0 : val
    }));
  };

  // Collected quantities that differ from the order are saved as an order note for staff
  // (drivers can't edit order items). Unchanged quantities send nothing.
  const handleContinue = async () => {
    if (isPending) return;
    setIsPending(true);
    try {
      const lines = (assignment?.items ?? []).map((item) => ({
        description: item.description,
        ordered: item.quantity,
        pickedUp: quantities[item.id] ?? item.quantity,
      }));
      const signature = JSON.stringify(lines);
      if (lastSentQuantities.get(id as string) !== signature) {
        await recordPickupQuantities(id as string, lines);
        lastSentQuantities.set(id as string, signature);
      }
      router.replace(`/assignment/${id}/proof`);
    } catch (e: any) {
      Toast.show({ type: 'error', text1: 'Quantities not saved', text2: toApiError(e).message });
    } finally {
      setIsPending(false);
    }
  };

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <AppStatusBar />
      <Stack.Screen options={{ headerShown: false }} />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: spacing.xs }}>
          <Pressable onPress={() => router.back()} style={{ marginRight: spacing.sm, marginLeft: -8, padding: spacing.xs }}>
            <MaterialIcons name="arrow-back" size={28} color={colors.textPrimary} />
          </Pressable>
          <Text style={[styles.title, { marginBottom: 0 }]}>Pickup Items</Text>
        </View>
        <Text style={styles.subtitle}>Confirm items to collect for order {assignment?.code}</Text>

        {assignment?.items && assignment.items.length > 0 ? (
          assignment.items.map(item => (
            <View key={item.id} style={styles.itemCard}>
              <View style={styles.itemInfo}>
                <Text style={styles.itemName}>{item.description}</Text>
                <Text style={styles.itemDetail}>Expected: {item.quantity} {item.unitName}</Text>
                <Text style={styles.itemDetail}>Price: ₹{item.unitPrice}</Text>
              </View>
              <View style={styles.quantityContainer}>
                <Text style={styles.quantityLabel}>Collected:</Text>
                {/* − / + buttons: the number box alone was too small to tap reliably. */}
                <View style={styles.stepper}>
                  <Pressable style={styles.stepButton} onPress={() => stepQuantity(item.id, -1)} accessibilityLabel="One less">
                    <MaterialIcons name="remove" size={22} color={colors.textPrimary} />
                  </Pressable>
                  <Input
                    style={styles.quantityInput}
                    keyboardType="numeric"
                    value={quantities[item.id]?.toString() || '0'}
                    onChangeText={(text) => handleQuantityChange(item.id, text)}
                  />
                  <Pressable style={styles.stepButton} onPress={() => stepQuantity(item.id, 1)} accessibilityLabel="One more">
                    <MaterialIcons name="add" size={22} color={colors.textPrimary} />
                  </Pressable>
                </View>
              </View>
            </View>
          ))
        ) : assignment?.itemCount ? (
          <View style={styles.card}>
            <Text style={styles.itemText}>Items to pickup: {assignment.itemCount}</Text>
          </View>
        ) : (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyText}>No line items recorded for this order.</Text>
          </View>
        )}
      </ScrollView>

      <ScreenFooter>
        <Button label="Continue" onPress={handleContinue} loading={isPending} disabled={isPending} />
      </ScreenFooter>
    </SafeAreaView>
  );
}

const useStyles = (colors: any) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxxl },
  title: { ...typography.h2,
    color: colors.textPrimary, marginBottom: spacing.xs },
  subtitle: { ...typography.body,
    color: colors.textSecondary, marginBottom: spacing.sm },
  card: { padding: spacing.md, backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  emptyCard: { padding: spacing.md, backgroundColor: colors.background, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, borderStyle: 'dashed' },
  itemText: { ...typography.bodyMedium },
  emptyText: { ...typography.body,
    color: colors.textSecondary, fontStyle: 'italic', textAlign: 'center' },

  itemCard: {
    padding: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.md
  },
  itemInfo: {
    flex: 1,
    gap: spacing.xs
  },
  itemName: {
    ...typography.bodyMedium,
    color: colors.textPrimary,
    fontWeight: '600'
  },
  itemDetail: {
    ...typography.caption,
    color: colors.textSecondary
  },
  quantityContainer: {
    // Sized by the − / number / + row (a fixed 80 px pushed the + outside the card).
    marginLeft: spacing.sm,
    alignItems: 'center',
    gap: spacing.xs
  },
  quantityLabel: {
    ...typography.caption,
    color: colors.textSecondary
  },
  quantityInput: {
    textAlign: 'center',
    height: 44,
    minWidth: 56,
    paddingHorizontal: 0
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  stepButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
  }
});
