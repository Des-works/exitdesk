import { useSyncExternalStore } from 'react';
import { isStill, onStillChange } from '../motion.ts';

/** True while motion is off. Views re-render when that changes. */
export const useStill = () => useSyncExternalStore(onStillChange, isStill);
