import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { Console } from './Console.tsx';
import { Setup } from './Setup.tsx';
import { useDesk } from './useDesk.ts';
import { useStill } from './useStill.ts';

export function App() {
  const desk = useDesk();
  const still = useStill();
  // Hold the finished setup for a moment, so the last step is seen to light up.
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!desk.ready) return;
    const timer = setTimeout(() => setOpen(true), 1200);
    return () => clearTimeout(timer);
  }, [desk.ready]);

  return (
    // With motion off, transforms jump to their end and only opacity fades.
    <MotionConfig reducedMotion={still ? 'always' : 'never'}>
      <AnimatePresence mode="wait">
        {open ? (
          // No opacity on the parent of glass: a faded parent cannot see the backdrop.
          <div key="console" className="view-console"><Console desk={desk} /></div>
        ) : (
          <motion.div key="setup" exit={{ opacity: 0, y: -20 }} transition={{ duration: 0.25 }}>
            <Setup desk={desk} />
          </motion.div>
        )}
      </AnimatePresence>
    </MotionConfig>
  );
}
