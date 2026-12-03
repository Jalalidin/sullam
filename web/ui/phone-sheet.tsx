// A bottom sheet that follows the finger: the one place Sullam uses the Motion library. A sheet has to
// track a drag, keep its speed when let go and settle back if the drag was short, and that cannot be
// written in a stylesheet. Everything else that moves in Sullam is plain CSS (docs/DESIGN_SYSTEM.md).
// This file and Motion are fetched only on a phone (ui/sheet-loader.ts); a computer never loads them.
import { useRef, type PointerEvent, type ReactNode } from 'react';
import { LazyMotion, MotionConfig, domMax, m, useAnimate, useDragControls } from 'motion/react';

export interface DragSheetProps {
  as?: 'div' | 'aside';
  className: string;
  onClose: () => void;
  children: ReactNode;
  /** Hands the element to the caller (the overlay keeps focus inside it). */
  setRef: (el: HTMLElement | null) => void;
  [attr: string]: any;
}

// Where a drag may start: the grip and the title bar, never a control inside them, and never the
// content, which has to stay scrollable under the same finger.
const HANDLE = '.sheet-grip, .modal-head, .sheet-head';
const CONTROL = 'button, a, input, textarea, select, [role="button"], [role="switch"]';
const EASE = [0.2, 0.7, 0.2, 1] as const;

export function DragSheet({ as = 'div', className, onClose, children, setRef, ...rest }: DragSheetProps) {
  const [scope, animate] = useAnimate<HTMLElement>();
  const controls = useDragControls();
  const leaving = useRef(false);
  const Tag = as === 'aside' ? m.aside : m.div;

  const grab = (e: PointerEvent<HTMLElement>) => {
    const at = e.target as HTMLElement;
    if (!at.closest(HANDLE) || at.closest(CONTROL)) return;
    controls.start(e);
  };
  const leave = async () => {
    if (leaving.current) return;
    leaving.current = true;
    await animate(scope.current, { y: '100%' }, { duration: 0.2, ease: EASE });
    onClose();
  };

  return (
    // "user": someone who asked their phone for less motion gets the sheet in place, without the slide.
    <MotionConfig reducedMotion="user">
      <LazyMotion features={domMax} strict>
        <Tag
          ref={(el: HTMLElement | null) => {
            (scope as { current: HTMLElement | null }).current = el;
            setRef(el);
          }}
          className={`${className} sheet-drag`}
          drag="y"
          dragControls={controls}
          dragListener={false}
          // Pulled up it does not move; pulled down it follows the finger and springs back if let go early.
          dragConstraints={{ top: 0, bottom: 0 }}
          dragElastic={{ top: 0, bottom: 1 }}
          onPointerDown={grab}
          onDragEnd={(_e: unknown, info: { offset: { y: number }; velocity: { y: number } }) => {
            const height = scope.current?.offsetHeight || 400;
            if (info.offset.y > height * 0.3 || info.velocity.y > 600) void leave();
          }}
          initial={{ y: '100%' }}
          animate={{ y: 0 }}
          // No bounce: the sheet arrives and stops. A surface that crosses the screen may take a little
          // longer than a change of state (rule 6 in docs/DESIGN_SYSTEM.md).
          transition={{ type: 'spring', visualDuration: 0.26, bounce: 0 }}
          {...rest}
        >
          <div className="sheet-grip" aria-hidden>
            <i />
          </div>
          {children}
        </Tag>
      </LazyMotion>
    </MotionConfig>
  );
}
