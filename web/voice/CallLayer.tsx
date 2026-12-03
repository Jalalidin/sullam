// The call on every page: whichever size the person chose. The big views load when a call first
// needs them; the bar is the message box's own (or floats where there is no box).
import { lazy, Suspense } from 'react';
import { FloatingCall } from './CallBar.tsx';
import { useCall } from './call.ts';
import { useCallView } from './view.ts';

const CallScreen = lazy(() => import('./CallScreen.tsx').then((m) => ({ default: m.CallScreen })));

export function CallLayer() {
  const s = useCall();
  const view = useCallView();
  if (s.status === 'idle' || view === 'bar') return <FloatingCall />;
  return (
    <Suspense fallback={<FloatingCall />}>
      <CallScreen view={view} />
    </Suspense>
  );
}
