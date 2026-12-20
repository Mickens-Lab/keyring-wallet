/**
 * The exchange's progress bar: it moves to the flow's real milestone, then creeps toward the next one so a wait of
 * several seconds does not read as a hang.
 *
 * @module vrc/components/FlowProgressBar
 */
import React, { useEffect, useRef } from 'react'
import { Animated, Easing, StyleSheet, View } from 'react-native'

import { PROGRESS_MILESTONES } from '../hooks/useVrcFlow'

const PROGRESS_BAR_WIDTH = 200

export const FlowProgressBar: React.FC<{ fraction: number; color: string; complete?: boolean }> = ({
  fraction,
  color,
  complete,
}) => {
  const progress = useRef(new Animated.Value(0)).current

  // Milestone-driven with creep: snap toward the flow's actual milestone,
  // then drift toward (never past) the next rung — the waits between
  // milestones are real multi-second protocol round trips, and a frozen bar
  // reads as a hang. The creep runs long (60s, longer than any normal phase)
  // with an ease-out curve, so motion is clearly visible early and only
  // asymptotically slows — the bar never sits dead still mid-phase.
  // Monotonic: the creep stops short of the next milestone, so the next real
  // advance always lands ahead of the drift.
  useEffect(() => {
    const next = PROGRESS_MILESTONES.find((m) => m > fraction) ?? 1
    const creepTarget = fraction + (next - fraction) * 0.9
    const animation = Animated.sequence([
      Animated.timing(progress, {
        toValue: fraction,
        duration: 600,
        useNativeDriver: false,
      }),
      Animated.timing(progress, {
        toValue: creepTarget,
        duration: 60000,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      }),
    ])
    animation.start()
    return () => animation.stop()
  }, [fraction, progress])

  useEffect(() => {
    if (complete) {
      Animated.timing(progress, {
        toValue: 1,
        duration: 400,
        useNativeDriver: false,
      }).start()
    }
  }, [complete, progress])

  const width = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, PROGRESS_BAR_WIDTH],
  })

  return (
    <View style={progressStyles.track}>
      <Animated.View style={[progressStyles.fill, { width, backgroundColor: color }]} />
    </View>
  )
}

const progressStyles = StyleSheet.create({
  track: {
    width: PROGRESS_BAR_WIDTH,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#E5E7EB',
    marginTop: 14,
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
    borderRadius: 2,
  },
})

export default FlowProgressBar
